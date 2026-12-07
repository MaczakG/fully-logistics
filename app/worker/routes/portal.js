// Ügyfélportál: what the client sees of its goods at a glance, built from the warehouse's own data.
//
//   GET /api/portal/stock?view=articles|batches&q=&days=30&lead=7&cover=30
//       articles: per article the stock (all, reserved, free, quarantine, incoming), the nearest
//       expiry and what expires within the article's watch days, what went out in the last `days`
//       days, the daily rate, how many days the free stock lasts, and the suggested reorder: enough
//       for the supplier's lead time plus the days to cover, less what is free and incoming,
//       rounded up to whole boxes.
//       batches: per article, LOT, expiry and state (no storage places: those are the warehouse's).
//   GET /api/portal/overview   Áttekintés, the portal's first page: the orders today, in the last 7
//       days, this month and this year, each against the same stretch before it; the cash on
//       delivery sent; what is on its way now (by state); what needs attention (orders short of
//       stock, the client's to-dos, its open requests); out of stock and running out; the couriers
//       this month.
//
// The client always gets its own; the shift lead names the client (client_id).

import { all, first } from '../lib/db.js';
import { badRequest } from '../lib/http.js';
import { LEADS, clientScope } from '../lib/perm.js';
import { addDays, budapestDate, budapestDayBounds, monthRange } from '../lib/time.js';

const ROLES = [...LEADS, 'client'];
const QUARANTINE = new Set(['to_quarantine', 'quarantine']);

function clientOf(ctx) {
  const id = clientScope(ctx) || Number(ctx.query.get('client_id'));
  if (!(id > 0)) throw badRequest('Válassz ügyfelet.', { client_id: 'Válassz ügyfelet.' });
  return id;
}

// a whole number of days from the query, within bounds
const daysOf = (ctx, key, def, max) => {
  const raw = ctx.query.get(key);
  if (raw == null || raw === '') return def;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : def;
};

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

