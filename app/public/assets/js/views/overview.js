/* Áttekintés (#/attekintes): the client portal's first page (GET /api/portal/overview). Panels of
   facts and tables, no tiles: the orders by period against the stretch before, what was sent and
   the cash on delivery, the orders on their way by state, what needs attention, out of stock and
   running out, the couriers this month. Every figure links to the list behind it. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;

  const change = (n, before) => {
    const d = n - before;
    if (!d) return html`<span class="muted">nincs változás</span>`;
    const pct = before ? ` (${d > 0 ? '+' : ''}${fmt.int((d / before) * 100)}%)` : '';
    return `${d > 0 ? '+' : ''}${fmt.int(d)}${pct}`;
  };
  const panel = (title, body, link) => html`<section class="panel"><h2>${title}${link ? html` <a class="small" href="${link.href}">${link.label}</a>` : ''}</h2>${body}</section>`;
  const sku = (a) => html`<a class="mono" href="#/torzsadatok/cikkek/${a.product_id}">${a.sku}</a>`;

  FL.view('overview', {
    async render(root) {
      const d = await api.get('/api/portal/overview');
      const carriers = FL.state.meta.carriers;
      const sentMonth = d.carriers.reduce((n, c) => n + c.n, 0);
      const a = d.attention;
      const calm = !a.shortage.length && !a.todos && !a.requests && !a.expiring;
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Áttekintés' })}
        <p class="muted">${FL.state.me.user.client.name} · ${fmt.dateLong(d.today)}</p>
        <div class="grid-2">
          ${panel('Rendelések', ui.table({ caption: 'Rendelések időszakonként', rows: d.orders, rowHref: () => '#/rendelesek', columns: [
            { key: 'label', label: 'Időszak' },
            { key: 'n', label: 'Rendelés', align: 'num', render: (o) => html`<b>${fmt.int(o.n)}</b>` },
            { key: 'pieces', label: 'Darab', align: 'num', render: (o) => fmt.int(o.pieces) },
            { key: 'before', label: 'Előtte', render: (o) => `${fmt.int(o.before)} ${o.before_label}` },
            { key: 'change', label: 'Változás', render: (o) => change(o.n, o.before) },
          ] }), { href: '#/rendelesek', label: 'Lista' })}
          ${panel('Feladás és utánvét', ui.facts([
            { label: 'Ma feladva', value: `${fmt.int(d.shipped.today.n)} rendelés` },
            { label: 'Mai utánvét', value: d.shipped.today.cod ? `${fmt.money(d.shipped.today.cod)} (${fmt.int(d.shipped.today.cod_n)} csomag)` : '-' },
            { label: 'E havi feladás', value: `${fmt.int(d.shipped.month.n)} rendelés` },
            { label: 'E havi utánvét', value: d.shipped.month.cod ? `${fmt.money(d.shipped.month.cod)} (${fmt.int(d.shipped.month.cod_n)} csomag)` : '-' },
            { label: 'E havi visszáru', value: html`<a href="#/visszaruk">${fmt.int(d.returns)} csomag</a>` },
          ]))}
          ${panel('Folyamatban lévő rendelések', d.pipeline.length ? ui.table({ caption: 'Folyamatban', rows: d.pipeline, rowHref: (p) => `#/rendelesek?status=${p.status}`, columns: [
            { key: 'status', label: 'Állapot', render: (p) => FL.status('order', p.status) },
            { key: 'n', label: 'Rendelés', align: 'num', render: (p) => html`<a href="#/rendelesek?status=${p.status}">${fmt.int(p.n)}</a>` },
          ] }) : html`<p class="muted">Most nincs feladásra váró rendelés.</p>`)}
          ${panel('Figyelmet kér', calm ? html`<p class="muted">Minden rendben: nincs teendő, készlethiányos rendelés vagy lejáró tétel.</p>` : html`
            ${ui.facts([
              ...(a.todos ? [{ label: 'Teendő', value: html`<a href="#/teendok">${fmt.int(a.todos)} döntésre vár</a>` }] : []),
              ...(a.requests ? [{ label: 'Kérés', value: html`<a href="#/keresek">${fmt.int(a.requests)} feldolgozás alatt</a>` }] : []),
              ...(a.answered ? [{ label: 'Megválaszolt kérés', value: html`<a href="#/keresek?status=all">${fmt.int(a.answered)} az elmúlt 7 napban</a>` }] : []),
              ...(a.expiring ? [{ label: 'Lejáró tétel', value: html`<a href="#/keszlet?allapot=expiring">${fmt.int(a.expiring)} cikknél</a>` }] : []),
              ...(a.shortage.length ? [{ label: 'Készlethiány', value: `${fmt.int(a.shortage.length)} rendelés vár árura` }] : []),
            ])}
            ${a.shortage.length ? ui.table({ caption: 'Készlethiányos rendelések', rows: a.shortage, rowHref: (o) => `#/rendelesek/${o.id}`, columns: [
              { key: 'number', label: 'Rendelés', render: (o) => html`<a href="#/rendelesek/${o.id}">${o.number}</a>` },
              { key: 'customer_name', label: 'Vásárló' },
              { key: 'created_at', label: 'Beérkezett', render: (o) => fmt.dateTime(o.created_at) },
            ] }) : ''}`)}
          ${panel('Elfogyott', d.out_of_stock.length ? ui.table({ caption: 'Elfogyott cikkek', rows: d.out_of_stock, rowHref: (x) => `#/torzsadatok/cikkek/${x.product_id}`, columns: [
            { key: 'sku', label: 'Cikkszám', render: sku },
            { key: 'name', label: 'Megnevezés' },
            { key: 'incoming', label: 'Betárolás alatt', align: 'num', render: (x) => (x.incoming ? fmt.int(x.incoming) : '') },
            { key: 'suggest', label: 'Javasolt rendelés', align: 'num', render: (x) => (x.suggest ? fmt.int(x.suggest) : '') },
          ] }) : html`<p class="muted">Nincs elfogyott cikk.</p>`, { href: '#/keszlet/utanrendeles', label: 'Utánrendelés' })}
          ${panel('Fogyóban', d.running_out.length ? ui.table({ caption: 'Fogyóban lévő cikkek', rows: d.running_out, rowHref: (x) => `#/torzsadatok/cikkek/${x.product_id}`, columns: [
            { key: 'sku', label: 'Cikkszám', render: sku },
            { key: 'name', label: 'Megnevezés' },
            { key: 'free', label: 'Szabad', align: 'num', render: (x) => fmt.int(x.free) },
            { key: 'days_left', label: 'Elég (nap)', align: 'num', render: (x) => (x.days_left == null ? '' : fmt.int(x.days_left)) },
            { key: 'suggest', label: 'Javasolt rendelés', align: 'num', render: (x) => (x.suggest ? fmt.int(x.suggest) : '') },
          ] }) : html`<p class="muted">Nincs fogyóban lévő cikk.</p>`, { href: '#/keszlet/utanrendeles', label: 'Utánrendelés' })}
          ${panel('Futárok ebben a hónapban', d.carriers.length ? ui.table({ caption: 'Futárok', rows: d.carriers, columns: [
            { key: 'carrier', label: 'Futár', render: (c) => carriers[c.carrier] || c.carrier || '-' },
            { key: 'n', label: 'Feladott', align: 'num', render: (c) => fmt.int(c.n) },
            { key: 'share', label: 'Arány', align: 'num', render: (c) => fmt.pct((c.n / sentMonth) * 100, 0) },
          ] }) : html`<p class="muted">Ebben a hónapban még nem adtunk fel csomagot.</p>`)}
        </div>`);
      return null;
    },
  });
})();
