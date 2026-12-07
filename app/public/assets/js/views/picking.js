/* Kiszedés (docs/specifikacio.md 4., KS1-KS5).
   Kézi eszköz (#/kezi/kiszedes/...): a new round or the one in progress; a tote for every order
   (KS5); then item by item in walking order: scan the location, the article (EAN or unit label;
   without EAN the location identifies it, the photo shows it), type the quantity, scan the order's
   tote (KS2); less than asked is a shortage: the rest comes from another location (KS3-KS4); at the
   end the totes go to the packing station, scanned (KS5).
   Asztali nézet (#/kiszedes): the komissiók (orders being picked and waiting, in picking order) and
   the rounds with their progress. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const HH = '#/kezi/kiszedes';
  const STAFF = ['admin', 'shift_lead', 'operator'];
  const buzz = () => { if (navigator.vibrate) navigator.vibrate(200); };

  async function hhStart(root) {
    const d = await api.get('/api/picking');
    if (d.active) { FL.go(`${HH}/${d.active.id}`); return null; }
    root.innerHTML = String(FL.hh.step({
      code: 'KS1', title: 'Kiszedés', sub: 'Egy körben több rendelés, a helyek bejárási sorrendjében. A 14:00-ig beérkezett rendelések elöl.',
      body: html`<div class="hh-card"><p class="hh-big">${fmt.int(d.waiting)}</p><span class="muted">kiszedhető rendelés vár</span></div>
        <button class="btn btn--primary hh-wide" type="button" data-action="new" ${d.waiting ? '' : 'disabled'}>${FL.icon('list-checks')}Új kiszedési kör</button>`,
    }));
    ui.bind(root, {
      new: (el) => ui.run(el, async () => { const t = await api.post('/api/picking'); FL.go(`${HH}/${t.id}`); }),
    });
    return null;
  }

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
      const stepCode = phase === 'tote' ? 'KS5' : 'KS2';
      root.innerHTML = String(FL.hh.step({
        code: `${t.number} · ${progress()}`, title: phase === 'location' ? 'Menj a helyre' : phase === 'product' ? 'Szkenneld a terméket' : phase === 'qty' ? 'Mennyiség' : 'Tedd a rekeszbe',
        body: html`<div class="hh-card hh-card--target">
            <div class="hh-row"><span class="muted">Hely</span><span class="muted">${stepCode}</span></div><p class="hh-big">${it.location}</p>
            <div class="hh-prod">${FL.hh.photo(it.photo_id, it.name)}<span><b>${it.name}</b><span class="muted">${it.sku}${it.lot ? ` · LOT ${it.lot}` : ''}${it.unit ? ` · ${it.unit}` : ''}</span></span></div>
            <div class="hh-row"><span>Kiszedendő</span><b class="hh-big">${fmt.int(it.qty)} db</b></div>
            <div class="hh-row"><span>${o.number}</span><b>Rekesz: ${o.tote}</b></div></div>
          ${phase === 'qty' ? html`<form class="hh-step" data-qty novalidate>
              ${ui.field({ name: 'qty', label: 'Mennyi van a kezedben? (db)', type: 'number', int: true, min: 0, max: it.qty, required: true, attrs: 'inputmode="numeric"' })}
              <div class="hh-actions"><button class="btn btn--primary" type="submit">${FL.icon('check')}Tovább</button></div></form>`
            : html`${FL.hh.scan({ id: 'ks-scan', label: 'Szkennelés', placeholder: phase === 'location' ? 'Hely szkennelése' : phase === 'product' ? 'Termék EAN vagy egységcímke' : `Rekesz szkennelése (${o.tote})` })}${FL.hh.msgBox()}`}
          ${phase === 'tote' && qty < it.qty ? ui.notice(`Hiány: ${fmt.int(it.qty - qty)} db. A rendszer másik helyet keres rá, és ezt a helyet a műszakvezető ellenőrzi.`, 'warn') : ''}
          ${phase !== 'location' ? html`<button class="btn" type="button" data-action="restart">${FL.icon('arrow-left')}Újra a helytől</button>` : ''}`,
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
          if (n === 0) { await pick(base, ''); return; }
          phase = 'tote';
          draw();
        });
        return;
      }
      FL.hh.bindScan(root, 'ks-scan', async (code) => {
        if (phase === 'location') {
          const r = await api.post(`${base}/location`, { code });
          phase = r.identified ? 'qty' : 'product';
        } else if (phase === 'product') {
          await api.post(`${base}/product`, { code });
          phase = 'qty';
        } else {
          await pick(base, code);
          return;
        }
        draw();
      });
    };

    const pick = async (base, tote) => {
      try {
        t = await api.post(`${base}/pick`, { qty, tote });
        if (t.short) ui.toast(t.short.replacement ? `Hiány rögzítve. A maradék innen jön: ${t.short.replacement}.` : 'Hiány rögzítve. Másik hely nincs: a rendelés hiányosan megy tovább.', 'info');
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
      const done = t.orders.length - t.totes_missing.length;
      root.innerHTML = String(FL.hh.step({
        code: `KS5 · ${done + 1} / ${t.orders.length}`, title: 'Rekesz a rendeléshez', sub: 'Minden rendelés külön rekeszbe kerül. Vegyél egy üres rekeszt, és szkenneld be.',
        body: html`<div class="hh-card hh-card--target"><p class="hh-big">${o.number}</p><span class="muted">${o.customer_name} · ${FL.state.meta.carriers[o.carrier] || ''}</span></div>
          ${FL.hh.scan({ id: 'ks-tote', label: 'Rekesz', placeholder: 'Üres rekesz szkennelése' })}${FL.hh.msgBox()}`,
      }));
      FL.hh.bindScan(root, 'ks-tote', async (code) => {
        t = await api.post(`/api/picking/${t.id}/tote`, { order_id: o.order_id, code });
        draw();
      });
    };

    const drawFinish = () => {
      root.innerHTML = String(FL.hh.step({
        code: 'KS5', title: 'Rekeszek a csomagolóhoz', sub: 'Minden tétel kész. Vidd a rekeszeket a csomagolóhelyre, és szkenneld be a csomagolóhely kódját.',
        body: html`<div class="hh-card">${t.orders.map((o) => html`<div class="hh-row"><span>${o.number}${o.status === 'cancelled' ? ' (törölve)' : ''}</span><b>${o.tote || '-'}</b></div>`)}</div>
          ${FL.hh.scan({ id: 'ks-pack', label: 'Csomagolóhely', placeholder: 'Csomagolóhely szkennelése' })}${FL.hh.msgBox()}`,
      }));
      FL.hh.bindScan(root, 'ks-pack', async (code) => {
        t = await api.post(`/api/picking/${t.id}/finish`, { code });
        draw();
      });
    };

    const drawDone = () => {
      const short = t.items.filter((i) => i.status === 'short');
      root.innerHTML = String(FL.hh.step({
        code: t.number, title: 'Kör lezárva', sub: `${t.orders.length} rendelés a csomagolóhoz került.`,
        body: html`${short.length ? ui.notice(`${short.length} helyen hiány volt; a helyeket a műszakvezető ellenőrzi.`, 'warn') : ''}
          <div class="hh-actions"><a class="btn" href="#/kezi">Kezdőképernyő</a><a class="btn btn--primary" href="${HH}">${FL.icon('list-checks')}Új kör</a></div>`,
      }));
    };

    ui.bind(root, { restart: () => { phase = 'location'; qty = null; draw(); } });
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

  /* ---------------------------------------------------------------- desktop: komissiók, rounds */
  // Komissiók: the orders being picked (their round, operator, tote, how much is in it) and those
  // waiting, in the order the next rounds take them (the first ROUND go in the next round).
  // Kiszedési körök: the rounds in progress. A Nézet choice switches between the two.
  const carrierName = (c) => (c ? FL.state.meta.carriers[c] || c : '');
  FL.view('picking', {
    async render(root, ctx) {
      root.classList.add('list-page');
      const view = ctx.query.get('nezet') === 'korok' ? 'korok' : 'komissiok';
      const q = ctx.query.get('q') || '';
      const client = ctx.query.get('client_id') || '';
      const [d, clients] = await Promise.all([api.get('/api/picking'), view === 'komissiok' ? ui.clientOptions() : []]);
      d.rounds = d.rounds.filter((r) => r.status !== 'done'); // the done ones are in Rendeléstörténet
      let place = 0;
      const queue = d.queue.map((o) => ({ ...o, place: o.status === 'pickable' ? ++place : null }))
        .filter((o) => (!client || String(o.client_id) === client)
          && (!q || [o.number, o.external_number, o.customer_name, o.client_name, o.task_number, o.tote].some((t) => String(t || '').toLowerCase().includes(q.toLowerCase()))));
      const orderCols = [
        { key: 'place', label: 'Sor', align: 'num', render: (o) => (o.place ? `${o.place}.` : '') },
        { key: 'number', label: 'Rendelés', render: (o) => html`<a href="#/rendelesek/${o.id}">${o.number}</a>` },
        { key: 'client_name', label: 'Ügyfél' },
        { key: 'customer_name', label: 'Vásárló' },
        { key: 'carrier', label: 'Futár', render: (o) => carrierName(o.carrier) },
        { key: 'ship_date', label: 'Feladás', render: (o) => fmt.date(o.ship_date) },
        { key: 'lines', label: 'Tétel', align: 'num', render: (o) => fmt.int(o.lines) },
        { key: 'pieces', label: 'Db', align: 'num', render: (o) => fmt.int(o.pieces) },
        { key: 'status', label: 'Állapot', render: (o) => FL.status('order', o.status) },
        { key: 'task_number', label: 'Kör', render: (o) => (o.task_id ? html`<a class="mono" href="#/rendelestortenet/k/${o.task_id}">${o.task_number}</a>`
          : o.place && o.place <= d.round ? html`<span class="chip" data-tone="info">Következő kör</span>` : '') },
        { key: 'picker', label: 'Raktáros' },
        ...(queue.some((o) => o.tote) ? [{ key: 'tote', label: 'Rekesz', render: (o) => (o.tote ? html`<span class="mono">${o.tote}</span>` : '') }] : []),
        { key: 'picked', label: 'Kiszedve', align: 'num', render: (o) => (o.task_id ? `${fmt.int(o.picked)} / ${fmt.int(o.pieces)}` : '') },
        ...(queue.some((o) => o.short) ? [{ key: 'short', label: 'Hiány', align: 'num', render: (o) => (o.short ? fmt.int(o.short) : '') }] : []),
      ];
      const roundCols = [
        { key: 'number', label: 'Kör', render: (r) => html`<a class="mono" href="#/rendelestortenet/k/${r.id}">${r.number}</a>` },
        { key: 'status', label: 'Állapot', render: (r) => FL.status('pick_task', r.status) },
        { key: 'user_name', label: 'Raktáros' },
        { key: 'orders', label: 'Rendelés', align: 'num' },
        { key: 'items_done', label: 'Tétel kész', align: 'num', render: (r) => `${fmt.int(r.items_done)} / ${fmt.int(r.items)}` },
        { key: 'short', label: 'Hiány', align: 'num', render: (r) => (r.short ? fmt.int(r.short) : '') },
        { key: 'created_at', label: 'Indult', render: (r) => fmt.dateTime(r.created_at) },
        { key: 'done_at', label: 'Lezárva', render: (r) => (r.done_at ? fmt.dateTime(r.done_at) : '') },
      ];
      const picking = d.queue.filter((o) => o.status === 'picking').length;
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Kiszedés', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=K">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
        <form class="toolbar" data-filters role="search">
          ${ui.field({ name: 'nezet', label: 'Nézet', type: 'select', value: view, options: [['komissiok', `Komissiók (${d.queue.length})`], ['korok', `Kiszedési körök (${d.rounds.length})`]] })}
          ${view === 'komissiok' ? html`<div class="field field--grow"><label for="ks-q">Keresés</label><input class="input" id="ks-q" name="q" type="search" value="${q}" placeholder="Rendelés, webshop szám, vásárló, kör, rekesz" autocomplete="off"></div>
            ${ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: client, placeholder: 'Mind', options: clients })}
            ${ui.searchButtons(q || client ? { href: '#/kiszedes' } : {})}` : ''}
        </form>
        ${ui.notice(`${fmt.int(d.waiting)} kiszedhető rendelés vár, ${fmt.int(picking)} kiszedés alatt. A köröket a raktárosok a kézi eszközön indítják; egy kör legfeljebb ${d.round} rendelés, a Sor szerinti sorrendben.`, 'info')}
        ${view === 'komissiok'
    ? ui.table({ caption: 'Komissiók', rows: queue, columns: orderCols, rowHref: (o) => `#/rendelesek/${o.id}`, empty: 'Nincs kiszedésre váró rendelés.' })
    : ui.table({ caption: 'Kiszedési körök', rows: d.rounds, columns: roundCols, rowHref: (r) => `#/rendelestortenet/k/${r.id}`, empty: 'Nincs folyamatban kiszedési kör.' })}`);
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
