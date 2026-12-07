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

test('a password older than 30 days must be changed at login', async () => {
  const r = await admin.post('/api/users', { name: 'Régi Jelszó', email: 'regi@example.com', role: 'operator' });
  const c = srv.client();
  assert.equal((await c.post('/api/auth/login', { email: 'regi@example.com', password: r.data.password })).status, 200);
  assert.equal((await c.post('/api/me/password', { current: r.data.password, next: 'elso-jelszo-123' })).status, 200);
  const changed = (await srv.query('SELECT password_changed_at AS at FROM users WHERE email = ?', 'regi@example.com'))[0].at;
  assert.ok(Date.now() - Date.parse(changed) < 60000, 'the change is dated');
  assert.equal((await c.get('/api/stock')).status, 200);

  // 29 days: still fine; 31 days: the next request asks for a new one, the login says so too.
  await srv.sql(`UPDATE users SET password_changed_at = '${new Date(Date.now() - 29 * 864e5).toISOString()}' WHERE email = 'regi@example.com'`);
  assert.equal((await c.get('/api/stock')).status, 200);
  await srv.sql(`UPDATE users SET password_changed_at = '${new Date(Date.now() - 31 * 864e5).toISOString()}' WHERE email = 'regi@example.com'`);
  assert.equal((await c.get('/api/stock')).data.error.code, 'password_change_required');
  const me = (await c.get('/api/me')).data;
  assert.equal(me.user.password_expired, true);
  assert.equal(me.user.must_change_password, false);
  const c2 = srv.client();
  const login = (await c2.post('/api/auth/login', { email: 'regi@example.com', password: 'elso-jelszo-123' })).data;
  assert.deepEqual([login.must_change_password, login.password_expired], [true, true]);
  assert.equal((await c2.get('/api/stock')).data.error.code, 'password_change_required');

  // The same password again is not a new one.
  const same = await c2.post('/api/me/password', { current: 'elso-jelszo-123', next: 'elso-jelszo-123' });
  assert.equal(same.status, 400);
  assert.ok(same.data.error.fields.next);
  assert.equal((await c2.post('/api/me/password', { current: 'elso-jelszo-123', next: 'masodik-jelszo-123' })).status, 200);
  assert.equal((await c2.get('/api/stock')).status, 200);
  assert.equal((await c2.get('/api/me')).data.user.password_expired, false);
  // The other session (c) was signed out by the change.
  assert.equal((await c.get('/api/stock')).status, 401);
});

test('a reset password counts from the reset', async () => {
  const id = (await srv.query("SELECT id FROM users WHERE email = 'regi@example.com'"))[0].id;
  await srv.sql(`UPDATE users SET password_changed_at = '2020-01-01T00:00:00.000Z' WHERE id = ${id}`);
  const r = await admin.post(`/api/users/${id}/reset-password`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const at = (await srv.query('SELECT password_changed_at AS at FROM users WHERE id = ?', id))[0].at;
  assert.ok(Date.now() - Date.parse(at) < 60000);
  const login = (await srv.client().post('/api/auth/login', { email: 'regi@example.com', password: r.data.password })).data;
  assert.deepEqual([login.must_change_password, login.password_expired], [true, false]);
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
