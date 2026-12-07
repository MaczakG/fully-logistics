// Session, first-run setup, profile, metadata and the shared lookups every screen uses.

import { all, first, getSetting, run } from '../lib/db.js';
import { badRequest, conflict, forbidden, json } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import {
  checkLogin, clearCookie, createSession, destroySession, hashPassword, passwordExpired, passwordProblem, safeEqual, userCount, verifyPassword,
} from '../lib/auth.js';
import { EVERYONE, todoRightsSql } from '../lib/perm.js';
import * as C from '../lib/constants.js';
import { audit } from '../lib/audit.js';
import { sendDocument } from '../lib/files.js';
import { nowIso } from '../lib/time.js';

async function me(ctx) {
  const company = await getSetting(ctx.env.DB, 'company', {});
  const rules = await getSetting(ctx.env.DB, 'rules', {});
  const u = ctx.user;
  const client = u.client_id ? await first(ctx.env.DB, 'SELECT id, code, name FROM clients WHERE id = ?', u.client_id) : null;
  return {
    user: {
      id: u.id, email: u.email, name: u.name, phone: u.phone,
      // key: the role's level (the face: desktop, handheld, portal; lib/perm.js); code: the role's own key
      role: { id: u.role_id, key: u.role_key, code: u.role_code, name: u.role_name, is_admin: u.is_admin },
      permissions: [...(u.rights || [])],
      client, free_transfer: u.free_transfer, must_change_password: u.must_change_password, password_expired: !!u.password_expired,
    },
    company: { name: company.name || 'Fully Logistics' },
    rules: { cutoff: rules.cutoff || '14:00', putaway_hours: rules.putaway_hours || 24, return_choices: rules.return_choices || ['Selejtezés', 'Visszakérem'] },
  };
}

