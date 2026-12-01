/* Törzsadatok (#/torzsadatok/...): Ügyfelek, Cikkek (codes, photo, weight, storage mode, pallet
   quantity, pick face minimum and refill), Helyek (bulk, labels), Csomagolóanyagok
   (docs/specifikacio.md 9.). The shift lead and the administrator edit them. An article and a
   client open as their own page (#/torzsadatok/cikkek/12, #/torzsadatok/ugyfelek/101): the photo
   or the client's mark top left, the data beside it, under them what belongs to it. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const BASE = '#/torzsadatok';
  const yes = (b) => (b ? 'igen' : '');
  const exportBtn = html`<button class="btn" type="button" data-action="export">${FL.icon('download-simple')}Exportálás</button>`;

  function search(root, base, keys) {
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      FL.go(`${base}${FL.qs(Object.fromEntries(keys.map((k) => [k, f[k].value.trim()])))}`);
    });
  }

  /* ------------------------------------------------------------ Ügyfelek */
  async function clients(root, ctx) {
    const q = ctx.query.get('q') || '';
    const { items } = await api.get('/api/clients', { q });
    const columns = [
      { key: 'code', label: 'Kód', render: (c) => html`<a class="mono" href="${BASE}/ugyfelek/${c.id}">${c.code}</a>` },
      { key: 'name', label: 'Név' },
      { key: 'email', label: 'Értesítési e-mail' },
      { key: 'track_lot', label: 'LOT', render: (c) => yes(c.track_lot) },
      { key: 'track_expiry', label: 'Lejárat', render: (c) => yes(c.track_expiry) },
      { key: 'track_serial', label: 'Sorozatszám', render: (c) => yes(c.track_serial) },
      { key: 'products', label: 'Cikkek', align: 'r', cls: 'num', render: (c) => fmt.int(c.products) },
      { key: 'active', label: 'Állapot', render: (c) => (c.active ? 'Aktív' : 'Inaktív') },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Ügyfelek', actions: html`${exportBtn}<button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új ügyfél</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="cl-q">Keresés</label><input class="input" id="cl-q" name="q" type="search" value="${q}" placeholder="Kód vagy név" autocomplete="off"></div>
        ${ui.searchButtons(q ? { href: `${BASE}/ugyfelek` } : {})}
      </form>
      ${ui.table({ caption: 'Ügyfelek', rows: items, columns, rowHref: (c) => `${BASE}/ugyfelek/${c.id}`, empty: 'Még nincs ügyfél.' })}`);
    search(root, `${BASE}/ugyfelek`, ['q']);
    ui.enableRowLinks(root);
    ui.bind(root, {
      new: () => clientDialog(),
      export: () => ui.exportCsv('ugyfelek', columns, items),
    });
  }

  // The client's settings: the same fields in the new-client dialog and on the Adatok tab.
  const clientFields = (c) => html`<div class="form-grid">
    ${ui.field({ name: 'code', label: 'Kód', type: 'code', required: true, value: c ? c.code : '' })}
    ${ui.field({ name: 'name', label: 'Név', required: true, value: c ? c.name : '' })}
    ${ui.field({ name: 'email', label: 'Értesítési e-mail', type: 'email', optional: true, value: c ? c.email : '', hint: 'Ide megy az átvételi és a visszáru értesítő.' })}
    ${ui.field({ name: 'phone', label: 'Telefon', optional: true, value: c ? c.phone : '' })}
    ${ui.field({ name: 'track_lot', label: 'LOT kezelés (átvételkor bekérjük)', type: 'checkbox', value: c ? c.track_lot : false, span: 'all' })}
    ${ui.field({ name: 'track_expiry', label: 'Lejárat kezelés (átvételkor bekérjük, FEFO foglalás)', type: 'checkbox', value: c ? c.track_expiry : false, span: 'all' })}
    ${ui.field({ name: 'track_serial', label: 'Sorozatszám kezelés', type: 'checkbox', value: c ? c.track_serial : false, span: 'all' })}
    ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: c ? c.active : true, span: 'all' })}
    ${ui.field({ name: 'notes', label: 'Megjegyzés', type: 'textarea', rows: 2, optional: true, value: c ? c.notes : '', span: 'all' })}
  </div>`;

  function clientDialog() {
    return ui.dialog({
      title: 'Új ügyfél',
      submitLabel: 'Mentés',
      body: clientFields(null),
      onSubmit: async (form) => {
        const made = await api.post('/api/clients', ui.formValues(form));
        ui.toast('Ügyfél mentve.', 'ok');
        FL.go(`${BASE}/ugyfelek/${made.id}`);
      },
    });
  }

  // The client's page: the header (its code as its mark, the name, the state), under it two tabs:
  // Adatok (its settings, edited in place) and Tarifák (its prices and its own items).
  async function clientPage(root, id, tab) {
    const [c, extra] = await Promise.all([api.get(`/api/clients/${id}`),
      tab === 'tarifak' ? api.get(`/api/clients/${id}/tariffs`) : tab === 'ertesitesek' ? api.get(`/api/clients/${id}/notifications`) : null]);
    const href = `${BASE}/ugyfelek/${id}`;
    const formId = { tarifak: 'tf-form', ertesitesek: 'nt-form' }[tab] || 'cl-form';
    root.innerHTML = String(html`
      ${ui.pageHead({ title: c.name, crumb: { href: `${BASE}/ugyfelek`, label: 'Ügyfelek' }, actions: html`
        ${tab === 'tarifak' ? html`<button class="btn" type="button" data-action="new-item">${FL.icon('plus')}Egyedi tétel</button>` : ''}
        <button class="btn btn--primary" type="submit" form="${formId}">${FL.icon('check')}Mentés</button>` })}
      <section class="profile profile--compact">
        <div class="profile__media profile__media--mark" aria-hidden="true">${c.code}</div>
        <div class="profile__body">
          <div class="profile__name"><h2>${c.name}</h2><span class="mono muted">${c.code}</span><span class="chip" data-tone="${c.active ? 'ok' : 'neutral'}">${c.active ? 'Aktív' : 'Inaktív'}</span></div>
          <p class="muted small">${[c.email, c.phone, `${fmt.int(c.products)} cikk`].filter(Boolean).join(' · ')}</p>
        </div>
      </section>
      ${ui.tabs([{ key: 'adatok', label: 'Adatok', href }, { key: 'tarifak', label: 'Tarifák', href: `${href}/tarifak` },
        { key: 'ertesitesek', label: 'Értesítések', href: `${href}/ertesitesek` }], tab, 'Az ügyfél adatai')}
      ${tab === 'tarifak' ? tariffTab(c, extra) : tab === 'ertesitesek' ? notificationTab(c, extra) : html`<form class="form" id="cl-form" novalidate>${clientFields(c)}</form>`}`);
    if (tab === 'tarifak') return bindTariffs(root, c);
    if (tab === 'ertesitesek') return bindNotifications(root, c);
    const form = root.querySelector('#cl-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = root.querySelector('[form="cl-form"]');
      btn.setAttribute('aria-busy', 'true');
      try {
        await api.patch(`/api/clients/${c.id}`, ui.formValues(form));
        ui.toast('Ügyfél mentve.', 'ok');
        FL.reload();
      } catch (err) { ui.showErrors(form, err); } finally { btn.removeAttribute('aria-busy'); }
    });
    return null;
  }

  // Tarifák: a table per group (the item, its price, its unit; empty: no price agreed), then the
  // client's own items.
  function tariffTab(c, t) {
    const meta = FL.state.meta;
    const groups = [...new Set(meta.tariffs.map((x) => x.group))];
    const priceCols = [
      { key: 'label', label: 'Tétel' },
      { key: 'value', label: 'Ár', cls: 'w-price', render: (x) => html`<input class="input input--num" name="${x.key}" type="number" min="0" ${x.pct ? FL.raw('max="100"') : ''} step="any"
        inputmode="decimal" aria-label="${x.label}" value="${t.values[x.key] ?? ''}">` },
      { key: 'unit', label: 'Egység', cls: 'muted' },
    ];
    const itemCols = [
      { key: 'name', label: 'Megnevezés', render: (x) => html`<button class="link-btn" type="button" data-action="edit-item" data-id="${x.id}" data-row-open>${x.name}</button>` },
      { key: 'kind', label: 'Típus', render: (x) => meta.tariffItemKinds[x.kind] },
      { key: 'price', label: 'Ár', align: 'num', render: (x) => `${fmt.num(x.price, Number.isInteger(x.price) ? 0 : 2)} Ft` },
      { key: 'unit', label: 'Egység', render: (x) => (x.kind === 'monthly' ? 'hó' : x.unit) },
      { key: 'active', label: 'Állapot', render: (x) => (x.active ? 'Aktív' : 'Inaktív') },
    ];
    return html`<form class="form" id="tf-form" novalidate>
        ${groups.map((g) => html`<section class="panel"><h2>${g}</h2>${ui.table({ caption: g, rows: meta.tariffs.filter((x) => x.group === g), columns: priceCols, cls: 'tariff-table' })}</section>`)}
      </form>
      <section class="panel"><h2>Egyedi tételek</h2>${ui.table({ caption: 'Egyedi tételek', rows: t.items, columns: itemCols, empty: 'Nincs egyedi tétel. Az Egyedi tétel gombbal vehetsz fel havi díjat vagy egységáras munkát.' })}</section>`;
  }

  // Értesítések: one row per notification: on or off, how often, in which format, at what hour,
  // the threshold where there is one, to whom (empty: the client's notification e-mail); a report
  // can be downloaded as a sample or sent right away.
  function notificationTab(c, d) {
    const meta = FL.state.meta;
    const hours = Array.from({ length: 24 }, (_, h) => [h, `${String(h).padStart(2, '0')}:00`]);
    const sel = (name, value, options) => html`<select class="select" name="${name}">${ui.options(options, value)}</select>`;
    const rows = d.items.map((s) => ({ ...s, def: meta.notifications.find((n) => n.kind === s.kind) }));
    const columns = [
      { key: 'enabled', label: 'Be', cls: 'w-check', render: (s) => html`<input type="checkbox" name="${s.kind}.enabled" aria-label="${s.def.label}" ${s.enabled ? FL.raw('checked') : ''}>` },
      { key: 'label', label: 'Értesítés', cls: 'nt-what', render: (s) => html`<b>${s.def.label}</b> <span class="muted">${s.def.text}</span>` },
      { key: 'frequency', label: 'Gyakoriság', cls: 'nt-field', render: (s) => (s.def.event ? 'Azonnal'
        : sel(`${s.kind}.frequency`, s.frequency, s.def.frequencies.map((f) => [f, meta.frequencies[f]]))) },
      { key: 'format', label: 'Formátum', cls: 'nt-field nt-narrow', render: (s) => (s.def.event ? 'E-mail' : sel(`${s.kind}.format`, s.format, s.def.formats.map((f) => [f, meta.reportFormats[f]]))) },
      { key: 'hour', label: 'Időpont', cls: 'nt-field nt-narrow', render: (s) => (s.def.event ? '' : sel(`${s.kind}.hour`, s.hour, hours)) },
      { key: 'threshold', label: 'Küszöb', cls: 'nt-field nt-narrow', render: (s) => (s.def.threshold ? html`<input class="input input--num" type="number" min="1" step="1" name="${s.kind}.threshold" value="${s.threshold ?? ''}"
        ${s.def.threshold.optional ? FL.raw('placeholder="csak cikk"') : ''} aria-label="${s.def.threshold.label}" title="${s.def.threshold.label}${s.def.threshold.optional ? ': üresen csak a cikknél beállított küszöb számít' : ''}">` : '') },
      { key: 'recipients', label: 'Címzettek', cls: 'nt-field nt-wide', render: (s) => html`<input class="input" type="text" name="${s.kind}.recipients" value="${s.recipients}" placeholder="${d.client_email || 'nincs e-mail cím'}" aria-label="Címzettek: ${s.def.label}">` },
      { key: 'act', label: '', cls: 'w-actions', render: (s) => (s.def.event ? '' : html`<a class="btn btn--sm" href="/api/clients/${c.id}/notifications/${s.kind}/sample" title="A jelentés, ahogy most kimenne">${FL.icon('download-simple')}Minta</a>
        <button class="btn btn--sm btn--icon" type="button" data-action="send-now" data-kind="${s.kind}" aria-label="Küldés most" title="Küldés most">${FL.icon('paper-plane-tilt')}</button>`) },
    ];
    return html`${d.client_email ? '' : ui.notice('Az ügyfélnek nincs értesítési e-mail címe: add meg az Adatok fülön, vagy írj címzettet az értesítéshez.', 'warn')}
      <p class="small muted">A jelentések a megadott órában (budapesti idő) mennek ki: naponta, hetente hétfőn, havonta 1-jén; az üres jelentés (például ha nem volt feladás) nem megy ki. A címzett üresen az ügyfél értesítési e-mail címe (${d.client_email || 'nincs megadva'}); több címet vesszővel válassz el.</p>
      <form id="nt-form" novalidate>${ui.table({ caption: 'Értesítések', rows, columns, cls: 'nt-table' })}</form>`;
  }

  function bindNotifications(root, c) {
    const form = root.querySelector('#nt-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = root.querySelector('[form="nt-form"]');
      const get = (kind, k) => form.elements[`${kind}.${k}`];
      const items = FL.state.meta.notifications.map((n) => ({
        kind: n.kind,
        enabled: get(n.kind, 'enabled').checked,
        frequency: get(n.kind, 'frequency') ? get(n.kind, 'frequency').value : undefined,
        format: get(n.kind, 'format') ? get(n.kind, 'format').value : undefined,
        hour: get(n.kind, 'hour') ? Number(get(n.kind, 'hour').value) : undefined,
        threshold: get(n.kind, 'threshold') ? (get(n.kind, 'threshold').value === '' ? null : Number(get(n.kind, 'threshold').value)) : undefined,
        recipients: get(n.kind, 'recipients').value,
      }));
      btn.setAttribute('aria-busy', 'true');
      try {
        await api.put(`/api/clients/${c.id}/notifications`, { items });
        ui.toast('Értesítések mentve.', 'ok');
        FL.reload();
      } catch (err) { ui.showErrors(form, err); } finally { btn.removeAttribute('aria-busy'); }
    });
    ui.bind(root, {
      'send-now': async (el) => {
        const n = FL.state.meta.notifications.find((x) => x.kind === el.dataset.kind);
        if (!(await ui.confirm({ title: 'Küldés most', text: `A(z) ${n.label} most a kimenő e-mailek közé kerül a mentett beállításokkal.`, confirmLabel: 'Küldés' }))) return;
        await ui.run(el, async () => {
          const r = await api.post(`/api/clients/${c.id}/notifications/${n.kind}/send`, {});
          ui.toast(r.sent ? 'A jelentés a kimenő e-mailek közé került.' : 'Nincs címzett: a jelentés elkészült, de nem megy ki.', r.sent ? 'ok' : 'warn');
        });
      },
    });
    return null;
  }

  function bindTariffs(root, c) {
    const form = root.querySelector('#tf-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = root.querySelector('[form="tf-form"]');
      const values = Object.fromEntries([...form.querySelectorAll('input[name]')].map((i) => [i.name, i.value.trim() === '' ? null : Number(i.value)]));
      btn.setAttribute('aria-busy', 'true');
      try {
        await api.put(`/api/clients/${c.id}/tariffs`, values);
        ui.toast('Tarifák mentve.', 'ok');
        FL.reload();
      } catch (err) { ui.showErrors(form, err); } finally { btn.removeAttribute('aria-busy'); }
    });
    const itemDialog = (item) => ui.dialog({
      title: item ? item.name : 'Egyedi tétel',
      size: 'narrow',
      submitLabel: 'Mentés',
      body: html`<div class="form-grid">
        ${ui.field({ name: 'name', label: 'Megnevezés', required: true, value: item ? item.name : '', span: 'all', hint: 'Pl. szettképzés, átcímkézés, fotózás, raktári bérleti díj.' })}
        ${ui.field({ name: 'kind', label: 'Típus', type: 'select', value: item ? item.kind : 'per_unit', options: Object.entries(FL.state.meta.tariffItemKinds) })}
        ${ui.field({ name: 'price', label: 'Ár (Ft)', type: 'number', min: 0, required: true, value: item ? item.price : '' })}
        ${ui.field({ name: 'unit', label: 'Egység (egységárnál)', value: item ? item.unit : 'db', optional: true })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: item ? item.active : true, span: 'all' })}
      </div>
      ${item ? html`<p><button class="btn btn--danger btn--sm" type="button" data-del-item>${FL.icon('trash')}Tétel törlése</button></p>` : ''}`,
      onSubmit: async (f) => {
        const v = ui.formValues(f);
        v.price = Number(v.price);
        if (item) await api.patch(`/api/tariff-items/${item.id}`, v); else await api.post(`/api/clients/${c.id}/tariff-items`, v);
        ui.toast('Tétel mentve.', 'ok');
        FL.reload();
      },
    });
    ui.bind(root, {
      'new-item': () => itemDialog(null),
      'edit-item': async (el) => {
        const { items } = await api.get(`/api/clients/${c.id}/tariffs`);
        const item = items.find((x) => x.id === Number(el.dataset.id));
        const dlg = itemDialog(item);
        const del = dlg.form.querySelector('[data-del-item]');
        if (del) del.addEventListener('click', async () => {
          if (!(await ui.confirm({ title: 'Tétel törlése', text: `Törlöd: ${item.name}?`, confirmLabel: 'Törlés', tone: 'danger' }))) return;
          await api.del(`/api/tariff-items/${item.id}`);
          dlg.close();
          FL.reload();
        });
      },
    });
    return null;
  }

  /* ------------------------------------------------------------ Cikkek */
  const gram = (g) => (g == null ? '' : `${fmt.int(g)} g`);
  const photoUrl = (id) => `/api/documents/${id}?inline=1`;
  const thumb = (p) => (p.photo_id ? html`<span class="thumbs"><img src="${photoUrl(p.photo_id)}" alt="" loading="lazy"></span>` : '');
  async function productDialog(id, clientOptions) {
    const p = id ? await api.get(`/api/products/${id}`) : null;
    const meta = FL.state.meta;
    ui.dialog({
      title: p ? `${p.sku} ${p.name}` : 'Új cikk',
      size: 'wide',
      submitLabel: 'Mentés',
      body: html`<div class="form-grid">
        ${p ? html`<div class="field"><span class="field__label">Ügyfél</span><p>${p.client_name}</p></div>`
          : ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', required: true, placeholder: 'Válassz ügyfelet', options: clientOptions })}
        ${ui.field({ name: 'sku', label: 'Cikkszám', required: true, value: p ? p.sku : '' })}
        ${ui.field({ name: 'name', label: 'Megnevezés', required: true, value: p ? p.name : '', span: 2 })}
        ${ui.field({ name: 'storage_mode', label: 'Tárolási mód', type: 'select', value: p ? p.storage_mode : 'piece', options: Object.entries(meta.storageModes) })}
        ${ui.field({ name: 'weight_g', label: 'Súly (g/db)', type: 'number', int: true, min: 1, optional: true, value: p ? p.weight_g : '', hint: 'Ha üres, betárolás előtt le kell mérni.' })}
        ${ui.field({ name: 'pallet_qty', label: 'Teli raklap (db/raklap)', type: 'number', int: true, min: 1, optional: true, value: p ? p.pallet_qty : '' })}
        ${ui.field({ name: 'pickface_min', label: 'Kispolc minimum (db)', type: 'number', int: true, min: 0, optional: true, value: p ? p.pickface_min : '' })}
        ${ui.field({ name: 'pickface_refill', label: 'Kispolc feltöltési mennyiség (db)', type: 'number', int: true, min: 1, optional: true, value: p ? p.pickface_refill : '', hint: 'Ha nincs megadva, nincs automatikus utántöltés.' })}
        ${ui.field({ name: 'alert_qty', label: 'Értesítés, ha a szabad készlet ez alá esik (db)', type: 'number', int: true, min: 1, optional: true, value: p ? p.alert_qty : '',
          hint: 'Az ügyfél akkor kap értesítőt, ha be van kapcsolva neki a Fogyó készlet értesítés. Üresen az ügyfél alap küszöbe számít.' })}
        ${p ? '' : ui.field({ name: 'barcode', label: 'Vonalkód (EAN)', optional: true, hint: 'Üresen: EAN nélküli cikk, saját kispolcra kerül.' })}
        ${p ? '' : ui.field({ name: 'barcode_type', label: 'Kódtípus', type: 'select', value: 'EAN-13', options: meta.barcodeTypes.map((t) => [t, t]) })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: p ? p.active : true, span: 'all' })}
      </div>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        for (const k of ['weight_g', 'pallet_qty', 'pickface_min', 'pickface_refill', 'alert_qty']) if (v[k] === undefined) v[k] = null;
        if (p) { await api.patch(`/api/products/${p.id}`, v); FL.reload(); }
        else {
          v.client_id = Number(v.client_id);
          if (!v.barcode) delete v.barcode;
          const made = await api.post('/api/products', v);
          FL.go(`${BASE}/cikkek/${made.id}`);
        }
        ui.toast('Cikk mentve.', 'ok');
      },
    });
  }

  // The article's page: its photo top left, its data beside it; its stock by location, its codes
  // and its latest movements under them.
  async function productPage(root, id) {
    const [p, stock, moves] = await Promise.all([
      api.get(`/api/products/${id}`),
      api.get('/api/stock', { product_id: id }),
      api.get('/api/movements', { product_id: id }),
    ]);
    const meta = FL.state.meta;
    const reasons = meta.movementReasons || {};
    const total = stock.items.reduce((a, x) => a + x.qty, 0);
    const reserved = stock.items.reduce((a, x) => a + (x.reserved || 0), 0);
    const stockCols = [
      { key: 'location', label: 'Hely', render: (x) => html`<span class="mono">${x.location}</span>` },
      { key: 'location_kind', label: 'Helytípus', render: (x) => meta.locationKinds[x.location_kind] },
      { key: 'unit', label: 'Egység', render: (x) => (x.unit ? html`<span class="mono">${x.unit}</span>` : '') },
      { key: 'lot', label: 'LOT' },
      { key: 'expiry', label: 'Lejárat', render: (x) => (x.expiry ? fmt.date(x.expiry) : '') },
      { key: 'received_on', label: 'Beérkezett', render: (x) => fmt.date(x.received_on) },
      { key: 'qty', label: 'Mennyiség', align: 'r', cls: 'num', render: (x) => fmt.int(x.qty) },
      { key: 'reserved', label: 'Foglalt', align: 'r', cls: 'num', render: (x) => (x.reserved ? fmt.int(x.reserved) : '') },
      { key: 'status', label: 'Állapot', render: (x) => FL.status('stock', x.status) },
    ];
    const codeCols = [
      { key: 'code', label: 'Kód', render: (b) => html`<span class="mono">${b.code}</span>` },
      { key: 'type', label: 'Típus' },
      { key: 'created_at', label: 'Felvéve', render: (b) => fmt.dateTime(b.created_at) },
      { key: 'del', label: '', cls: 'w-actions', render: (b) => html`<button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del-code" data-id="${b.id}" aria-label="${b.code} törlése">${FL.icon('trash')}</button>` },
    ];
    const moveCols = [
      { key: 'at', label: 'Időpont', render: (m) => fmt.dateTime(m.at) },
      { key: 'reason', label: 'Mozgás', render: (m) => reasons[m.reason] || m.reason },
      { key: 'qty', label: 'Mennyiség', align: 'r', cls: 'num', render: (m) => fmt.int(m.qty) },
      { key: 'from_code', label: 'Honnan', render: (m) => html`<span class="mono">${m.from_code || ''}</span>` },
      { key: 'to_code', label: 'Hova', render: (m) => html`<span class="mono">${m.to_code || ''}</span>` },
      { key: 'unit', label: 'Egység', render: (m) => html`<span class="mono">${m.unit || ''}</span>` },
      { key: 'lot', label: 'LOT' },
      { key: 'user_name', label: 'Felhasználó' },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: `${p.sku} ${p.name}`, crumb: { href: `${BASE}/cikkek`, label: 'Cikkek' }, actions: html`
        <button class="btn" type="button" data-action="photo">${FL.icon('camera')}${p.photo_id ? 'Fotó cseréje' : 'Fotó feltöltése'}</button>
        <button class="btn btn--primary" type="button" data-action="edit">${FL.icon('pencil-simple')}Szerkesztés</button>` })}
      <section class="profile">
        ${p.photo_id ? html`<a class="profile__media" href="${photoUrl(p.photo_id)}" target="_blank" rel="noopener" title="A fotó teljes méretben"><img src="${photoUrl(p.photo_id)}" alt="${p.name}"></a>`
          : html`<button class="profile__media profile__media--empty" type="button" data-action="photo">${FL.icon('camera')}<span>Nincs fotó</span></button>`}
        <input type="file" accept="image/jpeg,image/png,image/webp" data-photo-file hidden>
        <div class="profile__body">
          <div class="profile__name"><h2>${p.name}</h2><span class="mono muted">${p.sku}</span><span class="chip" data-tone="${p.active ? 'ok' : 'neutral'}">${p.active ? 'Aktív' : 'Inaktív'}</span></div>
          ${ui.facts([
            { label: 'Ügyfél', value: html`<a href="${BASE}/ugyfelek/${p.client_id}">${p.client_name}</a> (${p.client_code})` },
            { label: 'Tárolási mód', value: meta.storageModes[p.storage_mode] },
            { label: 'Súly', value: p.weight_g == null ? html`<span class="chip" data-tone="warn">nincs, betárolás előtt le kell mérni</span>` : gram(p.weight_g) },
            { label: 'Vonalkód', value: p.barcodes.length ? html`<span class="mono">${p.barcodes.map((b) => b.code).join(', ')}</span>` : 'nincs, saját kispolcra kerül' },
            { label: 'Teli raklap', value: p.pallet_qty ? `${fmt.int(p.pallet_qty)} db` : '' },
            { label: 'Kispolc', value: p.pickfaces.length ? html`<span class="mono">${p.pickfaces.map((l) => l.code).join(', ')}</span>` : '' },
            { label: 'Kispolc minimum', value: p.pickface_min == null ? '' : `${fmt.int(p.pickface_min)} db` },
            { label: 'Feltöltési mennyiség', value: p.pickface_refill == null ? 'nincs automatikus utántöltés' : `${fmt.int(p.pickface_refill)} db` },
            { label: 'Fogyó készlet értesítés', value: p.alert_qty == null ? 'az ügyfél alap küszöbe' : `${fmt.int(p.alert_qty)} db alatt` },
            { label: 'Készlet', value: `${fmt.int(total)} db` },
            { label: 'Foglalt', value: `${fmt.int(reserved)} db` },
          ])}
        </div>
      </section>
      <section class="panel"><h2>Készlet helyenként</h2>${ui.table({ caption: 'Készlet helyenként', rows: stock.items, columns: stockCols, empty: 'Nincs készleten.' })}</section>
      <section class="panel"><h2>Vonalkódok</h2>
        ${ui.table({ caption: 'Vonalkódok', rows: p.barcodes, columns: codeCols, empty: 'Nincs kódja: EAN nélküli cikk, dedikált kispolcra kerül, a raktáros név vagy cikkszám alapján keresi.' })}
        <form class="toolbar" data-add-code>
          <div class="field"><label for="bc-new">Új kód</label><input class="input mono" id="bc-new" name="code" autocomplete="off" required></div>
          <div class="field"><label for="bc-type">Típus</label><select class="select" id="bc-type" name="type">${ui.options(meta.barcodeTypes.map((t) => [t, t]), 'EAN-13')}</select></div>
          <div class="actions toolbar__buttons"><button class="btn" type="submit">${FL.icon('plus')}Kód hozzáadása</button></div>
        </form></section>
      <section class="panel"><h2>Mozgások</h2>${ui.table({ caption: 'Mozgások', rows: moves.items.slice(0, 100), columns: moveCols, empty: 'Még nem mozgott.' })}
        ${moves.items.length > 100 ? html`<p class="small muted">A legutóbbi 100 mozgás a ${fmt.int(moves.items.length)}-ból.</p>` : ''}</section>`);
    const file = root.querySelector('[data-photo-file]');
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      try {
        await api.upload(`/api/products/${p.id}/photo`, file.files[0]);
        ui.toast('Fotó feltöltve.', 'ok');
        FL.reload();
      } catch (err) { ui.toast(err.message, 'error'); }
    });
    root.querySelector('[data-add-code]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      await ui.run(f.querySelector('[type="submit"]'), async () => {
        await api.post(`/api/products/${p.id}/barcodes`, { code: f.code.value.trim(), type: f.type.value });
        ui.toast('Kód hozzáadva.', 'ok');
        FL.reload();
      });
    });
    ui.bind(root, {
      edit: () => productDialog(p.id),
      photo: () => file.click(),
      'del-code': async (el) => {
        if (!(await ui.confirm({ title: 'Kód törlése', text: 'Törlöd ezt a kódot a cikkről?', confirmLabel: 'Törlés', tone: 'danger' }))) return;
        await ui.run(el, async () => { await api.del(`/api/barcodes/${el.dataset.id}`); FL.reload(); });
      },
    });
  }

  async function products(root, ctx) {
    const q = ctx.query.get('q') || '';
    const clientId = ctx.query.get('client_id') || '';
    const noWeight = ctx.query.get('no_weight') || '';
    const [{ items }, clientOptions] = await Promise.all([api.get('/api/products', { q, client_id: clientId, no_weight: noWeight }), ui.clientOptions()]);
    const modes = FL.state.meta.storageModes;
    const columns = [
      { key: 'client_code', label: 'Ügyfél' },
      { key: 'photo', label: '', cls: 'w-thumb', render: (p) => thumb(p) },
      { key: 'sku', label: 'Cikkszám', render: (p) => html`<a class="mono" href="${BASE}/cikkek/${p.id}">${p.sku}</a>` },
      { key: 'name', label: 'Megnevezés' },
      { key: 'codes', label: 'Vonalkód', render: (p) => html`<span class="mono">${p.codes || ''}</span>` },
      { key: 'storage_mode', label: 'Tárolási mód', render: (p) => modes[p.storage_mode] },
      { key: 'weight_g', label: 'Súly', align: 'r', cls: 'num', render: (p) => (p.weight_g == null ? html`<span class="chip" data-tone="warn">nincs</span>` : gram(p.weight_g)) },
      { key: 'pallet_qty', label: 'Teli raklap', align: 'r', cls: 'num', render: (p) => (p.pallet_qty ? fmt.int(p.pallet_qty) : '') },
      { key: 'pickface_min', label: 'Kispolc min.', align: 'r', cls: 'num', render: (p) => (p.pickface_min == null ? '' : fmt.int(p.pickface_min)) },
      { key: 'pickface_refill', label: 'Feltöltés', align: 'r', cls: 'num', render: (p) => (p.pickface_refill == null ? '' : fmt.int(p.pickface_refill)) },
      { key: 'on_hand', label: 'Készlet', align: 'r', cls: 'num', render: (p) => fmt.int(p.on_hand) },
      { key: 'active', label: 'Állapot', render: (p) => (p.active ? 'Aktív' : 'Inaktív') },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Cikkek', actions: html`${exportBtn}<button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új cikk</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="pr-q">Keresés</label><input class="input" id="pr-q" name="q" type="search" value="${q}" placeholder="Cikkszám, név vagy vonalkód" autocomplete="off"></div>
        ${ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: clientId, placeholder: 'Mind', options: clientOptions })}
        ${ui.field({ name: 'no_weight', label: 'Súly', type: 'select', value: noWeight, placeholder: 'Mind', options: [['1', 'Súly hiányzik']] })}
        ${ui.searchButtons(q || clientId || noWeight ? { href: `${BASE}/cikkek` } : {})}
      </form>
      ${ui.table({ caption: 'Cikkek', rows: items, columns, rowHref: (p) => `${BASE}/cikkek/${p.id}`, empty: 'Nincs a szűrésnek megfelelő cikk.' })}`);
    search(root, `${BASE}/cikkek`, ['q', 'client_id', 'no_weight']);
    ui.enableRowLinks(root);
    ui.bind(root, {
      new: () => productDialog(null, clientOptions),
      export: () => ui.exportCsv('cikkek', columns, items),
    });
  }

  /* ------------------------------------------------------------ Helyek */
  async function locations(root, ctx) {
    const q = ctx.query.get('q') || '';
    const kind = ctx.query.get('kind') || '';
    const { items } = await api.get('/api/locations', { q, kind });
    const kinds = FL.state.meta.locationKinds;
    const carriers = FL.state.meta.carriers;
    const sel = new Set();
    const columns = [
      { key: 'code', label: 'Kód', render: (l) => html`<button class="link-btn mono" type="button" data-action="edit" data-id="${l.id}">${l.code}</button>` },
      { key: 'zone', label: 'Zóna' },
      { key: 'kind', label: 'Típus', render: (l) => kinds[l.kind] },
      { key: 'product_name', label: 'Dedikált cikk', render: (l) => (l.product_id ? `${l.product_sku} ${l.product_name}` : '') },
      { key: 'carrier', label: 'Futár', render: (l) => carriers[l.carrier] || '' },
      { key: 'seq', label: 'Bejárási sorrend', align: 'r', cls: 'num', render: (l) => fmt.int(l.seq) },
      { key: 'pieces', label: 'Készlet (db)', align: 'r', cls: 'num', render: (l) => (l.pieces ? fmt.int(l.pieces) : '') },
      { key: 'active', label: 'Állapot', render: (l) => (l.active ? 'Aktív' : 'Inaktív') },
    ];
    const dialog = async (l) => {
      const prods = (await api.get('/api/products', { active: 1 })).items.filter((p) => !p.codes);
      ui.dialog({
        title: l ? l.code : 'Új hely',
        submitLabel: 'Mentés',
        body: html`<div class="form-grid">
          ${ui.field({ name: 'code', label: 'Kód', type: 'code', required: true, value: l ? l.code : '' })}
          ${ui.field({ name: 'zone', label: 'Zóna', optional: true, value: l ? l.zone : '' })}
          ${ui.field({ name: 'kind', label: 'Típus', type: 'select', required: true, value: l ? l.kind : 'shelf', options: Object.entries(kinds) })}
          ${ui.field({ name: 'seq', label: 'Bejárási sorrend', type: 'number', int: true, min: 0, value: l ? l.seq : 0 })}
          ${ui.field({ name: 'product_id', label: 'Dedikált cikk (EAN nélküli cikk kispolca)', type: 'select', value: l ? l.product_id : '', placeholder: 'Nincs', options: prods.map((p) => [p.id, `${p.client_code} ${p.sku} ${p.name}`]), span: 'all' })}
          ${ui.field({ name: 'carrier', label: 'Futár (kiadóhelynél)', type: 'select', value: l ? l.carrier : '', placeholder: 'Nincs', options: Object.entries(carriers) })}
          ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: l ? l.active : true, span: 'all' })}
        </div>`,
        onSubmit: async (form) => {
          const v = ui.formValues(form);
          v.product_id = v.product_id ? Number(v.product_id) : null;
          if (l) await api.patch(`/api/locations/${l.id}`, v); else await api.post('/api/locations', v);
          ui.toast('Hely mentve.', 'ok');
          FL.reload();
        },
      });
    };
    const bulk = () => ui.dialog({
      title: 'Helyek tömegesen',
      submitLabel: 'Létrehozás',
      body: html`<p class="muted">Kód: ELŐTAG-állvány-szint, pl. A-01-01 … A-10-05. A már létezők kimaradnak.</p><div class="form-grid">
        ${ui.field({ name: 'prefix', label: 'Előtag', type: 'code', required: true })}
        ${ui.field({ name: 'kind', label: 'Típus', type: 'select', value: 'shelf', options: Object.entries(kinds) })}
        ${ui.field({ name: 'rack_from', label: 'Állvány -tól', type: 'number', int: true, min: 1, value: 1 })}
        ${ui.field({ name: 'rack_to', label: 'Állvány -ig', type: 'number', int: true, min: 1, value: 10 })}
        ${ui.field({ name: 'level_from', label: 'Szint -tól', type: 'number', int: true, min: 1, value: 1 })}
        ${ui.field({ name: 'level_to', label: 'Szint -ig', type: 'number', int: true, min: 1, value: 4 })}
        ${ui.field({ name: 'zone', label: 'Zóna', optional: true, hint: 'Üresen az előtag.' })}
        ${ui.field({ name: 'seq_start', label: 'Bejárási sorrend kezdete', type: 'number', int: true, min: 0, value: 0 })}
      </div>`,
      onSubmit: async (form) => {
        const r = await api.post('/api/locations/bulk', ui.formValues(form));
        ui.toast(`${r.created} új hely${r.skipped.length ? `, ${r.skipped.length} már létezett` : ''}.`, 'ok');
        FL.reload();
      },
    });
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Helyek', actions: html`<button class="btn" type="button" data-action="labels">${FL.icon('printer')}Címkék nyomtatása</button>${exportBtn}
        <button class="btn" type="button" data-action="bulk">${FL.icon('stack')}Tömeges felvétel</button><button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új hely</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="lo-q">Keresés</label><input class="input" id="lo-q" name="q" type="search" value="${q}" placeholder="Kód vagy zóna" autocomplete="off"></div>
        ${ui.field({ name: 'kind', label: 'Típus', type: 'select', value: kind, placeholder: 'Mind', options: Object.entries(kinds) })}
        ${ui.searchButtons(q || kind ? { href: `${BASE}/helyek` } : {})}
      </form>
      ${ui.table({ caption: 'Helyek', rows: items, columns, selectable: true, selected: sel, empty: 'Nincs a szűrésnek megfelelő hely.' })}`);
    search(root, `${BASE}/helyek`, ['q', 'kind']);
    root.addEventListener('change', (e) => {
      if (e.target.matches('[data-action="select-row"]')) { const id = Number(e.target.dataset.id); e.target.checked ? sel.add(id) : sel.delete(id); }
      if (e.target.matches('[data-action="select-all"]')) {
        for (const l of items) e.target.checked ? sel.add(l.id) : sel.delete(l.id);
        root.querySelectorAll('[data-action="select-row"]').forEach((c) => { c.checked = e.target.checked; });
      }
    });
    ui.bind(root, {
      new: () => dialog(null),
      bulk,
      edit: (el) => dialog(items.find((l) => l.id === Number(el.dataset.id))),
      export: () => ui.exportCsv('helyek', columns, items),
      // the selected ones, or every listed one; a dedicated pick face shows its article's name (BT6)
      labels: () => ui.printLabels((sel.size ? items.filter((l) => sel.has(l.id)) : items)
        .map((l) => ({ code: l.code, title: l.product_id ? l.product_name : kinds[l.kind], lines: l.product_id ? [l.product_sku] : [] }))),
    });
  }

  /* ------------------------------------------------------------ Csomagolóanyagok */
  async function packaging(root) {
    const [{ items }, locs] = await Promise.all([api.get('/api/packaging'), api.get('/api/lookup/locations', { kind: 'packaging' })]);
    const kinds = FL.state.meta.packagingKinds;
    const columns = [
      { key: 'name', label: 'Megnevezés', render: (p) => html`<button class="link-btn" type="button" data-action="edit" data-id="${p.id}">${p.name}</button>` },
      { key: 'kind', label: 'Típus', render: (p) => kinds[p.kind] },
      { key: 'size', label: 'Méret' },
      { key: 'weight_g', label: 'Súly', align: 'r', cls: 'num', render: (p) => gram(p.weight_g) },
      { key: 'locations', label: 'Raktárhely', render: (p) => html`<span class="mono">${p.locations || ''}</span>` },
      { key: 'qty', label: 'Készlet', align: 'r', cls: 'num', render: (p) => fmt.int(p.qty) },
      { key: 'active', label: 'Állapot', render: (p) => (p.active ? 'Aktív' : 'Inaktív') },
      { key: 'act', label: '', cls: 'w-actions', render: (p) => html`<button class="btn btn--sm" type="button" data-action="stock" data-id="${p.id}">${FL.icon('map-pin')}Hely és készlet</button>` },
    ];
    const dialog = (p) => ui.dialog({
      title: p ? p.name : 'Új csomagolóanyag',
      size: 'narrow',
      submitLabel: 'Mentés',
      body: html`<div class="form-grid">
        ${ui.field({ name: 'name', label: 'Megnevezés', required: true, value: p ? p.name : '', span: 'all' })}
        ${ui.field({ name: 'kind', label: 'Típus', type: 'select', value: p ? p.kind : 'box', options: Object.entries(kinds) })}
        ${ui.field({ name: 'size', label: 'Méret', optional: true, value: p ? p.size : '', placeholder: '30x20x15' })}
        ${ui.field({ name: 'weight_g', label: 'Súly (g)', type: 'number', int: true, min: 0, value: p ? p.weight_g : 0, hint: 'A csomag súlyába beszámít (CS5).' })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: p ? p.active : true, span: 'all' })}
      </div>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        if (p) await api.patch(`/api/packaging/${p.id}`, v); else await api.post('/api/packaging', v);
        ui.toast('Csomagolóanyag mentve.', 'ok');
        FL.reload();
      },
    });
    const stockDialog = (p) => ui.dialog({
      title: `${p.name}: hely és készlet`,
      size: 'narrow',
      submitLabel: 'Mentés',
      body: html`<p class="muted">A csomagoló ennek a helynek a szkennelésével jelzi, melyik anyagot használta (CS5).</p>
        ${ui.field({ name: 'location_id', label: 'Csomagolóanyag-hely', type: 'select', required: true, placeholder: 'Válassz helyet', options: locs.items.map((l) => [l.id, l.code]) })}
        ${ui.field({ name: 'qty', label: 'Készlet ezen a helyen (db)', type: 'number', int: true, min: 0, required: true, value: 0 })}`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        await api.put(`/api/packaging/${p.id}/stock`, { location_id: Number(v.location_id), qty: v.qty });
        ui.toast('Mentve.', 'ok');
        FL.reload();
      },
    });
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Csomagolóanyagok', actions: html`${exportBtn}<button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új csomagolóanyag</button>` })}
      ${ui.table({ caption: 'Csomagolóanyagok', rows: items, columns, empty: 'Még nincs csomagolóanyag.' })}`);
    ui.bind(root, {
      new: () => dialog(null),
      edit: (el) => dialog(items.find((p) => p.id === Number(el.dataset.id))),
      stock: (el) => stockDialog(items.find((p) => p.id === Number(el.dataset.id))),
      export: () => ui.exportCsv('csomagoloanyagok', columns, items),
    });
  }

  FL.view('masterdata', {
    async render(root, ctx) {
      const [section, id] = ctx.params;
      if (section === 'cikkek' && id) return productPage(root, Number(id));
      if (section === 'ugyfelek' && id) return clientPage(root, Number(id), ['tarifak', 'ertesitesek'].includes(ctx.params[2]) ? ctx.params[2] : 'adatok');
      root.classList.add('list-page');
      if (section === 'cikkek') return products(root, ctx);
      if (section === 'helyek') return locations(root, ctx);
      if (section === 'csomagoloanyagok') return packaging(root, ctx);
      return clients(root, ctx);
    },
  });
})();