export async function portalStock(db, clientId, { q = '', days = 30, lead = 7, cover = 30, today = budapestDate() } = {}) {
  const like = `%${q.trim()}%`;
  const products = await all(db, `SELECT p.id, p.sku, p.name, p.active, p.alert_qty, p.expiry_alert_days, p.box_qty,
      (SELECT GROUP_CONCAT(code, ' ') FROM barcodes WHERE product_id = p.id) AS codes
    FROM products p WHERE p.client_id = ?${q.trim() ? ' AND (p.sku LIKE ? OR p.name LIKE ? OR EXISTS (SELECT 1 FROM barcodes b WHERE b.product_id = p.id AND b.code LIKE ?))' : ''}
    ORDER BY p.sku`, clientId, ...(q.trim() ? [like, like, like] : []));
  const stock = await all(db, `SELECT s.product_id, s.qty, s.status, s.lot, s.expiry, s.received_on,
      (SELECT COALESCE(SUM(qty), 0) FROM reservations WHERE stock_id = s.id) AS reserved
    FROM stock s WHERE s.client_id = ? AND s.qty > 0`, clientId);
  const since = budapestDayBounds(addDays(today, -(days - 1)))[0];
  const shipped = new Map((await all(db, `SELECT product_id, SUM(qty) AS qty FROM movements
    WHERE client_id = ? AND reason = 'ship' AND at >= ? GROUP BY product_id`, clientId, since)).map((r) => [r.product_id, r.qty]));

  const byProduct = new Map(products.map((p) => [p.id, { stock: [], p }]));
  for (const s of stock) if (byProduct.has(s.product_id)) byProduct.get(s.product_id).stock.push(s);

  const articles = [];
  const batches = [];
  for (const { p, stock: rows } of byProduct.values()) {
    const a = { product_id: p.id, sku: p.sku, name: p.name, codes: p.codes || '', qty: 0, reserved: 0, free: 0, quarantine: 0, incoming: 0,
      nearest_expiry: '', expiring_qty: 0, expiry_alert_days: p.expiry_alert_days, alert_qty: p.alert_qty, box_qty: p.box_qty };
    const watchUntil = p.expiry_alert_days != null ? addDays(today, p.expiry_alert_days) : null;
    const groups = new Map();
    for (const s of rows) {
      a.qty += s.qty;
      a.reserved += s.reserved;
      if (s.status === 'available') a.free += s.qty - s.reserved;
      else if (s.status === 'putaway') a.incoming += s.qty;
      else if (QUARANTINE.has(s.status)) a.quarantine += s.qty;
      if (s.expiry && s.status !== 'putaway') {
        if (!a.nearest_expiry || s.expiry < a.nearest_expiry) a.nearest_expiry = s.expiry;
        if (watchUntil && s.expiry <= watchUntil) a.expiring_qty += s.qty;
      }
      const key = [s.lot, s.expiry, s.status].join('|');
      const g = groups.get(key) || { product_id: p.id, sku: p.sku, name: p.name, lot: s.lot, expiry: s.expiry, status: s.status, qty: 0, reserved: 0, received_on: s.received_on };
      g.qty += s.qty;
      g.reserved += s.reserved;
      if (s.received_on && (!g.received_on || s.received_on < g.received_on)) g.received_on = s.received_on;
      groups.set(key, g);
    }
    a.free = Math.max(0, a.free);
    a.shipped = shipped.get(p.id) || 0;
    if (!rows.length && !a.shipped && !p.active) continue; // an archived article with nothing left
    a.daily = days ? a.shipped / days : 0;
    a.days_left = a.daily > 0 ? Math.floor(a.free / a.daily) : null;
    a.runs_out = a.days_left != null ? addDays(today, a.days_left) : '';
    // enough for the lead time and the days to cover (at least the article's alert threshold)
    const target = Math.max(Math.ceil(a.daily * (lead + cover)), a.alert_qty || 0);
    let suggest = Math.max(0, target - a.free - a.incoming);
    if (suggest && p.box_qty > 1) suggest = Math.ceil(suggest / p.box_qty) * p.box_qty;
    a.suggest = suggest;
    // none: never in stock, nothing going out, no threshold (a new article); out: nothing free
    a.state = a.free <= 0 ? (a.qty || a.shipped || a.alert_qty ? 'out' : 'none')
      : (a.alert_qty != null && a.free < a.alert_qty) || (a.days_left != null && a.days_left <= lead) ? 'low' : 'ok';
    articles.push(a);
    for (const g of groups.values()) batches.push({ ...g, days_to_expiry: g.expiry ? daysBetween(today, g.expiry) : null });
  }
  batches.sort((x, y) => x.sku.localeCompare(y.sku) || (x.expiry || '9999').localeCompare(y.expiry || '9999') || x.lot.localeCompare(y.lot));
  return { articles, batches, days, lead, cover, today };
}

// [from, to) as instants: Budapest days, "to" not included
const span = (from, to) => [budapestDayBounds(from)[0], budapestDayBounds(to)[0]];
const OPEN = ['received', 'shortage', 'pickable', 'picking', 'picked', 'packing', 'packed'];