export function register(r) {
  r.get('/api/health', () => ({ ok: true }), { public: true });

  // ---------------------------------------------------------------- first run
  r.get('/api/setup', async (ctx) => ({
    needsSetup: (await userCount(ctx.env)) === 0,
    tokenConfigured: !!ctx.env.SETUP_TOKEN,
  }), { public: true });

  // Creates the first administrator. Needs the SETUP_TOKEN secret, so nobody who finds the fresh
  // deployment before you can claim it.
  r.post('/api/setup', async (ctx) => {
    if ((await userCount(ctx.env)) > 0) throw conflict('A rendszer már be van állítva.');
    if (!ctx.env.SETUP_TOKEN) throw conflict('Hiányzik a SETUP_TOKEN titok a Worker beállításaiból.');
    const body = await ctx.body();
    const data = validate(body, {
      token: { type: 'str', required: true, max: 200 },
      name: { type: 'str', required: true, max: 120 },
      email: { type: 'email', required: true },
      password: { type: 'str', required: true, max: 200 },
    });
    if (!safeEqual(data.token, ctx.env.SETUP_TOKEN)) throw forbidden('Hibás telepítési kód.');
    const problem = passwordProblem(body.password);
    if (problem) throw badRequest(problem, { password: problem });
    const res = await run(ctx.env.DB,
      `INSERT INTO users (email, name, role_id, password_hash, password_changed_at) VALUES (?, ?,
        (SELECT id FROM roles WHERE base = 'admin' ORDER BY key <> 'admin', id LIMIT 1), ?, ?)`,
      data.email, data.name, await hashPassword(body.password), nowIso());
    const cookie = await createSession(ctx.env, ctx.req, res.meta.last_row_id);
    ctx.user = { id: res.meta.last_row_id, name: data.name };
    await audit(ctx, { module: 'users', action: 'create', entity: 'user', entityId: res.meta.last_row_id, summary: 'Első adminisztrátor létrehozva' });
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }, { public: true });

  // ---------------------------------------------------------------- session
  r.post('/api/auth/login', async (ctx) => {
    const body = await ctx.body();
    let user;
    try {
      user = await checkLogin(ctx.env, body.email, body.password);
    } catch (e) {
      throw badRequest(e.message);
    }
    const cookie = await createSession(ctx.env, ctx.req, user.id);
    ctx.user = { id: user.id, name: user.name };
    await audit(ctx, { module: 'users', action: 'login', entity: 'user', entityId: user.id, summary: 'Bejelentkezés' });
    const expired = passwordExpired(user.password_changed_at);
    return json({ ok: true, must_change_password: !!user.must_change_password || expired, password_expired: expired }, 200, { 'set-cookie': cookie });
  }, { public: true });

  r.post('/api/auth/logout', async (ctx) => {
    await destroySession(ctx.env, ctx.req);
    return json({ ok: true }, 200, { 'set-cookie': clearCookie(ctx.req) });
  }, { public: true });

  // ---------------------------------------------------------------- profile
  r.get('/api/me', me, { roles: EVERYONE });

  r.patch('/api/me', async (ctx) => {
    const data = validate(await ctx.body(), {
      name: { type: 'str', required: true, max: 120 },
      phone: { type: 'str', max: 40 },
    }, { partial: true });
    if (!Object.keys(data).length) return me(ctx);
    const keys = Object.keys(data);
    await run(ctx.env.DB, `UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...keys.map((k) => data[k]), nowIso(), ctx.user.id);
    Object.assign(ctx.user, data);
    return me(ctx);
  }, { roles: EVERYONE });

  r.post('/api/me/password', async (ctx) => {
    const body = await ctx.body();
    const row = await first(ctx.env.DB, 'SELECT password_hash FROM users WHERE id = ?', ctx.user.id);
    if (!(await verifyPassword(String(body.current || ''), row.password_hash))) {
      throw badRequest('A jelenlegi jelszó nem megfelelő.', { current: 'Nem megfelelő jelszó.' });
    }
    const problem = passwordProblem(body.next);
    if (problem) throw badRequest(problem, { next: problem });
    if (String(body.next) === String(body.current)) throw badRequest('Az új jelszó nem lehet ugyanaz, mint a régi.', { next: 'Adj meg másik jelszót.' });
    await run(ctx.env.DB, 'UPDATE users SET password_hash = ?, must_change_password = 0, password_changed_at = ?, updated_at = ? WHERE id = ?',
      await hashPassword(body.next), nowIso(), nowIso(), ctx.user.id);
    // Sign out every other session of this user.
    await run(ctx.env.DB, 'DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', ctx.user.id, ctx.user.session_hash);
    await audit(ctx, { module: 'users', action: 'edit', entity: 'user', entityId: ctx.user.id, summary: 'Saját jelszó módosítva' });
    return { ok: true };
  }, { roles: EVERYONE });

  // ---------------------------------------------------------------- metadata
  // Work waiting, for the handheld home screen and the desktop menu badges.
  r.get('/api/home', async (ctx) => {
    const db = ctx.env.DB;
    const n = async (sql, ...a) => (await first(db, sql, ...a)).n;
    if (ctx.user.role_key === 'client') {
      return { counts: {
        todos: await n("SELECT COUNT(*) AS n FROM todos WHERE audience = 'client' AND client_id = ? AND status = 'open'", ctx.user.client_id),
        requests: await n("SELECT COUNT(*) AS n FROM requests WHERE client_id = ? AND status = 'open'", ctx.user.client_id),
      } };
    }
    const hiddenTodos = todoRightsSql(ctx);
    return {
      counts: {
        receipts: await n("SELECT COUNT(*) AS n FROM receipts WHERE status <> 'closed'"),
        putaways: await n("SELECT COUNT(*) AS n FROM putaways WHERE status = 'waiting'"),
        putaway: await n("SELECT (SELECT COUNT(*) FROM putaway_items WHERE status = 'waiting' AND done_qty < qty) + (SELECT COUNT(*) FROM units u JOIN locations l ON l.id = u.location_id WHERE l.kind = 'putaway') AS n"),
        picking: await n("SELECT COUNT(*) AS n FROM orders WHERE status = 'pickable'"),
        packing: await n("SELECT COUNT(*) AS n FROM orders WHERE status IN ('picked', 'packing')"),
        handover: await n("SELECT COUNT(*) AS n FROM packages pk JOIN orders o ON o.id = pk.order_id WHERE o.status = 'packed' AND pk.handover_id IS NULL"),
        returns: await n("SELECT COUNT(*) AS n FROM returns WHERE status = 'open'"),
        transfers: await n("SELECT COUNT(*) AS n FROM transfer_tasks WHERE status IN ('open', 'in_progress')"),
        todos: await n(`SELECT COUNT(*) AS n FROM todos t WHERE t.audience = 'shift_lead' AND t.status = 'open'${hiddenTodos.sql}`, ...hiddenTodos.args),
        requests: await n("SELECT COUNT(*) AS n FROM requests WHERE status = 'open'"),
      },
    };
  }, { roles: EVERYONE });

  r.get('/api/meta', async (ctx) => {
    // the roles (by level, then name) and the level of each (its face)
    const roles = await all(ctx.env.DB, `SELECT key, name, base FROM roles ORDER BY CASE base WHEN 'admin' THEN 0 WHEN 'shift_lead' THEN 1
      WHEN 'operator' THEN 2 WHEN 'client' THEN 3 ELSE 4 END, name`);
    return {
      roles: Object.fromEntries(roles.map((x) => [x.key, x.name])),
      roleBases: Object.fromEntries(roles.map((x) => [x.key, x.base || x.key])),
      statuses: C.STATUSES,
      locationKinds: C.LOCATION_KINDS,
      unitTypes: C.UNIT_TYPES,
      storageModes: C.STORAGE_MODES,
      barcodeTypes: C.BARCODE_TYPES,
      productImportColumns: C.PRODUCT_IMPORT_COLUMNS.map((c) => c[1]),
      packagingImportColumns: C.PACKAGING_IMPORT_COLUMNS.map((c) => c[1]),
      issueTypes: C.ISSUE_TYPES,
      packagingKinds: C.PACKAGING_KINDS,
      clientKinds: C.CLIENT_KINDS,
      carriers: C.CARRIERS,
      webshopPlatforms: C.WEBSHOP_PLATFORMS,
      movementReasons: C.MOVEMENT_REASONS,
      feeItems: C.FEE_ITEMS,
      correction: C.CORRECTION,
      currencies: C.CURRENCIES,
      fxRateTypes: C.FX_RATE_TYPES,
      fxInvoiceHour: C.FX_INVOICE_HOUR,
      notifications: C.NOTIFICATIONS,
      frequencies: C.FREQUENCIES,
      reportFormats: C.REPORT_FORMATS,
      todoKinds: C.TODO_KINDS,
      returnReasons: C.RETURN_REASONS,
      requestKinds: C.REQUEST_KINDS,
    };
  }, { roles: EVERYONE });

  // ---------------------------------------------------------------- lookups for pickers
  r.get('/api/lookup/clients', async (ctx) => ({
    // the clients by default; kind=packaging the packaging suppliers, kind=all both
    items: await all(ctx.env.DB, `SELECT id, code, name, kind, track_lot, track_expiry, track_serial, tax_number, zip, city, address FROM clients
      WHERE (? = '1' OR active = 1) AND (? = 'all' OR kind = ?) ORDER BY name`, ctx.query.get('all') || '0',
    ctx.query.get('kind') || 'client', ctx.query.get('kind') || 'client'),
  }));

  r.get('/api/lookup/locations', async (ctx) => {
    const q = `${(ctx.query.get('q') || '').trim()}%`;
    const kind = ctx.query.get('kind') || null;
    return {
      items: await all(ctx.env.DB, `SELECT id, code, zone, kind, product_id FROM locations
        WHERE active = 1 AND code LIKE ? AND (? IS NULL OR kind = ?) ORDER BY seq, code LIMIT 50`, q, kind, kind),
    };
  });

  r.get('/api/lookup/users', async (ctx) => ({
    items: await all(ctx.env.DB, "SELECT u.id, u.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.active = 1 AND r.base <> 'client' ORDER BY u.name"),
  }));

  // ---------------------------------------------------------------- documents (client users: their own)
  r.get('/api/documents/:id', (ctx) => sendDocument(ctx, Number(ctx.params.id), { inline: ctx.query.get('inline') === '1' }), { roles: EVERYONE });
}
