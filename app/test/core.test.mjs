import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ADMIN, SETUP_TOKEN, FIXTURE } from './helpers.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

test('first run: setup needs the token, then is closed', async () => {
  const c = srv.client();
  assert.deepEqual((await c.get('/api/setup')).data, { needsSetup: true, tokenConfigured: true });
  const bad = await c.post('/api/setup', { token: 'wrong', ...ADMIN });
  assert.equal(bad.status, 403);
  const weak = await c.post('/api/setup', { token: SETUP_TOKEN, ...ADMIN, password: 'rovid' });
  assert.equal(weak.status, 400);
  const ok = await c.post('/api/setup', { token: SETUP_TOKEN, ...ADMIN });
  assert.equal(ok.status, 200);
  assert.equal((await c.get('/api/setup')).data.needsSetup, false);
  const again = await c.post('/api/setup', { token: SETUP_TOKEN, ...ADMIN, email: 'masik@example.com' });
  assert.equal(again.status, 409);
  const me = await c.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.role.key, 'admin');
  assert.equal(me.data.rules.cutoff, '14:00');
  assert.equal(me.data.rules.putaway_hours, 24);
});

test('session: 401 without cookie, login, logout', async () => {
  const c = srv.client();
  assert.equal((await c.get('/api/me')).status, 401);
  const wrong = await c.post('/api/auth/login', { email: ADMIN.email, password: 'rossz-jelszo-1' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error.message, /Hibás e-mail cím vagy jelszó/);
  await c.login(ADMIN.email.toUpperCase(), ADMIN.password);
  assert.equal((await c.get('/api/me')).status, 200);
  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/me')).status, 401);
});

test('csrf: state changes need the app header and same origin', async () => {
  const c = srv.client();
  await c.login(ADMIN.email, ADMIN.password);
  const noHeader = await c.request('PATCH', '/api/me', { name: 'X' }, { headers: { 'x-requested-with': '' } });
  assert.equal(noHeader.status, 403);
  const otherOrigin = await c.request('PATCH', '/api/me', { name: 'X' }, { headers: { origin: 'https://evil.example' } });
  assert.equal(otherOrigin.status, 403);
  const ok = await c.patch('/api/me', { name: 'Teszt Admin' });
  assert.equal(ok.status, 200);
});

test('lockout after five wrong passwords', async () => {
  await srv.sql(`INSERT INTO users (email, name, role_id, password_hash) VALUES ('zar@example.com', 'Zár Teszt', 3, 'pbkdf2-sha256$100000$AAAAAAAAAAAAAAAAAAAAAA==$x')`);
  const c = srv.client();
  for (let i = 0; i < 5; i++) await c.post('/api/auth/login', { email: 'zar@example.com', password: 'rossz-jelszo-1' });
  const r = await c.post('/api/auth/login', { email: 'zar@example.com', password: 'rossz-jelszo-1' });
  assert.equal(r.status, 400, JSON.stringify(r.data));
  assert.match(r.data.error.message, /Túl sok sikertelen/);
});

test('meta lists the statuses of the specification', async () => {
  const c = await srv.admin();
  const r = await c.get('/api/meta');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data.statuses.order), ['received', 'shortage', 'pickable', 'picking', 'picked', 'packing', 'packed', 'shipped', 'cancelled']);
  assert.equal(r.data.unitTypes.box, 'Doboz');
  assert.equal(r.data.roles.shift_lead, 'Műszakvezető');
});

