/* Betárolás (docs/specifikacio.md 2., BT1-BT9).
   Kézi eszköz (#/kezi/betarolas/...): the list (labelled units on the putaway zone, items to label
   or store, the 24-hour deadline first), "Mérd le a terméket" when the article has no weight, then
   by the unit chosen at receiving: pallet or box → BT2 a label for every unit at once (the pieces
   of a full one from the article, the broken one from receiving, Bontott for another; a mixed unit
   one by one), BT3 scan the label, BT4 scan the suggested location; piece → BT5/BT7 the article
   (EAN or search) or BT6 its own pick face with a location label, BT8 scan the pick face.
   Asztali nézet (#/betarolas): one BT is one receipt or return; the list shows the open ones, the
   deadline first. Its adatlap (#/betarolas/12): the facts, then the tables as tabs: the items (told
   apart by article number and LOT), the pallets and boxes, the putaway movements. */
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
  // a unit's label: its code, the client, BONTOTT when broken, the articles (no quantity), 3/20
  const unitLabels = (u) => [{
    code: u.code, title: u.client_name, flag: u.broken ? 'BONTOTT' : '',
    lines: [...u.contents.map((c) => `${c.sku} ${c.name}${c.lot ? `, LOT ${c.lot}` : ''}`),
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
  // stored when and by whom. Shown under the BT2 form.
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
        ${FL.can('putaway.work') ? html`<div class="hh-actions"><a class="btn" href="${HH}/uj">${FL.icon('package')}Új betárolás (csomagolóanyag)</a></div>` : ''}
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

  /* ---------------------------------------------------------------- Új betárolás: packaging from a supplier */
  // The delivery being stored: the supplier and its lines so far, kept while the operator moves on
  // the screen, dropped when stored or given up. A line: scan the packaging location (the packaging
  // kept there comes with it; an empty one asks which), then the count.
  let delivery = null;
  async function hhPackaging(root) {
    const [suppliers, { items: packs }, locs] = await Promise.all([ui.clientOptions('packaging'), api.get('/api/packaging'),
      api.get('/api/lookup/locations', { kind: 'packaging' })]);
    const active = packs.filter((p) => p.active);
    const holder = new Map(packs.flatMap((p) => p.places.map((x) => [x.location_id, p])));
    if (!delivery) delivery = { client: null, lines: [], at: null };
    const d = delivery;
    const draw = (focus) => {
      if (!d.client) {
        root.innerHTML = String(FL.hh.step({
          title: 'Új betárolás', sub: 'Csomagolóanyag érkezett. Válaszd ki a beszállítót.',
          body: html`${suppliers.length ? html`<div class="hh-list">${suppliers.map((s) => html`<button class="hh-item" type="button" data-action="supplier" data-id="${s.value}">
              ${FL.icon('package')}<span><b>${s.label}</b><small>${[s.data.code, s.data.city].filter(Boolean).join(' · ')}</small></span></button>`)}</div>`
            : ui.empty('Nincs csomagolóanyag-beszállító. Az asztali gépen, az Ügyfeleknél állítható be a partner típusa.', 'package')}
            <div class="hh-actions"><button class="btn" type="button" data-action="drop">Vissza a listához</button></div>`,
        }));
      } else {
        const at = d.at;
        root.innerHTML = String(FL.hh.step({
          title: 'Csomagolóanyag betárolása', sub: d.client.name,
          body: html`${FL.hh.scan({ id: 'pk-loc', label: 'Csomagolóanyag-hely', placeholder: 'Hely szkennelése (ANYAG-…)' })}${FL.hh.msgBox()}
            ${at ? html`<div class="hh-card hh-card--target"><span class="muted">Hely</span><p class="hh-big">${at.loc.code}</p>
              ${at.pkg ? html`<div class="hh-row"><b>${at.pkg.name}</b><span class="muted">${at.pkg.size || ''}</span></div>`
    : ui.field({ name: 'pk_pkg', label: 'Melyik csomagolóanyag kerül ide?', type: 'select', placeholder: 'Válassz', options: active.map((p) => [p.id, p.size ? `${p.name} (${p.size})` : p.name]) })}
              ${ui.field({ name: 'pk_qty', label: 'Hány darab?', type: 'number', int: true, min: 1, attrs: 'inputmode="numeric"' })}
              <div class="hh-actions"><button class="btn btn--primary" type="button" data-action="add">${FL.icon('plus')}Hozzáadás</button>
                <button class="btn" type="button" data-action="cancel-at">Másik hely</button></div></div>` : ''}
            ${d.lines.length ? html`<h2 class="hh-sub">Betárolásra (${d.lines.length})</h2><div class="hh-card">${d.lines.map((l, i) => html`<div class="hh-row">
              <span><b>${l.name}</b> <span class="muted">→ ${l.code}</span></span><span><b>${fmt.int(l.qty)} db</b>
              <button class="btn btn--ghost btn--icon" type="button" data-action="remove" data-i="${i}" aria-label="Sor törlése">${FL.icon('trash')}</button></span></div>`)}</div>` : ''}
            <div class="hh-actions">
              <button class="btn btn--primary" type="button" data-action="store" ${d.lines.length ? '' : 'disabled'}>${FL.icon('check')}Betárolás${d.lines.length ? ` (${d.lines.length} sor)` : ''}</button>
              <button class="btn" type="button" data-action="drop">Mégse</button></div>`,
        }));
        FL.hh.bindScan(root, 'pk-loc', async (code) => {
          const loc = locs.items.find((l) => l.code.toUpperCase() === code.trim().toUpperCase());
          if (!loc) throw new Error(`Ez nem csomagolóanyag-hely: ${code}`);
          // the packaging kept there, or the one this delivery already puts there
          const line = d.lines.find((l) => l.location_id === loc.id);
          d.at = { loc, pkg: holder.get(loc.id) || (line && active.find((p) => p.id === line.packaging_id)) || null };
          draw('[name="pk_qty"]');
        });
        // Enter on the count adds the line
        const qty = root.querySelector('[name="pk_qty"]');
        if (qty) qty.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); root.querySelector('[data-action="add"]').click(); } });
      }
      if (focus) { const el = root.querySelector(focus); if (el) el.focus(); }
    };
    ui.bind(root, {
      supplier: (el) => { const s = suppliers.find((x) => String(x.value) === el.dataset.id); d.client = { id: s.value, name: s.label }; draw(); },
      'cancel-at': () => { d.at = null; draw(); },
      add: () => {
        const pkg = d.at.pkg || active.find((p) => String(p.id) === root.querySelector('[name="pk_pkg"]').value);
        const qty = Number(root.querySelector('[name="pk_qty"]').value);
        if (!pkg) { FL.hh.msg(root, 'error', 'Válaszd ki a csomagolóanyagot.'); return; }
        if (!Number.isInteger(qty) || qty < 1) { FL.hh.msg(root, 'error', 'Írd be, hány darab (legalább 1).'); return; }
        const same = d.lines.find((l) => l.location_id === d.at.loc.id && l.packaging_id === pkg.id);
        if (same) same.qty += qty;
        else d.lines.push({ packaging_id: pkg.id, name: pkg.name, location_id: d.at.loc.id, code: d.at.loc.code, qty });
        d.at = null;
        draw();
      },
      remove: (el) => { d.lines.splice(Number(el.dataset.i), 1); draw(); },
      drop: () => { delivery = null; FL.go(HH); },
      store: (el) => ui.run(el, async () => {
        try {
          const made = await api.post('/api/putaways/packaging', { client_id: d.client.id, lines: d.lines.map((l) => ({ packaging_id: l.packaging_id, qty: l.qty, location_id: l.location_id })) });
          delivery = null;
          ui.toast(`${made.number} betárolva.`, 'ok');
          FL.go(HH);
        } catch (err) {
          // the first marked line, by its place
          const [key, msg] = Object.entries(err.fields || {})[0] || [];
          const i = key ? Number(key.split('_').pop()) : NaN;
          fail(root, d.lines[i] ? `${d.lines[i].name} → ${d.lines[i].code}: ${msg}` : err.message);
        }
      }),
    });
    draw();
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
      // fewer pieces in it than a full one: the count corrected, BONTOTT, a new label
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
      if (id === 'uj') return hhPackaging(root);
      return id ? hhItem(root, Number(id)) : hhList(root);
    },
  });

  /* ---------------------------------------------------------------- desktop */
  // A BT's links (the receipt and return pages show theirs).
  FL.putawayLinks = (list) => html`${list.map((b, i) => html`${i ? ', ' : ''}<a class="mono" href="#/betarolas/${b.id}">${b.number}</a> ${FL.status('putaway', b.status)}`)}`;
  const mono = (v) => (v ? html`<span class="mono">${v}</span>` : '');
  const amount = (n, unit) => `${fmt.int(n)} ${unit === 'piece' ? 'db' : unitLabel(unit)}`;

  // The list: one row per open BT (a receipt or a return), the deadline first.
  async function list(root, ctx) {
    root.classList.add('list-page');
    const client = ctx.query.get('client_id') || '';
    const q = ctx.query.get('q') || '';
    const [{ items }, clients] = await Promise.all([api.get('/api/putaways', { client_id: client, q }), ui.clientOptions('all')]);
    const columns = [
      { key: 'number', label: 'BT szám', render: (b) => html`<a class="mono" href="#/betarolas/${b.id}">${b.number}</a>` },
      { key: 'deadline_at', label: 'Határidő', render: (b) => deadline(b.deadline_at) },
      { key: 'client_name', label: 'Partner', cls: 'cap-s' },
      { key: 'source_number', label: 'Forrás', render: (b) => (b.source_type === 'packaging' ? 'Csomagolóanyag' : b.source_number) },
      { key: 'articles', label: 'Cikkek', cls: 'cap-m' },
      { key: 'stored', label: 'Betárolva', align: 'num', render: (b) => `${fmt.int(b.stored)} / ${fmt.int(b.items)} tétel` },
      { key: 'to_label', label: 'Címkére vár', align: 'num', render: (b) => (b.to_label ? `${fmt.int(b.to_label)} egység` : '') },
      { key: 'labelled', label: 'Helyére vár', align: 'num', render: (b) => (b.labelled ? `${fmt.int(b.labelled)} egység` : '') },
      { key: 'no_weight', label: 'Súly', render: (b) => (b.no_weight ? html`<span class="chip" data-tone="warn">Hiányzik: ${fmt.int(b.no_weight)} cikk</span>` : 'Megvan') },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Betárolás', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=BT">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="pa-q">Keresés</label><input class="input" id="pa-q" name="q" type="search" value="${q}" placeholder="BT szám, átvétel vagy visszáru száma, cikkszám, név, egységcímke" autocomplete="off"></div>
        ${ui.field({ name: 'client_id', label: 'Partner', type: 'select', value: client, placeholder: 'Mind', options: clients })}
        ${ui.searchButtons(q || client ? { href: '#/betarolas' } : {})}
      </form>
      ${ui.table({ caption: 'Betárolásra vár', rows: items, columns, rowHref: (b) => `#/betarolas/${b.id}`, empty: 'Nincs betárolásra váró bizonylat.' })}`);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      FL.go(`#/betarolas${FL.qs({ q: e.target.q.value.trim(), client_id: e.target.client_id.value })}`);
    });
    ui.bind(root, { export: () => ui.exportCsv('betarolas', columns, items) });
    return null;
  }

  // The packaging rows of a supplier's delivery (Új betárolás, and Új átvétel with a supplier): each
  // row a packaging, how many, and the packaging location it goes onto (its own place by default, or
  // a free one). entry.body goes into the form; entry.mount(el) wires the rows in it; entry.post(id)
  // makes the BT (stored at once), the errors mapped back to the rows shown.
  FL.packagingEntry = async () => {
    const [{ items: packs }, locs] = await Promise.all([api.get('/api/packaging'), api.get('/api/lookup/locations', { kind: 'packaging' })]);
    const active = packs.filter((p) => p.active);
    const holder = new Map(packs.flatMap((p) => p.places.map((x) => [x.location_id, p])));
    const blank = () => ({ packaging_id: '', qty: '', location_id: '' });
    const LOC_COLS = { cols: ['Tárhely', 'Csomagolóanyag'], empty: 'üres' };
    const rows = [blank()];
    let box = null;
    // in two columns: the place, and the packaging on it (the server refuses one another packaging holds)
    const locOptions = () => locs.items.map((l) => {
      const on = holder.get(l.id);
      return { value: l.id, label: l.code, data: { c0: l.code, c1: on ? on.name : '' } };
    });
    const row = (r, i) => html`<tr>
      <td class="num et-n muted">${i + 1}.</td>
      <td>${ui.field({ name: `packaging_id_${i}`, label: 'Csomagolóanyag', type: 'select', placeholder: 'Válassz', options: active.map((p) => [p.id, p.size ? `${p.name} (${p.size})` : p.name]), value: r.packaging_id })}</td>
      <td>${ui.field({ name: `qty_${i}`, label: 'Mennyiség (db)', type: 'number', int: true, min: 1, value: r.qty })}</td>
      <td>${ui.field({ name: `location_id_${i}`, label: 'Hely', type: 'select', placeholder: 'Válassz helyet', options: locOptions(), value: r.location_id, picker: LOC_COLS })}</td>
      <td><button class="btn btn--ghost btn--icon" type="button" data-drop="${i}" aria-label="Sor törlése" ${rows.length === 1 ? 'disabled' : ''}>${FL.icon('trash')}</button></td>
    </tr>`;
    const keep = () => rows.forEach((r, i) => {
      const el = (n) => box && box.querySelector(`[name="${n}_${i}"]`);
      if (!el('qty')) return;
      r.packaging_id = el('packaging_id').value;
      r.qty = el('qty').value;
      r.location_id = el('location_id').value;
    });
    const draw = (focus) => {
      box.innerHTML = String(html`<table class="table entry-table"><thead><tr><th class="et-n">#</th><th>Csomagolóanyag</th><th class="num et-qty">Db</th><th class="pk-loc">Hely</th><th class="et-del"></th></tr></thead>
        <tbody>${rows.map(row)}</tbody></table>`);
      rows.forEach((r, i) => box.querySelector(`[name="packaging_id_${i}"]`).addEventListener('change', (e) => {
        keep();
        // its own place first
        const p = active.find((x) => String(x.id) === e.target.value);
        if (p && p.places.length) r.location_id = String(p.places[0].location_id);
        draw(`[name="qty_${i}"]`);
      }));
      box.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', () => { keep(); rows.splice(Number(b.dataset.drop), 1); draw(); }));
      if (focus) { const el = box.querySelector(focus); if (el) el.focus(); }
    };
    return {
      body: html`<h3>Csomagolóanyagok</h3>
        <p class="small muted">A beszállító csomagolóanyagot hoz. A hely a csomagolóanyag mostani helye, ha van; másik, üres csomagolóanyag-helyre is tehető. A mennyiség a hely készletéhez adódik.</p>
        <div class="entry-lines" data-pk-lines></div>
        <button class="btn" type="button" data-pk-add>${FL.icon('plus')}Új sor</button>`,
      mount: (el) => {
        box = el.querySelector('[data-pk-lines]');
        el.querySelector('[data-pk-add]').addEventListener('click', () => { keep(); rows.push(blank()); draw(`[name="packaging_id_${rows.length - 1}"]`); });
        draw();
      },
      post: async (clientId) => {
        keep();
        // the empty rows are skipped; the errors come back on the rows sent: mapped to the rows shown
        const sent = rows.map((r, i) => [r, i]).filter(([r]) => r.packaging_id || r.qty || r.location_id);
        try {
          return await api.post('/api/putaways/packaging', {
            client_id: Number(clientId) || null,
            lines: sent.map(([r]) => ({ packaging_id: Number(r.packaging_id) || null, qty: r.qty === '' ? null : Number(r.qty), location_id: Number(r.location_id) || null })),
          });
        } catch (err) {
          if (err.fields) err.fields = Object.fromEntries(Object.entries(err.fields).map(([k, msg]) => [k.replace(/_(\d+)$/, (m, n) => `_${sent[Number(n)] ? sent[Number(n)][1] : n}`), msg]));
          throw err;
        }
      },
    };
  };

  // Új betárolás (the taskbar's button): a partner from the list. A packaging supplier (a partner of
  // type Csomagolóanyag-beszállító) brings packaging: its rows (FL.packagingEntry); the BT is stored
  // at once and its sheet opens. A client's goods come with a receipt (ÁT): its BT is made by it.
  FL.actions.newPutaway = () => packagingPutaway();
  async function packagingPutaway() {
    const [partners, entry] = await Promise.all([ui.clientOptions('all'), FL.packagingEntry()]);
    const supplierOf = (id) => partners.find((o) => String(o.value) === String(id) && o.data.kind === 'packaging');
    ui.dialog({
      title: 'Új betárolás',
      size: 'wide',
      submitLabel: 'Betárolás',
      body: html`<div class="form-grid">
          ${ui.field({ name: 'client_id', label: 'Partner', type: 'select', required: true, placeholder: 'Válassz', options: partners })}
        </div>
        <p data-client hidden>Az ügyfél áruja átvétellel érkezik: <a href="#/atvetelek">Átvételek</a>, Új átvétel.</p>
        <div data-supplier hidden>${entry.body}</div>
        ${partners.some((o) => o.data.kind === 'packaging') ? '' : html`<p class="small muted">Csomagolóanyag-beszállító még nincs: az <a href="#/torzsadatok/ugyfelek">Ügyfeleknél</a> vedd fel, vagy állítsd a partner típusát Csomagolóanyag-beszállítóra.</p>`}`,
      onOpen: (d) => {
        const form = d.form;
        // the partner decides: a supplier's packaging rows, or the note on a client's receipt
        const partner = () => {
          const v = form.client_id.value;
          form.querySelector('[data-supplier]').hidden = !supplierOf(v);
          form.querySelector('[data-client]').hidden = !v || !!supplierOf(v);
        };
        form.client_id.addEventListener('change', partner);
        entry.mount(form.querySelector('[data-supplier]'));
        partner();
      },
      onSubmit: async (form) => {
        if (!form.client_id.value) throw new FL.ApiError(400, 'bad_request', 'Válassz partnert.', { client_id: 'Válassz partnert.' });
        if (!supplierOf(form.client_id.value)) throw new FL.ApiError(400, 'bad_request', 'Ügyfél áruja átvétellel érkezik.', { client_id: 'Ügyfélnél: Új átvétel az Átvételeknél.' });
        const made = await entry.post(form.client_id.value);
        ui.toast(`${made.number} betárolva.`, 'ok');
        FL.go(`#/betarolas/${made.id}`);
      },
    });
  }

  // The items of a BT are told apart by article number and LOT: the lines of one article with one
  // LOT (a pallet line and a box line) are one item, their units under it.
  function itemsBySkuLot(items) {
    const groups = new Map();
    for (const it of items) {
      const key = `${it.product_id}|${it.lot}`;
      if (!groups.has(key)) groups.set(key, { key, product_id: it.product_id, sku: it.sku, name: it.name, lot: it.lot, expiry: it.expiry, serial: it.serial, parts: [] });
      const g = groups.get(key);
      g.parts.push(it);
      if (!g.expiry && it.expiry) g.expiry = it.expiry;
    }
    return [...groups.values()].map((g, i) => {
      const units = g.parts.filter((x) => x.unit_type !== 'piece');
      const pieces = g.parts.filter((x) => x.unit_type === 'piece');
      const byType = new Map();
      for (const x of g.parts) byType.set(x.unit_type, (byType.get(x.unit_type) || 0) + x.qty);
      const places = new Map();
      for (const x of g.parts) for (const pl of x.places) places.set(pl.code, (places.get(pl.code) || 0) + pl.qty);
      const storedUnits = units.reduce((a, x) => a + x.units.filter((u) => u.stored_at).length, 0);
      const unitCount = units.reduce((a, x) => a + x.qty, 0);
      const known = g.parts.every((x) => x.unit_type === 'piece' || x.note_qty != null);
      return {
        ...g, n: i + 1,
        qtyText: [...byType].map(([t, n]) => amount(n, t)).join(', '),
        pcs: known ? g.parts.reduce((a, x) => a + (x.unit_type === 'piece' ? x.qty : x.note_qty), 0) : null,
        labelled: units.length ? `${fmt.int(units.reduce((a, x) => a + x.done_qty, 0))} / ${fmt.int(unitCount)}` : 'Nem kell',
        storedText: [units.length ? `${fmt.int(storedUnits)} / ${fmt.int(unitCount)} egység` : '', pieces.length ? `${fmt.int(pieces.reduce((a, x) => a + x.done_qty, 0))} / ${fmt.int(pieces.reduce((a, x) => a + x.qty, 0))} db` : ''].filter(Boolean).join(', '),
        places: [...places].map(([code, qty]) => (places.size > 1 ? `${code} (${fmt.int(qty)} db)` : code)).join(', '),
        no_weight: g.parts.some((x) => x.status === 'waiting' && !x.weight_g),
        status: g.parts.every((x) => x.status === 'stored') ? 'stored' : 'waiting',
      };
    });
  }

  // Every pallet and box of the BT as a row, labelled or not.
  function unitRows(items) {
    const STATE = { pending: ['Címkére vár', 'neutral'], labelled: ['Felcímkézve, helyére vár', 'info'], stored: ['Betárolva', 'ok'] };
    const rows = [];
    for (const it of items.filter((x) => x.unit_type !== 'piece')) {
      const made = it.units.map((u, i) => ({ ...u, no: i + 1, qty: u.stored_qty ?? u.waiting_qty, state: u.stored_at ? 'stored' : 'labelled' }));
      for (let no = made.length + 1; no <= it.qty; no++) made.push({ no, state: 'pending' });
      rows.push(...made.map((u) => ({ ...u, sku: it.sku, name: it.name, product_id: it.product_id, lot: it.lot, of: it.qty, kind: it.unit_type })));
    }
    const columns = [
      { key: 'sku', label: 'Cikkszám', render: (u) => html`<a class="mono" href="#/torzsadatok/cikkek/${u.product_id}">${u.sku}</a>` },
      { key: 'name', label: 'Megnevezés', cls: 'cap-m' },
      { key: 'lot', label: 'LOT' },
      { key: 'no', label: 'Egység', render: (u) => `${u.no}/${u.of} ${unitLabel(u.kind)}` },
      { key: 'code', label: 'Egységcímke', render: (u) => mono(u.code) },
      { key: 'qty', label: 'Darab', align: 'num', render: (u) => (u.qty == null ? '' : fmt.int(u.qty)) },
      { key: 'state', label: 'Állapot', render: (u) => html`<span class="chip" data-tone="${STATE[u.state][1]}">${STATE[u.state][0]}</span>${u.broken ? html` <span class="chip" data-tone="warn">Bontott</span>` : ''}` },
      { key: 'location', label: 'Hely', render: (u) => (u.state === 'pending' ? '' : mono(u.state === 'stored' ? u.location || u.stored_to : u.location)) },
      { key: 'stored_at', label: 'Betárolva', render: (u) => (u.stored_at ? fmt.dateTime(u.stored_at) : '') },
      { key: 'user', label: 'Felhasználó', render: (u) => u.stored_by || u.created_by_name || '' },
    ];
    return { rows, columns };
  }

  // The BT adatlap: the facts, then its tables as tabs: the items (article and LOT), the pallets
  // and boxes, the putaway movements.
  async function sheet(root, id) {
    const { doc: d, items, movements, packaging } = await api.get(`/api/putaways/${id}`);
    if (d.source_type === 'packaging') return packagingSheet(root, d, packaging);
    const groups = itemsBySkuLot(items);
    const units = unitRows(items);
    const stored = groups.filter((g) => g.status === 'stored').length;
    const anyTrack = (k) => groups.some((g) => g[k]);
    const itemCols = [
      { key: 'n', label: '#', align: 'num' },
      { key: 'sku', label: 'Cikkszám', render: (g) => html`<a class="mono" href="#/torzsadatok/cikkek/${g.product_id}">${g.sku}</a>` },
      { key: 'name', label: 'Megnevezés', cls: 'cap-m' },
      { key: 'lot', label: 'LOT' },
      ...(anyTrack('expiry') ? [{ key: 'expiry', label: 'Lejárat', render: (g) => (g.expiry ? fmt.date(g.expiry) : '') }] : []),
      ...(anyTrack('serial') ? [{ key: 'serial', label: 'Sorozatszám' }] : []),
      { key: 'qtyText', label: 'Mennyiség', align: 'num' },
      { key: 'pcs', label: 'Darab', align: 'num', render: (g) => (g.pcs == null ? '' : fmt.int(g.pcs)) },
      { key: 'labelled', label: 'Felcímkézve', align: 'num' },
      { key: 'storedText', label: 'Betárolva', align: 'num' },
      { key: 'places', label: 'Hely', render: (g) => mono(g.places) },
      { key: 'weight', label: 'Súly', render: (g) => (g.no_weight ? html`<span class="chip" data-tone="warn">Hiányzik</span>` : '') },
      { key: 'status', label: 'Állapot', render: (g) => FL.status('putaway', g.status) },
    ];
    const source = d.source_number ? html`<a href="${FL.docHref(d.source_type === 'return' ? 'VR' : 'AT', d.source_id)}">${d.source_number}</a>` : '';
    root.innerHTML = String(html`
      ${ui.pageHead({ title: `${d.number} · ${d.client_name}`, crumb: { href: '#/betarolas', label: 'Betárolás' } })}
      <section class="panel">${ui.facts([
        { label: 'Állapot', value: FL.status('putaway', d.status) },
        { label: 'Ügyfél', value: html`<a href="#/torzsadatok/ugyfelek/${d.client_id}">${d.client_name}</a>` },
        { label: d.source_type === 'return' ? 'Visszáru' : 'Átvétel', value: source },
        { label: 'Beérkezett', value: d.received_on ? fmt.date(d.received_on) : '' },
        { label: 'Határidő', value: d.status === 'waiting' ? deadline(d.deadline_at) : '' },
        { label: 'Tételek', value: `${fmt.int(groups.length)} (cikkszám és LOT szerint)` },
        { label: 'Betárolva', value: `${fmt.int(stored)} / ${fmt.int(groups.length)} tétel` },
        ...(d.to_label ? [{ label: 'Címkére vár', value: `${fmt.int(d.to_label)} egység` }] : []),
        ...(d.labelled ? [{ label: 'Helyére vár', value: `${fmt.int(d.labelled)} felcímkézett egység` }] : []),
        { label: 'Létrehozva', value: fmt.dateTime(d.created_at) },
        { label: 'Lezárva', value: d.done_at ? fmt.dateTime(d.done_at) : '' },
      ])}</section>
      ${ui.tabPanels([
        { key: 'items', label: 'Tételek', count: groups.length, body: ui.table({ caption: 'Tételek', rows: groups, columns: itemCols, rowHref: (g) => `#/torzsadatok/cikkek/${g.product_id}` }) },
        ...(units.rows.length ? [{ key: 'units', label: 'Raklapok és dobozok', count: units.rows.length, body: ui.table({ caption: 'Raklapok és dobozok', rows: units.rows, columns: units.columns, cls: 'unit-table' }) }] : []),
        { key: 'moves', label: 'Mozgások', count: movements.length, body: ui.table({ caption: 'Mozgások', rows: movements, columns: FL.movementColumns, empty: 'Még nincs betárolva.' }) },
      ])}`);
    return null;
  }

  // A packaging BT: the supplier, the packaging lines and where each went. Stored when it was made.
  function packagingSheet(root, d, lines) {
    const kinds = FL.state.meta.packagingKinds;
    const columns = [
      { key: 'n', label: '#', align: 'num', render: (l) => lines.indexOf(l) + 1 },
      { key: 'name', label: 'Csomagolóanyag', cls: 'cap-m' },
      { key: 'kind', label: 'Típus', render: (l) => kinds[l.kind] || l.kind },
      { key: 'size', label: 'Méret' },
      { key: 'qty', label: 'Mennyiség', align: 'num', render: (l) => `${fmt.int(l.qty)} db` },
      { key: 'location_code', label: 'Hely', render: (l) => mono(l.location_code) },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: `${d.number} · ${d.client_name}`, crumb: { href: '#/betarolas', label: 'Betárolás' } })}
      <section class="panel">${ui.facts([
        { label: 'Állapot', value: FL.status('putaway', d.status) },
        { label: 'Beszállító', value: html`<a href="#/torzsadatok/ugyfelek/${d.client_id}">${d.client_name}</a>` },
        { label: 'Forrás', value: 'Csomagolóanyag' },
        { label: 'Tételek', value: fmt.int(lines.length) },
        { label: 'Mennyiség', value: `${fmt.int(lines.reduce((a, l) => a + l.qty, 0))} db` },
        { label: 'Betárolta', value: d.created_by_name || '' },
        { label: 'Betárolva', value: fmt.dateTime(d.done_at || d.created_at) },
      ])}</section>
      ${ui.tabPanels([
        { key: 'items', label: 'Csomagolóanyagok', count: lines.length, body: ui.table({ caption: 'Csomagolóanyagok', rows: lines, columns }) },
      ])}`);
    return null;
  }

  FL.view('putaway', {
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? sheet(root, Number(id)) : list(root, ctx);
    },
  });
})();
