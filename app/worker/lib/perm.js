// Who may do what.
//
// Roles are rows of the roles table, none built in (Beállítások > Jogosultságok). Each has a level
// (roles.base, LEVELS), which gives its face and the most it can reach:
//   admin       Asztali, teljes körű: everything, always
//   shift_lead  Asztali: the warehouse, Teendők, master data, new codes for an article (ÁT5)
//   operator    Kézi eszköz: the handheld steps
//   client      Ügyfélportál: the client portal, only the user's own client
//   users.free_transfer: Szabad áttárolás (SZ1)
// A route says which levels may call it ({ roles: [...] }); without it, staff only. The role's
// rights, areas × actions (CATALOGUE), are what it may do within that (roles.permissions, the
// ones switched on). Each route has its right in ROUTE_PERMS ("METHOD /path" → "area.action";
// null: anyone the route's levels allow). Without an area's Megtekintés none of its actions work.
// The four roles the system started with keep these keys (migration 0018 wrote out their rights).

import { forbidden } from './http.js';

export const ROLES = { admin: 'Adminisztrátor', shift_lead: 'Műszakvezető', operator: 'Raktáros', client: 'Ügyfél' };
// The levels as the Jogosultságok page names them (a role's Felület).
export const LEVELS = {
  admin: 'Asztali, teljes körű (minden jog)', shift_lead: 'Asztali', operator: 'Kézi eszköz', client: 'Ügyfélportál',
};
export const STAFF = ['admin', 'shift_lead', 'operator'];
export const LEADS = ['admin', 'shift_lead'];
export const ADMIN = ['admin'];
export const EVERYONE = ['admin', 'shift_lead', 'operator', 'client'];

export const allowed = (user, roles) => !!user && roles.includes(user.role_key);

export function need(ctx, roles) {
  if (!allowed(ctx.user, roles)) throw forbidden('Ehhez nincs jogosultságod.');
}

