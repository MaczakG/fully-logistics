/* Rendelések (docs/specifikacio.md 4., MR1-MR4) and the webshop connections they come from.
   #/rendelesek            the list (status, client, ship date), a manual order for the shift lead;
                           on the client portal its own orders of every status (period, courier,
                           parcel number), and a new order of its own
   #/rendelesek/<id>       lines with their reservations (which location, how many, LOT), the
                           history, the parcels; re-check the stock, cancel
   #/beallitasok/webshopok the webshop connections (MR1): credentials, settings, test, import now */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const BASE = '#/rendelesek';

  const carrierName = (c) => (c ? FL.state.meta.carriers[c] || c : '');

  /* ---------------------------------------------------------------- list */
  const isPortal = () => FL.role() === 'client';

  async function list(root, ctx) {
    if (isPortal()) return portalList(root, ctx);
    root.classList.add('list-page');
    const q = ctx.query.get('q') || '';
    const status = ctx.query.get('status') || 'open'; // only the open ones; the rest in Rendeléstörténet
    const client = ctx.query.get('client_id') || '';
    const day = ctx.query.get('ship_date') || '';
    const [{ items }, clients, drafts] = await Promise.all([api.get('/api/orders', { q, status, client_id: client, ship_date: day }), ui.clientOptions(),
      FL.isLead() && status === 'open' && !day ? api.get('/api/drafts', { kind: 'order' }) : { items: [] }]);
    const statuses = FL.state.meta.statuses.order;
    // the drafts (no number yet) on top, narrowed by the same search
    const hit = (d) => (!client || String(d.client_id) === client) && (!q || [d.data.external_number, d.data.customer_name, d.data.city].some((t) => String(t || '').toLowerCase().includes(q.toLowerCase())));
    const draftRows = drafts.items.filter(hit).map((d) => ({ draft: d, external_number: d.data.external_number, client_name: d.client_name || '-', customer_name: d.data.customer_name, city: d.data.city,
      carrier: d.data.carrier, pieces: (d.data.lines || []).reduce((n, l) => n + (Number(l.qty) || 0), 0), created_at: d.updated_at }));
    const hrefOf = (o) => (o.draft ? `${BASE}?piszkozat=${o.draft.id}` : `${BASE}/${o.id}`);
    const columns = [
      { key: 'number', label: 'Szám', render: (o) => html`<a href="${hrefOf(o)}">${o.draft ? ui.draftChip() : o.number}</a>` },
      { key: 'external_number', label: 'Webshop szám' },
      { key: 'client_name', label: 'Ügyfél' },
      { key: 'customer_name', label: 'Vásárló' },
      { key: 'city', label: 'Város' },
      { key: 'carrier', label: 'Futár', render: (o) => carrierName(o.carrier) },
      { key: 'pieces', label: 'Db', align: 'num', render: (o) => fmt.int(o.pieces) },
      { key: 'status', label: 'Állapot', render: (o) => (o.draft ? 'Sorszám nélkül' : FL.status('order', o.status)) },
      { key: 'ship_date', label: 'Feladás napja', render: (o) => (o.ship_date ? fmt.date(o.ship_date) : '') },
      { key: 'created_at', label: 'Beérkezett', render: (o) => fmt.dateTime(o.created_at) },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Rendelések', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=R">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="or-q">Keresés</label><input class="input" id="or-q" name="q" type="search" value="${q}" placeholder="Szám, webshop szám, vásárló, város" autocomplete="off"></div>
        ${ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: client, placeholder: 'Mind', options: clients })}
        ${ui.field({ name: 'status', label: 'Állapot', type: 'select', value: status === 'open' ? '' : status, placeholder: 'Mind', options: Object.entries(statuses).filter(([k]) => !['shipped', 'cancelled'].includes(k)).map(([k, s]) => [k, s.label]) })}
        ${ui.field({ name: 'ship_date', label: 'Feladás napja', type: 'date', value: day })}
        ${ui.searchButtons(q || status !== 'open' || client || day ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Rendelések', rows: [...draftRows, ...items], columns, rowHref: hrefOf, empty: 'Nincs a szűrésnek megfelelő rendelés.' })}`);
    ui.enableRowLinks(root);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      FL.go(`${BASE}${FL.qs({ q: f.q.value.trim(), client_id: f.client_id.value, status: f.status.value, ship_date: f.ship_date.value })}`);
    });
    ui.bind(root, { export: () => ui.exportCsv('rendelesek', columns, items) });
    const draft = await ui.draftOf(ctx);
    if (draft) FL.actions.newOrder(draft);
    return null;
  }

  // The client portal: its own orders of every status, the ones not sent yet first. Its drafts on
  // top; a row opens the order (its lines, parcels and parcel numbers, history).
  async function portalList(root, ctx) {
    root.classList.add('list-page');
    const f = Object.fromEntries(['q', 'status', 'carrier', 'from', 'to'].map((k) => [k, ctx.query.get(k) || '']));
    const filtered = Object.values(f).some(Boolean);
    const [{ items }, drafts] = await Promise.all([api.get('/api/orders', { ...f, status: f.status || 'all' }),
      !f.status || f.status === 'open' ? api.get('/api/drafts', { kind: 'order' }) : { items: [] }]);
    const statuses = FL.state.meta.statuses.order;
    const hit = (d) => (!f.carrier || d.data.carrier === f.carrier) && (!f.q || [d.data.external_number, d.data.customer_name, d.data.city].some((t) => String(t || '').toLowerCase().includes(f.q.toLowerCase())));
    const draftRows = drafts.items.filter(hit).map((d) => ({ draft: d, external_number: d.data.external_number, customer_name: d.data.customer_name, city: d.data.city,
      carrier: d.data.carrier, cod_amount: Number(d.data.cod_amount) || 0, pieces: (d.data.lines || []).reduce((n, l) => n + (Number(l.qty) || 0), 0), created_at: d.updated_at }));
    const hrefOf = (o) => (o.draft ? `${BASE}?piszkozat=${o.draft.id}` : `${BASE}/${o.id}`);
    const columns = [
      { key: 'number', label: 'Szám', render: (o) => html`<a href="${hrefOf(o)}">${o.draft ? ui.draftChip() : o.number}</a>` },
      { key: 'external_number', label: 'Webshop szám' },
      { key: 'customer_name', label: 'Vásárló' },
      { key: 'city', label: 'Város' },
      { key: 'carrier', label: 'Futár', render: (o) => carrierName(o.carrier) },
      { key: 'tracking', label: 'Csomagszám', cls: 'cap-m', render: (o) => (o.tracking ? html`<span class="mono">${o.tracking}</span>` : '') },
      { key: 'cod_amount', label: 'Utánvét', align: 'num', render: (o) => (o.cod_amount ? fmt.money(o.cod_amount) : '') },
      { key: 'pieces', label: 'Db', align: 'num', render: (o) => fmt.int(o.pieces) },
      { key: 'status', label: 'Állapot', render: (o) => (o.draft ? 'Sorszám nélkül' : FL.status('order', o.status)) },
      { key: 'created_at', label: 'Beérkezett', render: (o) => fmt.dateTime(o.created_at) },
      { key: 'shipped_at', label: 'Feladva', render: (o) => (o.shipped_at ? fmt.date(o.shipped_at) : '') },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Rendelések', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="or-q">Keresés</label><input class="input" id="or-q" name="q" type="search" value="${f.q}" placeholder="Szám, webshop szám, vásárló, város, csomagszám" autocomplete="off"></div>
        ${ui.field({ name: 'status', label: 'Állapot', type: 'select', value: f.status, placeholder: 'Mind', options: [['open', 'Még nem feladott'], ...Object.entries(statuses).map(([k, s]) => [k, s.label])] })}
        ${ui.field({ name: 'carrier', label: 'Futár', type: 'select', value: f.carrier, placeholder: 'Mind', options: Object.entries(FL.state.meta.carriers) })}
        ${ui.field({ name: 'from', label: 'Beérkezett ettől', type: 'date', value: f.from })}
        ${ui.field({ name: 'to', label: 'Eddig', type: 'date', value: f.to })}
        ${ui.searchButtons(filtered ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Rendelések', rows: [...draftRows, ...items], columns, rowHref: hrefOf, empty: 'Nincs a szűrésnek megfelelő rendelés.' })}`);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const t = e.target;
      FL.go(`${BASE}${FL.qs({ q: t.q.value.trim(), status: t.status.value, carrier: t.carrier.value, from: t.from.value, to: t.to.value })}`);
    });
    ui.bind(root, { export: () => ui.exportCsv('rendelesek', columns, items) });
    const draft = await ui.draftOf(ctx);
    if (draft) FL.actions.newOrder(draft);
    return null;
  }

  // A manual order: when the webshop cannot send it (the shift lead types it in); on the client
  // portal the client's own order (a phone or B2B order, not from the webshop). Also on the taskbar.
  FL.actions = FL.actions || {};
  // A draft (piszkozat) opens in the same dialog: saved without a number, finalized here.
  FL.actions.newOrder = async (draft = null) => manualOrder(isPortal() ? null : await ui.clientOptions(), draft);
  const ORDER_FIELDS = ['external_number', 'customer_name', 'company', 'zip', 'city', 'address', 'phone', 'email', 'carrier', 'pickup_point', 'cod_amount', 'note'];
  async function manualOrder(clients, draft) {
    const data = (draft && draft.data) || {};
    const blank = () => ({ product: null, text: '', qty: '' });
    const lines = Array.isArray(data.lines) && data.lines.length ? data.lines.map((l) => ({ ...blank(), ...l })) : [blank()];
    // the portal orders for its own client: no client to choose
    const own = !clients;
    let clientId = own ? String(FL.state.me.user.client.id) : draft && draft.client_id ? String(draft.client_id) : '';
    const val = (k) => (data[k] == null ? '' : data[k]);
    const row = (l, i) => html`<tr>
      <td class="et-n muted">${i + 1}.</td>
      <td>${ui.field({ name: `p_${i}`, label: 'Cikk', type: 'search', value: l.text, placeholder: clientId ? 'Cikkszám, név vagy vonalkód' : 'Előbb válassz ügyfelet' })}</td>
      <td>${ui.field({ name: `q_${i}`, label: 'Db', type: 'number', int: true, min: 1, value: l.qty })}</td>
      <td><button class="btn btn--ghost btn--icon" type="button" data-drop="${i}" aria-label="Sor törlése" ${lines.length === 1 ? 'disabled' : ''}>${FL.icon('trash')}</button></td>
    </tr>`;
    // the draft's content: the fields as typed, the lines with something in them
    const collect = (form) => {
      if (dlg.keep) dlg.keep();
      const out = {};
      for (const k of ORDER_FIELDS) out[k] = form.elements[k] ? form.elements[k].value : '';
      return { client_id: clientId, data: { ...out, lines: lines.filter((l) => l.text.trim() || l.qty) } };
    };
    const dlg = ui.dialog({
      title: draft ? 'Rendelés piszkozat' : own ? 'Új megrendelés' : 'Kézi rendelés',
      size: 'wide',
      submitLabel: 'Véglegesítés',
      footNote: 'Sorszámot (R-...) a véglegesítéskor kap; addig piszkozatként menthető és törölhető.',
      actions: ui.draftActions({ kind: 'order', draft, collect }),
      body: html`${ui.notice(own ? 'A webshopból érkező rendeléseket nem kell itt felvenni, azok maguktól beérkeznek. Itt a webshopon kívüli rendelést adhatod fel (telefonos, viszonteladói, mintaküldés).'
        : 'A rendelések a webshopból érkeznek automatikusan. Kézzel csak akkor rögzíts, ha a webshop nem tudja elküldeni.', 'info')}
        <div class="form-grid">
          ${own ? '' : ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', required: true, placeholder: 'Válassz', options: clients, value: clientId })}
          ${ui.field({ name: 'external_number', label: own ? 'Saját rendelésszám' : 'Webshop rendelésszám', optional: true, value: val('external_number') })}
          ${ui.field({ name: 'customer_name', label: 'Vásárló neve', required: true, value: val('customer_name') })}
          ${ui.field({ name: 'company', label: 'Cégnév', optional: true, value: val('company') })}
          ${ui.field({ name: 'zip', label: 'Irányítószám', required: true, value: val('zip') })}
          ${ui.field({ name: 'city', label: 'Város', required: true, value: val('city') })}
          ${ui.field({ name: 'address', label: 'Cím', required: true, span: 2, value: val('address') })}
          ${ui.field({ name: 'phone', label: 'Telefon', optional: true, value: val('phone') })}
          ${ui.field({ name: 'email', label: 'E-mail', type: 'email', optional: true, value: val('email') })}
          ${ui.field({ name: 'carrier', label: 'Futár', type: 'select', required: true, placeholder: 'Válassz', options: Object.entries(FL.state.meta.carriers), value: val('carrier') })}
          ${ui.field({ name: 'pickup_point', label: 'Átvevőpont azonosító', optional: true, value: val('pickup_point') })}
          ${ui.field({ name: 'cod_amount', label: 'Utánvét (Ft)', type: 'number', min: 0, optional: true, value: val('cod_amount') })}
          ${ui.field({ name: 'note', label: 'Megjegyzés', type: 'textarea', rows: 2, optional: true, span: 'all', value: val('note') })}
        </div>
        <h3>Tételek</h3><div class="entry-lines" data-lines></div>
        <button class="btn" type="button" data-add>${FL.icon('plus')}Új sor</button>`,
      onOpen: (api2) => {
        const form = api2.form;
        const box = form.querySelector('[data-lines]');
        // the values typed so far, before a redraw
        const keep = () => lines.forEach((l, i) => {
          if (!form.elements[`p_${i}`]) return;
          l.text = form.elements[`p_${i}`].value;
          l.qty = form.elements[`q_${i}`].value;
        });
        const draw = (focus) => {
          box.innerHTML = String(html`<table class="table entry-table"><thead><tr><th class="et-n">#</th><th>Cikk</th><th class="num et-qty">Db</th><th class="et-del"></th></tr></thead>
            <tbody>${lines.map(row)}</tbody></table>`);
          lines.forEach((l, i) => {
            const input = box.querySelector(`[name="p_${i}"]`);
            input.disabled = !clientId;
            ui.autocomplete(input, {
              source: async (q) => (clientId ? (await api.get('/api/products/find', { client_id: clientId, q })).items : []),
              label: (p) => `${p.sku} ${p.name}`,
              sub: (p) => p.codes || '',
              onSelect: (p) => { keep(); l.product = p; l.text = `${p.sku} ${p.name}`; draw(`[name="q_${i}"]`); },
            });
            input.addEventListener('input', () => { l.product = null; });
          });
          box.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', () => { keep(); lines.splice(Number(b.dataset.drop), 1); draw(); }));
          if (focus) { const el = box.querySelector(focus); if (el) el.focus(); }
        };
        if (form.client_id) form.client_id.addEventListener('change', (e) => {
          keep();
          clientId = e.target.value;
          lines.forEach((l) => { l.product = null; l.text = ''; });
          draw();
        });
        form.querySelector('[data-add]').addEventListener('click', () => { keep(); lines.push(blank()); draw(`[name="p_${lines.length - 1}"]`); });
        api2.keep = keep;
        draw();
      },
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        dlg.keep();
        if (!clientId) throw new FL.ApiError(400, 'bad_request', 'Válassz ügyfelet.', { client_id: 'Válassz ügyfelet.' });
        const fields = {};
        const todo = [];
        for (const [i, l] of lines.entries()) {
          if (!l.text.trim() && !l.qty) continue;
          if (!l.product && l.text.trim()) l.product = await FL.productFromText(Number(clientId), l.text);
          if (!l.product) { fields[`p_${i}`] = 'Válassz cikket a listából.'; continue; }
          if (!(Number(l.qty) >= 1)) fields[`q_${i}`] = 'Kötelező.';
          todo.push(l);
        }
        if (Object.keys(fields).length) throw new FL.ApiError(400, 'bad_request', 'Ellenőrizd a megjelölt tételeket.', fields);
        const body = { client_id: Number(clientId), draft_id: draft ? draft.id : null, lines: todo.map((l) => ({ product_id: l.product.id, qty: Number(l.qty) })) };
        for (const k of ORDER_FIELDS) body[k] = v[k] ?? '';
        body.cod_amount = v.cod_amount || 0;
        const o = await api.post('/api/orders', body);
        ui.toast(`${o.number} rögzítve: ${FL.statusLabel('order', o.status)}.`, 'ok');
        return o;
      },
    });
    const res = await dlg.done;
    if (res && res.draft) ui.afterDraft(BASE);
    else if (res && res.id) FL.go(`${BASE}/${res.id}`);
    else if (draft) history.replaceState(null, '', BASE);
  }

  /* ---------------------------------------------------------------- detail */
  async function detail(root, id) {
    const [o, reqs] = await Promise.all([api.get(`/api/orders/${id}`), api.get('/api/requests', { order_id: id, status: 'all' })]);
    const lead = FL.isLead();
    const portal = isPortal(); // the client: no storage places, no warehouse staff names
    // A line can be reserved on several locations: one entry per location, one below the other, in
    // the location, quantity (and LOT) columns alike.
    const each = (l, fn) => html`${l.reservations.map((r) => html`<div>${fn(r)}</div>`)}`;
    const lots = o.lines.some((l) => l.reservations.some((r) => r.lot || r.expiry));
    const lineCols = [
      { key: 'name', label: 'Cikk', render: (l) => `${l.sku} ${l.name}` },
      { key: 'qty', label: 'Rendelt', align: 'num', render: (l) => fmt.int(l.qty) },
      ...(portal ? [{ key: 'reserved', label: 'Foglalva', align: 'num', render: (l) => fmt.int(l.reservations.reduce((n, r) => n + r.qty, 0)) }] : [
        { key: 'location', label: 'Foglalási hely', render: (l) => each(l, (r) => r.location) },
        { key: 'reserved', label: 'Foglalt db', align: 'num', render: (l) => each(l, (r) => fmt.int(r.qty)) }]),
      ...(lots ? [{ key: 'lot', label: 'LOT / lejárat', render: (l) => each(l, (r) => [r.lot, r.expiry && fmt.date(r.expiry)].filter(Boolean).join(' · ') || '-') }] : []),
      { key: 'picked_qty', label: 'Kiszedve', align: 'num', render: (l) => fmt.int(l.picked_qty) },
      { key: 'packed_qty', label: 'Csomagolva', align: 'num', render: (l) => fmt.int(l.packed_qty) },
    ];
    const eventCols = [
      { key: 'at', label: 'Mikor', render: (e) => fmt.dateTime(e.at) },
      { key: 'text', label: 'Esemény' },
      ...(portal ? [] : [{ key: 'user_name', label: 'Ki', render: (e) => e.user_name || 'Rendszer' }]),
    ];
    const pkgCols = [
      { key: 'seq', label: 'Csomag', render: (p) => `${p.seq}.` },
      { key: 'carrier', label: 'Futár', render: (p) => carrierName(p.carrier) },
      { key: 'tracking_number', label: 'Csomagszám' },
      { key: 'weight_g', label: 'Súly', align: 'num', render: (p) => (p.weight_g ? fmt.kg(p.weight_g / 1000) : '') },
      ...(portal ? [] : [{ key: 'label_id', label: 'Címke', render: (p) => (p.label_id ? html`<a href="${api.documentUrl(p.label_id, true)}" target="_blank" rel="noopener">PDF</a>` : '') }]),
    ];
    const canCancel = lead && !['shipped', 'cancelled'].includes(o.status);
    root.innerHTML = String(html`
      ${ui.pageHead({ title: `${o.number} · ${o.customer_name}`, crumb: { href: BASE, label: 'Rendelések' }, actions: html`
        ${lead && o.status === 'shortage' ? html`<button class="btn" type="button" data-action="allocate">${FL.icon('arrow-clockwise')}Készlet újraellenőrzése</button>` : ''}
        ${canCancel ? html`<button class="btn btn--danger" type="button" data-action="cancel">${FL.icon('x')}Rendelés törlése</button>` : ''}
        ${portal && o.status !== 'cancelled' ? html`<button class="btn" type="button" data-action="request">${FL.icon('paper-plane-tilt')}Kérés a rendelésről</button>` : ''}` })}
      <section class="panel">${ui.facts([
        { label: 'Állapot', value: FL.status('order', o.status) },
        ...(portal ? [] : [{ label: 'Ügyfél', value: o.client_name }]),
        { label: 'Forrás', value: o.source === 'manual' ? 'Kézi rögzítés' : html`${o.platform || o.source}${o.external_number ? ` · ${o.external_number}` : ''}` },
        { label: 'Vásárló', value: [o.customer_name, o.company].filter(Boolean).join(', ') },
        { label: 'Cím', value: [o.zip, o.city, o.address].filter(Boolean).join(' ') },
        { label: 'Elérhetőség', value: [o.phone, o.email].filter(Boolean).join(' · ') || '-' },
        { label: 'Futár', value: [carrierName(o.carrier), o.service, o.pickup_point && `átvevőpont: ${o.pickup_point}`].filter(Boolean).join(' · ') || '-' },
        ...(o.cod_amount ? [{ label: 'Utánvét', value: fmt.money(o.cod_amount) }] : []),
        { label: 'Feladás napja', value: fmt.date(o.ship_date) },
        ...(o.shipped_at ? [{ label: 'Feladva', value: fmt.dateTime(o.shipped_at) }] : []),
        ...(o.note ? [{ label: 'Megjegyzés', value: o.note }] : []),
      ])}</section>
      ${ui.tabPanels([
        { key: 'lines', label: 'Tételek', count: o.lines.length, body: ui.table({ caption: 'Tételek', rows: o.lines, columns: lineCols }) },
        ...(o.packages.length ? [{ key: 'packages', label: 'Csomagok', count: o.packages.length, body: ui.table({ caption: 'Csomagok', rows: o.packages, columns: pkgCols }) }] : []),
        ...(reqs.items.length ? [{ key: 'requests', label: 'Kérések', count: reqs.items.length, body: FL.requestsTable(reqs.items) }] : []),
        { key: 'events', label: 'Előzmények', count: o.events.length, body: ui.table({ caption: 'Előzmények', rows: o.events, columns: eventCols }) },
      ], 'A rendelés listái')}`);
    ui.bind(root, {
      // the client's instruction about this order (a new address, cash on delivery, a call back ...)
      request: () => FL.actions.newRequest({ order_id: o.id, order_number: o.number, client_id: o.client_id }),
      allocate: async (el) => ui.run(el, async () => {
        const r = await api.post(`/api/orders/${o.id}/allocate`);
        ui.toast(r.status === 'pickable' ? 'A készlet lefoglalva, a rendelés kiszedhető.' : 'Még mindig nincs elég készlet.', r.status === 'pickable' ? 'ok' : 'info');
        FL.reload();
      }),
      cancel: () => ui.dialog({
        title: `${o.number} törlése`,
        size: 'narrow',
        submitLabel: 'Törlés',
        submitTone: 'danger',
        body: html`<p>${['received', 'shortage', 'pickable'].includes(o.status) ? 'A foglalás felszabadul.' : 'A rendelés már kiszedés alatt van: a kiszedett árut vissza kell tárolni (teendő készül róla).'}</p>
          ${ui.field({ name: 'reason', label: 'Miért?', type: 'textarea', rows: 2, required: true })}`,
        onSubmit: async (form) => {
          await api.post(`/api/orders/${o.id}/cancel`, ui.formValues(form));
          ui.toast('A rendelés törölve.', 'ok');
          FL.reload();
        },
      }),
    });
    return null;
  }

  FL.view('orders', {
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? detail(root, Number(id)) : list(root, ctx);
    },
  });

  /* ---------------------------------------------------------------- webshop connections */
  // Inputs from the platform's field definitions: credentials "cred_<key>", settings "set_<key>".
  function platformFields(def, conn) {
    if (!def) return '';
    const masked = conn ? conn.credentials || {} : {};
    const settings = conn ? conn.settings || {} : {};
    const creds = (def.credentialFields || []).map((f) => {
      const saved = masked[f.key];
      const t = String(f.type || 'password').toLowerCase();
      if (t === 'select') return ui.field({ name: `cred_${f.key}`, label: f.label, type: 'select', options: f.options || [], required: !!f.required && !saved, placeholder: saved ? 'Mentett érték megtartása' : 'Válassz', hint: f.help || '' });
      return ui.field({ name: `cred_${f.key}`, label: f.label, type: ['text', 'url', 'email'].includes(t) ? 'text' : 'password', required: !!f.required && !saved, optional: !f.required,
        placeholder: saved ? `Mentve: ${saved}` : '', hint: [saved ? 'Hagyd üresen, ha nem változik.' : '', f.help || ''].filter(Boolean).join(' '), attrs: 'autocomplete="new-password" spellcheck="false"' });
    });
    const setting = (f) => {
      const value = settings[f.key] !== undefined ? settings[f.key] : f.default;
      const t = String(f.type || 'text').toLowerCase();
      const common = { name: `set_${f.key}`, label: f.label, required: !!f.required, optional: !f.required && t !== 'checkbox', hint: f.help || '', value };
      if (t === 'checkbox') return ui.field({ ...common, type: 'checkbox', span: 'all' });
      if (t === 'select') return ui.field({ ...common, type: 'select', options: f.options || [], placeholder: f.required ? undefined : 'Nincs megadva' });
      if (t === 'number') return ui.field({ ...common, type: 'number' });
      return ui.field({ ...common, type: 'text', span: 'all' });
    };
    // what goes back to the shop in a part of its own (also on the client's page, Webshop card)
    const fields = def.settingFields || [];
    const sets = fields.filter((f) => !f.feedback).map(setting);
    const back = fields.filter((f) => f.feedback).map(setting);
    return html`${creds.length ? html`<section class="form-section"><h3>Hozzáférési adatok</h3><p class="small muted">Titkosítva tároljuk, és nem küldjük vissza a böngészőbe.</p><div class="form-grid form-grid--rows">${creds}</div></section>` : ''}
      ${sets.length ? html`<section class="form-section"><h3>Beállítások</h3><div class="form-grid form-grid--rows">${sets}</div></section>` : ''}
      ${back.length ? html`<section class="form-section"><h3>Visszajelzés a webshopba</h3><p class="small muted">Mit írunk vissza a rendelésre a webshopban a kiszedés indulásakor, csomagoláskor és feladáskor. Az ügyfél adatlapján, a Webshop kártyán is módosítható.</p><div class="form-grid form-grid--rows">${back}</div></section>` : ''}`;
  }

  function connectionDialog(defs, clients, conn) {
    let def = conn ? defs.find((d) => d.code === conn.platform) : defs[0];
    ui.dialog({
      title: conn ? `${conn.platform_name}: ${conn.client_name}` : 'Új webshop kapcsolat',
      size: 'wide',
      submitLabel: conn ? 'Mentés' : 'Kapcsolat felvétele',
      body: html`<div class="form-grid">
          ${conn ? '' : ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', required: true, placeholder: 'Válassz', options: clients })}
          ${conn ? '' : ui.field({ name: 'platform', label: 'Platform', type: 'select', options: defs.map((d) => [d.code, d.name]), value: def.code, required: true })}
          ${ui.field({ name: 'shop_url', label: 'Webshop címe', value: conn ? conn.shop_url : '', required: true, placeholder: 'https://bolt.hu', attrs: 'inputmode="url" spellcheck="false"' })}
          ${ui.field({ name: 'active', label: 'Aktív (a rendelések 10 percenként érkeznek)', type: 'checkbox', value: conn ? conn.active : true, span: 'all' })}
        </div><div data-platform-fields>${platformFields(def, conn)}</div>`,
      onOpen: ({ form }) => {
        const sel = form.querySelector('[name="platform"]');
        if (sel) sel.addEventListener('change', () => { def = defs.find((d) => d.code === sel.value); form.querySelector('[data-platform-fields]').innerHTML = String(platformFields(def, null)); });
      },
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        const body = { shop_url: v.shop_url, active: v.active, credentials: {}, settings: {} };
        if (!conn) Object.assign(body, { platform: v.platform, client_id: Number(v.client_id) || null });
        for (const [k, val] of Object.entries(v)) {
          if (k.startsWith('cred_')) { if (val !== '') body.credentials[k.slice(5)] = val; } else if (k.startsWith('set_')) body.settings[k.slice(4)] = val;
        }
        if (conn && !Object.keys(body.credentials).length) delete body.credentials;
        if (conn) await api.patch(`/api/webshops/${conn.id}`, body);
        else await api.post('/api/webshops', body);
        ui.toast(conn ? 'Webshop kapcsolat mentve.' : 'Webshop kapcsolat felvéve. Teszteld a kapcsolatot.', 'ok');
        FL.reload();
      },
    });
  }

  FL.settingsSection('webshopok', async (root) => {
    root.classList.add('list-page');
    const [d, clients] = await Promise.all([api.get('/api/webshops'), ui.clientOptions()]);
    const columns = [
      { key: 'client_name', label: 'Ügyfél', render: (c) => html`<button class="link-btn" type="button" data-action="edit" data-id="${c.id}">${c.client_name}</button>` },
      { key: 'platform_name', label: 'Platform' },
      { key: 'shop_url', label: 'Webshop' },
      { key: 'active', label: 'Állapot', render: (c) => (c.active ? 'Aktív' : 'Kikapcsolva') },
      { key: 'last_sync_at', label: 'Utolsó szinkron', render: (c) => (c.last_sync_at ? fmt.dateTime(c.last_sync_at) : 'Még nem volt') },
      { key: 'pending', label: 'Nem importálható', align: 'num', render: (c) => (c.pending ? html`<button class="link-btn" type="button" data-action="pending" data-id="${c.id}">${fmt.int(c.pending)}</button>` : '') },
      { key: 'last_error', label: 'Hiba', render: (c) => c.credentials_error || c.last_error },
      { key: 'act', label: '', cls: 'w-actions', render: (c) => html`<button class="btn btn--sm" type="button" data-action="test" data-id="${c.id}">Teszt</button>
        <button class="btn btn--sm" type="button" data-action="sync" data-id="${c.id}" ${c.active ? '' : 'disabled'}>Szinkron most</button>
        <button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del" data-id="${c.id}" aria-label="Törlés">${FL.icon('trash')}</button>` },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Webshop kapcsolatok', actions: html`<button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új kapcsolat</button>` })}
      ${ui.notice('A rendelések a webshopokból API-n érkeznek, 10 percenként (MR1). Feladáskor a csomagszám és az állapot visszamegy a webshopba (CS8); ha a kapcsolatnál be van állítva, a kiszedés indulásakor és csomagoláskor is.', 'info')}
      ${ui.table({ caption: 'Webshop kapcsolatok', rows: d.items, columns, empty: 'Még nincs webshop kapcsolat.' })}`);
    const byId = (el) => d.items.find((c) => c.id === Number(el.dataset.id));
    ui.bind(root, {
      new: () => connectionDialog(d.platforms, clients, null),
      edit: (el) => connectionDialog(d.platforms, clients, byId(el)),
      test: (el) => ui.run(el, async () => {
        const r = await api.post(`/api/webshops/${el.dataset.id}/test`);
        ui.toast(r.result.message, r.result.ok ? 'ok' : 'error');
      }),
      sync: (el) => ui.run(el, async () => {
        const r = (await api.post(`/api/webshops/${el.dataset.id}/sync`)).result;
        ui.toast(`${r.imported} új rendelés${r.cancelled ? `, ${r.cancelled} törölve` : ''}${r.errors.length ? `. Hiba: ${r.errors[0]}` : '.'}`, r.errors.length ? 'error' : 'ok');
        FL.reload();
      }),
      pending: async (el) => {
        const { items } = await api.get(`/api/webshops/${el.dataset.id}/pending`);
        ui.dialog({
          title: 'Nem importálható rendelések', size: 'wide', hideSubmit: true, cancelLabel: 'Bezárás',
          body: html`<p class="muted">Ezeket a rendszer újrapróbálja; legtöbbször egy hiányzó cikk felvétele megoldja.</p>${ui.table({ caption: 'Nem importálható', rows: items, columns: [
            { key: 'external_number', label: 'Rendelés' }, { key: 'error', label: 'Hiba' }, { key: 'attempts', label: 'Próbálkozás', align: 'num' },
            { key: 'first_seen_at', label: 'Először', render: (x) => fmt.dateTime(x.first_seen_at) }] })}`,
        });
      },
      del: async (el) => {
        const c = byId(el);
        if (!(await ui.confirm({ title: 'Kapcsolat törlése', text: `${c.platform_name}: ${c.shop_url}. A már beérkezett rendelések megmaradnak.`, confirmLabel: 'Törlés', tone: 'danger' }))) return;
        await api.del(`/api/webshops/${c.id}`);
        FL.reload();
      },
    });
    return null;
  });
})();
