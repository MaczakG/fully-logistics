// Jogosultság mátrix: every route has its right; no role is built in (the four the system started
// with are ordinary roles with their rights written out); levels, the view rule, who may manage roles.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../worker/lib/router.js';
import { registerAll } from '../worker/routes/index.js';
import { indexRoutes, reachOf, rightsOf } from '../worker/lib/perm.js';
import { startServer } from './helpers.mjs';

let srv;
let admin;
before(async () => {
  srv = await startServer();
  admin = await srv.admin();
  await srv.seedBasics();
});
after(async () => { await srv.stop(); });

test('every route has a right in ROUTE_PERMS', () => {
  const app = registerAll(new Router());
  assert.deepEqual(indexRoutes(app.routes), []);
  // what each level reaches comes from the routes' role lists
  assert.ok(reachOf('admin').has('roles.edit'));
  assert.ok(!reachOf('shift_lead').has('roles.view'));
  assert.ok(reachOf('operator').has('picking.work'));
  assert.ok(!reachOf('operator').has('billing.view'));
  assert.ok(reachOf('client').has('costs.view'));
  // only what is switched on, the old keys too
  assert.equal(rightsOf({ key: 'shift_lead', base: 'shift_lead', permissions: '{}' }).size, 0);
  assert.ok(!rightsOf({ key: 'shift_lead', base: 'shift_lead', permissions: '{"orders.view":true,"orders.cancel":false}' }).has('orders.cancel'));
  assert.deepEqual([...rightsOf({ key: 'rx', base: 'operator', permissions: '{"picking.view":true,"picking.work":true}' })].sort(), ['picking.view', 'picking.work']);
  // without the area's view none of its actions
  assert.deepEqual([...rightsOf({ key: 'rx', base: 'operator', permissions: '{"picking.work":true}' })], []);
  // the full level: everything, whatever is saved, whatever the key
  assert.equal(rightsOf({ key: 'admin', base: 'admin', permissions: '{"users.view":false}' }).size, reachOf('admin').size);
  assert.equal(rightsOf({ key: 'rx', base: 'admin', permissions: '{}' }).size, reachOf('admin').size);
});

test('GET /api/roles: the four roles as they were, the catalogue, the levels', async () => {
  const r = await admin.get('/api/roles');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // migration 0018 wrote out what each could do
  assert.deepEqual(r.data.items.slice(0, 4).map((x) => [x.key, x.name, x.base, x.locked]), [
    ['admin', 'Adminisztrátor', 'admin', true], ['shift_lead', 'Műszakvezető', 'shift_lead', false],
    ['operator', 'Raktáros', 'operator', false], ['client', 'Ügyfél', 'client', false]]);
  for (const x of r.data.items.slice(0, 4)) assert.deepEqual(x.rights.sort(), r.data.reach[x.base].sort(), x.key);
  assert.equal(r.data.levels.operator, 'Kézi eszköz');
  assert.ok(r.data.catalogue.find((a) => a.key === 'orders').actions.some((a) => a.key === 'orders.cancel'));
  assert.ok(r.data.reach.operator.includes('picking.work'));
  // the shift lead may not manage roles
  const lead = await srv.userWithRole('shift_lead', 'lead-roles@example.com');
  assert.equal((await lead.get('/api/roles')).status, 403);
});