const VIEW = ['view', 'Megtekintés'];
const CRUD = [VIEW, ['create', 'Létrehozás'], ['edit', 'Módosítás'], ['delete', 'Törlés']];
export const CATALOGUE = [
  { group: 'Folyamatok', key: 'todos', label: 'Teendők', actions: [VIEW, ['close', 'Teendő lezárása']] },
  { group: 'Folyamatok', key: 'receipts', label: 'Átvétel', actions: [VIEW, ['create', 'Rögzítés (indítás, szkennelés, tételek, eltérések)'], ['approve', 'Lezárás'],
    ['codes', 'Ismeretlen kód hozzárendelése a cikkhez'], ['resolve', 'Függőben lévő tétel cikkhez rendelése'], ['archive', 'Tétel nélküli átvétel archiválása']] },
  { group: 'Folyamatok', key: 'putaway', label: 'Betárolás', actions: [VIEW, ['work', 'Betárolás végzése (címkék, egységek, helyre tétel)']] },
  { group: 'Folyamatok', key: 'orders', label: 'Rendelések', actions: [VIEW, ['create', 'Új rendelés'], ['allocate', 'Foglalás'], ['cancel', 'Sztornó']] },
  { group: 'Folyamatok', key: 'picking', label: 'Kiszedés és rekeszek', actions: [VIEW, ['work', 'Kiszedés végzése'], ['totes', 'Új rekeszek felvétele']] },
  { group: 'Folyamatok', key: 'packing', label: 'Csomagolás', actions: [VIEW, ['work', 'Csomagolás, címke, feladás'],
    ['overweight', 'Túlsúlyos csomag jóváhagyása (teendő; utána mehet a futárnak)']] },
  { group: 'Folyamatok', key: 'handovers', label: 'Átadás a futárnak', actions: [VIEW, ['work', 'Szkennelés és lezárás']] },
  { group: 'Folyamatok', key: 'returns', label: 'Visszáru', actions: [VIEW, ['create', 'Rögzítés'], ['link', 'Rendeléshez kötés, rendelés nélküli'],
    ['decide', 'Döntés a tételről'], ['execute', 'Döntés végrehajtása'], ['archive', 'Tétel nélküli visszáru archiválása']] },
  { group: 'Folyamatok', key: 'transfers', label: 'Áttárolás', actions: [VIEW, ['work', 'Áttárolás végzése'], ['reset', 'Feladat visszaállítása'],
    ['free', 'Szabad áttárolás (a felhasználónál is be kell kapcsolni)']] },
  { group: 'Folyamatok', key: 'requests', label: 'Kérések', actions: [VIEW, ['create', 'Új kérés'], ['cancel', 'Visszavonás'], ['close', 'Lezárás']] },
  { group: 'Készlet', key: 'stock', label: 'Készlet', actions: [VIEW, ['quarantine', 'Karanténba tétel']] },
  { group: 'Készlet', key: 'history', label: 'Rendeléstörténet és mozgásnapló', actions: [VIEW] },
  { group: 'Készlet', key: 'scans', label: 'Szkennelésnapló', actions: [VIEW] },
  { group: 'Készlet', key: 'overview', label: 'Áttekintés (ügyfélportál)', actions: [VIEW] },
  { group: 'Törzsadatok', key: 'clients', label: 'Ügyfelek', actions: CRUD },
  { group: 'Törzsadatok', key: 'notifications', label: 'Ügyfél értesítések', actions: [VIEW, ['edit', 'Módosítás'], ['send', 'Minta és próbaküldés']] },
  { group: 'Törzsadatok', key: 'products', label: 'Cikkek', actions: [VIEW, ['create', 'Létrehozás'], ['edit', 'Módosítás (adatok, fotó)'], ['weight', 'Súly mérése'],
    ['barcode', 'Vonalkód felvétele'], ['barcode_delete', 'Vonalkód törlése'], ['import', 'Importálás (CSV, webshop)']] },
  { group: 'Törzsadatok', key: 'locations', label: 'Helyek', actions: CRUD },
  { group: 'Törzsadatok', key: 'location_types', label: 'Helytípusok', actions: CRUD },
  { group: 'Törzsadatok', key: 'packaging', label: 'Csomagolóanyagok', actions: [VIEW, ['create', 'Létrehozás'], ['edit', 'Módosítás és készlet'],
    ['order', 'Fogyó készlet teendő (rendelni kell)']] },
  { group: 'Számlázás', key: 'prices', label: 'Díjtábla', actions: [VIEW, ['edit', 'Módosítás']] },
  { group: 'Számlázás', key: 'billing', label: 'Elszámolás', actions: [VIEW, ['entries', 'Tétel rögzítése'], ['entry_delete', 'Tétel törlése'],
    ['approve', 'Jóváhagyás és újranyitás'], ['invoice', 'Számla kiállítása']] },
  { group: 'Számlázás', key: 'fx', label: 'Árfolyamok', actions: [VIEW, ['refresh', 'Frissítés az MNB-től']] },
  { group: 'Számlázás', key: 'billing_settings', label: 'Számlázás beállítása (Billingo)', actions: [VIEW, ['edit', 'Módosítás és teszt']] },
  { group: 'Számlázás', key: 'costs', label: 'Költségek (ügyfélportál)', actions: [VIEW] },
  { group: 'Beállítások', key: 'users', label: 'Felhasználók', actions: [VIEW, ['create', 'Létrehozás'], ['edit', 'Módosítás, új jelszó, kijelentkeztetés'], ['delete', 'Törlés']] },
  { group: 'Beállítások', key: 'roles', label: 'Jogosultságok', actions: [VIEW, ['edit', 'Szerepkörök létrehozása és módosítása']] },
  { group: 'Beállítások', key: 'settings', label: 'Általános beállítások', actions: [VIEW, ['edit', 'Módosítás']] },
  { group: 'Beállítások', key: 'emails', label: 'Kimenő e-mailek', actions: [VIEW] },
  { group: 'Beállítások', key: 'webshops', label: 'Webshop kapcsolatok', actions: [...CRUD, ['sync', 'Teszt és szinkronizálás']] },
  { group: 'Beállítások', key: 'couriers', label: 'Futárszolgálatok', actions: [VIEW, ['edit', 'Beállítás és teszt']] },
];
export const PERMISSIONS = CATALOGUE.flatMap((a) => a.actions.map(([k]) => `${a.key}.${k}`));
const LABELS = Object.fromEntries(CATALOGUE.flatMap((a) => a.actions.map(([k, l]) => [`${a.key}.${k}`, `${a.label}: ${l}`])));
export const permLabel = (key) => LABELS[key] || key;

