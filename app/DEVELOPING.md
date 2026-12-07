# Developing the WMS app

The app is written as one Cloudflare Worker: `worker/` is the API, `public/` is the single page app (built into `dist/` by `build.mjs`), `migrations/` is the D1 schema. No framework and no runtime dependencies; `wrangler` is the only dev dependency.

It runs in two runtimes from the same code:
- **Node.js** (production on a VPS with Docker, see `deploy/vps/README.md`): `server/` provides the bindings. `env.DB` is D1's API on a SQLite file (`node:sqlite`), `env.FILES` is R2's API on a folder or an S3 bucket (own SigV4), `env.ASSETS` serves `dist/` with `_headers`, and a minute timer runs the cron schedules. Start: `npm start` (settings in `server/config.mjs`).
- **Cloudflare Workers** (`wrangler dev` / `wrangler deploy`), with D1, R2 and the assets binding.

Stick to what both have: Web APIs (fetch, Request, Response, crypto.subtle, streams), the D1 calls `prepare/bind/all/first/run/raw/batch`, and the R2 calls `put/get/head/delete/list`.

```bash
cd app
npm install
cp .dev.vars.example .dev.vars
npm run dev          # build, apply migrations to the local D1, wrangler dev on http://localhost:8787
npm test             # every test/*.test.mjs on the Node runtime, each file with its own empty database
npm run test:workers # the same on wrangler dev (Workers runtime), slower
node build.mjs       # build + lint (icons exist, no em or en dashes anywhere)
```

On first open the app asks for the setup token (`SETUP_TOKEN` in `.dev.vars`) and creates the first administrator.

## Layout

```
worker/index.js            entry: /api/v1 (partner API, API key), /api (session), static assets
worker/routes/<module>.js  one file per module, export function register(router)
worker/api/v1.js           partner REST API
worker/lib/                shared: http, router, db, validate, time, auth, perm, audit, crypto, csv, files,
                           stock, orders, constants, apikeys
worker/integrations/       couriers/, webshops/, invoicing/ (contracts documented in each index.js)
worker/jobs/snapshot.js    daily storage snapshot (storage billing)
worker/cron.js             scheduled jobs
migrations/                D1 migrations, applied in file name order
public/assets/js/core/     util.js, api.js, ui.js, app.js (shell and router)
public/assets/js/views/    one file per module, FL.view('<module>', { render })
public/assets/css/app.css  design system; css/views/<module>.css for view specific styles
test/                      node:test files, test/helpers.mjs starts a server
```

## Modules and permissions

`worker/lib/perm.js` is the single source of truth. Two layers:

1. **Levels** (`LEVELS`: `admin` full desktop, `shift_lead` desktop, `operator` handheld, `client` portal). A route names the levels that may call it: `{ roles: LEADS }` (default `STAFF`). `ctx.user.role_key` is the level of the user's role (`roles.base`), so `role_key` checks work for every role.
2. **Rights** (`CATALOGUE`: areas × actions, e.g. `orders.cancel`). Every route that needs a session has its right in `ROUTE_PERMS` (`"METHOD /path"` → `"area.action"`, or `null` for who-you-are, look-ups, files and drafts). `indexRoutes` gives each route its `perm` at start-up and works out what each built-in role reaches (`reachOf`); `test/roles.test.mjs` fails if a route is missing from `ROUTE_PERMS`. After the role check the router calls `needRight(ctx, route.perm)` against `ctx.user.rights` (`rightsOf(role)`).

Roles live in the `roles` table, none built in (the four the system started with keep their keys `admin`, `shift_lead`, `operator`, `client`; migration 0018 wrote out their rights): `base` (the level), `permissions` (JSON `{ "area.action": true }`, what is switched on). A role on the full level has everything; an action needs its area's `view` where the level reaches it. The administrator edits them on Beállítások > Jogosultságok (`worker/routes/roles.js`).

A new route: add it to `ROUTE_PERMS` (a new kind of action: add it to `CATALOGUE` too). A new right reaches nobody below the full level until it is ticked, so give it to the roles that need it in a migration (`json_patch`, as in 0018). In the UI use `FL.can('area.action')` to hide what the user can't do (menu entries carry `perm`, the handheld steps `PERMS` in `views/handheld.js`); never rely on the UI alone.

## Backend conventions

