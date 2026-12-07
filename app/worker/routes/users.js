// Felhasználók. Prefix /api/users
//
//   GET  POST  /api/users                       list (q, role, active), create with a temporary password
//   GET  PATCH DELETE /api/users/:id            detail, edit, delete (only when unused)
//   POST       /api/users/:id/reset-password    new temporary password, must change it, sessions signed out
//   POST       /api/users/:id/logout            signs out every session of the user
//
// A user has one role (Beállítások > Jogosultságok, routes/roles.js). The shift lead and the
// administrator manage users and the "Szabad áttárolás" right; only an administrator gives a role on
// the full level (Asztali, teljes körű) or touches such an account. There is always at least one
// active user on the full level. A user whose role is on the portal level belongs to one client.

import { all, batch, first, run, setClause, stmt } from '../lib/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { hashPassword, passwordProblem } from '../lib/auth.js';
import { LEADS } from '../lib/perm.js';
import { nowIso } from '../lib/time.js';

const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Temporary password: three groups of four characters without look-alikes. "k7Qm-xP3d-Wn9a"
export function temporaryPassword() {
  const out = [];
  const limit = 256 - (256 % ALPHABET.length);
  while (out.length < 12) {
    for (const b of crypto.getRandomValues(new Uint8Array(24))) {
      if (b < limit && out.length < 12) out.push(ALPHABET[b % ALPHABET.length]);
    }
  }
  return `${out.slice(0, 4).join('')}-${out.slice(4, 8).join('')}-${out.slice(8).join('')}`;
}

const USER_SELECT = `
  SELECT u.id, u.email, u.name, u.phone, r.key AS role, r.name AS role_name, r.base AS role_base, u.client_id, c.name AS client_name,
         u.free_transfer, u.active, u.must_change_password, u.locked_until, u.last_login_at, u.created_at, u.updated_at
  FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN clients c ON c.id = u.client_id`;

const shape = (u) => ({
  ...u, free_transfer: !!u.free_transfer, active: !!u.active, must_change_password: !!u.must_change_password,
  locked: !!(u.locked_until && Date.parse(u.locked_until) > Date.now()),
});
const userRow = async (db, id) => { const u = await first(db, `${USER_SELECT} WHERE u.id = ?`, id); return u ? shape(u) : null; };
// active users on the full level (Asztali, teljes körű)
const activeAdmins = async (db) => (await first(db, "SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.base = 'admin' AND u.active = 1")).n;

// An account or a role on the full level: only an administrator.
function guardAdmin(ctx, target, role) {
  if ((target && target.role_base === 'admin') || (role && role.base === 'admin')) {
    if (!ctx.user.is_admin) throw forbidden('Adminisztrátor fiókot csak adminisztrátor kezelhet.');
  }
}

const FIELDS = {
  name: { type: 'str', required: true, max: 120 },
  email: { type: 'email', required: true },
  phone: { type: 'str', max: 40, default: '' },
  role: { type: 'str', required: true, max: 40 },
  client_id: { type: 'id', nullable: true },
  free_transfer: { type: 'bool', default: false },
  active: { type: 'bool', default: true },
};

// The role by its key ({ id, key, name, base }).
async function roleOf(db, key) {
  const role = key ? await first(db, 'SELECT id, key, name, base FROM roles WHERE key = ?', key) : null;
  if (!role) throw badRequest('Ismeretlen szerepkör.', { role: 'Válassz szerepkört.' });
  return role;
}

// A client portal user needs a client; staff has none.
async function checkClient(db, role, clientId) {
  if (role.base !== 'client') return null;
  if (!clientId) throw badRequest('Ügyfél szerepkörhöz válaszd ki az ügyfelet.', { client_id: 'Válassz ügyfelet.' });
  if (!(await first(db, 'SELECT id FROM clients WHERE id = ?', clientId))) throw badRequest('Ismeretlen ügyfél.', { client_id: 'Ismeretlen ügyfél.' });
  return clientId;
}

