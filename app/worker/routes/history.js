// Rendeléstörténet: every document (bizonylat) that moves stock, in one list. A document is what has
// a number: ÁT (átvétel), BT (betárolás), R (rendelés), K (kiszedési kör), FA (futárátadás),
// VR (visszáru), ÁTT (áttár feladat). The process lists show the open ones; the closed ones are
// looked up here (state=closed, the default), or all of them. A client sees its own ÁT and VR.
//
//   GET /api/history?q=&type=&client_id=&state=closed|open|all&from=YYYY-MM-DD
//   GET /api/history/:type/:id     the sheet of a BT, K, FA or ÁTT (ÁT, R and VR have their own page)

import { all, first } from '../lib/db.js';
import { badRequest, notFound } from '../lib/http.js';
import { LEADS, clientScope } from '../lib/perm.js';
import { unitsOfItem } from './putaway.js';

export const DOC_TYPES = { AT: 'Átvétel', BT: 'Betárolás', R: 'Rendelés', K: 'Kiszedés', FA: 'Futárátadás', VR: 'Visszáru', ATT: 'Áttárolás' };

// One row per document: type, id, number, client, status, closed (0/1), at, ref (the related number
// or text), article, qty and what it counts (qty_unit), user_name.
const SOURCES = {
  AT: `SELECT 'AT' AS type, r.id, r.number, r.client_id, c.name AS client_name, r.status, r.status = 'closed' AS closed, r.created_at AS at,
      r.delivery_note AS ref, '' AS article, (SELECT COUNT(*) FROM receipt_lines WHERE receipt_id = r.id) AS qty, 'line' AS qty_unit, u.name AS user_name
    FROM receipts r JOIN clients c ON c.id = r.client_id LEFT JOIN users u ON u.id = r.created_by`,
  BT: `SELECT 'BT', pi.id, pi.number, pi.client_id, c.name, pi.status, pi.status = 'stored', pi.created_at,
      COALESCE((SELECT x.number FROM receipt_lines rl JOIN receipts x ON x.id = rl.receipt_id WHERE pi.source_type = 'receipt' AND rl.id = pi.source_id),
        (SELECT x.number FROM return_lines rl JOIN returns x ON x.id = rl.return_id WHERE pi.source_type = 'return' AND rl.id = pi.source_id), ''),
      p.sku || ' ' || p.name, pi.qty, pi.unit_type,
      (SELECT u.name FROM movements m JOIN users u ON u.id = m.user_id WHERE m.ref_type = 'putaway_item' AND m.ref_id = pi.id ORDER BY m.id DESC LIMIT 1)
    FROM putaway_items pi JOIN clients c ON c.id = pi.client_id JOIN products p ON p.id = pi.product_id`,
  R: `SELECT 'R', o.id, o.number, o.client_id, c.name, o.status, o.status IN ('shipped', 'cancelled'), o.created_at,
      o.external_number, '', (SELECT COALESCE(SUM(qty), 0) FROM order_lines WHERE order_id = o.id), 'piece', o.customer_name
    FROM orders o JOIN clients c ON c.id = o.client_id`,
  K: `SELECT 'K', t.id, t.number, NULL, (SELECT GROUP_CONCAT(DISTINCT c.name) FROM pick_task_orders x JOIN orders o ON o.id = x.order_id JOIN clients c ON c.id = o.client_id WHERE x.task_id = t.id),
      t.status, t.status = 'done', t.created_at,
      (SELECT GROUP_CONCAT(o.number, ', ') FROM pick_task_orders x JOIN orders o ON o.id = x.order_id WHERE x.task_id = t.id), '',
      (SELECT COUNT(*) FROM pick_task_orders WHERE task_id = t.id), 'order', u.name
    FROM pick_tasks t LEFT JOIN users u ON u.id = t.user_id`,
  FA: `SELECT 'FA', h.id, h.number, NULL, '', h.status, h.status = 'closed', h.created_at, h.carrier, '',
      (SELECT COUNT(*) FROM packages WHERE handover_id = h.id), 'package', u.name
    FROM handovers h LEFT JOIN users u ON u.id = h.created_by`,
  VR: `SELECT 'VR', r.id, r.number, r.client_id, c.name, r.status,
      r.status = 'closed' OR (r.status = 'done' AND NOT EXISTS (SELECT 1 FROM return_lines WHERE return_id = r.id AND sellable = 0 AND executed_at IS NULL)),
      r.created_at, COALESCE(o.external_number, o.number, r.code), '', (SELECT COALESCE(SUM(qty), 0) FROM return_lines WHERE return_id = r.id), 'piece', u.name
    FROM returns r LEFT JOIN clients c ON c.id = r.client_id LEFT JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.created_by`,
  ATT: `SELECT 'ATT', t.id, t.number, p.client_id, c.name, t.status, t.status IN ('done', 'short'), t.created_at,
      COALESCE(lf.code, '') || ' → ' || lt.code, p.sku || ' ' || p.name, t.qty, 'piece', u.name
    FROM transfer_tasks t JOIN products p ON p.id = t.product_id JOIN clients c ON c.id = p.client_id
    LEFT JOIN locations lf ON lf.id = t.from_location_id JOIN locations lt ON lt.id = t.to_location_id LEFT JOIN users u ON u.id = t.user_id`,
};