```js
// worker/routes/example.js
import { all, first, run, nextNumber } from '../lib/db.js';
import { notFound } from '../lib/http.js';
import { validate } from '../lib/validate.js';
import { audit } from '../lib/audit.js';

export function register(r) {
  r.get('/api/example', async (ctx) => {
    const status = ctx.query.get('status');
    return { items: await all(ctx.env.DB, 'SELECT * FROM things WHERE (? IS NULL OR status = ?) ORDER BY id DESC', status, status) };
  }, { perm: ['orders', 'view'] });

  r.post('/api/example', async (ctx) => {
    const data = validate(await ctx.body(), { name: { type: 'str', required: true, max: 200 } });
    const number = await nextNumber(ctx.env.DB, 'EX');
    const res = await run(ctx.env.DB, 'INSERT INTO things (number, name) VALUES (?, ?)', number, data.name);
    await audit(ctx, { module: 'orders', action: 'create', entity: 'thing', entityId: res.meta.last_row_id, summary: `${number} létrehozva` });
    return { id: res.meta.last_row_id, number };
  }, { perm: ['orders', 'create'] });
}
```

- Handlers return a plain object (sent as JSON) or a `Response`. Throw `badRequest`, `notFound`, `conflict`, `forbidden` from `lib/http.js`; messages are Hungarian and shown to the user as they are. `badRequest(message, { field: 'üzenet' })` marks form fields.
- Validate every body with `validate()` / `validateList()`. Never build SQL from user input; always bind.
- Lists answer `{ items, total }` and take `?limit=&offset=` (`page()` in `lib/http.js`). Detail endpoints answer the object itself.
- Running numbers: `nextNumber(db, prefix)` gives `PREFIX-2026-00001`. Prefixes in use: `BT` betárolás, `R` rendelés, `H` komissiós hullám, `LT` leltár, `FA` futárátvétel, `FU` fuvar, `VR` visszáru, `EL` elszámolás, `AJ` ajánlat.
- Every create, change, delete and approval writes `audit()`.
- Stock changes only through `lib/stock.js` (`addStock`, `removeStock`, `transferStock`, `setStockQty`). They keep stock non negative, write the movement ledger, and enforce one partner per location. Never `UPDATE stock` directly.
- Order status changes only through `setOrderStatus()` in `lib/orders.js`, which enforces the lifecycle and writes the timeline.
- New orders only through `createOrder()` (`lib/order-create.js`) and new inbounds only through `createInbound()` (`lib/inbound-create.js`), whatever the source (form, CSV, webshop, API). They validate, resolve SKUs within the partner, de-duplicate imports and write the audit log.
- Courier and invoicing accounts only through `lib/accounts.js` (encrypted credentials, merge on save).
- Dates: calendar dates are Budapest dates (`budapestDate()`), timestamps ISO UTC (`nowIso()`).
- Outside systems: log every call with `integrationLog()`. Credentials are stored encrypted (`encryptJson`) and never returned to the browser (`maskCredentials` for display).
- CSV import endpoints accept multipart `file` plus `preview=1|0`. With preview they answer `{ rows, valid, errors: [{ line, message }], sample }` and change nothing; without, they import the valid rows and answer `{ imported, errors }`. `FL.ui.csvImport` drives this flow. Exports use `toCsv()` (semicolon, BOM, Excel friendly).
- Schema changes go in a new migration file. Never edit `0001_init.sql` or `0002_defaults.sql` once deployed.

## Frontend conventions

