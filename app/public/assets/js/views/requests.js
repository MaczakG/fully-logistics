/* Kérések (#/keresek): the client's instructions and complaints (utasítások és reklamációk) from the
   portal: a new address or cash on delivery, the order cancelled, a parcel called back or delivered
   again, a damaged or missing item, with photos. The shift lead gets a to-do and answers on the
   request's page (#/keresek/<id>): Teljesítve or Elutasítás, with a word to the client. Done on a new
   address, cash on delivery or a cancellation changes the order itself. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const BASE = '#/keresek';

  const kinds = () => FL.state.meta.requestKinds;
  const kindLabel = (k) => (kinds()[k] || { label: k }).label;
  const portal = () => FL.role() === 'client';
  const orderLink = (q) => (q.order_id ? html`<a href="#/rendelesek/${q.order_id}">${q.order_number}</a>` : '');
  // what the request asks to change, in words
  const change = (q) => {
    if (q.kind === 'address') return [q.data.customer_name, [q.data.zip, q.data.city, q.data.address].filter(Boolean).join(' '), q.data.phone].filter(Boolean).join(', ');
    if (q.kind === 'cod') return fmt.money(q.data.cod_amount);
    return '';
  };

  /* ---------------------------------------------------------------- new */
  // From the taskbar, or from an order's page with that order filled in.
  FL.actions = FL.actions || {};
  FL.actions.newRequest = async (pre = {}) => {
    const clients = portal() ? null : await ui.clientOptions();
    const extra = (kind) => {
      if (kind === 'address') {
        return html`<div class="form-grid">
          ${ui.field({ name: 'customer_name', label: 'Címzett neve', optional: true, hint: 'Ha változik.' })}
          ${ui.field({ name: 'phone', label: 'Telefon', optional: true })}
          ${ui.field({ name: 'zip', label: 'Irányítószám', required: true })}
          ${ui.field({ name: 'city', label: 'Város', required: true })}
          ${ui.field({ name: 'address', label: 'Cím', required: true, span: 2 })}
        </div>`;
      }
      if (kind === 'cod') return ui.field({ name: 'cod_amount', label: 'Új utánvét (Ft)', type: 'number', min: 0, required: true, hint: '0, ha nem kell utánvét.' });
      return '';
    };
    const needsText = (kind) => !['address', 'cod'].includes(kind);
    const dlg = ui.dialog({
      title: 'Új kérés',
      size: 'wide',
      submitLabel: 'Beküldés',
      body: html`${ui.notice('A kérést a műszakvezető kapja meg teendőként; a válaszát itt, a kérés oldalán látod. Címet, utánvétet és törlést csak a még fel nem adott rendelésnél tudunk módosítani.', 'info')}
        <div class="form-grid">
          ${clients ? ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', required: true, placeholder: 'Válassz', options: clients, value: pre.client_id || '' }) : ''}
          ${ui.field({ name: 'kind', label: 'Mit kérsz?', type: 'select', required: true, placeholder: 'Válassz', options: Object.entries(kinds()).map(([k, d]) => [k, d.label]), value: pre.kind || '' })}
          ${ui.field({ name: 'order', label: 'Rendelés', optional: true, value: pre.order_number || '', attrs: 'autocomplete="off"', hint: 'Rendelésszám (R-...) vagy webshop rendelésszám: a 4. karaktertől listából választhatsz.' })}
        </div>
        <div data-extra></div>
        ${ui.field({ name: 'text', label: 'Leírás', type: 'textarea', rows: 3, optional: true })}
        ${FL.hh.photoField({ name: 'photo_ids', label: 'Fotó', hint: 'Sérült vagy rossz árunál küldj fotót.' })}`,
      onOpen: ({ form }) => {
        const box = form.querySelector('[data-extra]');
        const sync = () => {
          const k = form.kind.value;
          box.innerHTML = String(extra(k));
          const label = form.querySelector('label[for$="-text"], label[for="text"]') || form.text.closest('.field').querySelector('label');
          if (label) label.innerHTML = String(html`${k === 'cancel' ? 'Miért?' : 'Leírás'}${needsText(k) && k ? '' : html` <span class="field__opt">(nem kötelező)</span>`}`);
          const req = kinds()[k];
          const orderLabel = form.order.closest('.field').querySelector('label');
          orderLabel.innerHTML = String(html`Rendelés${req && req.order !== 'optional' ? '' : html` <span class="field__opt">(nem kötelező)</span>`}`);
        };
        form.kind.addEventListener('change', sync);
        sync();
        // the order: from the 4th character a list of the matching orders (number or webshop
        // number), those the request can be about (not sent yet, or sent); picking one fills in
        // its number, and for the warehouse its client too
        ui.autocomplete(form.order, {
          minLength: 4,
          source: async (q) => {
            const need = (kinds()[form.kind.value] || {}).order;
            const client = form.client_id ? form.client_id.value : '';
            return (await api.get('/api/orders', { q, client_id: client, status: need === 'required' ? 'open' : need === 'shipped' ? 'shipped' : 'all', limit: 20 })).items;
          },
          label: (o) => `${o.number}${o.external_number ? ` · ${o.external_number}` : ''}`,
          sub: (o) => html`${o.customer_name}${o.city ? `, ${o.city}` : ''} · ${FL.status('order', o.status)} · ${fmt.date(o.created_at)}${form.client_id && !form.client_id.value ? ` · ${o.client_name}` : ''}`,
          onSelect: (o) => {
            form.order.value = o.number;
            if (form.client_id && form.client_id.value !== String(o.client_id)) {
              form.client_id.value = String(o.client_id);
              form.client_id.dispatchEvent(new Event('change'));
            }
          },
        });
      },
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        const def = kinds()[v.kind];
        const fields = {};
        if (def && def.order !== 'optional' && !v.order && !pre.order_id) fields.order = 'Kötelező.';
        if (needsText(v.kind) && !String(v.text || '').trim()) fields.text = 'Kötelező.';
        if (Object.keys(fields).length) throw new FL.ApiError(400, 'bad_request', 'Töltsd ki a megjelölt mezőket.', fields);
        const clientId = portal() ? FL.state.me.user.client.id : Number(v.client_id);
        const photoIds = await FL.hh.uploadPhotos(form.querySelector('[name="photo_ids"]'), clientId);
        const data = v.kind === 'address' ? { customer_name: v.customer_name, zip: v.zip, city: v.city, address: v.address, phone: v.phone }
          : v.kind === 'cod' ? { cod_amount: v.cod_amount } : {};
        const sameOrder = pre.order_id && v.order === pre.order_number;
        const q = await api.post('/api/requests', { kind: v.kind, client_id: clientId, ...(sameOrder ? { order_id: pre.order_id } : { order: v.order }), text: v.text, data, photo_ids: photoIds });
        ui.toast(`${q.number} beküldve. A műszakvezető válaszát a kérés oldalán látod.`, 'ok');
        return q;
      },
    });
    const q = await dlg.done;
    if (q && q.id) FL.go(`${BASE}/${q.id}`);
  };

  /* ---------------------------------------------------------------- list */
  async function list(root, ctx) {
    root.classList.add('list-page');
    const f = Object.fromEntries(['q', 'status', 'kind', 'client_id'].map((k) => [k, ctx.query.get(k) || '']));
    const [{ items }, clients] = await Promise.all([api.get('/api/requests', { ...f, status: f.status || 'open' }), portal() ? null : ui.clientOptions()]);
    const columns = [
      { key: 'number', label: 'Szám', render: (q) => html`<a href="${BASE}/${q.id}">${q.number}</a>` },
      ...(portal() ? [] : [{ key: 'client_name', label: 'Ügyfél' }]),
      { key: 'kind', label: 'Kérés', render: (q) => kindLabel(q.kind) },
      { key: 'order_number', label: 'Rendelés', render: orderLink },
      { key: 'text', label: 'Leírás', cls: 'cap-m', render: (q) => change(q) || q.text },
      { key: 'status', label: 'Állapot', render: (q) => FL.status('request', q.status) },
      { key: 'created_at', label: 'Beküldve', render: (q) => fmt.dateTime(q.created_at) },
      { key: 'answer', label: 'Válasz', cls: 'cap-m' },
    ];
    const statuses = FL.state.meta.statuses.request;
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Kérések', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="kr-q">Keresés</label><input class="input" id="kr-q" name="q" type="search" value="${f.q}" placeholder="Szám, rendelés, vásárló, leírás" autocomplete="off"></div>
        ${ui.field({ name: 'status', label: 'Állapot', type: 'select', value: f.status, options: [['', statuses.open.label], ...Object.entries(statuses).filter(([k]) => k !== 'open').map(([k, s]) => [k, s.label]), ['all', 'Mind']] })}
        ${ui.field({ name: 'kind', label: 'Kérés', type: 'select', value: f.kind, placeholder: 'Mind', options: Object.entries(kinds()).map(([k, d]) => [k, d.label]) })}
        ${clients ? ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: f.client_id, placeholder: 'Mind', options: clients }) : ''}
        ${ui.searchButtons(Object.values(f).some(Boolean) ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Kérések', rows: items, columns, rowHref: (q) => `${BASE}/${q.id}`, empty: f.status ? 'Nincs a szűrésnek megfelelő kérés.' : 'Nincs feldolgozás alatt lévő kérés.' })}`);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const t = e.target;
      FL.go(`${BASE}${FL.qs({ q: t.q.value.trim(), status: t.status.value, kind: t.kind.value, client_id: t.client_id ? t.client_id.value : '' })}`);
    });
    ui.bind(root, { export: () => ui.exportCsv('keresek', columns, items) });
  }

  /* ---------------------------------------------------------------- detail */
  async function detail(root, id) {
    const q = await api.get(`/api/requests/${id}`);
    const open = q.status === 'open';
    const lead = FL.isLead();
    const effect = { address: `A rendelés címe átíródik erre: ${change(q)}.`, cod: `A rendelés utánvétje ${change(q)} lesz.`, cancel: 'A rendelés törlődik (a foglalás felszabadul; ha már kiszedték, visszatárolási teendő készül).' }[q.kind];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: `${q.number} · ${kindLabel(q.kind)}`, crumb: { href: BASE, label: 'Kérések' }, actions: html`
        ${open && lead ? html`<button class="btn btn--primary" type="button" data-action="done">${FL.icon('check')}Teljesítve</button>
          <button class="btn" type="button" data-action="reject">${FL.icon('x')}Elutasítás</button>` : ''}
        ${open && portal() ? html`<button class="btn btn--danger" type="button" data-action="cancel">${FL.icon('x')}Visszavonás</button>` : ''}` })}
      <section class="panel">${ui.facts([
        { label: 'Állapot', value: FL.status('request', q.status) },
        ...(portal() ? [] : [{ label: 'Ügyfél', value: q.client_name }]),
        { label: 'Rendelés', value: q.order_id ? html`${orderLink(q)} · ${q.order_customer} · ${FL.status('order', q.order_status)}` : '-' },
        ...(change(q) ? [{ label: q.kind === 'address' ? 'Új cím' : 'Új utánvét', value: change(q) }] : []),
        { label: 'Leírás', value: q.text || '-' },
        { label: 'Beküldve', value: `${fmt.dateTime(q.created_at)}${q.created_by_name ? `, ${q.created_by_name}` : ''}` },
        ...(open ? [] : [{ label: q.status === 'cancelled' ? 'Visszavonva' : 'Válasz', value: html`${q.answer || ''}${q.answer ? html`<br>` : ''}<span class="muted">${fmt.dateTime(q.closed_at)}${q.closed_by_name && !portal() ? `, ${q.closed_by_name}` : ''}</span>` }]),
      ])}</section>
      ${q.photos.length ? html`<section class="panel"><h2>Fotók</h2><p class="thumbs">${q.photos.map((d) => html`<a href="${api.documentUrl(d, true)}" target="_blank" rel="noopener"><img src="${api.documentUrl(d, true)}" alt="Fotó" loading="lazy"></a>`)}</p></section>` : ''}`);
    const answer = (status) => ui.dialog({
      title: `${q.number}: ${status === 'done' ? 'teljesítve' : 'elutasítás'}`,
      size: 'narrow',
      submitLabel: status === 'done' ? 'Teljesítve' : 'Elutasítás',
      submitTone: status === 'done' ? undefined : 'danger',
      body: html`${status === 'done' && effect && q.order_id ? ui.notice(effect, 'info') : ''}
        ${ui.field({ name: 'answer', label: 'Válasz az ügyfélnek', type: 'textarea', rows: 3, required: status === 'rejected', optional: status === 'done',
          hint: status === 'done' ? 'Pl. mit intéztünk a futárral.' : 'Miért nem tudjuk teljesíteni, mi a teendő.' })}`,
      onSubmit: async (form) => {
        await api.post(`/api/requests/${q.id}/close`, { status, answer: form.answer.value });
        ui.toast(status === 'done' ? 'Kérés teljesítve.' : 'Kérés elutasítva.', 'ok');
        FL.reload();
      },
    });
    ui.bind(root, {
      done: () => answer('done'),
      reject: () => answer('rejected'),
      cancel: async () => {
        if (!(await ui.confirm({ title: 'Kérés visszavonása', text: `${q.number} visszavonása: a műszakvezetőnek már nem kell foglalkoznia vele.`, confirmLabel: 'Visszavonás', tone: 'danger' }))) return;
        await api.post(`/api/requests/${q.id}/cancel`);
        ui.toast('Kérés visszavonva.', 'ok');
        FL.reload();
      },
    });
    return null;
  }

  // The requests about an order, on its page.
  FL.requestsPanel = (items) => (items.length ? html`<section class="panel"><h2>Kérések</h2>${ui.table({ caption: 'Kérések', rows: items, rowHref: (q) => `${BASE}/${q.id}`, columns: [
    { key: 'number', label: 'Szám', render: (q) => html`<a href="${BASE}/${q.id}">${q.number}</a>` },
    { key: 'kind', label: 'Kérés', render: (q) => kindLabel(q.kind) },
    { key: 'text', label: 'Leírás', cls: 'cap-m', render: (q) => change(q) || q.text },
    { key: 'status', label: 'Állapot', render: (q) => FL.status('request', q.status) },
    { key: 'answer', label: 'Válasz', cls: 'cap-m' },
  ] })}</section>` : '');

  FL.view('requests', {
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? detail(root, Number(id)) : list(root, ctx);
    },
  });
})();