export function register(r) {
  r.get('/api/users', async (ctx) => {
    const where = [];
    const args = [];
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(u.name LIKE ? OR u.email LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
    const role = ctx.query.get('role');
    if (role) { where.push('r.key = ?'); args.push(role); }
    const active = ctx.query.get('active');
    if (active === '1' || active === '0') { where.push('u.active = ?'); args.push(Number(active)); }
    const rows = await all(ctx.env.DB, `${USER_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY u.active DESC, u.name`, ...args);
    return { items: rows.map(shape) };
  }, { roles: LEADS });

  r.get('/api/users/:id', async (ctx) => {
    const user = await userRow(ctx.env.DB, Number(ctx.params.id));
    if (!user) throw notFound('A felhasználó nem található.');
    return user;
  }, { roles: LEADS });

  r.post('/api/users', async (ctx) => {
    const db = ctx.env.DB;
    const d = validate(await ctx.body(), FIELDS);
    const role = await roleOf(db, d.role);
    guardAdmin(ctx, null, role);
    const clientId = await checkClient(db, role, d.client_id);
    if (await first(db, 'SELECT id FROM users WHERE email = ?', d.email)) {
      throw conflict('Ezzel az e-mail címmel már van felhasználó.', { email: 'Foglalt e-mail cím.' });
    }
    const password = temporaryPassword();
    const res = await run(db, `INSERT INTO users (email, name, phone, role_id, client_id, free_transfer, password_hash, active, must_change_password, password_changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    d.email, d.name, d.phone, role.id, clientId, d.free_transfer ? 1 : 0, await hashPassword(password), d.active ? 1 : 0, nowIso());
    const id = res.meta.last_row_id;
    await audit(ctx, { module: 'users', action: 'create', entity: 'user', entityId: id, summary: `Felhasználó létrehozva: ${d.name} (${role.name})` });
    return { ...(await userRow(db, id)), password };
  }, { roles: LEADS });

  r.patch('/api/users/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = Number(ctx.params.id);
    const target = await userRow(db, id);
    if (!target) throw notFound('A felhasználó nem található.');
    const d = validate(await ctx.body(), FIELDS, { partial: true });
    const role = await roleOf(db, d.role !== undefined ? d.role : target.role);
    guardAdmin(ctx, target, role);
    const changes = {};
    if (d.name !== undefined) changes.name = d.name;
    if (d.phone !== undefined) changes.phone = d.phone;
    if (d.free_transfer !== undefined) changes.free_transfer = d.free_transfer ? 1 : 0;
    if (d.email !== undefined && d.email !== target.email.toLowerCase()) {
      if (await first(db, 'SELECT id FROM users WHERE email = ? AND id <> ?', d.email, id)) throw conflict('Ezzel az e-mail címmel már van felhasználó.', { email: 'Foglalt e-mail cím.' });
      changes.email = d.email;
    }
    if (d.role !== undefined || d.client_id !== undefined) {
      changes.client_id = await checkClient(db, role, d.client_id !== undefined ? d.client_id : target.client_id);
    }
    if (d.active === false && id === ctx.user.id) throw conflict('Saját magadat nem tilthatod le.');
    if (d.active !== undefined) changes.active = d.active ? 1 : 0;
    const willBeAdmin = role.base === 'admin' && (d.active !== undefined ? d.active : target.active);
    if (target.role_base === 'admin' && target.active && !willBeAdmin && (await activeAdmins(db)) <= 1) {
      throw conflict('Legalább egy aktív adminisztrátornak maradnia kell.');
    }
    const statements = [];
    const keys = Object.keys(changes);
    if (keys.length) {
      const set = setClause(changes);
      statements.push(stmt(db, `UPDATE users SET ${set.sql}, updated_at = ? WHERE id = ?`, ...set.args, nowIso(), id));
    }
    if (role.key !== target.role) statements.push(stmt(db, 'UPDATE users SET role_id = ? WHERE id = ?', role.id, id));
    if (d.active === false) statements.push(stmt(db, 'DELETE FROM sessions WHERE user_id = ?', id));
    if (statements.length) await batch(db, statements);
    await audit(ctx, { module: 'users', action: 'edit', entity: 'user', entityId: id, summary: `Felhasználó módosítva: ${target.name}`, details: { ...changes, ...(d.role ? { role: d.role } : {}) } });
    return userRow(db, id);
  }, { roles: LEADS });

  r.post('/api/users/:id/reset-password', async (ctx) => {
    const db = ctx.env.DB;
    const id = Number(ctx.params.id);
    const target = await userRow(db, id);
    if (!target) throw notFound('A felhasználó nem található.');
    guardAdmin(ctx, target);
    if (id === ctx.user.id) throw conflict('A saját jelszavadat a profil menüben változtathatod meg.');
    const password = temporaryPassword();
    const problem = passwordProblem(password);
    if (problem) throw new Error(problem);
    await batch(db, [
      stmt(db, 'UPDATE users SET password_hash = ?, must_change_password = 1, password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?', await hashPassword(password), nowIso(), nowIso(), id),
      stmt(db, 'DELETE FROM sessions WHERE user_id = ?', id),
    ]);
    await audit(ctx, { module: 'users', action: 'edit', entity: 'user', entityId: id, summary: `Ideiglenes jelszó kiadva: ${target.name}` });
    return { password };
  }, { roles: LEADS });

  r.post('/api/users/:id/logout', async (ctx) => {
    const target = await userRow(ctx.env.DB, Number(ctx.params.id));
    if (!target) throw notFound('A felhasználó nem található.');
    guardAdmin(ctx, target);
    await run(ctx.env.DB, 'DELETE FROM sessions WHERE user_id = ?', target.id);
    return { ok: true };
  }, { roles: LEADS });

  r.delete('/api/users/:id', async (ctx) => {
    const db = ctx.env.DB;
    const id = Number(ctx.params.id);
    const target = await userRow(db, id);
    if (!target) throw notFound('A felhasználó nem található.');
    guardAdmin(ctx, target);
    if (id === ctx.user.id) throw conflict('Saját magadat nem törölheted.');
    if (target.role_base === 'admin' && target.active && (await activeAdmins(db)) <= 1) throw conflict('Az utolsó aktív adminisztrátor nem törölhető.');
    const used = (await first(db, `SELECT (SELECT COUNT(*) FROM movements WHERE user_id = ?) + (SELECT COUNT(*) FROM scans WHERE user_id = ?)
      + (SELECT COUNT(*) FROM audit_log WHERE user_id = ? AND action <> 'login') AS n`, id, id, id)).n;
    if (used) throw conflict(`${target.name} már dolgozott a rendszerben. Tiltsd le inkább, így a napló megőrzi, ki mit végzett.`);
    await run(db, 'DELETE FROM users WHERE id = ?', id);
    await audit(ctx, { module: 'users', action: 'delete', entity: 'user', entityId: id, summary: `Felhasználó törölve: ${target.name}` });
    return { ok: true };
  }, { roles: LEADS });
}
