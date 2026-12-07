/* Számlázás (#/szamlazas, docs/specifikacio.md 12.): the month of every client, a client's month
   (#/szamlazas/101?period=2026-10) with its lines and its ledger rows, hand-made rows (custom
   work, extra inventory; correction by the administrator), the monthly close and the invoice in
   Billingo; the settings (#/szamlazas/beallitasok). The client portal's Költségek (#/koltsegek):
   its month so far, item by item. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const BASE = '#/szamlazas';
  const MONTHS = ['január', 'február', 'március', 'április', 'május', 'június', 'július', 'augusztus', 'szeptember', 'október', 'november', 'december'];
  const monthLabel = (p) => `${p.slice(0, 4)}. ${MONTHS[Number(p.slice(5, 7)) - 1]}`;
  const thisMonth = () => new Date().toISOString().slice(0, 7);
  const lastMonth = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() - 1, 1)).toISOString().slice(0, 7); };
  const money = (n, cur = 'HUF') => (n == null ? '' : `${fmt.num(n, Number.isInteger(n) ? 0 : 2)} ${cur === 'HUF' ? 'Ft' : cur}`);
  const qtyText = (n) => fmt.num(n, Number.isInteger(n) ? 0 : 2);
  const STATE = { open: ['Nyitott', 'info'], approved: ['Jóváhagyva', 'accent'], invoiced: ['Számlázva', 'ok'] };
  const state = (s) => html`<span class="chip" data-tone="${STATE[s][1]}">${STATE[s][0]}</span>`;
  const itemLabel = (key) => (key === 'correction' ? 'Korrekció' : (FL.state.meta.feeItems.find((f) => f.key === key) || { label: key }).label);
  const refHref = (e) => (e.ref_type === 'receipt' ? `#/atvetelek/${e.ref_id}` : e.ref_type === 'order' ? `#/rendelesek/${e.ref_id}` : e.ref_type === 'return' ? `#/visszaruk/${e.ref_id}` : null);
  const monthPicker = (period, base) => html`<form class="toolbar" data-filters role="search">
      <div class="field"><label for="bl-period">Hónap</label><input class="input" id="bl-period" name="period" type="month" value="${period}"></div>
      <div class="actions toolbar__buttons"><button class="btn btn--primary" type="submit">${FL.icon('magnifying-glass')}Megnyitás</button>
        <a class="btn" href="${base}${FL.qs({ period: lastMonth() })}">Előző hónap</a><a class="btn" href="${base}${FL.qs({ period: thisMonth() })}">Ez a hónap</a></div>
    </form>`;
  const bindPicker = (root, base) => root.querySelector('[data-filters]').addEventListener('submit', (e) => { e.preventDefault(); FL.go(`${base}${FL.qs({ period: e.target.period.value })}`); });

  // a line priced in another currency than the client's shows its own price under the converted one
  const orig = (l) => (l.orig ? html`<br><span class="small muted" title="Átváltva">${money(l.orig.price, l.orig.currency)}</span>` : '');
  const lineColumns = [
    { key: 'name', label: 'Díjtétel' },
    { key: 'qty', label: 'Mennyiség', align: 'num', render: (l) => qtyText(l.qty) },
    { key: 'unit', label: 'Egység' },
    { key: 'price', label: 'Nettó egységár', align: 'num', render: (l) => (l.price == null ? html`<span class="chip" data-tone="warn">${l.orig ? 'nincs árfolyam' : 'nincs ár'}</span>` : html`${money(l.price, l.currency)}${orig(l)}`) },
    { key: 'amount', label: 'Összeg', align: 'num', render: (l) => money(l.amount, l.currency) },
  ];
  const rateText = (fx) => (fx.rate ? `1 ${fx.rate_currency} = ${fmt.num(fx.rate, 2)} Ft (${fx.label}, ${fmt.date(fx.day)})` : 'még nincs lekérve');

  /* ---------------------------------------------------------------- the month of every client */
  async function list(root, ctx) {
    root.classList.add('list-page');
    const period = ctx.query.get('period') || lastMonth();
    const d = await api.get('/api/billing', { period });
    const columns = [
      { key: 'client_name', label: 'Ügyfél', render: (x) => html`<a href="${BASE}/${x.client_id}${FL.qs({ period })}">${x.client_name}</a>` },
      { key: 'status', label: 'Állapot', render: (x) => state(x.status) },
      { key: 'entries', label: 'Tételek', align: 'num', render: (x) => fmt.int(x.entries) },
      { key: 'net', label: 'Nettó összeg', align: 'num', render: (x) => money(x.net, x.currency) },
      { key: 'missing', label: 'Hiányzó ár', render: (x) => (x.missing.length ? html`<span class="chip" data-tone="warn">${x.missing.join(', ')}</span>` : '') },
      { key: 'invoice_number', label: 'Számla', render: (x) => x.invoice_number || (x.invoice_error ? html`<span class="chip" data-tone="danger">hiba</span>` : '') },
      { key: 'order_fees', label: 'Rendelés alapdíj', align: 'num', render: (x) => money(x.order_fees) },
      { key: 'courier_cost', label: 'Futárköltség (belső)', align: 'num', render: (x) => (x.parcels ? money(x.courier_cost) : '') },
      { key: 'margin', label: 'Fedezet (belső)', align: 'num', render: (x) => (x.parcels && x.margin != null ? money(x.margin) : '') },
    ];
    // the total by currency: forints first
    const totals = {};
    for (const x of d.items) totals[x.currency] = (totals[x.currency] || 0) + (x.net || 0);
    const total = Object.entries(totals).sort(([a], [b]) => (a === 'HUF' ? -1 : b === 'HUF' ? 1 : a.localeCompare(b))).map(([c, n]) => money(Math.round(n * 100) / 100, c)).join(' + ') || money(0);
    root.innerHTML = String(html`
      ${ui.pageHead({ title: `Számlázás: ${monthLabel(period)}`, actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>
        ${FL.role() === 'admin' ? html`<a class="btn" href="${BASE}/beallitasok">${FL.icon('gear-six')}Beállítások</a>` : ''}` })}
      ${monthPicker(period, BASE)}
      ${d.billingo ? '' : ui.notice(html`A Billingo még nincs beállítva: az elszámolások elkészülnek, de számla nem állítható ki. ${FL.role() === 'admin' ? html`<a href="${BASE}/beallitasok">Beállítás</a>` : ''}`, 'warn')}
      ${ui.table({ caption: 'Ügyfelek elszámolása', rows: d.items, columns, rowHref: (x) => `${BASE}/${x.client_id}${FL.qs({ period })}`, empty: 'Nincs ügyfél.',
        footer: html`<tr><td>Összesen</td><td></td><td class="num">${fmt.int(d.items.reduce((a, x) => a + x.entries, 0))}</td><td class="num">${total}</td><td colspan="5"></td></tr>` })}`);
    bindPicker(root, BASE);
    ui.bind(root, { export: () => ui.exportCsv(`szamlazas-${period}`, columns, d.items) });
  }

  /* ---------------------------------------------------------------- a client's month */
  async function month(root, ctx, clientId) {
    const period = ctx.query.get('period') || lastMonth();
    const m = await api.get(`/api/billing/${clientId}/${period}`);
    const admin = FL.role() === 'admin';
    const st = m.statement;
    const href = `${BASE}/${clientId}`;
    const orderFees = m.lines.filter((l) => l.item === 'order_base').reduce((a, l) => a + (l.amount || 0), 0);
    const fx = m.fx;
    const waitRate = fx.needed && !fx.fixed && !fx.invoice_open;
    const entryCols = [
      { key: 'day', label: 'Nap', render: (e) => fmt.date(e.day) },
      { key: 'item', label: 'Díjtétel', render: (e) => e.label || itemLabel(e.item) },
      { key: 'qty', label: 'Mennyiség', align: 'num', render: (e) => qtyText(e.qty) },
      { key: 'price', label: 'Egységár', align: 'num', render: (e) => (e.price == null ? '' : money(e.price, e.currency)) },
      { key: 'amount', label: 'Összeg', align: 'num', render: (e) => money(e.amount, e.currency) },
      { key: 'step', label: 'Forrás', render: (e) => e.step },
      { key: 'ref_number', label: 'Hivatkozás', render: (e) => (e.ref_number && refHref(e) ? html`<a href="${refHref(e)}">${e.ref_number}</a>` : e.ref_number || '') },
      { key: 'note', label: 'Megjegyzés' },
      { key: 'created_by_name', label: 'Rögzítette', render: (e) => (e.manual ? e.created_by_name || '' : 'automatikus') },
      { key: 'del', label: '', cls: 'w-actions', render: (e) => (admin && e.manual && m.status === 'open' ? html`<button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del-entry" data-id="${e.id}" aria-label="Tétel törlése">${FL.icon('trash')}</button>` : '') },
    ];
    const actions = html`
      ${m.status === 'open' ? html`<button class="btn" type="button" data-action="entry">${FL.icon('plus')}Tétel rögzítése</button>` : ''}
      ${admin && m.status === 'open' ? html`<button class="btn btn--primary" type="button" data-action="approve" ${m.month_over && !m.missing.length ? '' : FL.raw('disabled')}>${FL.icon('check')}Jóváhagyás</button>` : ''}
      ${admin && m.status === 'approved' && !(st && st.invoice_attempted) ? html`<button class="btn" type="button" data-action="reopen">Újranyitás</button>` : ''}
      ${admin && m.status === 'approved' ? html`<button class="btn btn--primary" type="button" data-action="invoice" ${m.billingo && !waitRate ? '' : FL.raw('disabled')}
        ${waitRate ? FL.raw(`title="Devizás számla ${fx.invoice_hour}:00 után"`) : ''}>${FL.icon('invoice')}Számla kiállítása</button>` : ''}
      ${st && st.invoice_document_id ? html`<a class="btn" href="${api.documentUrl(st.invoice_document_id, true)}" target="_blank" rel="noopener">${FL.icon('file-text')}Számla PDF</a>` : ''}`;
    root.innerHTML = String(html`
      ${ui.pageHead({ title: `${m.client.name} · ${monthLabel(period)}`, crumb: { href: `${BASE}${FL.qs({ period })}`, label: 'Számlázás' }, actions })}
      ${monthPicker(period, href)}
      ${m.missing.length ? ui.notice(html`Nincs ár ezekre: <b>${m.missing.join(', ')}</b>. Add meg az ügyfél <a href="#/torzsadatok/ugyfelek/${clientId}/dijtabla">díjtáblájában</a>; addig a hónap nem hagyható jóvá.`, 'warn') : ''}
      ${m.status === 'open' && !m.month_over ? ui.notice('A hónap még tart: az összeg menet közben nő, jóváhagyni a hónap vége után lehet.', 'info') : ''}
      ${st && st.invoice_error ? ui.notice(`Billingo: ${st.invoice_error}`, st.status === 'invoiced' ? 'warn' : 'danger') : ''}
      ${fx.needed && !fx.fixed ? ui.notice(html`Devizás elszámolás: a számla ${fx.invoice_hour}:00 után állítható ki, a kiállítás napi MNB árfolyamával (${fx.label}). Addig az összegek a legutóbbi árfolyammal látszanak${m.lines.some((l) => l.orig) ? ', az átváltott tételek a számlán még változhatnak' : ''}.`, waitRate && m.status === 'approved' ? 'warn' : 'info') : ''}
      <section class="panel">${ui.facts([
        { label: 'Állapot', value: state(m.status) },
        { label: 'Nettó összeg', value: html`<b>${money(m.net, m.currency)}</b>` },
        { label: 'Pénznem', value: m.currency === 'HUF' && !fx.needed ? 'HUF' : html`${m.currency}, ${fx.label}` },
        ...(fx.needed ? [{ label: fx.fixed ? 'A számla árfolyama' : 'Legutóbbi MNB árfolyam', value: rateText(fx) }] : []),
        { label: 'Díjtételek', value: `${fmt.int(m.entries.length)} sor a naplóban` },
        { label: 'Számla', value: st && st.invoice_number ? st.invoice_number : '' },
        { label: 'Jóváhagyva', value: st && st.approved_at ? fmt.dateTime(st.approved_at) : '' },
        { label: 'Futárköltség (belső)', value: m.margin.parcels ? `${money(m.margin.courier_cost)} (${fmt.int(m.margin.parcels)} csomag)` : '' },
        { label: 'Fedezet a rendelés alapdíjon (belső)', value: m.margin.parcels && m.huf_rate != null ? money(Math.round((orderFees * m.huf_rate - m.margin.courier_cost) * 100) / 100) : '' },
      ])}</section>
      ${ui.tabPanels([
        { key: 'lines', label: 'Elszámolás', count: m.lines.length, href: `${href}${FL.qs({ period })}`,
          body: ui.table({ caption: 'Elszámolás', rows: m.lines, columns: lineColumns, empty: 'Ebben a hónapban nincs díjtétel.',
            footer: m.lines.length ? html`<tr><td>Összesen (nettó)</td><td colspan="3"></td><td class="num">${money(m.net, m.currency)}</td></tr>` : '' }) },
        { key: 'entries', label: 'Díjtétel-napló', count: m.entries.length, href: `${href}${FL.qs({ period, tab: 'naplo' })}`,
          body: ui.table({ caption: 'Díjtétel-napló', rows: m.entries, columns: entryCols, empty: 'Nincs díjtétel.' }) },
      ], 'Az elszámolás listái', { active: ctx.query.get('tab') === 'naplo' ? 'entries' : 'lines' })}`);
    bindPicker(root, href);
    const after = () => FL.reload();
    ui.bind(root, {
      entry: () => entryDialog(clientId, period, after, m.currency),
      approve: async (el) => {
        if (!(await ui.confirm({ title: 'Jóváhagyás', text: `${m.client.name}, ${monthLabel(period)}: ${money(m.net, m.currency)} nettó. A sorok rögzülnek, és kiállítható a számla.`, confirmLabel: 'Jóváhagyás' }))) return;
        await ui.run(el, async () => { await api.post(`/api/billing/${clientId}/${period}/approve`, {}); ui.toast('Jóváhagyva.', 'ok'); after(); });
      },
      reopen: async (el) => {
        if (!(await ui.confirm({ title: 'Újranyitás', text: 'A hónap újra nyitott lesz: rögzíthetsz tételt, és újra jóvá kell hagyni.', confirmLabel: 'Újranyitás' }))) return;
        await ui.run(el, async () => { await api.post(`/api/billing/${clientId}/${period}/reopen`, {}); after(); });
      },
      invoice: async (el) => {
        if (!(await ui.confirm({ title: 'Számla kiállítása', text: `A számla a Billingóban készül el: ${m.client.name}, ${monthLabel(period)}, ${money(m.net, m.currency)} + ÁFA.`, confirmLabel: 'Kiállítás' }))) return;
        await ui.run(el, async () => {
          const r = await api.post(`/api/billing/${clientId}/${period}/invoice`, {});
          ui.toast(`Számla kiállítva: ${r.statement.invoice_number}.`, 'ok');
          if (r.warnings && r.warnings.length) ui.toast(r.warnings.join(' '), 'warn');
          after();
        });
      },
      'del-entry': async (el) => {
        if (!(await ui.confirm({ title: 'Tétel törlése', text: 'Törlöd ezt a kézzel rögzített tételt?', confirmLabel: 'Törlés', tone: 'danger' }))) return;
        await ui.run(el, async () => { await api.del(`/api/billing-entries/${el.dataset.id}`); after(); });
      },
    });
  }

  // A hand-made row: custom work and extra inventory (shift lead, administrator), correction
  // (administrator, with a reason, its amount may be negative).
  function entryDialog(clientId, period, done, currency = 'HUF') {
    const role = FL.role();
    const items = [...FL.state.meta.feeItems.filter((f) => f.manual && f.manual.includes(role)), ...(FL.state.meta.correction.manual.includes(role) ? [FL.state.meta.correction] : [])];
    const today = new Date().toISOString().slice(0, 10);
    const dlg = ui.dialog({
      title: 'Tétel rögzítése',
      size: 'narrow',
      submitLabel: 'Rögzítés',
      body: html`<div class="form-grid">
        ${ui.field({ name: 'item', label: 'Díjtétel', type: 'select', options: items.map((f) => [f.key, `${f.label} (${f.unit})`]), span: 'all' })}
        ${ui.field({ name: 'day', label: 'Nap', type: 'date', value: today.startsWith(period) ? today : `${period}-01`, required: true })}
        ${ui.field({ name: 'qty', label: 'Mennyiség', type: 'number', min: 0, value: 1, hint: 'Óra, illetve leltárnál a leltározott tárhelyek száma.' })}
        ${ui.field({ name: 'amount', label: `Összeg (nettó ${currency === 'HUF' ? 'Ft' : currency}, lehet negatív)`, type: 'number' })}
        ${ui.field({ name: 'note', label: 'Megjegyzés, indoklás', type: 'textarea', rows: 2, optional: true, span: 'all' })}
      </div>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        const body = { item: v.item, day: v.day, note: v.note || '' };
        if (v.item === 'correction') body.amount = Number(v.amount); else body.qty = Number(v.qty);
        await api.post(`/api/billing/${clientId}/${period}/entries`, body);
        ui.toast('Tétel rögzítve.', 'ok');
        done();
      },
    });
    const form = dlg.form;
    const sync = () => {
      const corr = form.item.value === 'correction';
      form.amount.closest('.field').hidden = !corr;
      form.qty.closest('.field').hidden = corr;
    };
    form.item.addEventListener('change', sync);
    sync();
  }

  /* ---------------------------------------------------------------- settings */
  async function settings(root) {
    if (FL.role() !== 'admin') { root.innerHTML = String(ui.empty('A számlázás beállításai az adminisztrátoré.', 'lock-simple')); return; }
    const [d, rates] = await Promise.all([api.get('/api/billing-settings'), api.get('/api/fx-rates')]);
    const s = d.settings;
    const rateCols = [
      { key: 'currency', label: 'Pénznem' },
      { key: 'mid', label: 'MNB középárfolyam (Ft)', align: 'num', render: (r) => fmt.num(r.mid, 2) },
      { key: 'buy', label: 'Vételi', align: 'num', render: (r) => (rates.spread > 0 ? fmt.num(r.mid * (1 - rates.spread / 100), 2) : '') },
      { key: 'sell', label: 'Eladási', align: 'num', render: (r) => (rates.spread > 0 ? fmt.num(r.mid * (1 + rates.spread / 100), 2) : '') },
      { key: 'day', label: 'Nap', render: (r) => fmt.date(r.day) },
      { key: 'fetched_at', label: 'Lekérve', render: (r) => fmt.dateTime(r.fetched_at) },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Számlázás beállításai', crumb: { href: BASE, label: 'Számlázás' }, actions: html`
        <button class="btn" type="button" data-action="test">${FL.icon('plugs-connected')}Kapcsolat tesztje</button>
        <button class="btn btn--primary" type="submit" form="bs-form">${FL.icon('check')}Mentés</button>` })}
      ${d.configured ? ui.notice('A Billingo kapcsolat be van állítva.', 'ok') : ui.notice('Add meg a Billingo API kulcsot és a számlatömb azonosítót. A kapcsolat tesztje kilistázza a számlatömböket.', 'info')}
      <form class="form" id="bs-form" novalidate>
        <section class="panel"><h2>Billingo</h2><div class="form-grid">
          ${ui.field({ name: 'api_key', label: 'API kulcs (v3)', type: 'password', optional: true, placeholder: d.api_key ? `Mentve: ${d.api_key}` : '', hint: d.api_key ? 'Hagyd üresen, ha nem változik.' : 'Billingo: Beállítások > API.', attrs: 'autocomplete="new-password"' })}
          ${ui.field({ name: 'block_id', label: 'Számlatömb azonosító', type: 'number', int: true, min: 1, value: s.block_id })}
          ${ui.field({ name: 'bank_account_id', label: 'Bankszámla azonosító', type: 'number', int: true, min: 1, optional: true, value: s.bank_account_id })}
          ${ui.field({ name: 'language', label: 'Számla nyelve', type: 'select', value: s.language, options: [['hu', 'Magyar'], ['en', 'Angol'], ['de', 'Német']] })}
          ${ui.field({ name: 'fulfillment_date', label: 'Teljesítés dátuma', type: 'select', value: s.fulfillment_date, options: [['period_end', 'A hónap utolsó napja'], ['issue_date', 'A kiállítás napja'], ['due_date', 'A fizetési határidő (legfeljebb a hónap végét követő 60. nap)']], span: 2 })}
          ${ui.field({ name: 'due_days', label: 'Fizetési határidő (nap)', type: 'number', int: true, min: 0, value: s.due_days })}
          ${ui.field({ name: 'vat_pct', label: 'ÁFA (%)', type: 'number', min: 0, value: s.vat_pct })}
          ${ui.field({ name: 'e_invoice', label: 'E-számla', type: 'checkbox', value: s.e_invoice, span: 'all' })}
          ${ui.field({ name: 'send_email', label: 'A Billingo e-mailben küldje a számlát az ügyfél számlázási címére', type: 'checkbox', value: s.send_email, span: 'all' })}
        </div></section>
        <section class="panel"><h2>Árfolyam (MNB)</h2>
          <p class="small muted">Devizás ügyfélnél (pénznem és árfolyam az ügyfél Adatok fülén) a számla ${rates.invoice_hour}:00 után állítható ki, a kiállítás napján érvényes MNB árfolyammal.
            Az MNB naponta egy hivatalos árfolyamot tesz közzé, a középárfolyamot; a vételi árfolyam ennél az eltéréssel kisebb, az eladási ennyivel nagyobb. Az árfolyamot a rendszer munkanapokon délben magától lekéri.</p>
          <div class="form-grid">${ui.field({ name: 'fx_spread_pct', label: 'Vételi és eladási eltérés a középárfolyamtól (%)', type: 'number', min: 0, max: 20, optional: true, value: s.fx_spread_pct ?? '',
            hint: 'Üresen csak a középárfolyam választható.' })}</div>
          ${ui.table({ caption: 'Legutóbbi MNB árfolyamok', rows: rates.items, columns: rateCols, empty: 'Még nincs lekért árfolyam.' })}
          <div class="actions"><button class="btn" type="button" data-action="fx-refresh">${FL.icon('arrow-clockwise')}Árfolyam lekérése most</button></div>
        </section>
        <section class="panel"><h2>Csomagolóanyag</h2>
          <p class="small muted">A csomagolóanyag ára a beszállító listaárából (Törzsadatok > Csomagolóanyagok). Az ügyfél a listaár és a felár összegét fizeti; ügyfelenként eltérő felár az ügyfél Tarifák fülén adható meg. A csomagoláskor már elszámolt darabok megtartják az árukat. A raklapkedvezmény a teli raklapos vásárlás ára, a Csomagolóanyagok listáján látszik.</p>
          <div class="form-grid">
            ${ui.field({ name: 'packaging_markup_pct', label: 'Általános felár a listaárra (%)', type: 'number', min: 0, max: 1000, value: s.packaging_markup_pct ?? 0, hint: 'Annak az ügyfélnek, akinek nincs saját felára. 0: listaáron.' })}
            ${ui.field({ name: 'packaging_pallet_discount_pct', label: 'Raklapkedvezmény (%)', type: 'number', min: 0, max: 100, value: s.packaging_pallet_discount_pct ?? 10, hint: 'Teli raklap vásárlásakor a listaárból (Frogpack: 10 %).' })}
          </div>
        </section>
        <section class="panel"><h2>Futár valós költsége (belső)</h2>
          <p class="small muted">Csomagonként, nettó Ft. A futárcímke elkészültekor a csomaghoz rögzül; a havi elszámolásban a rendelés alapdíjjal együtt mutatja a fedezetet. Az ügyfél nem látja.</p>
          <div class="form-grid">${Object.entries(d.carriers).map(([k, name]) => ui.field({ name: `cost_${k}`, label: name, type: 'number', min: 0, optional: true, value: s.courier_costs[k] ?? '' }))}</div>
        </section>
      </form>`);
    const form = root.querySelector('#bs-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = ui.formValues(form);
      const body = { ...v, courier_costs: Object.fromEntries(Object.keys(d.carriers).map((k) => [k, v[`cost_${k}`] ?? ''])) };
      for (const k of Object.keys(d.carriers)) delete body[`cost_${k}`];
      if (body.block_id === undefined) body.block_id = null;
      if (body.bank_account_id === undefined) body.bank_account_id = null;
      if (body.fx_spread_pct === undefined || body.fx_spread_pct === '') body.fx_spread_pct = null;
      else body.fx_spread_pct = Number(body.fx_spread_pct);
      const btn = root.querySelector('[form="bs-form"]');
      btn.setAttribute('aria-busy', 'true');
      try {
        await api.put('/api/billing-settings', body);
        ui.toast('Mentve.', 'ok');
        FL.reload();
      } catch (err) { ui.showErrors(form, err); } finally { btn.removeAttribute('aria-busy'); }
    });
    ui.bind(root, {
      test: async (el) => ui.run(el, async () => {
        const r = await api.post('/api/billing-settings/test', {});
        ui.toast(r.message, r.ok ? 'ok' : 'error');
      }),
      'fx-refresh': async (el) => ui.run(el, async () => {
        const r = await api.post('/api/fx-rates/refresh', {});
        ui.toast(`MNB árfolyam lekérve (${fmt.int(r.fetched)} árfolyam).`, 'ok');
        FL.reload();
      }),
    });
  }

  FL.view('billing', {
    async render(root, ctx) {
      const [first] = ctx.params;
      if (first === 'beallitasok') return settings(root);
      if (first) return month(root, ctx, Number(first));
      return list(root, ctx);
    },
  });

  /* ---------------------------------------------------------------- the client portal: Költségek */
  FL.view('costs', {
    async render(root, ctx) {
      const period = ctx.query.get('period') || thisMonth();
      const d = await api.get('/api/costs', { period });
      const entryCols = [
        { key: 'day', label: 'Nap', render: (e) => fmt.date(e.day) },
        { key: 'item', label: 'Díjtétel', render: (e) => e.label || itemLabel(e.item) },
        { key: 'qty', label: 'Mennyiség', align: 'num', render: (e) => qtyText(e.qty) },
        { key: 'ref_number', label: 'Hivatkozás', render: (e) => e.ref_number },
        { key: 'note', label: 'Megjegyzés' },
        { key: 'amount', label: 'Összeg', align: 'num', render: (e) => money(e.amount, e.currency) },
      ];
      root.innerHTML = String(html`
        ${ui.pageHead({ title: `Költségek: ${monthLabel(period)}` })}
        ${monthPicker(period, '#/koltsegek')}
        ${d.status === 'open' ? ui.notice('A hónap költsége menet közben, tételesen. A végleges összeg a havi zárás után a számlán szerepel.', 'info') : ''}
        ${ui.tabPanels([
          { key: 'lines', label: 'Összesítő', count: d.lines.length, body: ui.table({ caption: 'Összesítő', rows: d.lines, columns: lineColumns, empty: 'Ebben a hónapban még nincs költség.',
            footer: d.lines.length ? html`<tr><td>Összesen (nettó)</td><td colspan="3"></td><td class="num">${money(d.net, d.currency)}</td></tr>` : '' }) },
          { key: 'entries', label: 'Tételesen', count: d.entries.length, body: ui.table({ caption: 'Tételesen', rows: d.entries, columns: entryCols, empty: 'Nincs tétel.' }) },
        ], 'A költség listái')}`);
      bindPicker(root, '#/koltsegek');
    },
  });
})();
