/* Törzsadatok (#/torzsadatok/...): Ügyfelek, Cikkek (codes, photo, weight, storage mode, pallet
   quantity, pick face minimum and refill), Helyek (bulk, labels), Csomagolóanyagok
   (docs/specifikacio.md 9.). The shift lead and the administrator edit them. */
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
      { key: 'code', label: 'Kód', render: (c) => html`<button class="link-btn mono" type="button" data-action="edit" data-id="${c.id}">${c.code}</button>` },
      { key: 'name', label: 'Név' },
      { key: 'email', label: 'Értesítési e-mail' },
      { key: 'track_lot', label: 'LOT', render: (c) => yes(c.track_lot) },
      { key: 'track_expiry', label: 'Lejárat', render: (c) => yes(c.track_expiry) },
      { key: 'track_serial', label: 'Sorozatszám', render: (c) => yes(c.track_serial) },
      { key: 'products', label: 'Cikkek', align: 'r', cls: 'num', render: (c) => fmt.int(c.products) },
      { key: 'active', label: 'Állapot', render: (c) => (c.active ? 'Aktív' : 'Inaktív') },
    ];
    const dialog = (c) => ui.dialog({
      title: c ? c.name : 'Új ügyfél',
      submitLabel: 'Mentés',
      body: html`<div class="form-grid">
        ${ui.field({ name: 'code', label: 'Kód', type: 'code', required: true, value: c ? c.code : '' })}
        ${ui.field({ name: 'name', label: 'Név', required: true, value: c ? c.name : '' })}
        ${ui.field({ name: 'email', label: 'Értesítési e-mail', type: 'email', optional: true, value: c ? c.email : '', hint: 'Ide megy az átvételi és a visszáru értesítő.' })}
        ${ui.field({ name: 'phone', label: 'Telefon', optional: true, value: c ? c.phone : '' })}
        ${ui.field({ name: 'track_lot', label: 'LOT kezelés (átvételkor bekérjük)', type: 'checkbox', value: c ? c.track_lot : false, span: 'all' })}
        ${ui.field({ name: 'track_expiry', label: 'Lejárat kezelés (átvételkor bekérjük, FEFO foglalás)', type: 'checkbox', value: c ? c.track_expiry : false, span: 'all' })}
        ${ui.field({ name: 'track_serial', label: 'Sorozatszám kezelés', type: 'checkbox', value: c ? c.track_serial : false, span: 'all' })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: c ? c.active : true, span: 'all' })}
        ${ui.field({ name: 'notes', label: 'Megjegyzés', type: 'textarea', rows: 2, optional: true, value: c ? c.notes : '', span: 'all' })}
      </div>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        if (c) await api.patch(`/api/clients/${c.id}`, v); else await api.post('/api/clients', v);
        ui.toast('Ügyfél mentve.', 'ok');
        FL.reload();
      },
    });
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Ügyfelek', actions: html`${exportBtn}<button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új ügyfél</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="cl-q">Keresés</label><input class="input" id="cl-q" name="q" type="search" value="${q}" placeholder="Kód vagy név" autocomplete="off"></div>
        ${ui.searchButtons(q ? { href: `${BASE}/ugyfelek` } : {})}
      </form>
      ${ui.table({ caption: 'Ügyfelek', rows: items, columns, empty: 'Még nincs ügyfél.' })}`);
    search(root, `${BASE}/ugyfelek`, ['q']);
    ui.bind(root, {
      new: () => dialog(null),
      edit: (el) => dialog(items.find((c) => c.id === Number(el.dataset.id))),
      export: () => ui.exportCsv('ugyfelek', columns, items),
    });
  }

  /* ------------------------------------------------------------ Cikkek */
  const gram = (g) => (g == null ? '' : `${fmt.int(g)} g`);
  async function productDialog(id, clientOptions) {
    const p = id ? await api.get(`/api/products/${id}`) : null;
    const meta = FL.state.meta;
    const dlg = ui.dialog({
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
        ${p ? '' : ui.field({ name: 'barcode', label: 'Vonalkód (EAN)', optional: true, hint: 'Üresen: EAN nélküli cikk, saját kispolcra kerül.' })}
        ${p ? '' : ui.field({ name: 'barcode_type', label: 'Kódtípus', type: 'select', value: 'EAN-13', options: meta.barcodeTypes.map((t) => [t, t]) })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: p ? p.active : true, span: 'all' })}
      </div>
      ${p ? html`<section class="panel"><h2>Fotó</h2>
          <div class="hh-row">${FL.hh ? FL.hh.photo(p.photo_id, p.name) : ''}<input type="file" accept="image/jpeg,image/png,image/webp" data-photo>
            <button class="btn btn--sm" type="button" data-upload>${FL.icon('upload-simple')}Feltöltés</button></div></section>
        <section class="panel"><h2>Vonalkódok</h2>
          ${p.barcodes.length ? html`<table class="table"><thead><tr><th>Kód</th><th>Típus</th><th>Felvéve</th><th></th></tr></thead><tbody>
            ${p.barcodes.map((b) => html`<tr><td class="mono">${b.code}</td><td>${b.type}</td><td>${fmt.dateTime(b.created_at)}</td>
              <td class="w-actions"><button class="btn btn--sm btn--ghost btn--icon" type="button" data-del-code="${b.id}" aria-label="${b.code} törlése">${FL.icon('trash')}</button></td></tr>`)}
          </tbody></table>` : html`<p class="muted">Nincs kódja: EAN nélküli cikk, dedikált kispolcra kerül, a raktáros név vagy cikkszám alapján keresi.</p>`}
          <div class="toolbar"><div class="field"><label for="bc-new">Új kód</label><input class="input mono" id="bc-new" data-new-code autocomplete="off"></div>
            <div class="field"><label for="bc-type">Típus</label><select class="select" id="bc-type" data-new-type>${ui.options(meta.barcodeTypes.map((t) => [t, t]), 'EAN-13')}</select></div>
            <div class="actions toolbar__buttons"><button class="btn" type="button" data-add-code>${FL.icon('plus')}Kód hozzáadása</button></div></div>
        </section>` : ''}`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        for (const k of ['weight_g', 'pallet_qty', 'pickface_min', 'pickface_refill']) if (v[k] === undefined) v[k] = null;
        if (p) await api.patch(`/api/products/${p.id}`, v);
        else {
          v.client_id = Number(v.client_id);
          if (!v.barcode) delete v.barcode;
          await api.post('/api/products', v);
        }
        ui.toast('Cikk mentve.', 'ok');
        FL.reload();
      },
    });
    if (!p) return;
    const f = dlg.form;
    f.addEventListener('click', async (e) => {
      const after = () => { dlg.close(); productDialog(p.id, clientOptions); };
      if (e.target.closest('[data-add-code]')) {
        await ui.run(e.target.closest('button'), async () => {
          await api.post(`/api/products/${p.id}/barcodes`, { code: f.querySelector('[data-new-code]').value.trim(), type: f.querySelector('[data-new-type]').value });
          ui.toast('Kód hozzáadva.', 'ok');
          after();
        });
      }
      const del = e.target.closest('[data-del-code]');
      if (del && await ui.confirm({ title: 'Kód törlése', text: 'Törlöd ezt a kódot a cikkről?', confirmLabel: 'Törlés', tone: 'danger' })) {
        await ui.run(del, async () => { await api.del(`/api/barcodes/${del.dataset.delCode}`); after(); });
      }
      if (e.target.closest('[data-upload]')) {
        const file = f.querySelector('[data-photo]').files[0];
        if (!file) { ui.toast('Válassz képet.', 'error'); return; }
        await ui.run(e.target.closest('button'), async () => { await api.upload(`/api/products/${p.id}/photo`, file); ui.toast('Fotó feltöltve.', 'ok'); after(); });
      }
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
      { key: 'sku', label: 'Cikkszám', render: (p) => html`<button class="link-btn mono" type="button" data-action="edit" data-id="${p.id}">${p.sku}</button>` },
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
      ${ui.table({ caption: 'Cikkek', rows: items, columns, empty: 'Nincs a szűrésnek megfelelő cikk.' })}`);
    search(root, `${BASE}/cikkek`, ['q', 'client_id', 'no_weight']);
    ui.bind(root, {
      new: () => productDialog(null, clientOptions),
      edit: (el) => productDialog(Number(el.dataset.id), clientOptions),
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
      root.classList.add('list-page');
      const [section] = ctx.params;
      if (section === 'cikkek') return products(root, ctx);
      if (section === 'helyek') return locations(root, ctx);
      if (section === 'csomagoloanyagok') return packaging(root, ctx);
      return clients(root, ctx);
    },
  });
})();
