/* Betárolás (docs/specifikacio.md 2., BT1-BT9).
   Kézi eszköz (#/kezi/betarolas/...): the list (labelled units on the putaway zone, items to label
   or store, the 24-hour deadline first), "Mérd le a terméket" when the article has no weight, then
   by the unit chosen at receiving: pallet or box → BT2 a label for every unit at once (the pieces
   of a full one from the article, the broken one from receiving, Bontott for another; a mixed unit
   one by one), BT3 scan the label, BT4 scan the suggested location; piece → BT5/BT7 the article
   (EAN or search) or BT6 its own pick face with a location label, BT8 scan the pick face.
   Asztali nézet (#/betarolas): one list for the shift lead (labelled units and items still to label
   or store, the deadline first), with a column showing which are labelled. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const HH = '#/kezi/betarolas';
  const STAFF = ['admin', 'shift_lead', 'operator'];

  const unitLabel = (u) => (FL.state.meta.unitTypes[u] || u).toLowerCase();
  // the deadline: overdue, due within 4 hours, or the hours left
  const deadline = (iso) => {
    if (!iso) return '';
    const h = (Date.parse(iso) - Date.now()) / 3600000;
    if (h < 0) return html`<span class="chip" data-tone="danger" title="A határidő lejárt">Lejárt ${fmt.int(-h)} órája</span>`;
    return html`<span class="chip" data-tone="${h < 4 ? 'warn' : 'neutral'}" title="Ennyi idő van hátra a határidőig">${h < 1 ? '1 órán belül' : `még ${fmt.int(h)} óra`}</span>`;
  };
  const tracking = (x) => [x.lot && `LOT ${x.lot}`, x.expiry && `lejárat ${fmt.date(x.expiry)}`, x.serial && `s/n ${x.serial}`].filter(Boolean).join(' · ');
  const contentsText = (u) => u.contents.map((c) => `${c.sku} ${fmt.int(c.qty)} db`).join(', ');
  const piecesOf = (u) => u.contents.reduce((a, c) => a + c.qty, 0);
  // a unit's label: its code, the client, BONTOTT with its count when broken, the contents, 3/20
  const unitLabels = (u) => [{
    code: u.code, title: u.client_name, flag: u.broken ? `BONTOTT - ${fmt.int(piecesOf(u))} db` : '',
    lines: [...u.contents.map((c) => `${c.sku} ${c.name}: ${fmt.int(c.qty)} db${c.lot ? `, LOT ${c.lot}` : ''}`),
      ...(u.seq && u.of_units ? [`${u.seq}/${u.of_units} ${u.type === 'pallet' ? 'raklap' : 'doboz'}`] : [])],
  }];
  const howMany = (type) => (type === 'pallet' ? 'Hány darab van ezen a raklapon?' : 'Hány darab van ebben a dobozban?');
  // Bontott: the real count of a pallet or box, asked in a small dialog. -> the number or null
  const askPieces = async (type, value) => {
    const dlg = ui.dialog({
      title: 'Bontott', size: 'narrow', submitLabel: 'Rendben',
      body: ui.field({ name: 'qty', label: `${howMany(type)} (db)`, type: 'number', int: true, min: 1, required: true, value: value ?? '', attrs: 'inputmode="numeric"' }),
      onSubmit: (form) => {
        const qty = ui.formValues(form).qty;
        if (!(qty > 0)) throw Object.assign(new Error('Írd be a darabszámot.'), { fields: { qty: 'Legalább 1.' } });
        return qty;
      },
    });
    const r = await dlg.done;
    return typeof r === 'number' ? r : null;
  };

  // Every pallet or box of an item as a row, labelled or not: #, label, pieces, state, location,
  // stored when and by whom. Shown on the BT sheet (Rendeléstörténet) and under the BT2 form.
  FL.putawayUnits = (it, units, { compact = false } = {}) => {
    const rows = units.map((u, i) => ({ ...u, n: i + 1, qty: u.stored_qty ?? u.waiting_qty, state: u.stored_at ? 'stored' : 'labelled' }));
    for (let n = rows.length + 1; n <= it.qty; n++) rows.push({ n, state: 'pending' });
    const STATE = { pending: ['Címkére vár', 'neutral'], labelled: ['Felcímkézve, helyére vár', 'info'], stored: ['Betárolva', 'ok'] };
    const stored = rows.filter((r) => r.state === 'stored').length;
    const name = it.unit_type === 'pallet' ? 'Raklapok' : 'Dobozok';
    const columns = [
      { key: 'n', label: '#', align: 'num' },
      { key: 'code', label: 'Egységcímke', render: (r) => (r.code ? html`<span class="mono">${r.code}</span>` : '') },
      { key: 'qty', label: 'Darab', align: 'num', render: (r) => (r.qty == null ? '' : fmt.int(r.qty)) },
      { key: 'state', label: 'Állapot', render: (r) => html`<span class="chip" data-tone="${STATE[r.state][1]}">${STATE[r.state][0]}</span>${r.broken ? html` <span class="chip" data-tone="warn">Bontott</span>` : ''}` },
      { key: 'location', label: 'Hely', render: (r) => (r.state === 'pending' ? '' : html`<span class="mono">${r.state === 'stored' ? r.location || r.stored_to : r.location}</span>`) },
      ...(compact ? [] : [
        { key: 'stored_at', label: 'Betárolva', render: (r) => (r.stored_at ? fmt.dateTime(r.stored_at) : '') },
        { key: 'user', label: 'Felhasználó', render: (r) => r.stored_by || r.created_by_name || '' },
      ]),
    ];
    return html`<section class="panel"><h2>${name} <span class="muted small">${fmt.int(stored)} / ${fmt.int(it.qty)} betárolva</span></h2>
      ${ui.table({ caption: name, rows, columns, cls: 'unit-table' })}</section>`;
  };

  // A location scan with a confirmation when it is not the suggested place (BT4, BT8).
  async function storeWithConfirm(send) {
    try {
      return await send(false);
    } catch (err) {
      if (err.code !== 'needs_confirm') throw err;
      if (!(await ui.confirm({ title: 'Nem a javasolt hely', text: err.message, confirmLabel: 'Igen, ide' }))) return null;
      return send(true);
    }
  }
  const fail = (root, err) => { FL.hh.msg(root, 'error', err.message); if (navigator.vibrate) navigator.vibrate(200); };

  /* ---------------------------------------------------------------- list */
  async function hhList(root) {
    const d = await api.get('/api/putaway');
    root.innerHTML = String(FL.hh.step({
      code: 'BT', title: 'Betárolás', sub: 'Beérkezéstől számított 24 órán belül. A legsürgősebb elöl.',
      body: html`${FL.hh.scan({ id: 'bt-unit', label: 'Egységcímke', placeholder: 'Egységcímke szkennelése (E-…)' })}${FL.hh.msgBox()}
        ${d.units.length ? html`<h2 class="hh-sub">Felcímkézve, helyre vár (${d.units.length})</h2><div class="hh-list">${d.units.map((u) => html`
          <button class="hh-item" type="button" data-action="unit" data-code="${u.code}">${FL.icon('cube')}<span><b>${u.code} · ${u.client_name}</b>
            <small>${contentsText(u)}</small></span>${deadline(u.deadline_at)}</button>`)}</div>` : ''}
        ${d.items.length ? html`<h2 class="hh-sub">Betárolásra vár (${d.items.length})</h2><div class="hh-list">${d.items.map((it) => html`
          <a class="hh-item" href="${HH}/${it.id}">${FL.hh.photo(it.photo_id, it.name)}<span><b>${it.sku} ${it.name}</b>
            <small>${it.number} · ${fmt.int(it.remaining)} ${unitLabel(it.unit_type)}${it.unit_type !== 'piece' && it.done_qty ? ` (${fmt.int(it.qty)}-ból)` : ''} · ${it.client_name} · ${it.source_number}${it.weight_g ? '' : ' · súly hiányzik'}</small></span>
            ${deadline(it.deadline_at)}</a>`)}</div>` : ''}
        ${!d.units.length && !d.items.length ? ui.empty('Nincs betárolásra váró áru.', 'check-circle') : ''}`,
    }));
    const open = async (code) => hhUnit(root, await api.post('/api/units/scan', { code }));
    FL.hh.bindScan(root, 'bt-unit', open);
    ui.bind(root, { unit: (el) => open(el.dataset.code).catch((err) => fail(root, err)) });
    return null;
  }

  /* ---------------------------------------------------------------- BT3-BT4: a unit to its place */
  function hhUnit(root, unit) {
    const s = unit.suggestion;
    root.innerHTML = String(FL.hh.step({
      code: 'BT4', title: `Egység ${unit.code}`, sub: `${unit.client_name} · ${unit.type === 'pallet' ? 'raklap' : 'doboz'}${unit.seq && unit.of_units ? ` · ${unit.seq}/${unit.of_units}` : ''}`,
      body: html`<div class="hh-card">${unit.broken ? html`<span class="chip" data-tone="warn">BONTOTT - ${fmt.int(piecesOf(unit))} db</span>` : ''}
          ${unit.contents.map((c) => html`<div class="hh-row"><span>${c.sku} ${c.name}</span><b>${fmt.int(c.qty)} db</b></div>
          ${tracking(c) ? html`<small class="muted">${tracking(c)}</small>` : ''}`)}</div>
        <div class="hh-card hh-card--target">${s ? html`<span class="muted">Javasolt hely</span><p class="hh-big">${s.code}</p><small class="muted">${s.reason}</small>`
          : html`<p><b>Nincs szabad hely a javaslathoz.</b> Válassz helyet, és szkenneld be.</p>`}</div>
        ${FL.hh.scan({ id: 'bt-loc', label: 'Hely', placeholder: 'Hely szkennelése' })}${FL.hh.msgBox()}
        <div class="hh-actions"><button class="btn" type="button" data-action="print">${FL.icon('printer')}Címke újranyomtatása</button>
          ${unit.contents.length === 1 ? html`<button class="btn" type="button" data-action="broken">Bontott</button>` : ''}
          <a class="btn" href="${HH}">Vissza a listához</a></div>`,
    }));
    FL.hh.bindScan(root, 'bt-loc', async (code) => {
      const r = await storeWithConfirm((confirm) => api.post(`/api/units/${unit.id}/store`, { location: code, confirm }));
      if (!r) return;
      ui.toast(`${r.unit} betárolva: ${r.location}. A készlet elérhető.`, 'ok');
      FL.go(HH);
    });
    ui.bind(root, {
      print: () => ui.printLabels(unitLabels(unit)),
      // fewer pieces in it than on the label: the count corrected, BONTOTT, a new label
      broken: async (el) => {
        const qty = await askPieces(unit.type, piecesOf(unit));
        if (!qty) return;
        await ui.run(el, async () => {
          await api.post(`/api/units/${unit.id}/broken`, { qty });
          const fresh = await api.post('/api/units/scan', { code: unit.code });
          ui.printLabels(unitLabels(fresh));
          ui.toast(`${unit.code}: bontott, ${fmt.int(qty)} db. Az új címkét ragaszd a régire.`, 'ok');
          hhUnit(root, fresh);
        });
      },
    });
  }

  /* ---------------------------------------------------------------- an item */
  async function hhItem(root, id) {
    const it = await api.get(`/api/putaway/${id}`);
    if (it.status !== 'waiting' || it.remaining < 1) { ui.toast('Ez a tétel már nem vár betárolásra.', 'info'); FL.go(HH); return null; }
    const head = html`<div class="hh-card hh-card--target"><div class="hh-prod">${FL.hh.photo(it.photo_id, it.name)}<span><b>${it.name}</b>
      <span class="muted">${it.sku} · ${it.client_name}</span><span class="muted">${fmt.int(it.remaining)} ${unitLabel(it.unit_type)}${tracking(it) ? ` · ${tracking(it)}` : ''}</span></span></div>
      ${deadline(it.deadline_at)}</div>`;
    if (!it.weight_g) return hhWeigh(root, it, head);
    if (it.unit_type === 'piece') return hhPieces(root, it, head);
    return hhLabel(root, it, head);
  }

  // "Mérd le a terméket": 1 piece on the scale of the putaway zone, once per article.
  function hhWeigh(root, it, head) {
    root.innerHTML = String(FL.hh.step({
      code: 'BT', title: 'Mérd le a terméket', sub: 'A cikknek nincs súlya a cikktörzsben. Tegyél 1 darabot a mérlegre.',
      body: html`${head}<form class="hh-step" data-weigh novalidate>
        ${ui.field({ name: 'weight_g', label: '1 darab súlya (g)', type: 'number', int: true, min: 1, required: true, attrs: 'inputmode="numeric"' })}
        <div class="hh-actions"><a class="btn" href="${HH}">Vissza</a><button class="btn btn--primary" type="submit">${FL.icon('check')}Súly mentése</button></div></form>`,
    }));
    const form = root.querySelector('[data-weigh]');
    form.weight_g.focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.post(`/api/products/${it.product_id}/weight`, ui.formValues(form));
        ui.toast('Súly mentve a cikktörzsbe.', 'ok');
        FL.reload();
      } catch (err) {
        ui.showErrors(form, err);
      }
    });
    return null;
  }

  // BT2: a label for every pallet or box of the item still to label, printed at once: the pieces of
  // a full one from the article (asked once when it has none, saved to it), the broken one found at
  // receiving with its count; Bontott marks another one. A mixed unit is made one by one (hhMixed).
  function hhLabel(root, it, head) {
    const rows = it.plan.units.map((u) => ({ ...u }));
    const size = it.plan.size;
    const name = unitLabel(it.unit_type);
    const draw = () => {
      const columns = [
        { key: 'no', label: '#', align: 'num', render: (r) => `${r.no}.` },
        { key: 'qty', label: 'Darab', align: 'num', render: (r) => (r.qty ? fmt.int(r.qty) : 'teli') },
        { key: 'broken', label: '', render: (r) => (r.broken ? html`<span class="chip" data-tone="warn">Bontott</span>` : '') },
        { key: 'act', label: '', cls: 'w-actions', render: (r) => html`<button class="btn btn--sm" type="button" data-action="broken" data-no="${r.no}">${r.broken ? 'Javítás' : 'Bontott'}</button>` },
      ];
      root.innerHTML = String(FL.hh.step({
        code: 'BT2', title: `Címkék: ${fmt.int(rows.length)} ${name}`,
        sub: `Minden ${name}hoz egy címke, egyben nyomtatva. Ragaszd fel mindegyiket a saját ${name}ára.`,
        body: html`${head}
          ${size ? '' : html`<form class="hh-step" data-size novalidate>${ui.field({ name: 'unit_size', label: `${howMany(it.unit_type)} (teli, db)`, type: 'number', int: true, min: 1, required: true,
    hint: 'A cikknél nincs megadva; a cikktörzsbe mentjük.', attrs: 'inputmode="numeric"' })}</form>`}
          ${ui.table({ caption: 'Címkék', rows, columns, cls: 'unit-table' })}
          <div class="hh-actions"><a class="btn" href="${HH}">Vissza</a>
            <button class="btn btn--primary" type="button" data-action="print">${FL.icon('printer')}Címkék nyomtatása (${fmt.int(rows.length)})</button></div>
          ${it.others.length ? html`<button class="btn hh-wide" type="button" data-action="mixed">${FL.icon('plus')}Vegyes egység: több cikk egy egységben</button>` : ''}
          ${it.units.length ? FL.putawayUnits(it, it.units, { compact: true }) : ''}`,
      }));
      const sf = root.querySelector('[data-size]');
      if (sf) sf.unit_size.focus();
    };
    ui.bind(root, {
      broken: async (el) => {
        const r = rows.find((x) => x.no === Number(el.dataset.no));
        const qty = await askPieces(it.unit_type, r.broken ? r.qty : '');
        if (!qty) return;
        r.qty = qty;
        r.broken = !size || qty < size;
        if (!r.broken) r.qty = size;
        draw();
      },
      print: (el) => ui.run(el, async () => {
        const sf = root.querySelector('[data-size]');
        const unitSize = sf ? Number(sf.unit_size.value) || null : null;
        if (sf && !unitSize) { sf.unit_size.focus(); throw new Error(howMany(it.unit_type)); }
        const r = await api.post(`/api/putaway/${it.id}/labels`, { unit_size: unitSize, units: rows.map((x) => ({ no: x.no, qty: x.broken ? x.qty : null, broken: x.broken })) });
        ui.printLabels(r.units.flatMap(unitLabels));
        hhPrinted(root, r.units);
      }),
      mixed: () => hhMixed(root, it, head),
    });
    draw();
    return null;
  }

  // BT3: the labels are printed: stick each on its unit, then scan one to put it away.
  function hhPrinted(root, units) {
    root.innerHTML = String(FL.hh.step({
      code: 'BT3', title: `${fmt.int(units.length)} címke kinyomtatva`, sub: 'Ragaszd fel mindegyiket a saját egységére, aztán szkenneld be, amelyiket viszed.',
      body: html`${FL.hh.scan({ id: 'bt-stick', label: 'Egységcímke', placeholder: 'Egységcímke szkennelése' })}${FL.hh.msgBox()}
        <div class="hh-list">${units.map((u) => html`<div class="hh-item hh-item--static">${FL.icon('cube')}<span><b>${u.code}</b>
          <small>${u.seq && u.of_units ? `${u.seq}/${u.of_units} · ` : ''}${fmt.int(piecesOf(u))} db</small></span>${u.broken ? html`<span class="chip" data-tone="warn">Bontott</span>` : ''}</div>`)}</div>
        <div class="hh-actions"><button class="btn" type="button" data-action="print">${FL.icon('printer')}Újranyomtatás</button><a class="btn" href="${HH}">Vissza a listához</a></div>`,
    }));
    FL.hh.bindScan(root, 'bt-stick', async (code) => hhUnit(root, await api.post('/api/units/scan', { code })));
    ui.bind(root, { print: () => ui.printLabels(units.flatMap(unitLabels)) });
  }

  // BT2, mixed: one unit holding more articles of the same client (the pieces typed in).
  function hhMixed(root, it, head) {
    const extra = [];
    const draw = () => {
      root.innerHTML = String(FL.hh.step({
        code: 'BT2', title: `Vegyes egység: ${unitLabel(it.unit_type)}`, sub: `Egy címke egy ${unitLabel(it.unit_type)}ra, benne több cikk. Még ${fmt.int(it.remaining)} címke kell ehhez a tételhez.`,
        body: html`${head}<form class="hh-step" data-unit novalidate>
          ${ui.field({ name: 'qty', label: `${howMany(it.unit_type)} Ebből a cikkből (db)`, type: 'number', int: true, min: 1, required: true, attrs: 'inputmode="numeric"' })}
          ${extra.map((x, i) => html`<div class="hh-card"><div class="hh-row"><span>${x.sku} ${x.name}</span>
            <button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="drop" data-i="${i}" aria-label="Kivétel">${FL.icon('x')}</button></div>
            ${ui.field({ name: `qty_${i}`, label: 'Darab ebben az egységben', type: 'number', int: true, min: 1, required: true, value: x.qty || '', attrs: 'inputmode="numeric"' })}</div>`)}
          ${it.others.length ? html`<button class="btn" type="button" data-action="add">${FL.icon('plus')}Másik cikk ugyanebbe az egységbe</button>` : ''}
          <div class="hh-actions"><a class="btn" href="${HH}/${it.id}">Vissza</a><button class="btn btn--primary" type="submit">${FL.icon('printer')}Címke nyomtatása</button></div></form>`,
      }));
      const form = root.querySelector('[data-unit]');
      form.qty.focus();
      form.addEventListener('input', (e) => { const m = /^qty_(\d+)$/.exec(e.target.name); if (m) extra[Number(m[1])].qty = e.target.value; });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = ui.formValues(form);
        try {
          const unit = await api.post(`/api/putaway/${it.id}/units`, { contents: [{ item_id: it.id, qty: v.qty }, ...extra.map((x, i) => ({ item_id: x.id, qty: v[`qty_${i}`] }))] });
          ui.printLabels(unitLabels(unit));
          hhStick(root, unit);
        } catch (err) {
          ui.showErrors(form, err);
        }
      });
    };
    ui.bind(root, {
      add: () => {
        const left = it.others.filter((o) => !extra.some((x) => x.id === o.id));
        ui.dialog({
          title: 'Másik cikk ugyanebbe az egységbe',
          size: 'narrow',
          hideSubmit: true,
          body: html`<div class="hh-list">${left.map((o) => html`<button class="hh-item" type="button" data-pick="${o.id}">${FL.hh.photo(o.photo_id, o.name)}
            <span><b>${o.sku} ${o.name}</b><small>${fmt.int(o.remaining)} ${unitLabel(o.unit_type)} · ${o.source_number}${tracking(o) ? ` · ${tracking(o)}` : ''}</small></span></button>`)}</div>`,
          onOpen: (dlg) => dlg.form.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => {
            extra.push({ ...left.find((o) => o.id === Number(b.dataset.pick)), qty: '' });
            dlg.close();
            draw();
          })),
        });
      },
      drop: (el) => { extra.splice(Number(el.dataset.i), 1); draw(); },
    });
    draw();
    return null;
  }

  // BT3: the printed label goes on the unit; scanning it proves it is there.
  function hhStick(root, unit) {
    root.innerHTML = String(FL.hh.step({
      code: 'BT3', title: `Címke: ${unit.code}`, sub: 'Ragaszd fel a címkét az egységre, és szkenneld be.',
      body: html`<div class="hh-card hh-card--target"><p class="hh-big">${unit.code}</p><small class="muted">${contentsText(unit)}</small></div>
        ${FL.hh.scan({ id: 'bt-stick', label: 'Egységcímke', placeholder: 'Egységcímke szkennelése' })}${FL.hh.msgBox()}
        <div class="hh-actions"><button class="btn" type="button" data-action="print">${FL.icon('printer')}Címke újranyomtatása</button><a class="btn" href="${HH}">Később</a></div>`,
    }));
    FL.hh.bindScan(root, 'bt-stick', async (code) => {
      if (code.toUpperCase() !== unit.code) throw new Error(`Ez nem a(z) ${unit.code} címke.`);
      hhUnit(root, await api.post('/api/units/scan', { code }));
    });
    ui.bind(root, { print: () => ui.printLabels(unitLabels(unit)) });
  }

  // BT5-BT8: pieces to a pick face.
  function hhPieces(root, it, head) {
    let identified = false;
    const s = it.suggestion;
    const draw = () => {
      const step = !identified ? (it.has_barcode ? 'BT7' : 'BT6') : 'BT8';
      root.innerHTML = String(FL.hh.step({
        code: step, title: !identified && it.has_barcode ? 'Termék azonosítása' : 'Kispolcra',
        sub: it.has_barcode ? 'Darabos tétel: kispolcra kerül.' : 'EAN nélküli cikk: csak a saját (dedikált) kispolcára kerülhet.',
        body: html`${head}
          ${!identified && it.has_barcode ? html`${FL.hh.scan({ id: 'bt-prod', label: 'Termék', placeholder: 'Termék EAN szkennelése' })}${FL.hh.msgBox()}
              <button class="btn hh-wide" type="button" data-action="byname">${FL.icon('magnifying-glass')}Nem olvasható a kód: a fotó és a név alapján ez az</button>`
            : html`<div class="hh-card hh-card--target">${s ? html`<span class="muted">${it.has_barcode ? 'Javasolt kispolc' : 'A cikk kispolca'}</span><p class="hh-big">${s.code}</p><small class="muted">${s.reason}</small>`
                : html`<p><b>Nincs szabad kispolc a javaslathoz.</b> Szólj a műszakvezetőnek.</p>`}
                ${!it.has_barcode && s ? html`<button class="btn" type="button" data-action="loclabel">${FL.icon('printer')}Helycímke nyomtatása (hely + cikk neve)</button>` : ''}</div>
              <form class="hh-step" data-store novalidate>
                ${ui.field({ name: 'qty', label: `Mennyiség ide (db, legfeljebb ${fmt.int(it.remaining)})`, type: 'number', int: true, min: 1, max: it.remaining, required: true, attrs: 'inputmode="numeric"' })}
              </form>
              ${FL.hh.scan({ id: 'bt-pf', label: 'Kispolc', placeholder: 'Kispolc szkennelése' })}${FL.hh.msgBox()}`}
          <div class="hh-actions"><a class="btn" href="${HH}">Vissza a listához</a></div>`,
      }));
      if (!identified && it.has_barcode) {
        FL.hh.bindScan(root, 'bt-prod', async (code) => { await api.post(`/api/putaway/${it.id}/product`, { code }); identified = true; draw(); });
        return;
      }
      // the quantity first, then Enter moves to the scan field (the scanner types where the focus is)
      const form = root.querySelector('[data-store]');
      form.addEventListener('submit', (e) => { e.preventDefault(); root.querySelector('#bt-pf').focus(); });
      FL.hh.bindScan(root, 'bt-pf', async (code) => {
        const qty = Number(form.qty.value);
        if (!qty) { form.qty.focus(); throw new Error('Előbb írd be a mennyiséget.'); }
        const r = await storeWithConfirm((confirm) => api.post(`/api/putaway/${it.id}/store`, { location: code, qty, confirm }));
        if (!r) return;
        ui.toast(`${fmt.int(qty)} db betárolva: ${r.location}.`, 'ok');
        if (r.remaining > 0) FL.reload();
        else FL.go(HH);
      });
      form.qty.focus();
    };
    ui.bind(root, {
      byname: () => { identified = true; draw(); },
      loclabel: () => ui.printLabels([{ code: s.code, title: it.name, lines: [it.sku] }]),
    });
    if (!it.has_barcode) identified = true;
    draw();
    return null;
  }

  FL.hh.process({
    key: 'betarolas', label: 'Betárolás', icon: 'tray-arrow-down', count: 'putaway', order: 20, roles: STAFF,
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? hhItem(root, Number(id)) : hhList(root);
    },
  });

  /* ---------------------------------------------------------------- desktop */
  FL.view('putaway', {
    async render(root, ctx) {
      root.classList.add('list-page');
      const client = ctx.query.get('client_id') || '';
      const q = ctx.query.get('q') || '';
      const [d, clients] = await Promise.all([api.get('/api/putaway', { client_id: client, q }), ui.clientOptions()]);
      // one list: labelled units waiting for their place, and the items still to label or store
      const uniq = (list) => [...new Set(list.filter(Boolean))];
      const rows = [
        ...d.units.map((u) => ({
          id: u.contents[0] && u.contents[0].putaway_item_id, number: uniq(u.contents.map((c) => c.number)).join(', '),
          deadline_at: u.deadline_at, client_name: u.client_name, label: u.code,
          article: u.contents.map((c) => `${c.sku} ${c.name}`).join(', '),
          left: `1 ${u.type === 'pallet' ? 'raklap' : 'doboz'}, ${fmt.int(u.contents.reduce((a, c) => a + c.qty, 0))} db`,
          lot: uniq(u.contents.map((c) => c.lot)).join(', '), expiry: uniq(u.contents.map((c) => c.expiry)).sort()[0] || '',
          source_number: uniq(u.contents.map((c) => c.source_number)).join(', '), weight_ok: u.contents.every((c) => c.weight_g),
          weight_g: u.contents.length === 1 ? u.contents[0].weight_g : null,
        })),
        ...d.items.map((x) => ({
          id: x.id, number: x.number,
          deadline_at: x.deadline_at, client_name: x.client_name, label: x.unit_type === 'piece' ? null : '',
          article: `${x.sku} ${x.name}`, left: `${fmt.int(x.remaining)} ${unitLabel(x.unit_type)}`, lot: x.lot, expiry: x.expiry,
          source_number: x.source_number, weight_ok: !!x.weight_g, weight_g: x.weight_g,
        })),
      ].sort((a, b) => String(a.deadline_at).localeCompare(String(b.deadline_at)));
      const columns = [
        { key: 'number', label: 'BT szám', render: (x) => html`<span class="mono">${x.number}</span>` },
        { key: 'deadline_at', label: 'Határidő', render: (x) => deadline(x.deadline_at) },
        { key: 'client_name', label: 'Ügyfél' },
        { key: 'article', label: 'Cikk' },
        { key: 'left', label: 'Hátra van', align: 'num' },
        { key: 'lot', label: 'LOT' },
        { key: 'expiry', label: 'Lejárat', render: (x) => fmt.date(x.expiry) },
        { key: 'source_number', label: 'Átvétel' },
        { key: 'weight_g', label: 'Súly', render: (x) => (!x.weight_ok ? html`<span class="chip" data-tone="warn">Hiányzik</span>` : x.weight_g ? `${fmt.int(x.weight_g)} g` : 'Megvan') },
        // pallets and boxes get a unit label (BT2); pieces go to a pick face without one
        { key: 'label', label: 'Felcímkézve', render: (x) => (x.label ? html`<span class="chip" data-tone="ok">Igen: ${x.label}</span>` : x.label === null ? 'Nem kell' : 'Nem') },
      ];
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Betárolás', actions: html`<a class="btn" href="#/rendelestortenet?type=BT">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export">${FL.icon('download-simple')}Exportálás</button>` })}
        <form class="toolbar" data-filters role="search">
          <div class="field field--grow"><label for="pa-q">Keresés</label><input class="input" id="pa-q" name="q" type="search" value="${q}" placeholder="BT szám, cikkszám, név, átvétel száma" autocomplete="off"></div>
          ${ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: client, placeholder: 'Mind', options: clients })}
          ${ui.searchButtons(q || client ? { href: '#/betarolas' } : {})}
        </form>
        ${ui.table({ caption: 'Betárolásra vár', rows, columns, rowHref: (x) => (x.id ? `#/rendelestortenet/bt/${x.id}` : null), empty: 'Nincs betárolásra váró tétel.' })}`);
      root.querySelector('[data-filters]').addEventListener('submit', (e) => {
        e.preventDefault();
        FL.go(`#/betarolas${FL.qs({ q: e.target.q.value.trim(), client_id: e.target.client_id.value })}`);
      });
      ui.bind(root, { export: () => ui.exportCsv('betarolas', columns, rows) });
      return null;
    },
  });
})();