test('spa: unknown paths serve the app, unknown api paths 404 json', async () => {
  const page = await fetch(`${srv.base}/megrendelesek`, { headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Fully Logistics WMS/);
  const c = await srv.admin();
  const api = await c.get('/api/nincs-ilyen');
  assert.equal(api.status, 404);
  assert.equal(api.data.error.code, 'not_found');
});

test('roles: the operator works, the client sees only its own to-dos', async () => {
  await srv.seedBasics();
  const op = await srv.userWithRole('operator', 'raktaros@example.com');
  assert.equal((await op.get('/api/stock')).status, 200);
  assert.equal((await op.get('/api/products?client_id=101')).status, 200);
  assert.equal((await op.get('/api/users')).status, 403, 'users are for the shift lead and the admin');
  assert.equal((await op.post('/api/clients', { code: 'X', name: 'X' })).status, 403);
  const home = await op.get('/api/home');
  assert.ok('putaway' in home.data.counts);

  await srv.sql(`INSERT INTO todos (audience, client_id, kind, title) VALUES ('client', 101, 'return_decision', 'Sérült visszáru'), ('client', 102, 'return_decision', 'Másik ügyfélé'),
    ('shift_lead', NULL, 'weight_missing', 'Súly hiányzik: KB-1003')`);
  const portal = await srv.userWithRole('client', 'ugyfel@kutyabarat.example', 'jelszo-12345', { client_id: 101 });
  const mine = await portal.get('/api/todos');
  assert.deepEqual(mine.data.items.map((t) => t.title), ['Sérült visszáru']);
  assert.equal((await portal.get('/api/stock')).status, 403, 'the portal sees no warehouse stock');
  assert.equal((await portal.get('/api/home')).data.counts.todos, 1);
  const lead = await srv.userWithRole('shift_lead', 'vezeto@example.com');
  assert.deepEqual((await lead.get('/api/todos')).data.items.map((t) => t.title), ['Súly hiányzik: KB-1003']);
  const todo = (await lead.get('/api/todos')).data.items[0];
  assert.equal((await op.post(`/api/todos/${todo.id}/close`, { decision: 'x' })).status, 403);
  assert.equal((await lead.post(`/api/todos/${todo.id}/close`, { decision: 'Lemértük' })).status, 200);
  assert.equal((await lead.get('/api/todos')).data.items.length, 0);
});

test('live data: open pages hear that the database changed (never the data); reads and failed writes are quiet', { skip: (process.env.FL_RUNTIME || 'node') !== 'node' && 'Node runtime only' }, async () => {
  assert.equal((await fetch(`${srv.base}/api/live`)).status, 401);
  const c = await srv.admin();
  const res = await fetch(`${srv.base}/api/live?tab=tabA`, { headers: { cookie: c.cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  assert.match(res.headers.get('cache-control'), /no-transform/);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const next = async (event) => {
    for (;;) {
      const i = buf.indexOf('\n\n');
      if (i >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const m = block.match(/^event: (\w+)\ndata: (.*)$/m);
        if (m && m[1] === event) return JSON.parse(m[2]);
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('the stream ended');
      buf += dec.decode(value, { stream: true });
    }
  };
  await next('hello');
  // another tab's write
  assert.equal((await c.post('/api/clients', { code: 'live1', name: 'Live Egy Kft.' }, { headers: { 'x-fl-tab': 'tabB' } })).status, 200);
  const first = await next('change');
  assert.deepEqual(Object.keys(first).sort(), ['own', 'v']);
  assert.equal(first.own, false);
  // the tab's own write
  assert.equal((await c.post('/api/clients', { code: 'live2', name: 'Live Kettő Kft.' }, { headers: { 'x-fl-tab': 'tabA' } })).status, 200);
  const own = await next('change');
  assert.equal(own.own, true);
  assert.equal(own.v, first.v + 1);
  // a read and a refused write change nothing: the next event is the next real change
  await c.get('/api/clients');
  assert.equal((await c.post('/api/clients', { name: '' }, { headers: { 'x-fl-tab': 'tabB' } })).status, 400);
  assert.equal((await c.post('/api/clients', { code: 'live3', name: 'Live Három Kft.' }, { headers: { 'x-fl-tab': 'tabB' } })).status, 200);
  assert.equal((await next('change')).v, own.v + 1);
  await reader.cancel();
});