// The right of every route that needs a session. null: no right of its own (who you are, look-ups,
// files, drafts; the document's own route decides when it is finalized).
export const ROUTE_PERMS = {
  'GET /api/me': null, 'PATCH /api/me': null, 'POST /api/me/password': null, 'GET /api/home': null, 'GET /api/meta': null,
  'GET /api/lookup/clients': null, 'GET /api/lookup/locations': null, 'GET /api/lookup/users': null,
  'GET /api/documents/:id': null, 'POST /api/photos': null,
  'GET /api/drafts': null, 'GET /api/drafts/:id': null, 'POST /api/drafts': null, 'PUT /api/drafts/:id': null, 'DELETE /api/drafts/:id': null,
  'GET /api/products/find': null,

  'GET /api/users': 'users.view', 'GET /api/users/:id': 'users.view', 'POST /api/users': 'users.create', 'PATCH /api/users/:id': 'users.edit',
  'POST /api/users/:id/reset-password': 'users.edit', 'POST /api/users/:id/logout': 'users.edit', 'DELETE /api/users/:id': 'users.delete',
  'GET /api/roles': 'roles.view', 'POST /api/roles': 'roles.edit', 'PATCH /api/roles/:id': 'roles.edit', 'DELETE /api/roles/:id': 'roles.edit',

  'GET /api/clients': 'clients.view', 'GET /api/clients/:id': 'clients.view', 'POST /api/clients': 'clients.create',
  'PATCH /api/clients/:id': 'clients.edit', 'DELETE /api/clients/:id': 'clients.delete',
  'GET /api/products': 'products.view', 'GET /api/products/:id': 'products.view', 'POST /api/products': 'products.create',
  'PATCH /api/products/:id': 'products.edit', 'POST /api/products/:id/photo': 'products.edit', 'POST /api/products/:id/weight': 'products.weight',
  'POST /api/products/:id/barcodes': 'products.barcode', 'DELETE /api/barcodes/:id': 'products.barcode_delete',
  'POST /api/products/import': 'products.import', 'POST /api/clients/:id/webshop-products': 'products.import',
  'GET /api/location-types': 'location_types.view', 'POST /api/location-types': 'location_types.create',
  'PATCH /api/location-types/:id': 'location_types.edit', 'DELETE /api/location-types/:id': 'location_types.delete',
  'GET /api/locations': 'locations.view', 'POST /api/locations': 'locations.create', 'POST /api/locations/bulk': 'locations.create',
  'PATCH /api/locations/:id': 'locations.edit', 'DELETE /api/locations/:id': 'locations.delete',
  'GET /api/packaging': 'packaging.view', 'POST /api/packaging': 'packaging.create', 'PATCH /api/packaging/:id': 'packaging.edit',
  'PUT /api/packaging/:id/locations': 'packaging.edit', 'POST /api/packaging/import': 'packaging.edit',
  'GET /api/clients/:id/notifications': 'notifications.view', 'PUT /api/clients/:id/notifications': 'notifications.edit',
  'GET /api/clients/:id/notifications/:kind/sample': 'notifications.send', 'POST /api/clients/:id/notifications/:kind/send': 'notifications.send',

  'GET /api/todos': 'todos.view', 'POST /api/todos/:id/close': 'todos.close',
  'GET /api/stock': 'stock.view', 'GET /api/portal/stock': 'stock.view', 'POST /api/stock/:id/quarantine': 'stock.quarantine',
  'GET /api/movements': 'history.view', 'GET /api/history': 'history.view', 'GET /api/history/:type/:id': 'history.view',
  'GET /api/scans': 'scans.view', 'GET /api/portal/overview': 'overview.view',
  'GET /api/emails': 'emails.view', 'GET /api/settings': 'settings.view', 'PUT /api/settings': 'settings.edit', 'POST /api/settings/email-test': 'settings.edit',

  'GET /api/receipts': 'receipts.view', 'GET /api/receipts/:id': 'receipts.view', 'POST /api/receipts': 'receipts.create',
  'POST /api/receipts/:id/scan': 'receipts.create', 'POST /api/receipts/:id/lines': 'receipts.create',
  'DELETE /api/receipts/:id/lines/:lineId': 'receipts.create', 'POST /api/receipts/:id/lines/:lineId/broken': 'receipts.create',
  'POST /api/receipts/:id/issues': 'receipts.create', 'POST /api/receipts/:id/close': 'receipts.approve', 'POST /api/receipts/:id/archive': 'receipts.archive',
  'POST /api/receipts/:id/codes': 'receipts.codes', 'POST /api/receipt-lines/:id/resolve': 'receipts.resolve',

  'GET /api/putaways': 'putaway.view', 'GET /api/putaways/:id': 'putaway.view', 'GET /api/putaway': 'putaway.view', 'GET /api/putaway/:id': 'putaway.view',
  'POST /api/putaway/:id/labels': 'putaway.work', 'POST /api/units/:id/broken': 'putaway.work', 'POST /api/putaway/:id/units': 'putaway.work',
  'POST /api/units/scan': 'putaway.work', 'POST /api/units/:id/store': 'putaway.work', 'POST /api/putaway/:id/product': 'putaway.work',
  'POST /api/putaway/:id/store': 'putaway.work', 'POST /api/putaways/packaging': 'putaway.work',

  'GET /api/orders': 'orders.view', 'GET /api/orders/:id': 'orders.view', 'POST /api/orders': 'orders.create',
  'POST /api/orders/:id/allocate': 'orders.allocate', 'POST /api/orders/:id/cancel': 'orders.cancel',

  'GET /api/picking': 'picking.view', 'GET /api/picking/:id': 'picking.view', 'POST /api/picking': 'picking.work',
  'POST /api/picking/:id/tote': 'picking.work', 'POST /api/picking/:id/items/:item/location': 'picking.work',
  'POST /api/picking/:id/items/:item/product': 'picking.work', 'POST /api/picking/:id/items/:item/pick': 'picking.work',
  'POST /api/picking/:id/finish': 'picking.work',
  'POST /api/picking/:id/leave': 'picking.work',
  'GET /api/totes': 'picking.view', 'GET /api/totes/:id': 'picking.view', 'POST /api/totes': 'picking.totes',

  'GET /api/packing/:id': 'packing.view', 'POST /api/packing/open': 'packing.work', 'POST /api/packing/:id/scan': 'packing.work',
  'POST /api/packing/:id/choose': 'packing.work', 'POST /api/packing/:id/unscan': 'packing.work', 'POST /api/packing/:id/mismatch': 'packing.work',
  'POST /api/packing/:id/packaging': 'packing.work', 'POST /api/packing/:id/close-package': 'packing.work', 'POST /api/packing/:id/label': 'packing.work',
  'POST /api/packing/:id/tracking': 'packing.work', 'POST /api/packing/:id/dispatch': 'packing.work', 'POST /api/packing/:id/approve-weight': 'packing.overweight',
  'GET /api/handovers': 'handovers.view', 'GET /api/handovers/carrier/:carrier': 'handovers.view',
  'POST /api/handovers/scan': 'handovers.work', 'POST /api/handovers/:id/close': 'handovers.work',

  'GET /api/returns': 'returns.view', 'GET /api/returns/:id': 'returns.view', 'POST /api/returns/scan': 'returns.create',
  'POST /api/returns/unmatched': 'returns.create', 'POST /api/returns/:id/lines': 'returns.create', 'DELETE /api/returns/:id/lines/:lineId': 'returns.create',
  'POST /api/returns/:id/finish': 'returns.create', 'POST /api/returns/:id/link': 'returns.link', 'POST /api/returns/:id/no-order': 'returns.link', 'POST /api/returns/:id/archive': 'returns.archive',
  'POST /api/return-lines/:id/decide': 'returns.decide', 'POST /api/return-lines/:id/execute': 'returns.execute',

  'GET /api/transfers': 'transfers.view', 'GET /api/transfers/:id': 'transfers.view', 'POST /api/transfers/:id/start': 'transfers.work',
  'POST /api/transfers/:id/source': 'transfers.work', 'POST /api/transfers/:id/product': 'transfers.work', 'POST /api/transfers/:id/move': 'transfers.work',
  'POST /api/transfers/:id/reset': 'transfers.reset', 'POST /api/free-transfer/source': 'transfers.free', 'POST /api/free-transfer/move': 'transfers.free',

  'GET /api/requests': 'requests.view', 'GET /api/requests/:id': 'requests.view', 'POST /api/requests': 'requests.create',
  'POST /api/requests/:id/cancel': 'requests.cancel', 'POST /api/requests/:id/close': 'requests.close',

  'GET /api/webshops': 'webshops.view', 'GET /api/webshops/:id/pending': 'webshops.view', 'POST /api/webshops': 'webshops.create',
  'PATCH /api/webshops/:id': 'webshops.edit', 'DELETE /api/webshops/:id': 'webshops.delete',
  'POST /api/webshops/:id/test': 'webshops.sync', 'POST /api/webshops/:id/sync': 'webshops.sync',
  'GET /api/couriers': 'couriers.view', 'PUT /api/couriers/:code': 'couriers.edit', 'POST /api/couriers/:code/test': 'couriers.edit',

  'GET /api/clients/:id/prices': 'prices.view', 'POST /api/clients/:id/prices': 'prices.edit', 'DELETE /api/prices/:id': 'prices.edit',
  'PUT /api/clients/:id/packaging-markup': 'prices.edit',
  'GET /api/billing': 'billing.view', 'GET /api/billing/:clientId/:period': 'billing.view', 'POST /api/billing/:clientId/:period/entries': 'billing.entries',
  'DELETE /api/billing-entries/:id': 'billing.entry_delete', 'POST /api/billing/:clientId/:period/approve': 'billing.approve',
  'POST /api/billing/:clientId/:period/reopen': 'billing.approve', 'POST /api/billing/:clientId/:period/invoice': 'billing.invoice',
  'GET /api/billing-settings': 'billing_settings.view', 'PUT /api/billing-settings': 'billing_settings.edit', 'POST /api/billing-settings/test': 'billing_settings.edit',
  'GET /api/fx-rates': 'fx.view', 'POST /api/fx-rates/refresh': 'fx.refresh', 'GET /api/costs': 'costs.view',
};

