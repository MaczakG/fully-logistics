/* Csomagolás és kiadás (docs/specifikacio.md 5., CS1-CS8).
   Kézi eszköz:
     #/kezi/csomagolas[/<order>]  scan the tote (CS1); every piece (CS2; without EAN chosen from the list
                                  with its photo); a mismatch goes to Teendők and back to picking (CS4); the
                                  packaging location (CS5), the weight is worked out; one order is one package,
                                  closed with every item in it; the courier label or parcel numbers typed in
                                  (CS6); the courier's dispatch location (CS7).
     #/kezi/atadas[/<courier>]    the parcels scanned at handover, the driver signs (CS7); shipped (CS8).
   Asztali nézet: #/atadasok the handover lists; Beállítások > Futárszolgálatok the courier accounts. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const HH = '#/kezi/csomagolas';
  const HO = '#/kezi/atadas';
  const STAFF = ['admin', 'shift_lead', 'operator'];
  const carrierName = (c) => FL.state.meta.carriers[c] || c || '';
  const kg = (g) => fmt.kg(g / 1000);
  const openPdf = (id) => window.open(api.documentUrl(id, true), '_blank', 'noopener');

  /* ---------------------------------------------------------------- packing */
  function hhStart(root) {
    root.innerHTML = String(FL.hh.step({
      code: 'CS1', title: 'Csomagolás', sub: 'Szkenneld be a rekeszt: megnyílik a rendelés.',
      body: html`${FL.hh.scan({ id: 'cs-tote', label: 'Rekesz', placeholder: 'Rekesz szkennelése' })}${FL.hh.msgBox()}`,
    }));
    FL.hh.bindScan(root, 'cs-tote', async (code) => {
      const d = await api.post('/api/packing/open', { code });
      FL.go(`${HH}/${d.id}`);
    });
    return null;
  }

  async function hhOrder(root, id) {
    let d = await api.get(`/api/packing/${id}`);
    let phase = 'items';
    let note = '';
    if (!['packing', 'packed'].includes(d.status)) { ui.toast(`A(z) ${d.number} nincs csomagolás alatt.`, 'info'); FL.go(HH); return null; }

    const open = () => d.packages.find((p) => !p.closed_at) || null;
    const current = () => {
      if (d.status === 'packed') return 'done';
      if (d.labelled) return 'dispatch';
      if (d.complete && !open() && d.packages.length) return 'label';
      return phase;
    };
    const head = () => html`<div class="hh-card"><div class="hh-row"><b>${d.number}</b><span>${carrierName(d.carrier)}</span></div>
      <span class="muted">${d.customer_name} · ${d.city}${d.totes.length ? ` · rekesz: ${d.totes.join(', ')}` : ''}</span></div>`;
    const lineList = () => html`<div class="hh-list">${d.lines.map((l) => html`<div class="hh-item hh-item--static">${FL.hh.photo(l.photo_id, l.name)}
      <span><b>${l.sku} ${l.name}</b><small>${fmt.int(l.packed_qty)} / ${fmt.int(l.qty)} db${l.weight_g ? '' : ' · súly hiányzik'}</small></span>
      ${l.packed_qty >= l.qty ? FL.icon('check-circle') : !l.has_barcode ? html`<button class="btn btn--sm" type="button" data-action="choose" data-id="${l.product_id}">Ez az</button>` : ''}</div>`)}</div>`;
    const pkgCard = (p) => html`<div class="hh-card ${p.closed_at ? '' : 'hh-card--target'}"><div class="hh-row"><b>${d.packages.length > 1 ? `${p.seq}. csomag` : 'Csomag'}</b>
        <span>${p.closed_at ? kg(p.weight_g) : 'nyitott'}</span></div>
      <small class="muted">${p.packaging || 'nincs doboz'}${p.filler ? ` + ${p.filler}` : ''}${p.tracking_number ? ` · ${p.tracking_number}` : ''}${p.overweight ? ` · túlsúlyos${p.weight_approved_at ? `, jóváhagyta: ${p.weight_approved_by_name || ''}` : ''}` : ''}</small>
      ${p.items.map((i) => html`<div class="hh-row"><span>${i.sku}</span><span>${fmt.int(i.qty)} db
        ${p.closed_at ? '' : html`<button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="unscan" data-sku="${i.sku}" aria-label="Egy darab ki">${FL.icon('minus')}</button>`}</span></div>`)}</div>`;

    const draw = () => {
      const step = current();
      const titles = { items: 'Termékek szkennelése', packaging: 'Csomagolóanyag', label: 'Futárcímke', dispatch: 'Kiadóhelyre', done: 'Kész' };
      const codes = { items: 'CS2', packaging: 'CS5', label: 'CS6', dispatch: 'CS7', done: 'CS7' };
      let body;
      if (step === 'items') {
        body = html`${FL.hh.scan({ id: 'cs-scan', label: 'Termék', placeholder: 'Termék EAN szkennelése' })}${FL.hh.msgBox()}
          ${lineList()}${d.packages.filter((p) => p.items.length || !p.closed_at).map(pkgCard)}
          <div class="hh-actions">
            <button class="btn" type="button" data-action="mismatch">${FL.icon('warning-circle')}Eltérés</button>
            <button class="btn btn--primary" type="button" data-action="topack" ${d.complete && open() && open().items.length ? '' : 'disabled'}>${FL.icon('package')}Csomag lezárása</button></div>`;
      } else if (step === 'packaging') {
        const p = open();
        body = html`${pkgCard(p)}<p>Szkenneld be a doboz vagy boríték helyét${p.packaging ? ', ha kell, a töltőanyagét is' : ''}. A súlyt a rendszer számolja.</p>
          ${FL.hh.scan({ id: 'cs-pack', label: 'Csomagolóanyag', placeholder: 'Csomagolóanyag helyének szkennelése' })}${FL.hh.msgBox()}
          <div class="hh-actions"><button class="btn" type="button" data-action="back">Vissza</button>
            <button class="btn btn--primary" type="button" data-action="close" ${p.packaging_id ? '' : 'disabled'}>${FL.icon('check')}Csomag kész</button></div>`;
      } else if (step === 'label' && d.approval_pending) {
        // over the courier's limit: the label waits for the approval (a to-do for those with the right)
        const heavy = d.packages.find((p) => p.overweight && !p.weight_approved_at);
        body = html`${d.packages.map(pkgCard)}
          <div class="hh-card hh-card--target"><p class="hh-big">Jóváhagyásra vár</p>
            <span>A csomag ${kg(heavy.weight_g)}, ${carrierName(d.carrier)} súlyhatára ${d.max_kg} kg. A futárcímke a jóváhagyás után készül: addig tedd félre a csomagot a rekesszel.</span></div>
          ${FL.can('packing.overweight') ? html`<button class="btn btn--primary hh-wide" type="button" data-action="approve">${FL.icon('check')}Jóváhagyás: mehet a futárnak</button>` : ''}
          <a class="btn hh-wide" href="${HH}">${FL.icon('package')}Következő rekesz</a>`;
      } else if (step === 'label') {
        body = html`${d.packages.map(pkgCard)}
          <button class="btn btn--primary hh-wide" type="button" data-action="label">${FL.icon('printer')}Futárcímke (${carrierName(d.carrier)})</button>
          <form class="hh-step" data-manual novalidate hidden><p class="muted">Ha a futár rendszere nem elérhető: írd be vagy szkenneld a csomagszámokat.</p>
            ${d.packages.map((p, i) => ui.field({ name: `n_${i}`, label: `${p.seq}. csomag csomagszáma`, required: true }))}
            <button class="btn" type="submit">${FL.icon('check')}Csomagszámok mentése</button></form>
          <button class="link-btn" type="button" data-action="manual">Csomagszám kézzel</button>`;
      } else if (step === 'dispatch') {
        body = html`${d.packages.map(pkgCard)}
          ${d.packages[0] && d.packages[0].label_id ? html`<button class="btn" type="button" data-action="print" data-id="${d.packages[0].label_id}">${FL.icon('printer')}Címke újranyomtatása</button>` : ''}
          <div class="hh-card hh-card--target"><span class="muted">Vidd ide és szkenneld be</span><p class="hh-big">${d.dispatch_location || `${carrierName(d.carrier)} kiadóhely`}</p></div>
          ${FL.hh.scan({ id: 'cs-disp', label: 'Kiadóhely', placeholder: 'Kiadóhely szkennelése' })}${FL.hh.msgBox()}`;
      } else {
        body = html`<div class="hh-card hh-card--target"><p class="hh-big">Csomagolva</p><span>${d.packages.length} csomag a(z) ${d.packages[0].location} helyen, átadásra vár.</span></div>
          <a class="btn btn--primary hh-wide" href="${HH}">${FL.icon('package')}Következő rekesz</a>`;
      }
      root.innerHTML = String(FL.hh.step({ code: codes[step], title: titles[step], body: html`${head()}${note ? ui.notice(note, 'warn') : ''}${body}` }));
      note = '';
      if (step === 'items') FL.hh.bindScan(root, 'cs-scan', async (code) => { d = await api.post(`/api/packing/${d.id}/scan`, { code }); draw(); });
      if (step === 'packaging') FL.hh.bindScan(root, 'cs-pack', async (code) => { d = await api.post(`/api/packing/${d.id}/packaging`, { code }); note = d.warning || ''; draw(); });
      if (step === 'dispatch') FL.hh.bindScan(root, 'cs-disp', async (code) => { d = await api.post(`/api/packing/${d.id}/dispatch`, { code }); draw(); });
      const manual = root.querySelector('[data-manual]');
      if (manual) {
        manual.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            d = await api.post(`/api/packing/${d.id}/tracking`, { numbers: d.packages.map((p, i) => manual[`n_${i}`].value.trim()) });
            draw();
          } catch (err) {
            ui.showErrors(manual, err);
          }
        });
      }
    };

    const run = (fn) => async (el) => {
      try {
        await fn(el);
        draw();
      } catch (err) {
        ui.toast(err.message, 'error');
        if (navigator.vibrate) navigator.vibrate(200);
      }
    };
    ui.bind(root, {
      choose: run(async (el) => { d = await api.post(`/api/packing/${d.id}/choose`, { product_id: Number(el.dataset.id) }); }),
      unscan: run(async (el) => { d = await api.post(`/api/packing/${d.id}/unscan`, { product_id: d.lines.find((l) => l.sku === el.dataset.sku).product_id }); }),
      topack: () => { phase = 'packaging'; draw(); },
      back: () => { phase = 'items'; draw(); },
      close: run(async () => { d = await api.post(`/api/packing/${d.id}/close-package`); note = d.warning || ''; phase = 'items'; }),
      approve: run(async () => { d = await api.post(`/api/packing/${d.id}/approve-weight`); ui.toast('Jóváhagyva: mehet a futárnak.', 'ok'); }),
      label: run(async () => {
        d = await api.post(`/api/packing/${d.id}/label`);
        note = d.warning || '';
        if (d.label_id) openPdf(d.label_id);
      }),
      manual: () => { root.querySelector('[data-manual]').hidden = false; root.querySelector('[data-manual] input').focus(); },
      print: (el) => openPdf(Number(el.dataset.id)),
      mismatch: () => ui.dialog({
        title: 'Csomagolási eltérés',
        size: 'narrow',
        submitLabel: 'Eltérés jelzése',
        submitTone: 'danger',
        body: html`<p>Ami hiányzik, újra kiszedésre kerül ugyanabba a rekeszbe, és a műszakvezető teendőt kap. A már beszkennelt tételek maradnak a csomagban.</p>
          ${ui.field({ name: 'note', label: 'Mi történt?', type: 'textarea', rows: 2, optional: true })}`,
        onSubmit: async (form) => {
          const r = await api.post(`/api/packing/${d.id}/mismatch`, ui.formValues(form));
          ui.toast(r.status === 'pickable' ? 'A hiányzó tételek újra kiszedésre kerülnek.' : 'A hiányzó tételekre nincs készlet: a rendelés készlethiányos.', 'info');
          FL.go(HH);
        },
      }),
    });
    // waiting for the approval of an overweight package: it moves on by itself once given (live data)
    const onLive = async () => {
      if (!d.approval_pending || !root.isConnected) return;
      const fresh = await api.get(`/api/packing/${d.id}`).catch(() => null);
      if (!fresh || fresh.approval_pending || !root.isConnected || !d.approval_pending) return;
      d = fresh;
      ui.toast('Jóváhagyva: mehet a futárnak.', 'ok');
      draw();
    };
    document.addEventListener('fl:live', onLive);
    draw();
    return { destroy: () => document.removeEventListener('fl:live', onLive) };
  }

  FL.hh.process({
    key: 'csomagolas', label: 'Csomagolás', icon: 'package', count: 'packing', order: 40, roles: STAFF,
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? hhOrder(root, Number(id)) : hhStart(root);
    },
  });

  /* ---------------------------------------------------------------- handover */
  async function hoStart(root) {
    const { waiting } = await api.get('/api/handovers', { status: 'open' });
    const counts = Object.fromEntries(waiting.map((w) => [w.carrier, w.n]));
    root.innerHTML = String(FL.hh.step({
      code: 'CS7', title: 'Átadás a futárnak', sub: 'Melyik futár jött?',
      body: html`<div class="hh-list">${Object.entries(FL.state.meta.carriers).map(([code, name]) => html`<a class="hh-item" href="${HO}/${code}">
        ${FL.icon('truck')}<span><b>${name}</b><small>${counts[code] ? `${fmt.int(counts[code])} csomag vár` : 'nincs átadandó csomag'}</small></span></a>`)}</div>`,
    }));
    return null;
  }

  async function hoCarrier(root, carrier) {
    let d = await api.get(`/api/handovers/carrier/${carrier}`);
    const draw = () => {
      root.innerHTML = String(FL.hh.step({
        code: 'CS7', title: `Átadás: ${d.carrier_name}`, sub: 'Szkenneld be a csomagokat, ahogy a futár átveszi őket.',
        body: html`${FL.hh.scan({ id: 'ho-scan', label: 'Csomag', placeholder: 'Csomagcímke szkennelése' })}${FL.hh.msgBox()}
          <div class="hh-card"><div class="hh-row"><span>Beszkennelve</span><b class="hh-big">${fmt.int(d.scanned.length)}</b></div>
            <div class="hh-row"><span>Még vár</span><b>${fmt.int(d.waiting.length)}</b></div></div>
          ${d.waiting.length ? html`<h2 class="hh-sub">Még nincs beszkennelve</h2><div class="hh-list">${d.waiting.map((p) => html`<div class="hh-item hh-item--static">
            <span><b>${p.tracking_number}</b><small>${p.number} · ${p.customer_name} · ${p.location || ''}</small></span></div>`)}</div>` : ''}
          ${d.handover && d.scanned.length ? html`<form class="hh-step" data-close novalidate>
            ${ui.field({ name: 'driver_name', label: 'A futár neve', required: true, autocomplete: 'off' })}
            ${ui.field({ name: 'plate', label: 'Rendszám', required: true, autocomplete: 'off', attrs: 'autocapitalize="characters" spellcheck="false"' })}
            <div class="field"><label>A futár aláírása</label><canvas class="hh-sign" data-sign aria-label="A futár aláírása"></canvas>
              <button class="link-btn" type="button" data-clear>Törlés</button></div>
            <button class="btn btn--primary hh-wide" type="submit">${FL.icon('check')}Átadás lezárása (${fmt.int(d.scanned.length)} csomag)</button></form>` : ''}`,
      }));
      FL.hh.bindScan(root, 'ho-scan', async (code) => { d = await api.post('/api/handovers/scan', { carrier, code }); draw(); });
      const form = root.querySelector('[data-close]');
      if (!form) return;
      const pad = FL.hh.signature(form.querySelector('[data-sign]'));
      form.querySelector('[data-clear]').addEventListener('click', () => pad.clear());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = ui.formValues(form);
        ui.clearErrors(form);
        if (!v.driver_name || !v.plate) {
          ui.showErrors(form, { message: 'Add meg a futár nevét és a rendszámot.', fields: { ...(v.driver_name ? {} : { driver_name: 'Add meg a futár nevét.' }), ...(v.plate ? {} : { plate: 'Add meg a rendszámot.' }) } });
          return;
        }
        if (pad.empty) { ui.toast('A futárnak alá kell írnia.', 'error'); return; }
        const btn = form.querySelector('[type="submit"]');
        try {
          btn.disabled = true;
          const r = await api.post(`/api/handovers/${d.handover.id}/close`, { driver_name: v.driver_name, plate: v.plate, signature: pad.jpeg() });
          root.innerHTML = String(FL.hh.step({
            code: 'CS8', title: 'Átadva', sub: `${r.number} · ${fmt.int(r.packages)} csomag, ${fmt.int(r.orders)} rendelés feladva.`,
            body: html`${r.warnings.length ? ui.notice(r.warnings.join(' '), 'warn') : ''}
              <button class="btn" type="button" data-action="list" data-id="${r.list_id}">${FL.icon('file-text')}Átadási lista (PDF)</button>
              <a class="btn btn--primary hh-wide" href="#/kezi">Kezdőképernyő</a>`,
          }));
        } catch (err) {
          btn.disabled = false;
          ui.toast(err.message, 'error');
        }
      });
    };
    ui.bind(root, { list: (el) => openPdf(Number(el.dataset.id)) });
    draw();
    return null;
  }

  FL.hh.process({
    key: 'atadas', label: 'Átadás futárnak', icon: 'truck', count: 'handover', order: 50, roles: STAFF,
    render(root, ctx) {
      const [carrier] = ctx.params;
      return carrier ? hoCarrier(root, carrier) : hoStart(root);
    },
  });

  /* ---------------------------------------------------------------- desktop: handovers */
  // View only, two tabs: the parcels waiting for a courier and the handovers in progress. The handover itself
  // is done on the handheld (Átadás futárnak); the closed ones are in Rendeléstörténet (Lezártak).
  FL.view('handovers', {
    async render(root, ctx) {
      root.classList.add('list-page');
      const carrier = ctx.query.get('carrier') || '';
      const d = await api.get('/api/handovers', { carrier, status: 'open' }); // the closed ones are in Rendeléstörténet
      const columns = [
        { key: 'number', label: 'Szám', render: (h) => html`<a class="mono" href="#/rendelestortenet/fa/${h.id}">${h.number}</a>` },
        { key: 'carrier', label: 'Futár', render: (h) => carrierName(h.carrier) },
        { key: 'status', label: 'Állapot', render: (h) => FL.status('handover', h.status) },
        { key: 'packages', label: 'Csomag', align: 'num' },
        { key: 'created_by_name', label: 'Átadta' },
        { key: 'created_at', label: 'Kezdve', render: (h) => fmt.dateTime(h.created_at) },
        { key: 'closed_at', label: 'Lezárva', render: (h) => (h.closed_at ? fmt.dateTime(h.closed_at) : '') },
        { key: 'list_id', label: 'Lista', render: (h) => (h.list_id ? html`<a href="${api.documentUrl(h.list_id, true)}" target="_blank" rel="noopener">PDF</a>` : '') },
      ];
      const parcelCols = [
        { key: 'carrier', label: 'Futár', render: (p) => carrierName(p.carrier) },
        { key: 'number', label: 'Rendelés', render: (p) => html`<a href="#/rendelesek/${p.order_id}">${p.number}</a>${p.external_number ? html` <span class="muted">${p.external_number}</span>` : ''}` },
        { key: 'client_name', label: 'Ügyfél', cls: 'cap-s' },
        { key: 'customer_name', label: 'Vásárló', cls: 'cap-s' },
        { key: 'city', label: 'Település', render: (p) => [p.zip, p.city].filter(Boolean).join(' ') },
        { key: 'tracking_number', label: 'Csomagszám', cls: 'mono' },
        { key: 'seq', label: 'Csomag', align: 'num', render: (p) => (p.of_packages > 1 ? `${p.seq}/${p.of_packages}` : '') },
        { key: 'weight_g', label: 'Súly', align: 'num', render: (p) => (p.weight_g ? kg(p.weight_g) : '') },
        { key: 'cod_amount', label: 'Utánvét', align: 'num', render: (p) => (p.cod_amount ? fmt.money(p.cod_amount) : '') },
        { key: 'location', label: 'Kiadóhely', cls: 'mono' },
        { key: 'closed_at', label: 'Csomagolva', render: (p) => (p.closed_at ? fmt.dateTime(p.closed_at) : '') },
      ];
      const waiting = d.waiting.map((w) => `${carrierName(w.carrier)}: ${w.n}`).join(', ');
      const lists = {
        parcels: { name: 'atadasra-var', columns: parcelCols, rows: d.parcels },
        open: { name: 'atadasok-folyamatban', columns, rows: d.items },
      };
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Átadások', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=FA">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
        <form class="toolbar" data-filters role="search">
          ${ui.field({ name: 'carrier', label: 'Futár', type: 'select', value: carrier, placeholder: 'Mind', options: Object.entries(FL.state.meta.carriers) })}
          ${ui.searchButtons(carrier ? { href: '#/atadasok' } : {})}
        </form>
        ${waiting ? html`<p class="list-note small muted">Átadásra vár: ${waiting} csomag.</p>` : ''}
        ${ui.tabPanels([
          { key: 'parcels', label: 'Átadásra vár', count: d.parcels.length, body: ui.table({ caption: 'Átadásra vár', rows: d.parcels, columns: parcelCols, rowHref: (p) => `#/rendelesek/${p.order_id}`, empty: 'Nincs átadásra váró csomag.' }) },
          { key: 'open', label: 'Folyamatban', count: d.items.length, body: ui.table({ caption: 'Folyamatban lévő átadások', rows: d.items, columns, rowHref: (h) => `#/rendelestortenet/fa/${h.id}`, empty: 'Nincs folyamatban átadás.' }) },
        ], 'Az átadások listái')}`);
      root.querySelector('[data-filters]').addEventListener('submit', (e) => { e.preventDefault(); FL.go(`#/atadasok${FL.qs({ carrier: e.target.carrier.value })}`); });
      ui.bind(root, { export: () => {
        const l = lists[root.querySelector('[data-tabs] [role="tab"][aria-selected="true"]').id.replace(/^tab-/, '')];
        ui.exportCsv(l.name, l.columns, l.rows);
      } });
      return null;
    },
  });

  /* ---------------------------------------------------------------- settings: courier accounts */
  function courierDialog(c) {
    const creds = c.credentialFields.map((f) => {
      const saved = c.credentials[f.key];
      return ui.field({ name: `cred_${f.key}`, label: f.label, type: f.type === 'select' ? 'select' : f.type === 'text' ? 'text' : 'password', options: f.options || [],
        required: !!f.required && !saved, optional: !f.required, placeholder: saved ? `Mentve: ${saved}` : '', hint: [saved ? 'Hagyd üresen, ha nem változik.' : '', f.help || ''].filter(Boolean).join(' '),
        attrs: 'autocomplete="new-password" spellcheck="false"' });
    });
    const sets = c.settingFields.map((f) => {
      const value = c.settings[f.key] !== undefined ? c.settings[f.key] : f.default;
      const common = { name: `set_${f.key}`, label: f.label, required: !!f.required, optional: !f.required && f.type !== 'checkbox', hint: f.help || '', value };
      if (f.type === 'checkbox') return ui.field({ ...common, type: 'checkbox', span: 'all' });
      if (f.type === 'select') return ui.field({ ...common, type: 'select', options: f.options || [], placeholder: f.required ? undefined : 'Nincs megadva' });
      return ui.field({ ...common, type: f.type === 'number' ? 'number' : 'text' });
    });
    ui.dialog({
      title: c.name,
      size: 'wide',
      submitLabel: 'Mentés',
      body: html`${ui.field({ name: 'active', label: 'Bekapcsolva (címkék ezzel a fiókkal)', type: 'checkbox', value: c.active })}
        ${creds.length ? html`<h3>Hozzáférési adatok</h3><p class="small muted">Titkosítva tároljuk, és nem küldjük vissza a böngészőbe.</p><div class="form-grid form-grid--rows">${creds}</div>` : ''}
        ${sets.length ? html`<h3>Beállítások</h3><div class="form-grid form-grid--rows">${sets}</div>` : ''}`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        const body = { active: v.active, credentials: {}, settings: {} };
        for (const [k, val] of Object.entries(v)) {
          if (k.startsWith('cred_')) { if (val !== '') body.credentials[k.slice(5)] = val; } else if (k.startsWith('set_')) body.settings[k.slice(4)] = val;
        }
        await api.put(`/api/couriers/${c.code}`, body);
        ui.toast(`${c.name} mentve.`, 'ok');
        FL.reload();
      },
    });
  }

  FL.settingsSection('futarok', async (root) => {
    root.classList.add('list-page');
    const { items } = await api.get('/api/couriers');
    const columns = [
      { key: 'name', label: 'Futár', render: (c) => html`<button class="link-btn" type="button" data-action="edit" data-code="${c.code}">${c.name}</button>` },
      { key: 'active', label: 'Állapot', render: (c) => (c.active ? 'Bekapcsolva' : 'Kikapcsolva') },
      { key: 'updated_at', label: 'Módosítva', render: (c) => (c.updated_at ? fmt.dateTime(c.updated_at) : '') },
      { key: 'last_error', label: 'Utolsó hiba', render: (c) => c.credentials_error || c.last_error },
      { key: 'act', label: '', cls: 'w-actions', render: (c) => html`<button class="btn btn--sm" type="button" data-action="test" data-code="${c.code}" ${c.updated_at ? '' : 'disabled'}>Teszt</button>` },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Futárszolgálatok' })}
      ${ui.table({ caption: 'Futárszolgálatok', rows: items, columns })}`);
    ui.bind(root, {
      edit: (el) => courierDialog(items.find((c) => c.code === el.dataset.code)),
      test: (el) => ui.run(el, async () => {
        const r = await api.post(`/api/couriers/${el.dataset.code}/test`);
        ui.toast(r.message, r.ok ? 'ok' : 'error');
      }),
    });
    return null;
  });
})();