export async function portalOverview(db, clientId, { today = budapestDate() } = {}) {
  const tomorrow = addDays(today, 1);
  const day = Number(today.slice(8, 10));
  const month = `${today.slice(0, 7)}-01`;
  const prevMonth = addDays(month, -1).slice(0, 7);
  const prevMonthDays = monthRange(prevMonth).days;
  const year = today.slice(0, 4);
  const lastYear = String(Number(year) - 1);
  // the same day last year (29 February: the 28th)
  const sameDayLastYear = `${lastYear}${today.slice(4)}` === `${lastYear}-02-29` ? `${lastYear}-02-28` : `${lastYear}${today.slice(4)}`;
  const periods = [
    { key: 'today', label: 'Ma', now: [today, tomorrow], before: [addDays(today, -1), today], beforeLabel: 'tegnap' },
    { key: 'week', label: 'Az elmúlt 7 napban', now: [addDays(today, -6), tomorrow], before: [addDays(today, -13), addDays(today, -6)], beforeLabel: 'előző 7 nap' },
    { key: 'month', label: 'Ebben a hónapban', now: [month, tomorrow], before: [`${prevMonth}-01`, addDays(`${prevMonth}-01`, Math.min(day, prevMonthDays))], beforeLabel: 'előző hónapban eddig' },
    { key: 'year', label: 'Idén', now: [`${year}-01-01`, tomorrow], before: [`${lastYear}-01-01`, addDays(sameDayLastYear, 1)], beforeLabel: 'tavaly eddig' },
  ];
  const ordersIn = async ([from, to]) => {
    const [a, b] = span(from, to);
    return first(db, `SELECT COUNT(*) AS n, COALESCE(SUM((SELECT SUM(qty) FROM order_lines WHERE order_id = o.id)), 0) AS pieces
      FROM orders o WHERE o.client_id = ? AND o.created_at >= ? AND o.created_at < ? AND o.status <> 'cancelled'`, clientId, a, b);
  };
  const orders = [];
  for (const p of periods) {
    const [now, before] = [await ordersIn(p.now), await ordersIn(p.before)];
    orders.push({ key: p.key, label: p.label, before_label: p.beforeLabel, n: now.n, pieces: now.pieces, before: before.n });
  }
  const shippedIn = async ([from, to]) => {
    const [a, b] = span(from, to);
    return first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(cod_amount), 0) AS cod, COALESCE(SUM(CASE WHEN cod_amount > 0 THEN 1 ELSE 0 END), 0) AS cod_n
      FROM orders WHERE client_id = ? AND status = 'shipped' AND shipped_at >= ? AND shipped_at < ?`, clientId, a, b);
  };
  const shipped = { today: await shippedIn([today, tomorrow]), month: await shippedIn([month, tomorrow]) };
  const [ma, mb] = span(month, tomorrow);
  const returns = await first(db, 'SELECT COUNT(*) AS n FROM returns WHERE client_id = ? AND archived_at IS NULL AND created_at >= ? AND created_at < ?', clientId, ma, mb);
  const carriers = await all(db, `SELECT carrier, COUNT(*) AS n FROM orders WHERE client_id = ? AND status = 'shipped' AND shipped_at >= ? AND shipped_at < ?
    GROUP BY carrier ORDER BY n DESC`, clientId, ma, mb);
  const pipeline = await all(db, `SELECT status, COUNT(*) AS n FROM orders WHERE client_id = ? AND status IN (${OPEN.map(() => '?').join(', ')}) GROUP BY status`, clientId, ...OPEN);
  const shortage = await all(db, `SELECT o.id, o.number, o.customer_name, o.created_at FROM orders o WHERE o.client_id = ? AND o.status = 'shortage'
    ORDER BY o.created_at LIMIT 20`, clientId);
  const todos = await first(db, "SELECT COUNT(*) AS n FROM todos WHERE audience = 'client' AND client_id = ? AND status = 'open'", clientId);
  const requests = await first(db, "SELECT COUNT(*) AS n FROM requests WHERE client_id = ? AND status = 'open'", clientId);
  const answered = await first(db, "SELECT COUNT(*) AS n FROM requests WHERE client_id = ? AND status IN ('done', 'rejected') AND closed_at >= ?", clientId, span(addDays(today, -6), tomorrow)[0]);
  const stock = await portalStock(db, clientId, { today });
  const byLeft = (x, y) => (x.days_left ?? 1e9) - (y.days_left ?? 1e9) || x.sku.localeCompare(y.sku);
  return {
    today,
    orders,
    shipped,
    returns: returns.n,
    carriers,
    pipeline: OPEN.map((st) => ({ status: st, n: (pipeline.find((x) => x.status === st) || { n: 0 }).n })).filter((x) => x.n),
    attention: { shortage, todos: todos.n, requests: requests.n, answered: answered.n,
      expiring: stock.articles.filter((a) => a.expiring_qty > 0).length },
    out_of_stock: stock.articles.filter((a) => a.state === 'out').slice(0, 20),
    running_out: stock.articles.filter((a) => a.state === 'low').sort(byLeft).slice(0, 20),
  };
}

export function register(r) {
  r.get('/api/portal/stock', async (ctx) => {
    const clientId = clientOf(ctx);
    return portalStock(ctx.env.DB, clientId, {
      q: ctx.query.get('q') || '',
      days: daysOf(ctx, 'days', 30, 365) || 30,
      lead: daysOf(ctx, 'lead', 7, 365),
      cover: daysOf(ctx, 'cover', 30, 365),
    });
  }, { roles: ROLES });

  r.get('/api/portal/overview', (ctx) => portalOverview(ctx.env.DB, clientOf(ctx)), { roles: ROLES });
}