test('a role of one\'s own: only what is switched on, from the next request', async () => {
  const made = await admin.post('/api/roles', { name: 'Kiszedő', base: 'operator', description: 'Csak kiszed' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.base, 'operator');
  assert.deepEqual(made.data.rights, []);
  assert.match(made.data.key, /^r[0-9a-f]{10}$/);
  assert.equal((await admin.post('/api/roles', { name: 'kiszedő', base: 'operator' })).status, 409);

  const u = await admin.post('/api/users', { name: 'Kiss Kiszedő', email: 'kiszedo@example.com', role: made.data.key });
  assert.equal(u.status, 200, JSON.stringify(u.data));
  assert.equal(u.data.role_name, 'Kiszedő');
  await srv.sql("UPDATE users SET must_change_password = 0, password_changed_at = '2099-01-01T00:00:00Z' WHERE email = 'kiszedo@example.com'");
  const c = srv.client();
  await c.login('kiszedo@example.com', u.data.password);
  const me = (await c.get('/api/me')).data;
  assert.deepEqual([me.user.role.key, me.user.role.code, me.user.role.name], ['operator', made.data.key, 'Kiszedő']);
  assert.deepEqual(me.user.permissions, []);
  const denied = await c.get('/api/picking');
  assert.equal(denied.status, 403);
  assert.match(denied.data.error.message, /Kiszedés és rekeszek: Megtekintés/);

  // switch on picking: works at once; returns stays off
  const on = await admin.patch(`/api/roles/${made.data.id}`, { permissions: { 'picking.view': true, 'picking.work': true } });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  assert.deepEqual(on.data.rights.sort(), ['picking.view', 'picking.work']);
  assert.equal((await c.get('/api/picking')).status, 200);
  assert.equal((await c.get('/api/returns')).status, 403);
  // the view off: the work goes with it
  await admin.patch(`/api/roles/${made.data.id}`, { permissions: { 'picking.view': false } });
  assert.equal((await c.post('/api/picking', {})).status, 403);
  // beyond its base: refused (billing is the leads' and the administrator's)
  const beyond = await admin.patch(`/api/roles/${made.data.id}`, { permissions: { 'billing.view': true } });
  assert.equal(beyond.status, 400);
  assert.equal((await admin.patch(`/api/roles/${made.data.id}`, { permissions: { 'nincs.ilyen': true } })).status, 400);

  // it shows in the meta and the user list filter
  const meta = (await admin.get('/api/meta')).data;
  assert.equal(meta.roles[made.data.key], 'Kiszedő');
  assert.equal(meta.roleBases[made.data.key], 'operator');
  assert.deepEqual((await admin.get(`/api/users?role=${made.data.key}`)).data.items.map((x) => x.email), ['kiszedo@example.com']);

  // rename; can't be deleted while somebody has it
  assert.equal((await admin.patch(`/api/roles/${made.data.id}`, { name: 'Kiszedő raktáros' })).data.name, 'Kiszedő raktáros');
  assert.equal((await admin.del(`/api/roles/${made.data.id}`)).status, 409);
  await admin.patch(`/api/users/${u.data.id}`, { role: 'operator' });
  assert.equal((await admin.del(`/api/roles/${made.data.id}`)).status, 200);
  assert.equal((await admin.get('/api/meta')).data.roles[made.data.key], undefined);
});

test('copy from a role; the old roles narrowed, renamed, deleted when unused; levels', async () => {
  const copy = await admin.post('/api/roles', { name: 'Műszakvezető helyettes', base: 'shift_lead', copy_from: 'shift_lead' });
  assert.equal(copy.status, 200, JSON.stringify(copy.data));
  const lead = (await admin.get('/api/roles')).data.items.find((x) => x.key === 'shift_lead');
  assert.deepEqual(copy.data.rights.sort(), lead.rights.sort());

  // the shift lead without Sztornó
  const sl = await srv.userWithRole('shift_lead', 'lead-narrow@example.com');
  const before = await sl.post('/api/orders/999999/cancel', { reason: 'teszt' });
  assert.equal(before.status, 404);
  const narrowed = await admin.patch(`/api/roles/${lead.id}`, { permissions: { 'orders.cancel': false } });
  assert.equal(narrowed.status, 200, JSON.stringify(narrowed.data));
  assert.ok(!narrowed.data.rights.includes('orders.cancel'));
  assert.equal((await sl.post('/api/orders/999999/cancel', { reason: 'teszt' })).status, 403);
  assert.equal((await sl.get('/api/orders')).status, 200);
  assert.ok(!(await sl.get('/api/me')).data.user.permissions.includes('orders.cancel'));
  await admin.patch(`/api/roles/${lead.id}`, { permissions: { 'orders.cancel': true } });
  assert.equal((await sl.post('/api/orders/999999/cancel', { reason: 'teszt' })).status, 404);

  // the old roles are ordinary: renamed (the user sees the new name), deleted only when unused
  assert.equal((await admin.patch(`/api/roles/${lead.id}`, { name: 'Raktárvezető' })).data.name, 'Raktárvezető');
  assert.equal((await sl.get('/api/me')).data.user.role.name, 'Raktárvezető');
  assert.equal((await admin.patch(`/api/roles/${lead.id}`, { name: 'Műszakvezető' })).status, 200);
  assert.equal((await admin.del(`/api/roles/${lead.id}`)).status, 409);
  const client = (await admin.get('/api/roles')).data.items.find((x) => x.key === 'client');
  assert.equal(client.users, 0);
  assert.equal((await admin.del(`/api/roles/${client.id}`)).status, 200);
  assert.equal((await admin.get('/api/meta')).data.roles.client, undefined);

  // the full level has every right; nobody changes their own role
  const adminRole = (await admin.get('/api/roles')).data.items.find((x) => x.key === 'admin');
  assert.equal((await admin.patch(`/api/roles/${adminRole.id}`, { permissions: { 'users.view': false } })).status, 409);
  assert.equal((await admin.patch(`/api/roles/${adminRole.id}`, { base: 'shift_lead' })).status, 409);

  // the level of a role: its rights follow as far as the new level reaches
  const down = await admin.patch(`/api/roles/${copy.data.id}`, { base: 'operator' });
  assert.equal(down.status, 200, JSON.stringify(down.data));
  assert.ok(down.data.rights.includes('picking.work'));
  assert.ok(!down.data.rights.includes('billing.view'));

  // a role on the full level: only an administrator gives it
  const boss = await admin.post('/api/roles', { name: 'Irodavezető', base: 'admin', copy_from: 'shift_lead' });
  assert.equal(boss.status, 200);
  const given = await sl.post('/api/users', { name: 'Iroda Ida', email: 'ida@example.com', role: boss.data.key });
  assert.equal(given.status, 403);
  // a role on the portal level needs a client
  const portal = await admin.post('/api/roles', { name: 'Ügyfél, csak készlet', base: 'client' });
  const noClient = await admin.post('/api/users', { name: 'Portál Pál', email: 'pal@example.com', role: portal.data.key });
  assert.equal(noClient.status, 400);
  assert.ok(noClient.data.error.fields.client_id);
  assert.equal((await admin.post('/api/users', { name: 'Ismeretlen', email: 'x@example.com', role: 'nincs' })).status, 400);
});
