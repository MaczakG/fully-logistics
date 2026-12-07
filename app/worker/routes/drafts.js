// Piszkozatok: a receipt, order or return typed in by hand on the desktop is saved as a draft first,
// without a number (migrations/0012_drafts.sql). It can be changed or deleted any time; finalizing
// it makes the real document with its number (POST /api/receipts, /api/orders, /api/returns/scan or
// /unmatched with draft_id), and the draft is gone then.
//
//   GET    /api/drafts?kind=receipt|order|return   the drafts of a kind, the last changed first
//   GET    /api/drafts/:id
//   POST   /api/drafts      { kind, client_id, data }   data: the form as typed (fields, lines)
//   PUT    /api/drafts/:id  { client_id, data }
//   DELETE /api/drafts/:id                              deleted for good: it has no number to keep
//
// The client portal keeps drafts of its own orders only (kind order, its own client).

import { all, first, run } from '../lib/db.js';
import { badRequest, notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { LEADS, clientScope } from '../lib/perm.js';
import { nowIso } from '../lib/time.js';

export const DRAFT_KINDS = { receipt: 'átvétel', order: 'megrendelés', return: 'visszáru' };
const MAX_DATA = 256 * 1024;

const SELECT = `SELECT d.id, d.kind, d.client_id, d.data, d.created_at, d.updated_at, c.name AS client_name,
    cu.name AS created_by_name, uu.name AS updated_by_name
  FROM drafts d LEFT JOIN clients c ON c.id = d.client_id LEFT JOIN users cu ON cu.id = d.created_by LEFT JOIN users uu ON uu.id = d.updated_by`;

const out = (row) => {
  let data = {};
  try { data = JSON.parse(row.data); } catch { /* an unreadable draft shows empty */ }
  return { ...row, data };
};

const ROLES = [...LEADS, 'client'];

async function load(ctx, id) {
  const n = Number(id);
  const scope = clientScope(ctx);
  const row = Number.isInteger(n) && n > 0
    ? await first(ctx.env.DB, `${SELECT} WHERE d.id = ?${scope ? " AND d.client_id = ? AND d.kind = 'order'" : ''}`, n, ...(scope ? [scope] : []))
    : null;
  if (!row) throw notFound('A piszkozat nem található (lehet, hogy közben véglegesítették vagy törölték).');
  return out(row);
}

function readBody(ctx, body, { create }) {
  const d = validate(body, {
    ...(create ? { kind: { type: 'enum', values: Object.keys(DRAFT_KINDS), required: true } } : {}),
    client_id: { type: 'id', nullable: true },
    data: { type: 'json', required: true },
  });
  if (!d.data || typeof d.data !== 'object' || Array.isArray(d.data)) throw badRequest('A piszkozat tartalma hiányzik.');
  const json = JSON.stringify(d.data);
  if (json.length > MAX_DATA) throw badRequest('A piszkozat túl nagy: ments kevesebb tételt egyszerre.');
  const scope = clientScope(ctx);
  if (scope) {
    if (create && d.kind !== 'order') throw badRequest('Ismeretlen bizonylat.');
    d.client_id = scope;
  }
  return { ...d, json };
}

async function checkClient(db, clientId) {
  if (!clientId) return;
  const c = await first(db, 'SELECT id FROM clients WHERE id = ?', clientId);
  if (!c) throw badRequest('Válassz ügyfelet.', { client_id: 'Válassz ügyfelet.' });
}

const label = (d) => `${DRAFT_KINDS[d.kind]} piszkozat${d.client_name ? ` (${d.client_name})` : ''}`;

// A finalized draft is gone: the create endpoints call this with the draft_id they were given, once
// the document has its number. A draft of another kind, or one already gone, is left as it is.
export async function consumeDraft(ctx, kind, draftId) {
  const id = Number(draftId);
  if (!Number.isInteger(id) || id < 1) return;
  const scope = clientScope(ctx);
  await run(ctx.env.DB, `DELETE FROM drafts WHERE id = ? AND kind = ?${scope ? ' AND client_id = ?' : ''}`, id, kind, ...(scope ? [scope] : []));
}

export function register(r) {
  r.get('/api/drafts', async (ctx) => {
    const scope = clientScope(ctx);
    const kind = scope ? 'order' : ctx.query.get('kind');
    if (kind && !DRAFT_KINDS[kind]) throw badRequest('Ismeretlen bizonylat.');
    if (scope && ctx.query.get('kind') && ctx.query.get('kind') !== 'order') return { items: [] };
    const where = [];
    const args = [];
    if (kind) { where.push('d.kind = ?'); args.push(kind); }
    if (scope) { where.push('d.client_id = ?'); args.push(scope); }
    const rows = await all(ctx.env.DB, `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY d.updated_at DESC, d.id DESC LIMIT 500`, ...args);
    return { items: rows.map(out) };
  }, { roles: ROLES });

  r.get('/api/drafts/:id', (ctx) => load(ctx, ctx.params.id), { roles: ROLES });

  r.post('/api/drafts', async (ctx) => {
    const db = ctx.env.DB;
    const d = readBody(ctx, await ctx.body(), { create: true });
    await checkClient(db, d.client_id);
    const res = await run(db, 'INSERT INTO drafts (kind, client_id, data, created_by, updated_by) VALUES (?, ?, ?, ?, ?)',
      d.kind, d.client_id || null, d.json, ctx.user.id, ctx.user.id);
    const draft = await load(ctx, res.meta.last_row_id);
    await audit(ctx, { module: 'drafts', action: 'create', entity: 'draft', entityId: draft.id, summary: `Új ${label(draft)} mentve` });
    return draft;
  }, { roles: ROLES });

  r.put('/api/drafts/:id', async (ctx) => {
    const db = ctx.env.DB;
    const draft = await load(ctx, ctx.params.id);
    const d = readBody(ctx, await ctx.body(), { create: false });
    await checkClient(db, d.client_id);
    await run(db, 'UPDATE drafts SET client_id = ?, data = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      d.client_id || null, d.json, ctx.user.id, nowIso(), draft.id);
    return load(ctx, draft.id);
  }, { roles: ROLES });

  r.delete('/api/drafts/:id', async (ctx) => {
    const db = ctx.env.DB;
    const draft = await load(ctx, ctx.params.id);
    await run(db, 'DELETE FROM drafts WHERE id = ?', draft.id);
    await audit(ctx, { module: 'drafts', action: 'delete', entity: 'draft', entityId: draft.id, summary: `${label(draft)} törölve` });
    return { ok: true };
  }, { roles: ROLES });
}
