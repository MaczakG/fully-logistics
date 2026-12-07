/* Készlet (#/keszlet): stock by location, what waits for putaway; Szkennelésnapló
   (#/keszlet/szkennelesek): every scan (0. Naplózás). The movements are on their documents
   (Rendeléstörténet, views/history.js) and on the article's page.
   On the client portal: its stock per article (free, reserved, quarantine, incoming, expiry, what
   went out lately) or per LOT, and Utánrendelés (#/keszlet/utanrendeles): how long the free stock
   lasts and how much to order (GET /api/portal/stock). */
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
      { key: 'client_name', label: 'Ügyfél' },
      { key: 'sku', label: 'Cikkszám', render: (s) => (FL.isLead() ? html`<a class="mono" href="#/torzsadatok/cikkek/${s.product_id}">${s.sku}</a>` : html`<span class="mono">${s.sku}</span>`) },
      { key: 'name', label: 'Megnevezés' },
      { key: 'lot', label: 'LOT' },
      { key: 'expiry', label: 'Lejárat', render: (s) => (s.expiry ? fmt.date(s.expiry) : '') },
      { key: 'received_on', label: 'Beérkezett', render: (s) => fmt.date(s.received_on) },
      { key: 'qty', label: 'Mennyiség', align: 'r', cls: 'num', render: (s) => fmt.int(s.qty) },
      { key: 'reserved', label: 'Foglalt', align: 'r', cls: 'num', render: (s) => (s.reserved ? fmt.int(s.reserved) : '') },
      { key: 'status', label: 'Állapot', render: (s) => FL.status('stock', s.status) },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Készlet', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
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
      ${ui.pageHead({ title: 'Szkennelésnapló', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="sc-q">Keresés</label><input class="input" id="sc-q" name="q" type="search" value="${q}" placeholder="Kód, lépés, felhasználó" autocomplete="off"></div>
        ${ui.field({ name: 'errors', label: 'Csak a hibás szkennelések', type: 'checkbox', value: errors })}
        ${ui.searchButtons(q || errors ? { href: '#/keszlet/szkennelesek' } : {})}
      </form>
      ${ui.table({ caption: 'Szkennelésnapló', rows: items, columns, empty: 'Még nincs szkennelés.' })}`);
    filterForm(root, '#/keszlet/szkennelesek', ['q', 'errors']);
    ui.bind(root, { export: () => ui.exportCsv('szkennelesnaplo', columns, items) });
  }

  /* ---------------------------------------------------------------- client portal */
  const STATES = { out: ['Elfogyott', 'danger'], low: ['Fogyóban', 'warn'], ok: ['Rendben', 'ok'], none: ['Nincs készleten', 'neutral'] };
  const stateChip = (a) => html`<span class="chip" data-tone="${STATES[a.state][1]}">${STATES[a.state][0]}</span>`;
  const article = (a) => html`<a class="mono" href="#/torzsadatok/cikkek/${a.product_id}">${a.sku}</a>`;
  const blank0 = (n) => (n ? fmt.int(n) : '');
  const daysLeft = (a) => (a.days_left == null ? '' : a.days_left > 365 ? '365+' : fmt.int(a.days_left));

  async function portalStock(root, ctx) {
    const BASE = '#/keszlet';
    const q = ctx.query.get('q') || '';
    const view = ctx.query.get('nezet') === 'tetelek' ? 'tetelek' : '';
    const state = ctx.query.get('allapot') || '';
    const days = ctx.query.get('napok') || '30';
    const d = await api.get('/api/portal/stock', { q, days });
    const rows = view ? d.batches : d.articles.filter((a) => !state || (state === 'expiring' ? a.expiring_qty > 0 : a.state === state));
    const columns = view ? [
      { key: 'sku', label: 'Cikkszám', render: article },
      { key: 'name', label: 'Megnevezés' },
      { key: 'lot', label: 'LOT' },
      { key: 'expiry', label: 'Lejárat', render: (b) => (b.expiry ? fmt.date(b.expiry) : '') },
      { key: 'days_to_expiry', label: 'Hátra (nap)', align: 'num', render: (b) => (b.days_to_expiry == null ? '' : fmt.int(b.days_to_expiry)) },
      { key: 'qty', label: 'Mennyiség', align: 'num', render: (b) => fmt.int(b.qty) },
      { key: 'reserved', label: 'Foglalt', align: 'num', render: (b) => blank0(b.reserved) },
      { key: 'status', label: 'Állapot', render: (b) => FL.status('stock', b.status) },
      { key: 'received_on', label: 'Beérkezett', render: (b) => fmt.date(b.received_on) },
    ] : [
      { key: 'sku', label: 'Cikkszám', render: article },
      { key: 'name', label: 'Megnevezés' },
      { key: 'qty', label: 'Készlet', align: 'num', render: (a) => fmt.int(a.qty) },
      { key: 'reserved', label: 'Foglalt', align: 'num', render: (a) => blank0(a.reserved) },
      { key: 'free', label: 'Szabad', align: 'num', render: (a) => html`<b>${fmt.int(a.free)}</b>` },
      { key: 'quarantine', label: 'Karantén', align: 'num', render: (a) => blank0(a.quarantine) },
      { key: 'incoming', label: 'Betárolás alatt', align: 'num', render: (a) => blank0(a.incoming) },
      { key: 'nearest_expiry', label: 'Legközelebbi lejárat', render: (a) => (a.nearest_expiry ? fmt.date(a.nearest_expiry) : '') },
      { key: 'expiring_qty', label: 'Lejáró', align: 'num', render: (a) => blank0(a.expiring_qty) },
      { key: 'shipped', label: `Kiment (${d.days} nap)`, align: 'num', render: (a) => blank0(a.shipped) },
      { key: 'days_left', label: 'Elég (nap)', align: 'num', render: daysLeft },
      { key: 'state', label: 'Állapot', render: stateChip },
    ];
    const filtered = q || view || state || days !== '30';
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Készlet', actions: html`<a class="btn" href="${BASE}/utanrendeles">${FL.icon('chart-line-up')}Utánrendelés</a>
        <button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="st-q">Keresés</label><input class="input" id="st-q" name="q" type="search" value="${q}" placeholder="Cikkszám, név, vonalkód" autocomplete="off"></div>
        ${ui.field({ name: 'nezet', label: 'Nézet', type: 'select', value: view, options: [['', 'Cikkenként'], ['tetelek', 'Tételenként (LOT, lejárat)']] })}
        ${view ? '' : ui.field({ name: 'allapot', label: 'Állapot', type: 'select', value: state, placeholder: 'Mind', options: [['out', 'Elfogyott'], ['low', 'Fogyóban'], ['ok', 'Rendben'], ['none', 'Nincs készleten'], ['expiring', 'Lejáró tétel van']] })}
        ${view ? '' : ui.field({ name: 'napok', label: 'Fogyás ennyi napból', type: 'select', value: days, options: [['7', '7 nap'], ['30', '30 nap'], ['90', '90 nap'], ['365', '365 nap']] })}
        ${ui.searchButtons(filtered ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Készlet', rows, columns, rowHref: (a) => `#/torzsadatok/cikkek/${a.product_id}`, empty: 'Nincs a szűrésnek megfelelő készlet.' })}
      <p class="small muted list-note">Szabad: amit új rendelésre ki tudunk adni (a foglalt és a karanténban lévő nélkül). Lejáró: a cikknél beállított figyelési napokon belül lejár. Elég: a szabad készlet ennyi napig tart a(z) ${d.days} napos fogyás alapján.</p>`);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      FL.go(`${BASE}${FL.qs({ q: f.q.value.trim(), nezet: f.nezet.value, allapot: f.allapot ? f.allapot.value : '', napok: f.napok && f.napok.value !== '30' ? f.napok.value : '' })}`);
    });
    root.querySelector('[name="nezet"]').addEventListener('change', (e) => e.target.form.requestSubmit());
    ui.bind(root, { export: () => ui.exportCsv(view ? 'keszlet-tetelek' : 'keszlet', columns, rows) });
  }

  // Utánrendelés: what to order now, so the free stock lasts the supplier's lead time and the days
  // to cover after it. The figures come from what went out lately.
  async function reorder(root, ctx) {
    const BASE = '#/keszlet/utanrendeles';
    const lead = ctx.query.get('szallitas') || '7';
    const cover = ctx.query.get('fedezet') || '30';
    const days = ctx.query.get('napok') || '30';
    const all = ctx.query.get('mind') === '1';
    const d = await api.get('/api/portal/stock', { days, lead, cover });
    const rows = d.articles.filter((a) => all || a.suggest > 0)
      .sort((x, y) => (x.days_left ?? 1e9) - (y.days_left ?? 1e9) || x.sku.localeCompare(y.sku));
    const columns = [
      { key: 'sku', label: 'Cikkszám', render: article },
      { key: 'name', label: 'Megnevezés' },
      { key: 'free', label: 'Szabad', align: 'num', render: (a) => fmt.int(a.free) },
      { key: 'incoming', label: 'Betárolás alatt', align: 'num', render: (a) => blank0(a.incoming) },
      { key: 'shipped', label: `Kiment (${d.days} nap)`, align: 'num', render: (a) => blank0(a.shipped) },
      { key: 'daily', label: 'Napi fogyás', align: 'num', render: (a) => (a.daily ? fmt.num(a.daily, a.daily < 1 ? 2 : 1) : '') },
      { key: 'days_left', label: 'Elég (nap)', align: 'num', render: daysLeft },
      { key: 'runs_out', label: 'Elfogy', render: (a) => (a.runs_out && a.days_left <= 365 ? fmt.date(a.runs_out) : '') },
      { key: 'alert_qty', label: 'Küszöb', align: 'num', render: (a) => (a.alert_qty == null ? '' : fmt.int(a.alert_qty)) },
      { key: 'suggest', label: 'Javasolt rendelés (db)', align: 'num', render: (a) => (a.suggest ? html`<b>${fmt.int(a.suggest)}</b>` : '') },
      { key: 'box_qty', label: 'Doboz', align: 'num', render: (a) => (a.box_qty > 1 && a.suggest ? `${fmt.int(a.suggest / a.box_qty)} × ${fmt.int(a.box_qty)}` : '') },
      { key: 'state', label: 'Állapot', render: stateChip },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Utánrendelés', crumb: { href: '#/keszlet', label: 'Készlet' }, actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters>
        ${ui.field({ name: 'szallitas', label: 'Beszállítói átfutás (nap)', type: 'number', int: true, min: 0, value: lead })}
        ${ui.field({ name: 'fedezet', label: 'Utána elég legyen (nap)', type: 'number', int: true, min: 0, value: cover })}
        ${ui.field({ name: 'napok', label: 'Fogyás ennyi napból', type: 'select', value: days, options: [['7', '7 nap'], ['30', '30 nap'], ['90', '90 nap'], ['365', '365 nap']] })}
        ${ui.field({ name: 'mind', label: 'Minden cikk', type: 'checkbox', value: all })}
        ${ui.searchButtons(lead !== '7' || cover !== '30' || days !== '30' || all ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Utánrendelés', rows, columns, rowHref: (a) => `#/torzsadatok/cikkek/${a.product_id}`, empty: 'Most nincs mit utánrendelni: a szabad és a betárolás alatti készlet kitart.' })}
      <p class="small muted list-note">Javasolt rendelés: a napi fogyás × (átfutás + fedezet napjai), legalább a cikknél beállított küszöb, levonva a szabad és a betárolás alatti készletet; dobozos cikknél egész dobozra kerekítve. A fogyás a feladott rendelésekből számol.</p>`);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      FL.go(`${BASE}${FL.qs({ szallitas: f.szallitas.value !== '7' ? f.szallitas.value : '', fedezet: f.fedezet.value !== '30' ? f.fedezet.value : '', napok: f.napok.value !== '30' ? f.napok.value : '', mind: f.mind.checked ? '1' : '' })}`);
    });
    ui.bind(root, { export: () => ui.exportCsv('utanrendeles', columns, rows) });
  }

  FL.view('stock', {
    async render(root, ctx) {
      root.classList.add('list-page');
      const [section] = ctx.params;
      if (FL.role() === 'client') return section === 'utanrendeles' ? reorder(root, ctx) : portalStock(root, ctx);
      if (section === 'szkennelesek') return scans(root, ctx);
      return stock(root, ctx);
    },
  });
})();
