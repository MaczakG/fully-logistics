/* Kiszedés (docs/specifikacio.md 4., KS1-KS5).
   Kézi eszköz (#/kezi/kiszedes/...): the orders to pick, only who they go to, their numbers and
   address (KS1); the operator taps one (or goes on with the one in progress); a tote for it (KS5);
   then item by item in walking order: scan the location, the article (EAN or unit label; without
   EAN the location identifies it, the photo shows it), type the quantity (KS2): it goes into the
   order's tote, scanned once at the start (no tote scan per item); less than asked is a shortage:
   the rest comes from another location (KS3-KS4); at the end the tote is closed for packing (KS5).
   Asztali nézet (#/kiszedes): the komissiók (orders being picked and waiting, in picking order) and
   the pickings in progress. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const HH = '#/kezi/kiszedes';
  const STAFF = ['admin', 'shift_lead', 'operator'];
  const buzz = () => { if (navigator.vibrate) navigator.vibrate(200); };

  // KS1: the orders to pick, the 14:00 ones first; only the customer, the numbers and the address. One the
  // picker began and did not leave (Kilépés) is on top: go on with it, or leave it to pick another.
  async function hhStart(root) {
    const d = await api.get('/api/picking');
    const where = (o) => [[o.zip, o.city].filter(Boolean).join(' '), o.address].filter(Boolean).join(', ');
    const a = d.active;
    root.innerHTML = String(FL.hh.step({
      code: 'KS1', title: 'Kiszedés', sub: 'Válaszd ki a rendelést. A 14:00-ig beérkezettek vannak elöl.',
      body: html`${a ? html`<h2 class="hh-sub">Megkezdett kiszedés</h2><div class="hh-list"><a class="hh-item" href="${HH}/${a.id}">
          ${FL.icon('arrow-right')}<span><b>${a.customer_name || a.number}</b><small>${a.order_number || ''} · folytatás</small></span></a></div>
          <div class="hh-actions"><button class="btn" type="button" data-action="leave" data-id="${a.id}">${FL.icon('sign-out')}Kilépés a megkezdettből</button></div>
          <h2 class="hh-sub">Kiszedhető rendelések</h2>` : ''}
        ${d.pickable.length ? html`<div class="hh-list">${d.pickable.map((o) => html`<button class="hh-item" type="button" data-action="take" data-id="${o.id}">
          ${FL.icon('package')}<span><b>${o.customer_name}</b><small>${o.number}${o.external_number ? ` · ${o.external_number}` : ''}</small><small>${where(o)}</small>${o.tote ? html`<small>Rekesz: <b>${o.tote}</b></small>` : ''}</span></button>`)}</div>`
        : ui.empty('Nincs kiszedhető rendelés.', 'list-checks')}`,
    }));
    ui.bind(root, {
      take: async (el) => {
        try {
          el.disabled = true;
          const t = await api.post('/api/picking', { order_id: Number(el.dataset.id) });
          FL.go(`${HH}/${t.id}`);
        } catch (err) {
          ui.toast(err.message, 'error');
          FL.reload(); // someone else took it: the list without it
        }
      },
      leave: (el) => leaveTask(el, Number(el.dataset.id)),
    });
    return null;
  }

  // Kilépés: the order goes back to the list (Kiszedhető), for anyone; a tote already scanned stays the
  // order's, with what is in it, and the rest is picked into it next time. The picker sees the list again.
  const leave = (id) => html`<div class="hh-actions"><button class="btn" type="button" data-action="leave" data-id="${id}">${FL.icon('sign-out')}Kilépés</button></div>
    <p class="muted small">Kilépéskor a rendelés visszakerül a kiszedhetők közé. A beszkennelt rekesz a rendelésé marad, a benne lévő áruval együtt.</p>`;
  const leaveTask = (el, id) => ui.run(el, async () => {
    const r = await api.post(`/api/picking/${id}/leave`, {});
    ui.toast(r.tote ? `Kiléptél. A(z) ${r.tote} rekesz a rendelésé marad, a rendelés újra kiszedhető.` : 'Kiléptél. A rendelés újra kiszedhető.', 'ok');
    if (location.hash === HH) FL.reload(); else FL.go(HH);
  });

  async function hhRound(root, id) {
    let t = await api.get(`/api/picking/${id}`);
    let phase = 'location';
    let qty = null;
    const orderOf = (orderId) => t.orders.find((o) => o.order_id === orderId);
    const progress = () => `${t.items.filter((i) => i.status !== 'open').length} / ${t.items.length} tétel`;

    const draw = () => {
      if (t.status === 'done') return drawDone();
      if (t.totes_missing.length) return drawTote();
      if (!t.next) return drawFinish();
      const it = t.next;
      const o = orderOf(it.order_id);
      root.innerHTML = String(FL.hh.step({
        code: `${o.number} · ${progress()}`, title: phase === 'location' ? 'Menj a helyre' : phase === 'product' ? 'Szkenneld a terméket' : 'Mennyiség',
        body: html`<div class="hh-card hh-card--target">
            <div class="hh-row"><span class="muted">Hely</span><span class="muted">KS2</span></div><p class="hh-big">${it.location}</p>
            <div class="hh-prod">${FL.hh.photo(it.photo_id, it.name)}<span><b>${it.name}</b><span class="muted">${it.sku}${it.lot ? ` · LOT ${it.lot}` : ''}${it.unit ? ` · ${it.unit}` : ''}</span></span></div>
            <div class="hh-row"><span>Kiszedendő</span><b class="hh-big">${fmt.int(it.qty)} db</b></div>
            <div class="hh-row"><span>${o.number}</span><b>Rekesz: ${o.tote}</b></div>
            ${o.again ? html`<small class="muted">A rendelés többi tétele ebben a rekeszben van.</small>` : ''}</div>
          ${phase === 'qty' ? html`<form class="hh-step" data-qty novalidate>
              ${ui.field({ name: 'qty', label: 'Mennyi van a kezedben? (db)', type: 'number', int: true, min: 0, max: it.qty, required: true, attrs: 'inputmode="numeric"' })}
              ${FL.hh.msgBox()}
              <div class="hh-actions"><button class="btn btn--primary" type="submit">${FL.icon('check')}A rekeszbe (${o.tote})</button></div></form>`
            : html`${FL.hh.scan({ id: 'ks-scan', label: 'Szkennelés', placeholder: phase === 'location' ? 'Hely szkennelése' : 'Termék EAN vagy egységcímke' })}${FL.hh.msgBox()}`}
          ${phase !== 'location' ? html`<button class="btn" type="button" data-action="restart">${FL.icon('arrow-left')}Újra a helytől</button>` : ''}
          ${leave(t.id)}`,
      }));
      const base = `/api/picking/${t.id}/items/${it.id}`;
      if (phase === 'qty') {
        const form = root.querySelector('[data-qty]');
        form.qty.focus();
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const n = Number(form.qty.value);
          if (form.qty.value === '' || !Number.isInteger(n) || n < 0 || n > it.qty) { ui.toast(`0 és ${it.qty} közötti számot írj.`, 'error'); return; }
          if (n < it.qty && !(await ui.confirm({ title: 'Hiány', text: `${it.qty} db helyett csak ${n} db van a(z) ${it.location} helyen?`, confirmLabel: 'Igen, hiány' }))) return;
          qty = n;
          // into the order's tote, scanned at the start: no tote scan here
          await pick(base, o.tote);
        });
        return;
      }
      FL.hh.bindScan(root, 'ks-scan', async (code) => {
        if (phase === 'location') {
          const r = await api.post(`${base}/location`, { code });
          phase = r.identified ? 'qty' : 'product';
        } else {
          await api.post(`${base}/product`, { code });
          phase = 'qty';
        }
        draw();
      });
    };

    const pick = async (base, tote) => {
      try {
        const n = qty;
        t = await api.post(`${base}/pick`, { qty, tote });
        if (t.short) ui.toast(t.short.replacement ? `Hiány rögzítve. A maradék innen jön: ${t.short.replacement}.` : 'Hiány rögzítve. Másik hely nincs: a rendelés hiányosan megy tovább.', 'info');
        else if (n) ui.toast(`${fmt.int(n)} db a(z) ${tote} rekeszbe.`, 'ok');
        phase = 'location';
        qty = null;
        draw();
      } catch (err) {
        FL.hh.msg(root, 'error', err.message);
        buzz();
      }
    };

    const drawTote = () => {
      const o = orderOf(t.totes_missing[0]);
      // what goes into the tote, a product once (it may come from several places), so the picker
      // takes a tote that fits
      const goods = [...t.items.filter((i) => i.order_id === o.order_id).reduce((m, i) => {
        const g = m.get(i.product_id) || { name: i.name, sku: i.sku, qty: 0 };
        g.qty += i.qty;
        return m.set(i.product_id, g);
      }, new Map()).values()];
      root.innerHTML = String(FL.hh.step({
        code: 'KS5', title: 'Rekesz a rendeléshez', sub: 'Ezek kerülnek a rekeszbe: ehhez illő üres rekeszt vegyél, és szkenneld be. Tételenként nem kell újra szkennelni.',
        body: html`<div class="hh-card hh-card--target"><p class="hh-big">${o.customer_name}</p><span class="muted">${o.number} · ${FL.state.meta.carriers[o.carrier] || ''}</span></div>
          <div class="hh-card hh-goods"><div class="hh-row muted"><span>Termék</span><span>Összesen: ${fmt.int(goods.reduce((n, g) => n + g.qty, 0))} db</span></div>
            ${goods.map((g) => html`<div class="hh-row"><span>${g.name} <span class="muted">${g.sku}</span></span><b>${fmt.int(g.qty)} db</b></div>`)}</div>
          ${FL.hh.scan({ id: 'ks-tote', label: 'Rekesz', placeholder: 'Üres rekesz szkennelése' })}${FL.hh.msgBox()}
          ${leave(t.id)}`,
      }));
      FL.hh.bindScan(root, 'ks-tote', async (code) => {
        t = await api.post(`/api/picking/${t.id}/tote`, { order_id: o.order_id, code });
        draw();
      });
    };

    // KS5: everything is in the tote; closing it sends the order to packing
    const drawFinish = () => {
      root.innerHTML = String(FL.hh.step({
        code: 'KS5', title: 'Rekesz lezárása', sub: 'Minden tétel a rekeszben van. Zárd le a rekeszt: a rendelés a csomagolásra kerül.',
        body: html`<div class="hh-card">${t.orders.map((o) => html`<div class="hh-row"><span>${o.number}${o.status === 'cancelled' ? ' (törölve)' : ''}</span><b>${o.tote || '-'}</b></div>`)}</div>
          <div class="hh-actions"><button class="btn btn--primary btn--lg" type="button" data-action="close-tote">${FL.icon('check')}Rekesz lezárása</button></div>
          ${leave(t.id)}`,
      }));
    };

    const drawDone = () => {
      const short = t.items.filter((i) => i.status === 'short');
      root.innerHTML = String(FL.hh.step({
        code: t.number, title: 'Kiszedés kész', sub: `${t.orders.map((o) => `${o.number} (${o.customer_name})`).join(', ')}: a rekesz lezárva, a rendelés csomagolásra vár.`,
        body: html`${short.length ? ui.notice(`${short.length} helyen hiány volt; a helyeket a műszakvezető ellenőrzi.`, 'warn') : ''}
          <div class="hh-actions"><a class="btn" href="#/kezi">Kezdőképernyő</a><a class="btn btn--primary" href="${HH}">${FL.icon('list-checks')}Következő rendelés</a></div>`,
      }));
    };

    ui.bind(root, {
      restart: () => { phase = 'location'; qty = null; draw(); },
      leave: (el) => leaveTask(el, t.id),
      'close-tote': (el) => ui.run(el, async () => { t = await api.post(`/api/picking/${t.id}/finish`, {}); draw(); }),
    });
    draw();
    return null;
  }

  FL.hh.process({
    key: 'kiszedes', label: 'Kiszedés', icon: 'list-checks', count: 'picking', order: 30, roles: STAFF,
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? hhRound(root, Number(id)) : hhStart(root);
    },
  });

  /* ---------------------------------------------------------------- desktop: komissiók, pickings */
  // Komissiók: the orders being picked (their picking, operator, tote, how much is in it) and those
  // waiting, in the order the handheld lists them. Folyamatban: the pickings in progress. A Nézet
  // choice switches between the two.
  const carrierName = (c) => (c ? FL.state.meta.carriers[c] || c : '');
  /* ---------------------------------------------------------------- desktop: Rekeszek */
  // Every tote with the order in it now; a tote's page lists the order's lines in one table: still
  // to pick (and from where) or already in the tote.
  const TOTE_STATES = {
    free: ['Szabad', 'ok'], picking: ['Kiszedés alatt', 'info'], paused: ['Kiszedésre vár', 'warn'], picked: ['Csomagolásra vár', 'warn'], packing: ['Csomagolás alatt', 'info'],
    goods: ['Áru van benne, rendelés nélkül', 'danger'],
  };
  const LINE_STATES = { done: ['Kiszedve', 'ok'], open: ['Kiszedésre vár', 'info'], short: ['Hiány, nincs készlet', 'danger'] };
  const chip = ([label, tone]) => html`<span class="chip" data-tone="${tone}">${label}</span>`;
  const TOTES = '#/kiszedes/rekeszek';

  async function totes(root, ctx) {
    root.classList.add('list-page');
    const q = ctx.query.get('q') || '';
    const state = TOTE_STATES[ctx.query.get('allapot')] ? ctx.query.get('allapot') : '';
    const d = await api.get('/api/totes');
    const count = (k) => d.items.filter((t) => t.state === k).length;
    const rows = d.items.filter((t) => (!state || t.state === state)
      && (!q || [t.code, t.order_number, t.customer_name, t.client_name, t.task_number, t.picker, t.worker].some((x) => String(x || '').toLowerCase().includes(q.toLowerCase()))));
    const cols = [
      { key: 'code', label: 'Rekesz', render: (t) => html`<a class="mono" href="${TOTES}/${t.id}">${t.code}</a>` },
      { key: 'state', label: 'Állapot', render: (t) => chip(TOTE_STATES[t.state]) },
      { key: 'worker', label: 'Dolgozik rajta', render: (t) => (t.worker ? html`<b>${t.worker}</b>` : '') },
      { key: 'order_number', label: 'Rendelés', render: (t) => (t.order_id ? html`<a href="#/rendelesek/${t.order_id}">${t.order_number}</a>` : '') },
      { key: 'client_name', label: 'Ügyfél' },
      { key: 'customer_name', label: 'Vásárló' },
      { key: 'task_number', label: 'Kiszedés', render: (t) => (t.task_id ? html`<a class="mono" href="#/rendelestortenet/k/${t.task_id}">${t.task_number}</a>` : '') },
      { key: 'picker', label: 'Kiszedte' },
      { key: 'picked', label: 'Kiszedve (db)', align: 'num', render: (t) => (t.order_id ? `${fmt.int(t.picked)} / ${fmt.int(t.ordered)}` : t.on_tote ? fmt.int(t.on_tote) : '') },
      { key: 'missing', label: 'Kiszedésre vár (db)', align: 'num', render: (t) => (t.missing ? html`<b>${fmt.int(t.missing)}</b>` : '') },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Rekeszek', crumb: { href: '#/kiszedes', label: 'Kiszedés' }, actions: html`<button class="btn" type="button" data-action="new">${FL.icon('plus')}Új rekeszek</button>
        <button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        ${ui.field({ name: 'allapot', label: 'Állapot', type: 'select', value: state, placeholder: `Mind (${d.items.length})`,
          options: Object.entries(TOTE_STATES).map(([k, [label]]) => [k, `${label} (${count(k)})`]) })}
        <div class="field field--grow"><label for="tote-q">Keresés</label><input class="input" id="tote-q" name="q" type="search" value="${q}" placeholder="Rekesz, rendelés, vásárló, kiszedés, felhasználó" autocomplete="off"></div>
        ${ui.searchButtons(q || state ? { href: TOTES } : {})}
      </form>
      ${ui.table({ caption: 'Rekeszek', rows, columns: cols, rowHref: (t) => `${TOTES}/${t.id}`,
        empty: d.items.length ? 'Nincs a szűrésnek megfelelő rekesz.' : 'Még nincs rekesz. Vegyél fel néhányat az Új rekeszek gombbal.' })}`);
    const form = root.querySelector('[data-filters]');
    form.allapot.addEventListener('change', () => form.requestSubmit());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      FL.go(`${TOTES}${FL.qs({ allapot: form.allapot.value, q: form.q.value.trim() })}`);
    });
    ui.bind(root, {
      export: () => ui.exportCsv('rekeszek', cols, rows),
      new: () => ui.dialog({
        title: 'Új rekeszek',
        size: 'narrow',
        submitLabel: 'Felvétel',
        body: html`<div class="form-grid">
          ${ui.field({ name: 'prefix', label: 'Kód eleje', required: true, value: 'R-', span: 'all', hint: 'A rekesz kódja: a kód eleje és a sorszám, pl. R-001. Ez kerül a rekesz címkéjére.' })}
          ${ui.field({ name: 'from', label: 'Első sorszám', type: 'number', int: true, min: 0, required: true, value: 1 })}
          ${ui.field({ name: 'to', label: 'Utolsó sorszám', type: 'number', int: true, min: 0, required: true, value: 20 })}</div>`,
        onSubmit: async (f) => {
          const v = ui.formValues(f);
          const r = await api.post('/api/totes', { prefix: v.prefix, from: v.from, to: v.to });
          ui.toast(`${fmt.int(r.created)} új rekesz${r.skipped.length ? `; ${r.skipped.length} kód már létezett: ${r.skipped.slice(0, 5).join(', ')}${r.skipped.length > 5 ? '...' : ''}` : ''}.`, 'ok');
          FL.reload();
        },
      }),
    });
    return null;
  }

  async function tote(root, id) {
    const t = await api.get(`/api/totes/${id}`);
    // one table: still to pick first, then what is in the tote
    const lines = [...t.lines].sort((a, b) => (a.state === 'done') - (b.state === 'done'));
    const article = (l) => html`<a href="#/torzsadatok/cikkek/${l.product_id}">${l.sku}</a> ${l.name}`;
    const lineCols = [
      { key: 'sku', label: 'Cikk', render: article },
      { key: 'qty', label: 'Rendelt (db)', align: 'num', render: (l) => fmt.int(l.qty) },
      { key: 'picked_qty', label: 'Kiszedve (db)', align: 'num', render: (l) => fmt.int(l.picked_qty) },
      { key: 'missing', label: 'Kiszedésre vár (db)', align: 'num', render: (l) => (l.missing ? html`<b>${fmt.int(l.missing)}</b>` : '') },
      { key: 'open_from', label: 'Honnan', render: (l) => l.open_from || '' },
      { key: 'state', label: 'Állapot', render: (l) => chip(LINE_STATES[l.state]) },
    ];
    const goodsCols = [
      { key: 'sku', label: 'Cikk', render: article },
      { key: 'qty', label: 'Db', align: 'num', render: (l) => fmt.int(l.qty) },
      { key: 'lot', label: 'LOT' },
      { key: 'expiry', label: 'Lejárat', render: (l) => (l.expiry ? fmt.date(l.expiry) : '') },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: t.code, crumb: { href: TOTES, label: 'Rekeszek' }, chips: chip(TOTE_STATES[t.state]) })}
      <section class="panel">${ui.facts(t.order_id ? [
        { label: 'Rendelés', value: html`<a href="#/rendelesek/${t.order_id}">${t.order_number}</a> ${FL.status('order', t.order_status)}` },
        { label: 'Ügyfél', value: t.client_name },
        { label: 'Vásárló', value: t.customer_name || '-' },
        { label: 'Futár', value: t.carrier ? FL.state.meta.carriers[t.carrier] || t.carrier : '-' },
        { label: 'Dolgozik rajta', value: t.worker || '-' },
        { label: 'Kiszedés', value: html`<a class="mono" href="#/rendelestortenet/k/${t.task_id}">${t.task_number}</a>${t.picker ? `, ${t.picker}` : ''}` },
        { label: 'Kiszedve', value: `${fmt.int(t.picked)} / ${fmt.int(t.ordered)} db` },
        { label: 'Kiszedésre vár', value: t.missing ? html`<b>${fmt.int(t.missing)} db</b>` : 'Semmi' },
      ] : [
        { label: 'Rendelés', value: 'Nincs: a rekesz szabad, a következő kiszedéshez használható.' },
        ...(t.goods.length ? [{ label: 'Benne lévő áru', value: html`<b>${fmt.int(t.on_tote)} db</b>: ürítsd ki, vagy tárold át, mielőtt újra használjátok.` }] : []),
      ])}</section>
      ${t.order_id ? html`<section class="panel"><h2>Tételek</h2>
          ${ui.table({ caption: 'Tételek', rows: lines, columns: lineCols, empty: 'A rendelésnek nincs tétele.' })}</section>`
    : t.goods.length ? html`<section class="panel"><h2>A rekeszben lévő áru</h2>${ui.table({ caption: 'A rekeszben lévő áru', rows: t.goods, columns: goodsCols })}</section>` : ''}`);
    return null;
  }

  FL.view('picking', {
    async render(root, ctx) {
      if (ctx.params[0] === 'rekeszek') return ctx.params[1] ? tote(root, Number(ctx.params[1])) : totes(root, ctx);
      root.classList.add('list-page');
      const view = ctx.query.get('nezet') === 'korok' ? 'korok' : 'komissiok';
      const q = ctx.query.get('q') || '';
      const client = ctx.query.get('client_id') || '';
      const [d, clients] = await Promise.all([api.get('/api/picking'), view === 'komissiok' ? ui.clientOptions() : []]);
      d.rounds = d.rounds.filter((r) => r.status !== 'done'); // the done ones are in Rendeléstörténet
      const queue = d.queue
        .filter((o) => (!client || String(o.client_id) === client)
          && (!q || [o.number, o.external_number, o.customer_name, o.client_name, o.task_number, o.tote].some((t) => String(t || '').toLowerCase().includes(q.toLowerCase()))));
      const orderCols = [
        { key: 'number', label: 'Rendelés', render: (o) => html`<a href="#/rendelesek/${o.id}">${o.number}</a>` },
        { key: 'client_name', label: 'Ügyfél' },
        { key: 'customer_name', label: 'Vásárló' },
        { key: 'carrier', label: 'Futár', render: (o) => carrierName(o.carrier) },
        { key: 'ship_date', label: 'Feladás', render: (o) => fmt.date(o.ship_date) },
        { key: 'lines', label: 'Tétel', align: 'num', render: (o) => fmt.int(o.lines) },
        { key: 'pieces', label: 'Db', align: 'num', render: (o) => fmt.int(o.pieces) },
        { key: 'status', label: 'Állapot', render: (o) => FL.status('order', o.status) },
        { key: 'task_number', label: 'Kiszedés', render: (o) => (o.task_id ? html`<a class="mono" href="#/rendelestortenet/k/${o.task_id}">${o.task_number}</a>` : '') },
        { key: 'picker', label: 'Raktáros' },
        ...(queue.some((o) => o.tote) ? [{ key: 'tote', label: 'Rekesz', render: (o) => (o.tote ? html`<span class="mono">${o.tote}</span>` : '') }] : []),
        { key: 'picked', label: 'Kiszedve', align: 'num', render: (o) => (o.task_id ? `${fmt.int(o.picked)} / ${fmt.int(o.pieces)}` : '') },
        ...(queue.some((o) => o.short) ? [{ key: 'short', label: 'Hiány', align: 'num', render: (o) => (o.short ? fmt.int(o.short) : '') }] : []),
      ];
      const roundCols = [
        { key: 'number', label: 'Kiszedés', render: (r) => html`<a class="mono" href="#/rendelestortenet/k/${r.id}">${r.number}</a>` },
        { key: 'order_number', label: 'Rendelés', render: (r) => (r.order_id ? html`<a href="#/rendelesek/${r.order_id}">${r.order_number}</a>` : '') },
        { key: 'customer_name', label: 'Vásárló' },
        { key: 'status', label: 'Állapot', render: (r) => FL.status('pick_task', r.status) },
        { key: 'user_name', label: 'Raktáros' },
        { key: 'tote', label: 'Rekesz', render: (r) => (r.tote ? html`<span class="mono">${r.tote}</span>` : '') },
        { key: 'items_done', label: 'Tétel kész', align: 'num', render: (r) => `${fmt.int(r.items_done)} / ${fmt.int(r.items)}` },
        { key: 'short', label: 'Hiány', align: 'num', render: (r) => (r.short ? fmt.int(r.short) : '') },
        { key: 'created_at', label: 'Indult', render: (r) => fmt.dateTime(r.created_at) },
        { key: 'done_at', label: 'Lezárva', render: (r) => (r.done_at ? fmt.dateTime(r.done_at) : '') },
      ];
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Kiszedés', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=K">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
        <form class="toolbar" data-filters role="search">
          ${ui.field({ name: 'nezet', label: 'Nézet', type: 'select', value: view, options: [['komissiok', `Komissiók (${d.queue.length})`], ['korok', `Folyamatban lévő kiszedések (${d.rounds.length})`]] })}
          ${view === 'komissiok' ? html`<div class="field field--grow"><label for="ks-q">Keresés</label><input class="input" id="ks-q" name="q" type="search" value="${q}" placeholder="Rendelés, webshop szám, vásárló, kiszedés, rekesz" autocomplete="off"></div>
            ${ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: client, placeholder: 'Mind', options: clients })}
            ${ui.searchButtons(q || client ? { href: '#/kiszedes' } : {})}` : ''}
        </form>
        ${view === 'komissiok'
    ? ui.table({ caption: 'Komissiók', rows: queue, columns: orderCols, rowHref: (o) => `#/rendelesek/${o.id}`, empty: 'Nincs kiszedésre váró rendelés.' })
    : ui.table({ caption: 'Folyamatban lévő kiszedések', rows: d.rounds, columns: roundCols, rowHref: (r) => `#/rendelestortenet/k/${r.id}`, empty: 'Nincs folyamatban lévő kiszedés.' })}`);
      const form = root.querySelector('[data-filters]');
      form.nezet.addEventListener('change', () => FL.go(`#/kiszedes${FL.qs({ nezet: form.nezet.value === 'korok' ? 'korok' : '' })}`));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        FL.go(`#/kiszedes${FL.qs({ q: form.q ? form.q.value.trim() : '', client_id: form.client_id ? form.client_id.value : '' })}`);
      });
      ui.bind(root, { export: () => (view === 'komissiok' ? ui.exportCsv('komissiok', orderCols, queue) : ui.exportCsv('kiszedes', roundCols, d.rounds)) });
      return null;
    },
  });
})();
