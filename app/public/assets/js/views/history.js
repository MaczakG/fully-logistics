/* Rendeléstörténet (#/rendelestortenet): every document (bizonylat) that moves stock in one list:
   ÁT, BT, R, K, FA, VR, ÁTT. The process lists show the open ones, the closed ones are found here.
   A row opens the document: an átvétel, a rendelés and a visszáru their own page, the others their
   sheet here (#/rendelestortenet/bt/12, /k/3, /fa/2, /att/5). The client sees its own ÁT and VR. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const BASE = '#/rendelestortenet';
  const TYPES = { AT: 'Átvétel', BT: 'Betárolás', R: 'Rendelés', K: 'Kiszedés', FA: 'Futárátadás', VR: 'Visszáru', ATT: 'Áttárolás' };
  const KIND = { AT: 'receipt', BT: 'putaway', R: 'order', K: 'pick_task', FA: 'handover', VR: 'return', ATT: 'transfer' };
  const UNITS = { line: 'tétel', pallet: 'raklap', box: 'doboz', piece: 'db', order: 'rendelés', package: 'csomag' };
  const OWN_PAGE = { AT: '#/atvetelek', R: '#/rendelesek', VR: '#/visszaruk' };

  // Where a document opens: its own page, or its sheet here.
  FL.docHref = (type, id) => (OWN_PAGE[type] ? `${OWN_PAGE[type]}/${id}` : `${BASE}/${type.toLowerCase()}/${id}`);
  const carrier = (c) => (c ? FL.state.meta.carriers[c] || c : '');
  const reason = (r) => (FL.state.meta.movementReasons || {})[r] || r;
  const mono = (v) => (v ? html`<span class="mono">${v}</span>` : '');

  async function list(root, ctx) {
    root.classList.add('list-page');
    const portal = FL.role() === 'client';
    const q = ctx.query.get('q') || '';
    const type = ctx.query.get('type') || '';
    const client = ctx.query.get('client_id') || '';
    const state = ctx.query.get('state') || 'closed';
    const from = ctx.query.get('from') || '';
    const [{ items }, clients] = await Promise.all([api.get('/api/history', { q, type, client_id: client, state, from }), portal ? [] : ui.clientOptions()]);
    const types = portal ? ['AT', 'VR'] : Object.keys(TYPES);
    const columns = [
      { key: 'at', label: 'Dátum', render: (d) => fmt.dateTime(d.at) },
      { key: 'number', label: 'Szám', render: (d) => html`<a class="mono" href="${FL.docHref(d.type, d.id)}">${d.number}</a>` },
      { key: 'type', label: 'Típus', render: (d) => TYPES[d.type] },
      ...(portal ? [] : [{ key: 'client_name', label: 'Ügyfél', cls: 'cap-s' }]),
      { key: 'ref', label: 'Kapcsolódó', cls: 'cap-m', render: (d) => (d.type === 'FA' ? carrier(d.ref) : d.ref || '') },
      { key: 'article', label: 'Cikk', cls: 'cap-m' },
      { key: 'qty', label: 'Mennyiség', align: 'num', render: (d) => `${fmt.int(d.qty)} ${UNITS[d.qty_unit] || ''}` },
      { key: 'status', label: 'Állapot', render: (d) => FL.status(KIND[d.type], d.status) },
      ...(portal ? [] : [{ key: 'user_name', label: 'Felhasználó' }]),
    ];
    const filtered = q || type || client || state !== 'closed' || from;
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Rendeléstörténet', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="hi-q">Keresés</label><input class="input" id="hi-q" name="q" type="search" value="${q}" placeholder="Bizonylatszám, kapcsolódó szám, cikk" autocomplete="off"></div>
        ${ui.field({ name: 'type', label: 'Típus', type: 'select', value: type, placeholder: 'Mind', options: types.map((t) => [t, `${TYPES[t]} (${t === 'AT' ? 'ÁT' : t === 'ATT' ? 'ÁTT' : t})`]) })}
        ${portal ? '' : ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: client, placeholder: 'Mind', options: clients })}
        ${ui.field({ name: 'state', label: 'Állapot', type: 'select', value: state, options: [['closed', 'Lezárt'], ['open', 'Nyitott'], ['all', 'Mind']] })}
        ${ui.field({ name: 'from', label: 'Ettől a naptól', type: 'date', value: from })}
        ${ui.searchButtons(filtered ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Bizonylatok', rows: items, columns, rowHref: (d) => FL.docHref(d.type, d.id), empty: 'Nincs a szűrésnek megfelelő bizonylat.' })}`);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      FL.go(`${BASE}${FL.qs({ q: f.q.value.trim(), type: f.type.value, client_id: f.client_id ? f.client_id.value : '', state: f.state.value === 'closed' ? '' : f.state.value, from: f.from.value })}`);
    });
    ui.bind(root, { export: () => ui.exportCsv('rendelestortenet', columns, items) });
  }

  const moveCols = [
    { key: 'at', label: 'Időpont', render: (m) => fmt.dateTime(m.at) },
    { key: 'reason', label: 'Mozgás', render: (m) => reason(m.reason) },
    { key: 'sku', label: 'Cikk', render: (m) => (m.sku ? `${m.sku} ${m.product_name}` : '') },
    { key: 'qty', label: 'Mennyiség', align: 'num', render: (m) => fmt.int(m.qty) },
    { key: 'from_code', label: 'Honnan', render: (m) => mono(m.from_code) },
    { key: 'to_code', label: 'Hova', render: (m) => mono(m.to_code) },
    { key: 'unit', label: 'Egység', render: (m) => mono(m.unit) },
    { key: 'lot', label: 'LOT' },
    { key: 'user_name', label: 'Felhasználó' },
  ];
  const panel = (title, table) => html`<section class="panel"><h2>${title}</h2>${table}</section>`;
  const head = (d, type, title) => ui.pageHead({ title: `${d.number} · ${title}`, crumb: { href: `${BASE}?type=${type}`, label: 'Rendeléstörténet' } });
  const product = (d) => html`<a href="#/torzsadatok/cikkek/${d.product_id}">${d.sku} ${d.name}</a>`;
  const clientLink = (d) => html`<a href="#/torzsadatok/ugyfelek/${d.client_id}">${d.client_name}</a>`;
  const when = (v) => (v ? fmt.dateTime(v) : '');

  async function sheet(root, type, id) {
    const s = await api.get(`/api/history/${type.toLowerCase()}/${id}`);
    const d = s.doc;
    if (type === 'BT') {
      const unit = UNITS[d.unit_type];
      root.innerHTML = String(html`${head(d, type, `${d.sku} ${d.name}`)}
        <section class="panel">${ui.facts([
          { label: 'Típus', value: 'Betárolás (BT)' },
          { label: 'Állapot', value: FL.status('putaway', d.status) },
          { label: 'Ügyfél', value: clientLink(d) },
          { label: 'Cikk', value: product(d) },
          { label: 'Mennyiség', value: `${fmt.int(d.qty)} ${unit}` },
          { label: 'Betárolva', value: `${fmt.int(d.done_qty)} ${unit}` },
          { label: 'LOT', value: d.lot },
          { label: 'Lejárat', value: d.expiry ? fmt.date(d.expiry) : '' },
          { label: 'Forrás', value: d.source_number ? html`<a href="${FL.docHref(d.source_type === 'return' ? 'VR' : 'AT', d.source_doc_id)}">${d.source_number}</a>` : '' },
          { label: 'Beérkezett', value: fmt.date(d.received_on) },
          { label: 'Határidő', value: when(d.deadline_at) },
          { label: 'Létrehozva', value: when(d.created_at) },
        ])}</section>
        ${d.unit_type === 'piece' ? '' : FL.putawayUnits(d, s.units)}
        ${panel('Mozgások', ui.table({ caption: 'Mozgások', rows: s.movements, columns: moveCols, empty: 'Még nincs betárolva.' }))}`);
    } else if (type === 'K') {
      const itemStatus = { open: 'Nyitott', done: 'Kész', short: 'Hiány' };
      s.lines.forEach((l, i) => { l.n = i + 1; });
      root.innerHTML = String(html`${head(d, type, 'Kiszedési kör')}
        <section class="panel">${ui.facts([
          { label: 'Típus', value: 'Kiszedés (K)' },
          { label: 'Állapot', value: FL.status('pick_task', d.status) },
          { label: 'Raktáros', value: d.user_name || '' },
          { label: 'Rendelések', value: fmt.int(s.orders.length) },
          { label: 'Tételek', value: `${fmt.int(s.lines.filter((l) => l.status !== 'open').length)} / ${fmt.int(s.lines.length)} kész` },
          { label: 'Hiány', value: fmt.int(s.lines.filter((l) => l.status === 'short').length) },
          { label: 'Indult', value: when(d.started_at || d.created_at) },
          { label: 'Lezárva', value: when(d.done_at) },
        ])}</section>
        ${panel('Rendelések', ui.table({ caption: 'Rendelések', rows: s.orders, rowHref: (o) => `#/rendelesek/${o.id}`, columns: [
          { key: 'number', label: 'Szám', render: (o) => html`<a href="#/rendelesek/${o.id}">${o.number}</a>` },
          { key: 'external_number', label: 'Webshop szám' },
          { key: 'client_name', label: 'Ügyfél' },
          { key: 'customer_name', label: 'Vásárló' },
          { key: 'tote', label: 'Rekesz', render: (o) => mono(o.tote) },
          { key: 'status', label: 'Állapot', render: (o) => FL.status('order', o.status) },
        ] }))}
        ${panel('Tételek', ui.table({ caption: 'Tételek', rows: s.lines, columns: [
          { key: 'n', label: '#', align: 'num' },
          { key: 'location', label: 'Hely', render: (l) => mono(l.location) },
          { key: 'sku', label: 'Cikk', render: (l) => `${l.sku} ${l.name}` },
          { key: 'order_number', label: 'Rendelés' },
          { key: 'qty', label: 'Kért', align: 'num', render: (l) => fmt.int(l.qty) },
          { key: 'picked_qty', label: 'Kiszedve', align: 'num', render: (l) => fmt.int(l.picked_qty) },
          { key: 'status', label: 'Állapot', render: (l) => html`<span class="chip" data-tone="${l.status === 'done' ? 'ok' : l.status === 'short' ? 'danger' : 'info'}">${itemStatus[l.status]}</span>` },
        ] }))}`);
    } else if (type === 'FA') {
      root.innerHTML = String(html`${head(d, type, `Futárátadás, ${carrier(d.carrier)}`)}
        <section class="panel">${ui.facts([
          { label: 'Típus', value: 'Futárátadás (FA)' },
          { label: 'Állapot', value: FL.status('handover', d.status) },
          { label: 'Futár', value: carrier(d.carrier) },
          { label: 'Csomagok', value: fmt.int(s.packages.length) },
          { label: 'Átadta', value: d.user_name || '' },
          { label: 'Kezdve', value: when(d.created_at) },
          { label: 'Lezárva', value: when(d.closed_at) },
          { label: 'Átadási lista', value: d.list_id ? html`<a href="${api.documentUrl(d.list_id, true)}" target="_blank" rel="noopener">PDF</a>` : '' },
          { label: 'Sofőr aláírása', value: d.signature_id ? html`<a href="${api.documentUrl(d.signature_id, true)}" target="_blank" rel="noopener">Megnyitás</a>` : '' },
        ])}</section>
        ${panel('Csomagok', ui.table({ caption: 'Csomagok', rows: s.packages, rowHref: (p) => `#/rendelesek/${p.order_id}`, columns: [
          { key: 'number', label: 'Rendelés', render: (p) => html`<a href="#/rendelesek/${p.order_id}">${p.number}</a>` },
          { key: 'client_name', label: 'Ügyfél' },
          { key: 'customer_name', label: 'Vásárló' },
          { key: 'city', label: 'Város' },
          { key: 'tracking_number', label: 'Csomagszám', render: (p) => mono(p.tracking_number) },
          { key: 'weight_g', label: 'Súly', align: 'num', render: (p) => (p.weight_g ? `${fmt.int(p.weight_g)} g` : '') },
          { key: 'cod_amount', label: 'Utánvét', align: 'num', render: (p) => (p.cod_amount ? `${fmt.int(p.cod_amount)} Ft` : '') },
        ], empty: 'Nincs csomag az átadásban.' }))}`);
    } else {
      root.innerHTML = String(html`${head(d, type, `${d.sku} ${d.name}`)}
        <section class="panel">${ui.facts([
          { label: 'Típus', value: 'Áttárolás (ÁTT)' },
          { label: 'Állapot', value: FL.status('transfer', d.status) },
          { label: 'Ügyfél', value: clientLink(d) },
          { label: 'Cikk', value: product(d) },
          { label: 'Honnan', value: mono(d.from_code) },
          { label: 'Hova', value: mono(d.to_code) },
          { label: 'Mennyiség', value: `${fmt.int(d.qty)} db` },
          { label: 'Áttárolva', value: `${fmt.int(d.moved_qty)} db` },
          { label: 'Sürgős', value: d.urgent ? 'igen' : 'nem' },
          { label: 'Rendelés', value: d.order_id ? html`<a href="#/rendelesek/${d.order_id}">${d.order_number}</a>` : '' },
          { label: 'Raktáros', value: d.user_name || '' },
          { label: 'Készült', value: when(d.created_at) },
          { label: 'Kezdve', value: when(d.started_at) },
          { label: 'Kész', value: when(d.done_at) },
        ])}</section>
        ${panel('Mozgások', ui.table({ caption: 'Mozgások', rows: s.movements, columns: moveCols, empty: 'Még nem mozgott.' }))}`);
    }
    return null;
  }

  FL.view('history', {
    async render(root, ctx) {
      const [type, id] = ctx.params;
      if (type && id && TYPES[type.toUpperCase()]) return sheet(root, type.toUpperCase(), Number(id));
      return list(root, ctx);
    },
  });
})();
