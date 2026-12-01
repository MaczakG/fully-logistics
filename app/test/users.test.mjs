// Felhasználók: four fixed roles, temporary passwords, the client link, the free transfer right,
// and the rules that keep at least one active administrator.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ADMIN } from './helpers.mjs';

let srv;
let admin;
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
});
after(async () => { await srv.stop(); });

test('create: temporary password, must change it first', async () => {
  const r = await admin.post('/api/users', { name: 'Raktáros Rita', email: 'rita@example.com', role: 'operator', free_transfer: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.password, /^\w{4}-\w{4}-\w{4}$/);
  assert.equal(r.data.free_transfer, true);
  const c = srv.client();
  assert.equal((await c.post('/api/auth/login', { email: 'rita@example.com', password: r.data.password })).data.must_change_password, true);
  assert.equal((await c.get('/api/stock')).data.error.code, 'password_change_required');
  assert.equal((await c.post('/api/me/password', { current: r.data.password, next: 'uj-jelszo-12345' })).status, 200);
  assert.equal((await c.get('/api/stock')).status, 200);
});

test('client portal users belong to a client', async () => {
  const none = await admin.post('/api/users', { name: 'Ügyfél', email: 'u1@example.com', role: 'client' });
  assert.equal(none.status, 400);
  assert.ok(none.data.error.fields.client_id);
  const ok = await admin.post('/api/users', { name: 'Ügyfél', email: 'u1@example.com', role: 'client', client_id: 101 });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.client_name, 'Kutyabarát Webshop Kft.');
});

test('the shift lead manages users, but not administrators', async () => {
  const lead = await srv.userWithRole('shift_lead', 'lead@example.com');
  const op = await lead.post('/api/users', { name: 'Op', email: 'op2@example.com', role: 'operator' });
  assert.equal(op.status, 200);
  assert.equal((await lead.patch(`/api/users/${op.data.id}`, { free_transfer: true })).data.free_transfer, true);
  assert.equal((await lead.post('/api/users', { name: 'A', email: 'a2@example.com', role: 'admin' })).status, 403);
  const adminId = (await admin.get('/api/me')).data.user.id;
  assert.equal((await lead.post(`/api/users/${adminId}/reset-password`)).status, 403);
  const operator = await srv.userWithRole('operator', 'op3@example.com');
  assert.equal((await operator.get('/api/users')).status, 403);
});

test('the last administrator stays; unused accounts can be deleted', async () => {
  const me = (await admin.get('/api/me')).data.user;
  assert.equal((await admin.patch(`/api/users/${me.id}`, { active: false })).status, 409);
  assert.equal((await admin.patch(`/api/users/${me.id}`, { role: 'operator' })).status, 409);
  const fresh = await admin.post('/api/users', { name: 'Törlendő', email: 'del@example.com', role: 'operator' });
  assert.equal((await admin.del(`/api/users/${fresh.data.id}`)).status, 200);
  assert.equal(ADMIN.email, me.email);
});