// What each level's routes reach: a role on it can have at most these rights.
const REACH = Object.fromEntries(Object.keys(ROLES).map((k) => [k, new Set()]));
// Rights no route stands for, with the levels that reach them: who gets a to-do.
const TODO_RIGHTS = { 'packaging.order': LEADS };
export const reachOf = (base) => REACH[base] || new Set();

// Gives every route its right (route.perm) and works out what each level reaches.
// Returns the routes that have no entry in ROUTE_PERMS (a test keeps this empty).
export function indexRoutes(routes) {
  const missing = [];
  for (const set of Object.values(REACH)) set.clear();
  for (const route of routes) {
    if (route.opts.public) continue;
    const id = `${route.method} ${route.pattern}`;
    if (!(id in ROUTE_PERMS)) { missing.push(id); continue; }
    route.perm = ROUTE_PERMS[id];
    if (route.perm) for (const role of route.opts.roles || STAFF) if (REACH[role]) REACH[role].add(route.perm);
  }
  for (const [perm, roles] of Object.entries(TODO_RIGHTS)) for (const role of roles) REACH[role].add(perm);
  return missing;
}

const parse = (json) => { try { const v = JSON.parse(json || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

// The rights of a role ({ key, base, permissions }): on the full level everything; else what is
// switched on, within what its level reaches. Without an area's view (where the level reaches it),
// nothing of the area.
export function rightsOf(role) {
  const level = role.base || role.key;
  const reach = reachOf(level);
  if (level === 'admin') return new Set(reach);
  const saved = parse(role.permissions);
  const on = [...reach].filter((k) => saved[k] === true);
  const set = new Set(on);
  return new Set(on.filter((k) => { const view = `${k.split('.')[0]}.view`; return !reach.has(view) || set.has(view); }));
}

// The route's own right, checked after its role list.
export function needRight(ctx, perm) {
  if (perm && !(ctx.user.rights && ctx.user.rights.has(perm))) throw forbidden(`Ehhez nincs jogosultságod (${permLabel(perm)}).`);
}

// To-dos a right is needed to see (kind → right); the others go to every lead.
export const TODO_KIND_RIGHTS = { packaging_low: 'packaging.order', overweight: 'packing.overweight' };
// The SQL condition that leaves out the to-dos this user has no right to (t: the todos table).
export function todoRightsSql(ctx) {
  const hidden = Object.entries(TODO_KIND_RIGHTS).filter(([, perm]) => !(ctx.user.rights && ctx.user.rights.has(perm))).map(([kind]) => kind);
  return hidden.length ? { sql: ` AND t.kind NOT IN (${hidden.map(() => '?').join(', ')})`, args: hidden } : { sql: '', args: [] };
}

// The client a portal user is limited to; null for staff (all clients).
export const clientScope = (ctx) => (ctx.user && ctx.user.role_key === 'client' ? ctx.user.client_id : null);