```js
// public/assets/js/views/example.js
(() => {
  const { html, ui, api, fmt } = FL;
  FL.view('orders', {
    async render(root, ctx) {          // ctx.params: path parts after the route, ctx.query: URLSearchParams
      const { items } = await api.get('/api/example');
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Példa', lead: 'Rövid magyarázat.', actions: FL.can('orders', 'create') ? html`<button class="btn btn--primary" data-action="new">${FL.icon('plus')}Új</button>` : '' })}
        ${ui.table({ columns: [{ key: 'number', label: 'Szám', cls: 'num' }, { key: 'name', label: 'Név' }], rows: items, rowHref: (r) => `#/megrendelesek/${r.id}` })}`);
      ui.enableRowLinks(root);
      ui.bind(root, {
        new: () => ui.dialog({ title: 'Új tétel', body: ui.field({ name: 'name', label: 'Név', required: true }),
          onSubmit: async (form) => { await api.post('/api/example', ui.formValues(form)); ui.toast('Mentve.', 'ok'); FL.reload(); } }),
      });
    },
  });
})();
```

- Always build markup with `FL.html` (escapes values). `FL.raw()` only for markup you built.
- Use the UI kit (`FL.ui.*`) and the classes in `app.css`: `.btn`, `.btn--primary` (one per screen, the main action), `.panel` (a part of a record page: `h2` over a line, then its content), `.table`, `.chip` via `FL.status(kind, key)` (the text with a small coloured dot), `.tabs`, `.form-grid`, `.field`, `.notice`, `.scan`. Colours come from the tokens on `:root` in `app.css`: neutral greys, one blue (`--accent`) for the main button, links and focus, colour only on statuses.
- Layout (desktop): the menu is the sidebar on the left (`MENU` in `core/app.js`, its groups open and close on a click and the group of the open page always opens, the figures waiting next to an entry (a closed group shows their sum) from `GET /api/home`, the daily cut-off and the user at the bottom); it can be folded away for wide lists and then opens over the page from the button at the top left. Every page starts with `ui.pageHead({ title, crumb, actions })`: the way back and the page's name on the left, its buttons on the right (the main one last). A list page (`root.classList.add('list-page')`) is the header, the filter row (`form.toolbar[data-filters]`) and the table filling the rest of the window. Every table row is one line: long values are cut with an ellipsis and shown whole in the cell's tooltip. A click on a row opens what it is about (core/app.js, for every table): the row's `rowHref`, else its first link inside the app, else its `data-action="edit"` button (`data-row-open` marks another one).
- Documents (bizonylatok): every numbered record that moves stock, ÁT, BT, R, K, FA, VR, ÁTT. The process lists show only the open ones (a Lezártak button leads on); every one of them, the closed ones included, is in Rendeléstörténet (`#/rendelestortenet`, `GET /api/history`), whose row opens the document: ÁT, BT, R and VR their own page, K, FA and ÁTT a sheet there (`#/rendelestortenet/k/12`, `GET /api/history/:type/:id`). A record page shows its facts, then its tables as tabs on the page (`ui.tabPanels`). A BT is one receipt or return (`putaways`, migration 0014; its items `putaway_items.putaway_id` carry its number): the desktop list and its adatlap (`#/betarolas/12`, `GET /api/putaways[/:id]`) tell the items apart by article and LOT, while the handheld still works item by item and unit by unit. An article has its own page (`#/torzsadatok/cikkek/12`: photo, data, stock by location, codes, movements), and so has a client: a header and under it the tabs Adatok (its settings and billing data, edited in place), Díjtábla (`#/torzsadatok/ugyfelek/101/dijtabla`: its prices per `FEE_ITEMS` with validity) and Értesítések. The Értesítések tab sets what the client gets from us (`NOTIFICATIONS` in constants: scheduled reports as Excel, CSV or PDF built by `worker/lib/reports.js`, sent by the hourly job in `worker/lib/notify.js` into the e-mail queue; the event e-mails of `queueEmail(..., { kind })` can be switched off or sent to other addresses). Excel files come from `worker/lib/xlsx.js`, a small writer with no dependencies.
- Számlázás (docs/specifikacio.md 12., `worker/lib/billing.js`, `#/szamlazas`): the steps put a row in the fee ledger (`billing_entries`, once per `auto_key`) as they happen: ÁT4 at receipt close, CS2 and CS5 when the order is packed, CS8 at the handover, VR1, VR4, VR7; the hourly job takes the storage snapshot once a day: a location with a type (Törzsadatok > Helytípusok, `location_types`) is priced by its type (`storage_type:<id>` in the price table), one without by its kind. A row is priced by the client's price valid on its day (`client_prices`); packaging at its list price, a correction with its own amount. The month adds up to a statement with the minimum monthly fee; the administrator approves it (lines frozen in `statements`) and issues the invoice in Billingo (`worker/integrations/invoicing/billingo.js`). The client portal sees its month item by item (`#/koltsegek`). A location holds one client's goods only (BT4, BT8, SZ3, ÁTT7, quarantine).
- Átvétel és betárolás egységenként (docs/specifikacio.md 1. ÁT4/ÁT6, 2. BT2): a receipt line has its units and the delivery note's pieces of the article (`note_qty`, the same on every line of the article). ÁT6 (`worker/lib/receiptcheck.js`) compares them per article using the article's full pallet / full box quantity (`pallet_qty`, `box_qty`; asked at receiving when missing and saved): all full; one broken unit, which the operator points out (`POST /api/receipts/:id/lines/:lineId/broken`); anything else is a mismatch that needs a discrepancy before closing. BT2 makes a label for every unit of the item at once (`POST /api/putaway/:id/labels`): a full one's pieces from the article, the broken one with its count; Bontott marks another before printing, or a labelled one later (`POST /api/units/:id/broken`); a unit picked from or partly moved below full is marked broken by itself (`markBroken`). A unit's label has no quantity: its code, the client, the articles (LOT), its number (2/3) and, when broken, BONTOTT. A mixed unit (more articles) is still made one by one.
- Befér-e (`worker/lib/fit.js`): an article has the size of one piece (`length_cm`, `width_cm`, `height_cm`), a location type its inside (`width_cm`, `depth_cm`, `height_cm`; migration 0011 turned the old size text into these). At putaway (BT3-BT4, BT7-BT8) a piece must fit inside the place by any orientation, and what is on the place plus what comes (pieces × the volume of one; a box or pallet is the sum of its pieces) must stay within the place's volume. The suggestions pass over places where it does not fit; scanning such a place asks for a confirmation (the sizes may be rough). Without sizes there is no check.
- Kispolc (pick face): a storage place like the others (its storage fee stays, pieces are put away onto it, an article without EAN keeps its own pick face), but it is not replenished: no ÁTT1-ÁTT2 task and no urgent replenishment; the article has no pick face minimum or refill quantity any more (the columns stay unused). Orders are reserved strictly FEFO / FIFO from any storage place, pallet place, shelf or pick face, ties in walking order (`freeStock` in `worker/lib/orders.js`). Transfer tasks still open from before can be worked to the end; moving stock is otherwise Szabad áttárolás.
- Devizás számlázás (`worker/lib/fx.js`): a client has one currency (`clients.currency`, its prices and its invoice) and a kind of rate (`fx_rate_type`: the MNB middle rate, or buying / selling: the middle rate less / plus `fx_spread_pct` of the billing settings), both set by the administrator on its Adatok tab. The MNB official rates come from its SOAP service (`worker/integrations/rates/mnb.js`, `fx_rates`), fetched by the hourly job on weekdays from 11:00 until the day's rates are in, or by hand (Számlázás beállításai). A month's lines are priced in their own currency (`statements.source`) and converted into the client's (packaging at its forint list price, prices set before a currency change). A month that needs a rate is invoiced from `FX_INVOICE_HOUR` (15:00) only: the day's rate is fetched, the lines converted again and frozen with it (`fx_currency`, `fx_rate`, `fx_day`, `fx_type`), and Billingo gets it as `conversion_rate`.
- Routes are Hungarian slugs (`MODULES` in `core/app.js`, `FL.routes[module]`): `#/teendok`, `#/atvetelek`, `#/betarolas`, `#/rendelesek`, `#/kiszedes`, `#/atadasok`, `#/visszaruk`, `#/attar`, `#/keszlet`, `#/rendelestortenet`, `#/torzsadatok/cikkek`, `#/beallitasok/felhasznalok`, the handheld face under `#/kezi`. Records: `#/atvetelek/12`. Filters in the query: `#/rendelesek?status=all`.
- Releases: `build.mjs` versions every script and stylesheet in `index.html` (`?v=<content hash>`, `/assets/*` is cached for an hour) and names the release (`<meta name="fully-release">`, `/release.txt`). A tab left open across an update would run the old scripts against the new API; the router asks for `/release.txt` on a page change (at most once a minute) and after a page error, and loads the page afresh once when the server serves a newer release.
- Hide or disable what the user may not do (`FL.can`, `ui.denyAttr(module, action)`).
- Text: Hungarian, informal (tegező) like the rest of the app, short and specific. No em or en dashes (`build.mjs` fails on them): use commas, colons, "és", "között". Numbers and money through `FL.fmt`.
- Every screen must work at 360 px wide, in light and dark theme, with keyboard only. Warehouse screens (receiving, picking, counting) must work with a hand scanner: `FL.ui.scan` + `FL.ui.bindScan`.
- The handheld face (`.app--handheld`, `css/views/handheld.css`): the operator always, a lead who switched to it in the user menu, every staff member on a phone (up to 640 px). No sidebar: a slim top bar with Back (the page's `.crumb`, else one level up), the step's name and Home; `#/kezi` is the home screen of big tiles with the counts from `GET /api/home`. `FL.handheld()` tells whether it is on. The client portal on a phone keeps its sidebar behind the menu button of the top bar. A `form.toolbar[data-filters]` with three or more fields shows only its search field and a Filters button on a phone. Next to the scan field: camera reading (`FL.ui.cameraScan`, where `BarcodeDetector` exists) and an on-screen keyboard switch for devices with a built-in scanner.

## Tests

`test/<module>.test.mjs` with `node:test`. The server runs `test/test-worker.js`, the real Worker plus test-only endpoints.

```js
const srv = await startServer();            // fresh local D1 and R2
const admin = await srv.admin();            // first-run setup, signed-in administrator client
const fx = await srv.seedBasics();          // shared fixture: partners, locations, products, stock (ids in FIXTURE)
const op = await srv.userWithRole('warehouse_operator');   // signed-in client with a limited role
await admin.post('/api/orders', { ... });   // { status, data }
await srv.sql('UPDATE ...');                // raw SQL
const rows = await srv.query('SELECT ...', arg);
await srv.call('stock.addStock', [{ ... }], { as: 1 });   // call a library function directly
```

Test the happy path, the permission checks (a user with a limited role gets 403) and the important refusals (not enough stock, wrong status). Run one file with `node build.mjs && node --test test/<file>.test.mjs`.
