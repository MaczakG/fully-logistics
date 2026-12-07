// Jogosultságok (Beállítások > Jogosultságok): the roles and their rights, the administrator only.
//
//   GET    /api/roles        the rights (CATALOGUE), the built-in roles a role can be built on, what
//                            each of them reaches, and every role with its rights and users
//   POST   /api/roles        a role of one's own { name, base, description, copy_from }
//   PATCH  /api/roles/:id    { name, description, permissions: { "area.action": true|false } }
//   DELETE /api/roles/:id    a role of one's own nobody has
//
// The built-in roles keep their names; the administrator's rights are fixed (all). A right outside
// what the base reaches can't be switched on. The change counts from the next request of its users.

import { all, first, run } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { ADMIN, CATALOGUE, PERMISSIONS, ROLES, isBuiltin, permLabel, reachOf, rightsOf } from '../lib/perm.js';
import { nowIso } from '../lib/time.js';

const parse = (json) => { try { const v = JSON.parse(json || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

const roleRow = (db, id) => first(db, `SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS users FROM roles r WHERE r.id = ?`, id);

const shape = (r) => ({
  id: r.id, key: r.key, name: r.name, base: r.base || r.key, base_name: ROLES[r.base || r.key] || '',
  description: r.description || '', builtin: isBuiltin(r.key), locked: r.key === 'admin', users: r.users || 0,
  rights: [...rightsOf(r)], created_at: r.created_at, updated_at: r.updated_at,
});

async function nameFree(db, name, id = 0) {
  if (await first(db, 'SELECT id FROM roles WHERE LOWER(name) = LOWER(?) AND id <> ?', name, id)) {
    throw conflict('Ilyen nevű szerepkör már van.', { name: 'Foglalt név.' });
  }
}

export function register(r) {
  r.get('/api/roles', async (ctx) => {
    const rows = await all(ctx.env.DB, `SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS users FROM roles r
      ORDER BY CASE r.key WHEN 'admin' THEN 0 WHEN 'shift_lead' THEN 1 WHEN 'operator' THEN 2 WHEN 'client' THEN 3 ELSE 4 END, r.name`);
    return {
      catalogue: CATALOGUE.map((a) => ({ ...a, actions: a.actions.map(([key, label]) => ({ key: `${a.key}.${key}`, label })) })),
      bases: ROLES,
      reach: Object.fromEntries(Object.keys(ROLES).map((k) => [k, [...reachOf(k)]])),
      items: rows.map(shape),
    };
  }, { roles: ADMIN });

  r.post('/api/roles', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), {
      name: { type: 'str', required: true, max: 60 },
      base: { type: 'enum', values: Object.keys(ROLES), required: true },
      description: { type: 'str', max: 500, default: '' },
      copy_from: { type: 'str', max: 40, default: '' },
    });
    await nameFree(db, d.name);
    // the rights it starts with: those of the role it is copied from, as far as its base reaches
    let permissions = {};
    if (d.copy_from) {
      const src = await first(db, 'SELECT key, base, permissions FROM roles WHERE key = ?', d.copy_from);
      if (!src) throw badRequest('Ismeretlen szerepkör.', { copy_from: 'Válassz a listából.' });
      const reach = reachOf(d.base);
      permissions = Object.fromEntries([...rightsOf(src)].filter((k) => reach.has(k)).map((k) => [k, true]));
    }
    const key = `r${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const now = nowIso();
    const res = await run(db, 'INSERT INTO roles (key, name, base, permissions, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      key, d.name, d.base, JSON.stringify(permissions), d.description, now, now);
    const id = res.meta.last_row_id;
    await audit(ctx, { module: 'users', action: 'create', entity: 'role', entityId: id, summary: `Szerepkör létrehozva: ${d.name} (${ROLES[d.base]} alapon)` });
    return shape(await roleRow(db, id));
  }, { roles: ADMIN });

  r.patch('/api/roles/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = Number(ctx.params.id);
    const role = await roleRow(db, id);
    if (!role) throw notFound('A szerepkör nem található.');
    const d = validate(await ctx.body(), {
      name: { type: 'str', required: true, max: 60 },
      description: { type: 'str', max: 500 },
      permissions: { type: 'json' },
    }, { partial: true });
    const builtin = isBuiltin(role.key);
    const changes = {};
    if (d.name !== undefined && d.name !== role.name) {
      if (builtin) throw badRequest('A beépített szerepkör neve nem módosítható.', { name: 'Nem módosítható.' });
      await nameFree(db, d.name, id);
      changes.name = d.name;
    }
    if (d.description !== undefined) changes.description = d.description;
    const switched = [];
    if (d.permissions !== undefined) {
      if (role.key === 'admin') throw conflict('Az adminisztrátor mindenhez hozzáfér, a jogai nem módosíthatók.');
      // nobody widens their own rights
      if (role.key === ctx.user.role_code) throw conflict('A saját szerepköröd jogait nem módosíthatod.');
      if (!d.permissions || typeof d.permissions !== 'object' || Array.isArray(d.permissions)) throw badRequest('Érvénytelen jogosultság lista.');
      const reach = reachOf(role.base || role.key);
      const saved = parse(role.permissions);
      for (const [k, v] of Object.entries(d.permissions)) {
        if (!PERMISSIONS.includes(k)) throw badRequest(`Ismeretlen jogosultság: ${k}`);
        if (typeof v !== 'boolean') throw badRequest(`${permLabel(k)}: igen vagy nem.`);
        if (v && !reach.has(k)) throw badRequest(`${permLabel(k)}: a(z) ${ROLES[role.base || role.key]} alapú szerepkör ezt nem kaphatja meg.`);
        // a built-in role remembers what is switched off, one of one's own what is switched on
        if (builtin ? v : !v) delete saved[k]; else saved[k] = v;
        switched.push(`${permLabel(k)}: ${v ? 'be' : 'ki'}`);
      }
      changes.permissions = JSON.stringify(saved);
    }
    const keys = Object.keys(changes);
    if (keys.length) {
      await run(db, `UPDATE roles SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => changes[k]), nowIso(), id);
      await audit(ctx, { module: 'users', action: 'edit', entity: 'role', entityId: id, summary: `Szerepkör módosítva: ${changes.name || role.name}`,
        details: { ...(changes.name ? { name: changes.name } : {}), ...(switched.length ? { rights: switched } : {}) } });
    }
    return shape(await roleRow(db, id));
  }, { roles: ADMIN });

  r.delete('/api/roles/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = Number(ctx.params.id);
    const role = await roleRow(db, id);
    if (!role) throw notFound('A szerepkör nem található.');
    if (isBuiltin(role.key)) throw conflict('A beépített szerepkör nem törölhető.');
    if (role.users) throw conflict(`${role.users} felhasználó ezt a szerepkört használja. Előbb tedd át őket egy másikba.`);
    await run(db, 'DELETE FROM roles WHERE id = ?', id);
    await audit(ctx, { module: 'users', action: 'delete', entity: 'role', entityId: id, summary: `Szerepkör törölve: ${role.name}` });
    return { ok: true };
  }, { roles: ADMIN });
}