const COLUMNS = 'type, id, number, client_id, client_name, status, closed, at, ref, article, qty, qty_unit, user_name';
const like = (s) => `%${s}%`;

const MOVES_SQL = `SELECT m.id, m.at, m.reason, m.qty, m.lot, m.note, u.name AS user_name, p.sku, p.name AS product_name,
    lf.code AS from_code, lt.code AS to_code, un.code AS unit
  FROM movements m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN products p ON p.id = m.product_id
  LEFT JOIN locations lf ON lf.id = m.from_location_id LEFT JOIN locations lt ON lt.id = m.to_location_id LEFT JOIN units un ON un.id = m.unit_id`;

async function sheet(db, type, id) {
  if (type === 'BT') {
    const doc = await first(db, `SELECT pi.*, p.sku, p.name, p.photo_id, c.code AS client_code, c.name AS client_name,
        COALESCE(r.number, rt.number, '') AS source_number, COALESCE(r.id, rt.id) AS source_doc_id
      FROM putaway_items pi JOIN products p ON p.id = pi.product_id JOIN clients c ON c.id = pi.client_id
      LEFT JOIN receipt_lines rl ON pi.source_type = 'receipt' AND rl.id = pi.source_id LEFT JOIN receipts r ON r.id = rl.receipt_id
      LEFT JOIN return_lines xl ON pi.source_type = 'return' AND xl.id = pi.source_id LEFT JOIN returns rt ON rt.id = xl.return_id
      WHERE pi.id = ?`, id);
    if (!doc) return null;
    return {
      doc,
      units: doc.unit_type === 'piece' ? [] : await unitsOfItem(db, id),
      movements: await all(db, `${MOVES_SQL} WHERE m.ref_type = 'putaway_item' AND m.ref_id = ? ORDER BY m.id`, id),
    };
  }
  if (type === 'K') {
    const doc = await first(db, 'SELECT t.*, u.name AS user_name FROM pick_tasks t LEFT JOIN users u ON u.id = t.user_id WHERE t.id = ?', id);
    if (!doc) return null;
    const orders = await all(db, `SELECT o.id, o.number, o.external_number, o.customer_name, o.status, c.code AS client_code, c.name AS client_name, l.code AS tote
      FROM pick_task_orders x JOIN orders o ON o.id = x.order_id JOIN clients c ON c.id = o.client_id LEFT JOIN locations l ON l.id = x.tote_id
      WHERE x.task_id = ? ORDER BY o.number`, id);
    const lines = await all(db, `SELECT i.id, i.seq, i.qty, i.picked_qty, i.status, l.code AS location, p.sku, p.name, o.number AS order_number
      FROM pick_items i JOIN locations l ON l.id = i.location_id JOIN products p ON p.id = i.product_id JOIN orders o ON o.id = i.order_id
      WHERE i.task_id = ? ORDER BY i.seq, i.id`, id);
    return { doc, orders, lines };
  }
  if (type === 'FA') {
    const doc = await first(db, 'SELECT h.*, u.name AS user_name FROM handovers h LEFT JOIN users u ON u.id = h.created_by WHERE h.id = ?', id);
    if (!doc) return null;
    const packages = await all(db, `SELECT pk.id, pk.seq, pk.tracking_number, pk.weight_g, o.id AS order_id, o.number, o.customer_name, o.city, o.cod_amount, c.code AS client_code, c.name AS client_name
      FROM packages pk JOIN orders o ON o.id = pk.order_id JOIN clients c ON c.id = o.client_id WHERE pk.handover_id = ? ORDER BY o.number, pk.seq`, id);
    return { doc, packages };
  }
  if (type === 'ATT') {
    const doc = await first(db, `SELECT t.*, p.sku, p.name, p.photo_id, c.code AS client_code, c.name AS client_name, lf.code AS from_code, lt.code AS to_code,
        u.name AS user_name, o.number AS order_number
      FROM transfer_tasks t JOIN products p ON p.id = t.product_id JOIN clients c ON c.id = p.client_id
      LEFT JOIN locations lf ON lf.id = t.from_location_id JOIN locations lt ON lt.id = t.to_location_id
      LEFT JOIN users u ON u.id = t.user_id LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = ?`, id);
    if (!doc) return null;
    return { doc, movements: await all(db, `${MOVES_SQL} WHERE m.ref_type = 'transfer_task' AND m.ref_id = ? ORDER BY m.id`, id) };
  }
  throw badRequest('Ennek a bizonylatnak saját oldala van.');
}

