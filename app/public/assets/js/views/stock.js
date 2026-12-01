/* Készlet (#/keszlet): stock by location, what waits for putaway; Mozgásnapló (#/keszlet/mozgasok)
   and Szkennelésnapló (#/keszlet/szkennelesek): every movement and every scan (0. Naplózás). */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;

  function filterForm(root, base, fields) {
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      FL.go(`${base}${FL.qs(Object.fromEntries(fields.map((k) => [k, f[k].type === 'checkbox' ? (f[k].checked ? '1' : '') : f[k].value.trim()])))}`);
    });
  }

  async function stock(root, ctx) {
    const q = ctx.query.get('q') || '';
    const clientId = ctx.query.get('client_id') || '';
    const status = ctx.query.get('status') || '';
    const kind = ctx.query.get('kind') || '';
    const [data, clients] = await Promise.all([api.get('/api/stock', { q, client_id: clientId, status, kind }), ui.clientOptions()]);
    const columns = [
      { key: 'location', label: 'Hely', render: (s) => html`<span class="mono">${s.location}</span>` },
      { key: 'location_kind', label: 'Helytípus', render: (s) => FL.state.meta.locationKinds[s.location_kind] },
      { key: 'unit', label: 'Egység', render: (s) => (s.unit ? html`<span class="mono">${s.unit}</span>` : '') },
      { key: 'client_code', label: 'Ügyfél' },
      { key: 'sku', label: 'Cikkszám', render: (s) => html`<span class="mono">${s.sku}</span>` },
      { key: 'name', label: 'Megnevezés' },
      { key: 'lot', label: 'LOT' },
      { key: 'expiry', label: 'Lejárat', render: (s) => (s.expiry ? fmt.date(s.expiry) : '') },
      { key: 'received_on', label: 'Beérkezett', render: (s) => fmt.date(s.received_on) },
      { key: 'qty', label: 'Mennyiség', align: 'r', cls: 'num', render: (s) => fmt.int(s.qty) },
      { key: 'reserved', label: 'Foglalt', align: 'r', cls: 'num', render: (s) => (s.reserved ? fmt.int(s.reserved) : '') },
      { key: 'status', label: 'Állapot', render: (s) => FL.status('stock', s.status) },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Készlet', actions: html`<button class="btn" type="button" data-action="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="st-q">Keresés</label><input class="input" id="st-q" name="q" type="search" value="${q}" placeholder="Cikkszám, név, hely, egység, LOT" autocomplete="off"></div>
        ${ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: clientId, placeholder: 'Mind', options: clients })}
        ${ui.field({ name: 'status', label: 'Állapot', type: 'select', value: status, placeholder: 'Mind', options: Object.entries(FL.state.meta.statuses.stock).map(([k, v]) => [k, v.label]) })}
        ${ui.field({ name: 'kind', label: 'Helytípus', type: 'select', value: kind, placeholder: 'Mind', options: Object.entries(FL.state.meta.locationKinds) })}
        ${ui.searchButtons(q || clientId || status || kind ? { href: '#/keszlet' } : {})}
      </form>
      ${data.waiting.length ? ui.notice(html`<p><b>${fmt.int(data.waiting.length)} tétel vár betárolásra.</b> A betárolási határidő a beérkezéstől számított ${FL.state.me.rules.putaway_hours} óra.</p>`, 'info') : ''}
      ${ui.table({ caption: 'Készlet', rows: data.items, columns, empty: 'Nincs a szűrésnek megfelelő készlet.' })}`);
    filterForm(root, '#/keszlet', ['q', 'client_id', 'status', 'kind']);
    ui.bind(root, { export: () => ui.exportCsv('keszlet', columns, data.items) });
  }

  async function movements(root, ctx) {
    const q = ctx.query.get('q') || '';
    const reason = ctx.query.get('reason') || '';
    const { items } = await api.get('/api/movements', { q, reason });
    const reasons = FL.state.meta.movementReasons;
    const columns = [
      { key: 'at', label: 'Időpont', render: (m) => fmt.dateTime(m.at) },
      { key: 'reason', label: 'Mozgás', render: (m) => reasons[m.reason] || m.reason },
      { key: 'sku', label: 'Cikkszám', render: (m) => html`<span class="mono">${m.sku || ''}</span>` },
      { key: 'product_name', label: 'Megnevezés' },
      { key: 'qty', label: 'Mennyiség', align: 'r', cls: 'num', render: (m) => fmt.int(m.qty) },
      { key: 'from_code', label: 'Honnan', render: (m) => html`<span class="mono">${m.from_code || ''}</span>` },
      { key: 'to_code', label: 'Hova', render: (m) => html`<span class="mono">${m.to_code || ''}</span>` },
      { key: 'unit', label: 'Egység', render: (m) => html`<span class="mono">${m.unit || ''}</span>` },
      { key: 'lot', label: 'LOT' },
      { key: 'user_name', label: 'Felhasználó' },
      { key: 'device', label: 'Eszköz' },
      { key: 'note', label: 'Megjegyzés' },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Mozgásnapló', actions: html`<button class="btn" type="button" data-action="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="mv-q">Keresés</label><input class="input" id="mv-q" name="q" type="search" value="${q}" placeholder="Cikkszám, név, hely" autocomplete="off"></div>
        ${ui.field({ name: 'reason', label: 'Mozgás', type: 'select', value: reason, placeholder: 'Mind', options: Object.entries(reasons) })}
        ${ui.searchButtons(q || reason ? { href: '#/keszlet/mozgasok' } : {})}
      </form>
      ${ui.table({ caption: 'Mozgásnapló', rows: items, columns, empty: 'Még nincs készletmozgás.' })}`);
    filterForm(root, '#/keszlet/mozgasok', ['q', 'reason']);
    ui.bind(root, { export: () => ui.exportCsv('mozgasnaplo', columns, items) });
  }

  async function scans(root, ctx) {
    const q = ctx.query.get('q') || '';
    const errors = ctx.query.get('errors') === '1';
    const { items } = await api.get('/api/scans', { q, errors: errors ? 1 : '' });
    const columns = [
      { key: 'at', label: 'Időpont', render: (s) => fmt.dateTime(s.at) },
      { key: 'step', label: 'Lépés' },
      { key: 'code', label: 'Kód', render: (s) => html`<span class="mono">${s.code}</span>` },
      { key: 'location', label: 'Hely', render: (s) => html`<span class="mono">${s.location || ''}</span>` },
      { key: 'ok', label: 'Eredmény', render: (s) => (s.ok ? html`<span class="chip" data-tone="ok">Rendben</span>` : html`<span class="chip" data-tone="danger">Hiba</span>`) },
      { key: 'message', label: 'Üzenet' },
      { key: 'user_name', label: 'Felhasználó' },
      { key: 'device', label: 'Eszköz' },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Szkennelésnapló', actions: html`<button class="btn" type="button" data-action="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="sc-q">Keresés</label><input class="input" id="sc-q" name="q" type="search" value="${q}" placeholder="Kód, lépés, felhasználó" autocomplete="off"></div>
        ${ui.field({ name: 'errors', label: 'Csak a hibás szkennelések', type: 'checkbox', value: errors })}
        ${ui.searchButtons(q || errors ? { href: '#/keszlet/szkennelesek' } : {})}
      </form>
      ${ui.table({ caption: 'Szkennelésnapló', rows: items, columns, empty: 'Még nincs szkennelés.' })}`);
    filterForm(root, '#/keszlet/szkennelesek', ['q', 'errors']);
    ui.bind(root, { export: () => ui.exportCsv('szkennelesnaplo', columns, items) });
  }

  FL.view('stock', {
    async render(root, ctx) {
      root.classList.add('list-page');
      const [section] = ctx.params;
      if (section === 'mozgasok') return movements(root, ctx);
      if (section === 'szkennelesek') return scans(root, ctx);
      return stock(root, ctx);
    },
  });
})();
