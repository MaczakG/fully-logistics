// Jogosultságok (Beállítások > Jogosultságok): the roles and their rights, the administrator only.
//
//   GET    /api/roles        the rights (CATALOGUE), the levels a role can be on, what each level
//                            reaches, and every role with its rights and users
//   POST   /api/roles        { name, base, description, copy_from }
//   PATCH  /api/roles/:id    { name, base, description, permissions: { "area.action": true|false } }
//   DELETE /api/roles/:id    a role nobody has
//
// No role is built in: the four the system started with are ordinary rows (migration 0018). A role
// on the full level (Asztali, teljes körű) has every right; a right outside what the level reaches
// can't be switched on; nobody changes their own role's rights. A change counts from the next
// request of the role's users.

import { all, first, run } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { ADMIN, CATALOGUE, LEVELS, PERMISSIONS, permLabel, reachOf, rightsOf } from '../lib/perm.js';
import { nowIso } from '../lib/time.js';

const parse = (json) => { try { const v = JSON.parse(json || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

const ROLE_SELECT = `SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS users,
  (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id AND u.active = 1) AS active_users FROM roles r`;
const roleRow = (db, id) => first(db, `${ROLE_SELECT} WHERE r.id = ?`, id);

const shape = (r) => {
  const base = r.base || r.key;
  return {
    id: r.id, key: r.key, name: r.name, base, base_name: LEVELS[base] || '', description: r.description || '',
    locked: base === 'admin', users: r.users || 0, rights: [...rightsOf(r)], created_at: r.created_at, updated_at: r.updated_at,
  };
};

async function nameFree(db, name, id = 0) {
  if (await first(db, 'SELECT id FROM roles WHERE LOWER(name) = LOWER(?) AND id <> ?', name, id)) {
    throw conflict('Ilyen nevű szerepkör már van.', { name: 'Foglalt név.' });
  }
}

// Only rights the level reaches, as { key: true }.
const within = (rights, base) => {
  const reach = reachOf(base);
  return Object.fromEntries([...rights].filter((k) => reach.has(k)).map((k) => [k, true]));
};

export function register(r) {
  r.get('/api/roles', async (ctx) => {
    const rows = await all(ctx.env.DB, `${ROLE_SELECT}
      ORDER BY CASE r.base WHEN 'admin' THEN 0 WHEN 'shift_lead' THEN 1 WHEN 'operator' THEN 2 WHEN 'client' THEN 3 ELSE 4 END, r.name`);
    return {
      catalogue: CATALOGUE.map((a) => ({ ...a, actions: a.actions.map(([key, label]) => ({ key: `${a.key}.${key}`, label })) })),
      levels: LEVELS,
      reach: Object.fromEntries(Object.keys(LEVELS).map((k) => [k, [...reachOf(k)]])),
      items: rows.map(shape),
    };
  }, { roles: ADMIN });

  r.post('/api/roles', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), {
      name: { type: 'str', required: true, max: 60 },
      base: { type: 'enum', values: Object.keys(LEVELS), required: true },
      description: { type: 'str', max: 500, default: '' },
      copy_from: { type: 'str', max: 40, default: '' },
    });
    await nameFree(db, d.name);
    // the rights it starts with: those of the role it is copied from, as far as its level reaches
    let permissions = {};
    if (d.copy_from) {
      const src = await first(db, 'SELECT key, base, permissions FROM roles WHERE key = ?', d.copy_from);
      if (!src) throw badRequest('Ismeretlen szerepkör.', { copy_from: 'Válassz a listából.' });
      permissions = within(rightsOf(src), d.base);
    }
    const key = `r${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const now = nowIso();
    const res = await run(db, 'INSERT INTO roles (key, name, base, permissions, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      key, d.name, d.base, JSON.stringify(permissions), d.description, now, now);
    const id = res.meta.last_row_id;
    await audit(ctx, { module: 'users', action: 'create', entity: 'role', entityId: id, summary: `Szerepkör létrehozva: ${d.name} (${LEVELS[d.base]})` });
    return shape(await roleRow(db, id));
  }, { roles: ADMIN });

  r.patch('/api/roles/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = Number(ctx.params.id);
    const role = await roleRow(db, id);
    if (!role) throw notFound('A szerepkör nem található.');
    const d = validate(await ctx.body(), {
      name: { type: 'str', required: true, max: 60 },
      base: { type: 'enum', values: Object.keys(LEVELS) },
      description: { type: 'str', max: 500 },
      permissions: { type: 'json' },
    }, { partial: true });
    const own = role.key === ctx.user.role_code;
    const base = role.base || role.key;
    const changes = {};
    const details = {};
    if (d.name !== undefined && d.name !== role.name) {
      await nameFree(db, d.name, id);
      changes.name = d.name;
      details.name = d.name;
    }
    if (d.description !== undefined) changes.description = d.description;
    let saved = parse(role.permissions);
    let level = base;
    if (d.base !== undefined && d.base !== base) {
      if (own) throw conflict('A saját szerepköröd felületét nem módosíthatod.');
      // the full level only an administrator gives, and the last administrators keep it
      if (d.base === 'admin' && !ctx.user.is_admin) throw forbidden('Teljes körű szerepkört csak adminisztrátor adhat.');
      if (base === 'admin' && role.active_users) {
        const others = (await first(db, "SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.base = 'admin' AND u.active = 1 AND r.id <> ?", id)).n;
        if (!others) throw conflict('Legalább egy aktív adminisztrátornak maradnia kell.');
      }
      if (role.users && (d.base === 'client' || base === 'client')) throw conflict('Az ügyfélportál és a raktári felület között csak felhasználó nélküli szerepkör váltható.');
      // what it could do stays, as far as the new level reaches
      saved = within(rightsOf(role), d.base);
      level = d.base;
      changes.base = d.base;
      details.level = LEVELS[d.base];
    }
    if (d.permissions !== undefined) {
      if (level === 'admin') throw conflict('A teljes körű szerepkör mindenhez hozzáfér, a jogai nem módosíthatók.');
      // nobody widens their own rights
      if (own) throw conflict('A saját szerepköröd jogait nem módosíthatod.');
      if (!d.permissions || typeof d.permissions !== 'object' || Array.isArray(d.permissions)) throw badRequest('Érvénytelen jogosultság lista.');
      const reach = reachOf(level);
      const switched = [];
      for (const [k, v] of Object.entries(d.permissions)) {
        if (!PERMISSIONS.includes(k)) throw badRequest(`Ismeretlen jogosultság: ${k}`);
        if (typeof v !== 'boolean') throw badRequest(`${permLabel(k)}: igen vagy nem.`);
        if (v && !reach.has(k)) throw badRequest(`${permLabel(k)}: ${LEVELS[level]} felületen nem érhető el.`);
        if (v) saved[k] = true; else delete saved[k];
        switched.push(`${permLabel(k)}: ${v ? 'be' : 'ki'}`);
      }
      details.rights = switched;
    }
    if (d.permissions !== undefined || changes.base) changes.permissions = JSON.stringify(saved);
    const keys = Object.keys(changes);
    if (keys.length) {
      await run(db, `UPDATE roles SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => changes[k]), nowIso(), id);
      await audit(ctx, { module: 'users', action: 'edit', entity: 'role', entityId: id, summary: `Szerepkör módosítva: ${changes.name || role.name}`, details });
    }
    return shape(await roleRow(db, id));
  }, { roles: ADMIN });

  r.delete('/api/roles/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = Number(ctx.params.id);
    const role = await roleRow(db, id);
    if (!role) throw notFound('A szerepkör nem található.');
    if (role.users) throw conflict(`${role.users} felhasználó ezt a szerepkört használja. Előbb tedd át őket egy másikba.`);
    await run(db, 'DELETE FROM roles WHERE id = ?', id);
    await audit(ctx, { module: 'users', action: 'delete', entity: 'role', entityId: id, summary: `Szerepkör törölve: ${role.name}` });
    return { ok: true };
  }, { roles: ADMIN });
}