export function register(r) {
  r.get('/api/history', async (ctx) => {
    const scope = clientScope(ctx);
    const types = scope ? ['AT', 'VR'] : Object.keys(SOURCES);
    const type = (ctx.query.get('type') || '').toUpperCase();
    const where = ['1 = 1'];
    const args = [];
    const state = ctx.query.get('state') || 'closed';
    if (state === 'closed') where.push('d.closed = 1');
    else if (state === 'open') where.push('d.closed = 0');
    const client = scope || Number(ctx.query.get('client_id'));
    if (client > 0) { where.push('d.client_id = ?'); args.push(client); }
    const from = ctx.query.get('from');
    if (from) { where.push('d.at >= ?'); args.push(`${from}T00:00:00.000Z`); }
    const q = (ctx.query.get('q') || '').trim();
    if (q) { where.push('(d.number LIKE ? OR d.ref LIKE ? OR d.article LIKE ? OR d.client_name LIKE ?)'); args.push(...Array(4).fill(like(q))); }
    const union = (type && types.includes(type) ? [type] : types).map((t) => SOURCES[t]).join('\nUNION ALL\n');
    // the column list names the columns whichever source comes first
    const items = await all(ctx.env.DB, `WITH d (${COLUMNS}) AS (${union})
      SELECT * FROM d WHERE ${where.join(' AND ')} ORDER BY d.at DESC, d.number DESC LIMIT 2000`, ...args);
    return { items: items.map((d) => ({ ...d, closed: !!d.closed })) };
  }, { roles: [...LEADS, 'client'] });

  r.get('/api/history/:type/:id', async (ctx) => {
    const type = String(ctx.params.type).toUpperCase();
    if (!DOC_TYPES[type]) throw notFound('Ismeretlen bizonylattípus.');
    const out = await sheet(ctx.env.DB, type, Number(ctx.params.id));
    if (!out) throw notFound('A bizonylat nem található.');
    return { type, ...out };
  }, { roles: LEADS });
}
