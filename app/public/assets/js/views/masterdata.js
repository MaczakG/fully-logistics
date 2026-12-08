/* Törzsadatok (#/torzsadatok/...): Ügyfelek, Cikkek (codes, photo, weight, storage mode, pallet
   quantity, pick face minimum and refill), Helyek (bulk, labels), Csomagolóanyagok
   (docs/specifikacio.md 9.). The shift lead and the administrator edit them. An article opens as
   its own page (#/torzsadatok/cikkek/12): the photo top left, the data beside it, under them what
   belongs to it. A client's page (#/torzsadatok/ugyfelek/101) is cards edited in place, after the
   Bographic partner page. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const BASE = '#/torzsadatok';
  const yes = (b) => (b ? 'igen' : '');
  // The client portal sees only its own articles (Cikkek); the server limits it to them too.
  const portal = () => FL.role() === 'client';
  const exportBtn = html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>`;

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
      { key: 'name', label: 'Név', render: (c) => html`<a href="${BASE}/ugyfelek/${c.id}">${c.name}</a>` },
      { key: 'kind', label: 'Típus', render: (c) => FL.state.meta.clientKinds[c.kind] || '' },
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

  // The new client's dialog; then its page, where every value is edited in place.
  const clientFields = (c) => html`<div class="form-grid">
    ${ui.field({ name: 'code', label: 'Kód', type: 'code', required: true, value: c ? c.code : '' })}
    ${ui.field({ name: 'name', label: 'Név', required: true, value: c ? c.name : '' })}
    ${ui.field({ name: 'kind', label: 'Partner típusa', type: 'select', value: c ? c.kind : 'client', options: Object.entries(FL.state.meta.clientKinds),
    hint: 'A csomagolóanyag-beszállító csak a csomagolóanyag betárolásánál választható; rendelésnél, átvételnél és számlázásnál nem jelenik meg.' })}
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

  // The client's page, after the Bographic partner page: the name and its state on top, under it
  // the cards (Alapadatok, Számlázás, Raktárkezelés, Webshopok: what goes back to each shop) whose values are edited in place and
  // saved at once, below them the tables as tabs on one card (Díjtábla, Értesítések), at the bottom
  // when it was made and changed and the inactivation (the Bographic archiving: an inactive client
  // keeps all its data and can be restored).
  async function clientPage(root, id, tab) {
    const [c, prices, notes] = await Promise.all([api.get(`/api/clients/${id}`), api.get(`/api/clients/${id}/prices`),
      api.get(`/api/clients/${id}/notifications`)]);
    const href = `${BASE}/ugyfelek/${id}`;
    const admin = FL.role() === 'admin';
    const meta = FL.state.meta;
    const F = ui.inline;
    // a packaging supplier: its data and its BTs; no billing, warehouse settings, webshop or tables
    const supplier = c.kind === 'packaging';
    const card = (title, body, actions) => html`<section class="card"><div class="card__head"><h2>${title}</h2>${actions || ''}</div>
      <dl class="card__body props">${body}</dl></section>`;
    const statusChip = html`<span class="chip" data-tone="${c.active ? 'ok' : 'neutral'}">${c.active ? 'Aktív' : 'Inaktív'}</span>`;
    const shopHost = (u) => String(u || '').replace(/^https?:\/\//, '');
    const shops = c.webshops || [];
    // what goes back to the shop: the connection's settings, edited here as well (ws<id>.<key>)
    const shopEdit = FL.can('webshops.edit');
    const feedback = (w) => (w.feedback || []).map((f) => (f.type === 'checkbox'
      ? F({ name: `ws${w.id}.${f.key}`, label: f.label, type: 'checkbox', value: f.value, checkLabel: f.value ? 'Igen' : 'Nem', readonly: !shopEdit })
      : F({ name: `ws${w.id}.${f.key}`, label: f.label, value: f.value, maxlength: 200, placeholder: 'nem küldjük', readonly: !shopEdit })));
    root.innerHTML = String(html`
      ${ui.pageHead({ title: c.name, crumb: { href: `${BASE}/ugyfelek`, label: 'Ügyfelek' }, chips: statusChip })}
      <p class="small muted page-hint">Kattints egy adatra, és írd át. A változás azonnal mentődik.</p>
      ${c.active ? '' : html`<div class="notice record-alert" data-tone="warn">
        <span>Ez az ügyfél inaktív (${fmt.dateTime(c.updated_at)} óta): a webshop kapcsolatai szünetelnek, és új bizonylatnál nem választható. Minden adata megmarad.</span>
        <span class="actions"><button class="btn btn--sm" type="button" data-action="restore">Visszaállítás</button>
          <button class="btn btn--sm btn--danger" type="button" data-action="delete">Végleges törlés</button></span></div>`}
      <div class="masonry" data-masonry>
        ${card('Alapadatok', html`
          ${F({ name: 'name', label: supplier ? 'Beszállító neve' : 'Ügyfél neve', value: c.name, maxlength: 200, placeholder: '' })}
          ${F({ name: 'code', label: 'Kód', value: c.code, maxlength: 20, confirm: 'Biztosan módosítod az ügyfél kódját? A listákban és a keresésnél ezután az új kód azonosítja.' })}
          ${F({ name: 'kind', label: 'Partner típusa', type: 'select', value: c.kind, options: Object.entries(meta.clientKinds),
    hint: supplier ? 'Csomagolóanyagot hoz: a Betárolásnál, a Csomagolóanyag betárolása gombbal választható.' : '' })}
          ${F({ name: 'tax_number', label: 'Adószám', value: c.tax_number, maxlength: 30 })}
          ${F({ name: 'eu_vat_number', label: 'Közösségi adószám', value: c.eu_vat_number, maxlength: 30 })}
          ${F({ name: 'country', label: 'Ország', value: c.country, maxlength: 2 })}
          ${F({ name: 'zip', label: 'Irányítószám', value: c.zip, maxlength: 12, type: 'numeric' })}
          ${F({ name: 'city', label: 'Város', value: c.city, maxlength: 80, list: 'cl-cities' })}
          <datalist id="cl-cities">${c.cities.map((x) => html`<option value="${x}"></option>`)}</datalist>
          ${F({ name: 'address', label: 'Utca', value: c.address, maxlength: 200 })}
          ${F({ name: 'phone', label: 'Telefon', value: c.phone, maxlength: 40, type: 'tel' })}
          ${F({ name: 'email', label: 'Értesítési e-mail', value: c.email, type: 'email', maxlength: 200, link: 'mailto', hint: supplier ? '' : 'Ide megy az átvételi és a visszáru értesítő, és ide mennek a jelentések, ha nincs más címzett.' })}
          ${supplier ? html`<div><dt>Betárolások</dt><dd><a href="#/rendelestortenet${FL.qs({ type: 'BT', client_id: c.id, state: 'all' })}">A beszállító BT-i</a></dd></div>`
    : html`<div><dt>Cikkek</dt><dd><a href="${BASE}/cikkek?client_id=${c.id}">${fmt.int(c.products)} cikk</a></dd></div>`}
          ${F({ name: 'notes', label: 'Megjegyzés', value: c.notes, type: 'textarea', maxlength: 2000 })}`)}
        ${supplier ? '' : card('Számlázás', html`
          ${F({ name: 'billing_name', label: 'Számlázási név', value: c.billing_name, maxlength: 200, placeholder: `üresen: ${c.name}` })}
          ${F({ name: 'billing_email', label: 'Számla e-mail (Billingo)', value: c.billing_email, maxlength: 300, link: 'mailto', placeholder: c.email ? `üresen: ${c.email}` : '-',
    hint: 'Erre a címre küldi a Billingo a számlát, ha be van kapcsolva. Több cím vesszővel elválasztva.' })}
          ${F({ name: 'currency', label: 'Pénznem', type: 'select', value: c.currency || 'HUF', readonly: !admin, options: meta.currencies.map((x) => [x, x === 'HUF' ? 'HUF (forint)' : x]),
    confirm: 'Biztosan módosítod a pénznemet? A díjtábla árai és a számla ezután ebben a pénznemben lesznek.', hint: admin ? 'A díjtábla árai és a számla pénzneme.' : 'Az adminisztrátor állítja be.' })}
          ${F({ name: 'fx_rate_type', label: 'Árfolyam', type: 'select', value: c.fx_rate_type || 'mid', readonly: !admin, options: Object.entries(meta.fxRateTypes),
    confirm: 'Biztosan módosítod az árfolyam típusát? A következő devizás számla már ezzel készül.',
    hint: `Devizás számlánál: a számla ${meta.fxInvoiceHour}:00 után készül, a kiállítás napi MNB árfolyamával.` })}`)}
        ${supplier ? '' : card('Raktárkezelés', html`
          ${F({ name: 'track_lot', label: 'LOT kezelés', type: 'checkbox', value: c.track_lot, checkLabel: 'Átvételkor bekérjük' })}
          ${F({ name: 'track_expiry', label: 'Lejárat kezelés', type: 'checkbox', value: c.track_expiry, checkLabel: 'Átvételkor bekérjük, FEFO foglalás' })}
          ${F({ name: 'track_serial', label: 'Sorozatszám kezelés', type: 'checkbox', value: c.track_serial, checkLabel: 'Átvételkor bekérjük' })}`)}
        ${supplier ? '' : card(shops.length > 1 ? 'Webshopok' : 'Webshop', shops.length ? shops.map((w) => html`<div><dt>${w.platform_name}</dt><dd>
            <a href="${w.shop_url}" target="_blank" rel="noopener noreferrer">${shopHost(w.shop_url)}</a>${w.active ? '' : html` <span class="chip" data-tone="neutral">kikapcsolva</span>`}
            <p class="small muted">Cikkek: ${w.products_synced_at ? `${fmt.dateTime(w.products_synced_at)}-kor beolvasva` : 'még nem volt import'}</p>
            ${w.products_error ? html`<p class="small field__error">${w.products_error}</p>` : ''}</dd></div>
          ${w.feedback && w.feedback.length ? html`<div class="props__sub"><dt>Visszajelzés a webshopba</dt><dd class="small muted">${w.feedback.some((f) => f.type !== 'checkbox') ? 'Az állapot neve, ahogy a webshopban szerepel; üresen nem küldjük.' : ''}</dd></div>${feedback(w)}` : ''}`)
    : html`<div><dt>Nincs kapcsolat</dt><dd><a href="#/beallitasok/webshopok">Webshop kapcsolat felvétele</a></dd></div>`,
  shops.some((w) => w.active) ? html`<button class="btn btn--sm" type="button" data-action="shop-import" title="Új cikkek felvétele, a meglévők frissítése a webshopból">${FL.icon('arrow-clockwise')}Cikkek importálása</button>` : '')}
        ${supplier ? '' : html`<div data-wide>${ui.tabPanels([
    { key: 'dijtabla', label: 'Díjtábla', count: prices.items.length, href, body: priceTab(c, prices),
      actions: html`<a class="btn btn--sm" href="#/szamlazas/${c.id}">${FL.icon('invoice')}Elszámolás</a>` },
    { key: 'ertesitesek', label: 'Értesítések', count: notes.items.filter((n) => n.enabled).length, href: `${href}/ertesitesek`, body: notificationTab(c, notes),
      actions: html`<button class="btn btn--sm btn--primary" type="submit" form="nt-form">${FL.icon('check')}Mentés</button>` },
  ], 'Az ügyfél táblái', { active: tab, card: true })}</div>`}
      </div>
      <div class="record-foot">
        <p class="meta">Felvéve: ${fmt.dateTime(c.created_at)}<br>Módosítva: <span data-out="updated">${fmt.dateTime(c.updated_at)}</span></p>
        ${c.active ? html`<div class="record-foot__action"><button class="btn btn--sm" type="button" data-action="deactivate">${FL.icon('eye-slash')}Ügyfél inaktiválása</button>
          <p class="small muted">Az inaktív ügyfél webshop kapcsolatai szünetelnek, és új bizonylatnál nem választható; minden adata megmarad, és visszaállítható.</p></div>` : ''}
      </div>`);
    ui.masonry(root.querySelector('[data-masonry]'));
    const out = (name) => root.querySelector(`[data-out="${name}"]`);
    const input = (name) => root.querySelector(`[data-field="${name}"]`);
    ui.bindInline(root.querySelector('[data-masonry]'), {
      save: async (field, value) => {
        const shop = field.match(/^ws(\d+)\.(.+)$/);
        if (!shop) return api.patch(`/api/clients/${c.id}`, { [field]: value });
        try {
          return await api.patch(`/api/webshops/${shop[1]}`, { settings: { [shop[2]]: value } });
        } catch (err) {
          // the connection's errors are keyed set_<key>
          const msg = err.fields && err.fields[`set_${shop[2]}`];
          if (msg) err.fields = { [field]: msg };
          throw err;
        }
      },
      after: (field, saved, el) => {
        if (/^ws\d+\./.test(field)) {
          if (el.type === 'checkbox') el.nextElementSibling.textContent = el.checked ? 'Igen' : 'Nem';
          return;
        }
        // the currency changes the price table: show it anew
        if (field === 'currency' || field === 'fx_rate_type' || field === 'kind') { FL.reload(); return; }
        out('title').textContent = saved.name;
        out('updated').textContent = fmt.dateTime(saved.updated_at);
        input('billing_name').placeholder = `üresen: ${saved.name}`;
        input('billing_email').placeholder = saved.email ? `üresen: ${saved.email}` : '-';
        // the postcode may have filled in the city
        const city = input('city');
        if (city !== document.activeElement && city.value !== saved.city) { city.value = saved.city; city.dataset.saved = saved.city; }
        root.querySelector('#cl-cities').replaceChildren(...saved.cities.map((x) => new Option(x, x)));
      },
    });
    const setActive = async (el, active) => ui.run(el, async () => {
      await api.patch(`/api/clients/${c.id}`, { active });
      ui.toast(active ? 'Az ügyfél újra aktív.' : 'Az ügyfél inaktív.', 'ok');
      FL.reload();
    });
    ui.bind(root, {
      deactivate: async (el) => {
        if (await ui.confirm({ title: 'Ügyfél inaktiválása', text: 'Inaktiválod az ügyfelet? A webshop kapcsolatai szünetelnek, és új bizonylatnál nem választható, de minden adata megmarad, és bármikor visszaállítható.', confirmLabel: 'Inaktiválás' })) setActive(el, false);
      },
      restore: (el) => setActive(el, true),
      delete: async (el) => {
        if (!(await ui.confirm({ title: 'Végleges törlés', text: `Véglegesen törlöd ezt az ügyfelet: ${c.name}? Ez nem visszavonható. Csak az az ügyfél törölhető, akinek még nincs cikke, átvétele vagy rendelése.`, confirmLabel: 'Törlés', tone: 'danger' }))) return;
        await ui.run(el, async () => {
          await api.del(`/api/clients/${c.id}`);
          ui.toast('Az ügyfelet töröltük.', 'ok');
          FL.go(`${BASE}/ugyfelek`);
        });
      },
      'shop-import': (el) => ui.run(el, async () => {
        const r = await api.post(`/api/clients/${c.id}/webshop-products`, {});
        const text = `${fmt.int(r.created)} új cikk, ${fmt.int(r.updated)} frissítve${r.skipped ? `, ${fmt.int(r.skipped)} kihagyva` : ''}.`;
        if (r.errors.length) {
          await ui.dialog({ title: 'Cikkek a webshopból', hideSubmit: true, cancelLabel: 'Bezárás',
            body: html`<p>${text}</p>${ui.notice(html`<ul>${r.errors.slice(0, 50).map((e) => html`<li>${e}</li>`)}</ul>${r.errors.length > 50 ? html`<p>… és még ${fmt.int(r.errors.length - 50)} hiba.</p>` : ''}`, 'warn')}` }).done;
        } else ui.toast(`Cikkek a webshopból: ${text}`, 'ok');
        FL.reload();
      }),
    });
    if (!supplier) {
      bindPrices(root, c, prices);
      bindNotifications(root, c, notes);
    }
    return null;
  }

  // Díjtábla (12.): every fee item with its unit, the step it comes from, the price valid today and
  // the next one if set; a new price from a day on (administrator). Packaging is at its list price
  // plus the client's markup (its own, else the general one of the billing settings).
  function priceTab(c, d) {
    const admin = FL.role() === 'admin';
    const money = (p) => (p ? `${fmt.num(p.price, Number.isInteger(p.price) ? 0 : 2)} ${p.currency === 'HUF' ? 'Ft' : p.currency}` : '');
    const mk = d.packaging_markup;
    const markup = html`<a href="${BASE}/csomagoloanyagok">listaár</a> + ${fmt.num(mk.pct, Number.isInteger(mk.pct) ? 0 : 2)} %`;
    const cur = d.currency === 'HUF' ? 'forint' : d.currency;
    const columns = [
      { key: 'label', label: 'Díjtétel', render: (f) => html`<b>${f.label}</b>` },
      { key: 'unit', label: 'Egység', render: (f) => f.unit },
      { key: 'step', label: 'Forrás', cls: 'muted', render: (f) => f.step },
      { key: 'price', label: 'Nettó egységár', align: 'num', render: (f) => (f.listPrice ? markup : f.current ? money(f.current) : html`<span class="chip" data-tone="warn">nincs ár</span>`) },
      { key: 'valid', label: 'Érvényes', render: (f) => (f.listPrice ? (mk.own == null ? 'általános felár' : 'saját felár') : f.current ? `${fmt.date(f.current.valid_from)}-tól` : '') },
      { key: 'next', label: 'Következő', render: (f) => (f.next ? `${money(f.next)}, ${fmt.date(f.next.valid_from)}-tól` : '') },
      { key: 'note', label: 'Megjegyzés', cls: 'muted', render: (f) => f.note || '' },
      { key: 'act', label: '', cls: 'w-actions', render: (f) => (f.listPrice ? (admin ? html`<button class="btn btn--sm" type="button" data-action="markup" data-row-open>Felár</button>` : '') : html`<button class="btn btn--sm" type="button" data-action="price" data-item="${f.key}" ${admin ? FL.raw('data-row-open') : ''}>${admin ? 'Új ár' : 'Előzmények'}</button>`) },
    ];
    return html`<p class="small muted">A díjtételek a meglévő szkennelésekből keletkeznek (Számlázás). Egy napra az a nettó egységár érvényes, amelyik legkésőbb attól a naptól érvényes; árat az adminisztrátor állít be.
        Pénznem: <b>${cur}</b>${d.currency === 'HUF' ? '' : html`, árfolyam: ${d.fx_label}`} (fent, a Számlázásnál állítható).</p>
      ${d.other_currency ? ui.notice(html`${fmt.int(d.other_currency)} ár más pénznemben van megadva, mint az ügyfélé (${d.currency}). A számlán a kiállítás napi MNB árfolyamon ${d.currency}-ra váltjuk; ha a díjtábla szerint ${d.currency}-ban kell, adj meg új árat.`, 'warn') : ''}
      ${ui.table({ caption: 'Díjtábla', rows: d.items, columns })}`;
  }

  function bindPrices(root, c, d) {
    const admin = FL.role() === 'admin';
    const nextMonth = () => { const t = new Date(); return new Date(Date.UTC(t.getFullYear(), t.getMonth() + 1, 1)).toISOString().slice(0, 10); };
    const mk = d.packaging_markup;
    ui.bind(root, {
      // the client's own packaging markup; empty: the general one
      markup: () => ui.dialog({
        title: 'Csomagolóanyag felára',
        size: 'narrow',
        submitLabel: 'Mentés',
        body: html`<div class="form-grid">${ui.field({ name: 'pct', label: 'Felár a listaárra (%)', type: 'number', min: 0, max: 1000, optional: true, value: mk.own ?? '',
          placeholder: `${mk.general}`, hint: `Üresen az általános felár (${fmt.num(mk.general, Number.isInteger(mk.general) ? 0 : 2)} %) érvényes. A mentés után csomagolt rendelésekre vonatkozik.`, span: 'all' })}</div>`,
        onSubmit: async (form) => {
          const v = ui.formValues(form);
          await api.put(`/api/clients/${c.id}/packaging-markup`, { pct: v.pct ?? null });
          ui.toast('Felár mentve.', 'ok');
          FL.reload();
        },
      }),
      price: (el) => {
        const f = d.items.find((x) => x.key === el.dataset.item);
        const history = ui.table({ caption: 'Előzmények', rows: f.history, empty: 'Még nincs ára.', columns: [
          { key: 'valid_from', label: 'Érvényes', render: (p) => `${fmt.date(p.valid_from)}-tól` },
          { key: 'price', label: 'Nettó egységár', align: 'num', render: (p) => `${fmt.num(p.price, Number.isInteger(p.price) ? 0 : 2)} ${p.currency}` },
          { key: 'created_by_name', label: 'Rögzítette' },
          ...(admin ? [{ key: 'del', label: '', cls: 'w-actions', render: (p) => html`<button class="btn btn--sm btn--ghost btn--icon" type="button" data-del-price="${p.id}" aria-label="Ár törlése">${FL.icon('trash')}</button>` }] : []),
        ] });
        const dlg = ui.dialog({
          title: `${f.label} (${f.unit})`,
          hideSubmit: !admin,
          submitLabel: 'Ár mentése',
          body: html`${admin ? html`<div class="form-grid">
              ${ui.field({ name: 'price', label: `Nettó egységár (${d.currency === 'HUF' ? 'Ft' : d.currency})`, type: 'number', min: 0, required: true, value: f.current && f.current.currency === d.currency ? f.current.price : '' })}
              ${ui.field({ name: 'valid_from', label: 'Érvényesség kezdete', type: 'date', required: true, value: f.current ? nextMonth() : `${new Date().getFullYear()}-01-01` })}
            </div>${f.note ? html`<p class="small muted">${f.note}</p>` : ''}` : ''}
            <section class="panel"><h2>Előzmények</h2>${history}</section>`,
          onSubmit: async (form) => {
            const v = ui.formValues(form);
            await api.post(`/api/clients/${c.id}/prices`, { item: f.key, price: Number(v.price), valid_from: v.valid_from });
            ui.toast('Ár mentve.', 'ok');
            FL.reload();
          },
        });
        dlg.form.addEventListener('click', async (e) => {
          const del = e.target.closest('[data-del-price]');
          if (!del || !(await ui.confirm({ title: 'Ár törlése', text: 'Törlöd ezt az árat?', confirmLabel: 'Törlés', tone: 'danger' }))) return;
          await ui.run(del, async () => { await api.del(`/api/prices/${del.dataset.delPrice}`); dlg.close(); FL.reload(); });
        });
      },
    });
    return null;
  }

  // Értesítések: one row per notification: on or off, how often, in which format, at what hour,
  // to whom (empty: the client's notification e-mail); a report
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
      { key: 'recipients', label: 'Címzettek', cls: 'nt-field', render: (s) => html`<input type="hidden" name="${s.kind}.recipients" value="${s.recipients}">
        <button class="btn btn--sm" type="button" data-action="recipients" data-kind="${s.kind}" title="${s.recipients || `Az ügyfél címe: ${d.client_email || 'nincs megadva'}`}">${FL.icon('gear-six')}Beállítás</button>` },
      { key: 'act', label: '', cls: 'w-actions', render: (s) => (s.def.event ? '' : html`<a class="btn btn--sm" href="/api/clients/${c.id}/notifications/${s.kind}/sample" title="A jelentés, ahogy most kimenne">${FL.icon('download-simple')}Minta</a>
        <button class="btn btn--sm btn--icon" type="button" data-action="send-now" data-kind="${s.kind}" aria-label="Küldés most" title="Küldés most">${FL.icon('paper-plane-tilt')}</button>`) },
    ];
    return html`${d.client_email ? '' : ui.notice('Az ügyfélnek nincs értesítési e-mail címe: add meg fent, az Alapadatoknál, vagy írj címzettet az értesítéshez.', 'warn')}
      <p class="small muted">A jelentések a megadott órában (budapesti idő) mennek ki: naponta, hetente hétfőn, havonta 1-jén; az üres jelentés (például ha nem volt feladás) nem megy ki. Címzett nélkül az ügyfél értesítési e-mail címére megy (${d.client_email || 'nincs megadva'}); a Beállítás gombbal adhatsz meg más címeket.</p>
      <form id="nt-form" novalidate>${ui.table({ caption: 'Értesítések', rows, columns, cls: 'nt-table' })}</form>`;
  }

  function bindNotifications(root, c, d) {
    const form = root.querySelector('#nt-form');
    const get = (kind, k) => form.elements[`${kind}.${k}`];
    const collect = () => FL.state.meta.notifications.map((n) => ({
      kind: n.kind,
      enabled: get(n.kind, 'enabled').checked,
      frequency: get(n.kind, 'frequency') ? get(n.kind, 'frequency').value : undefined,
      format: get(n.kind, 'format') ? get(n.kind, 'format').value : undefined,
      hour: get(n.kind, 'hour') ? Number(get(n.kind, 'hour').value) : undefined,
      recipients: get(n.kind, 'recipients').value,
    }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = root.querySelector('[form="nt-form"]');
      btn.setAttribute('aria-busy', 'true');
      try {
        await api.put(`/api/clients/${c.id}/notifications`, { items: collect() });
        ui.toast('Értesítések mentve.', 'ok');
        FL.reload();
      } catch (err) { ui.showErrors(form, err); } finally { btn.removeAttribute('aria-busy'); }
    });
    // Címzettek: the addresses of a notification one per row, in a side panel; saved with the row.
    const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
    const addressRow = (v = '') => String(html`<div class="recip-row"><input class="input" type="email" value="${v}" placeholder="nev@ceg.hu" aria-label="E-mail cím" autocomplete="off">
      <button class="btn btn--ghost btn--icon" type="button" data-remove aria-label="Cím törlése">${FL.icon('trash')}</button></div>`);
    const recipients = (el) => {
      const n = FL.state.meta.notifications.find((x) => x.kind === el.dataset.kind);
      const hidden = get(n.kind, 'recipients');
      const list = hidden.value ? hidden.value.split(/\s*,\s*/).filter(Boolean) : [];
      const dlg = ui.dialog({
        title: `Címzettek: ${n.label}`,
        size: 'narrow',
        submitLabel: 'Mentés',
        body: html`<p class="small muted">Ide megy a(z) ${n.label.toLowerCase()}. Ha a lista üres, az ügyfél értesítési címére megy: ${d.client_email || 'nincs megadva'}.</p>
          <div class="recip-list" data-list>${FL.raw((list.length ? list : ['']).map((a) => addressRow(a)).join(''))}</div>
          <p><button class="btn btn--sm" type="button" data-add>${FL.icon('plus')}Címzett hozzáadása</button></p>
          <p class="field__error" data-error hidden></p>`,
        onSubmit: async (f) => {
          const inputs = [...f.querySelectorAll('.recip-row input')];
          const values = inputs.map((i) => i.value.trim()).filter(Boolean);
          const bad = inputs.find((i) => i.value.trim() && !EMAIL.test(i.value.trim()));
          if (bad) {
            bad.setAttribute('aria-invalid', 'true');
            bad.focus();
            const box = f.querySelector('[data-error]');
            box.hidden = false;
            box.textContent = `Érvénytelen e-mail cím: ${bad.value.trim()}`;
            return false;
          }
          hidden.value = [...new Set(values)].join(', ');
          await api.put(`/api/clients/${c.id}/notifications`, { items: collect() });
          ui.toast('Címzettek mentve.', 'ok');
          FL.reload();
          return true;
        },
      });
      const box = dlg.form.querySelector('[data-list]');
      dlg.form.addEventListener('click', (e) => {
        if (e.target.closest('[data-add]')) {
          box.insertAdjacentHTML('beforeend', addressRow());
          box.lastElementChild.querySelector('input').focus();
        }
        const rm = e.target.closest('[data-remove]');
        if (rm) {
          rm.closest('.recip-row').remove();
          if (!box.children.length) box.insertAdjacentHTML('beforeend', addressRow());
        }
      });
      dlg.form.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.matches('.recip-row input')) {
          e.preventDefault();
          box.insertAdjacentHTML('beforeend', addressRow());
          box.lastElementChild.querySelector('input').focus();
        }
      });
    };
    ui.bind(root, {
      recipients,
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

  /* ------------------------------------------------------------ Cikkek */
  // A size in centimetres: "30 × 20 × 10 cm", or '' while any side is missing.
  const cm = (xs) => (xs.every((x) => x > 0) ? `${xs.map((x) => fmt.num(x, Number.isInteger(x) ? 0 : 1)).join(' × ')} cm` : '');
  const gram = (g) => (g == null ? '' : `${fmt.int(g)} g`);
  const photoUrl = (id) => `/api/documents/${id}?inline=1`;
  const thumb = (p) => (p.photo_id ? html`<span class="thumbs"><img src="${photoUrl(p.photo_id)}" alt="" loading="lazy"></span>` : '');
  // A new article for a given client (client: { id, name }) calls onCreated(product) instead of
  // opening the article's page (Átvétel: an article missing from the master is added there).
  async function productDialog(id, clientOptions, { client = null, onCreated = null } = {}) {
    const p = id ? await api.get(`/api/products/${id}`) : null;
    const meta = FL.state.meta;
    ui.dialog({
      title: p ? `${p.sku} ${p.name}` : 'Új cikk',
      size: 'wide',
      submitLabel: 'Mentés',
      body: html`<div class="form-grid">
        ${portal() ? '' : p || client ? html`<div class="field"><span class="field__label">Ügyfél</span><p>${p ? p.client_name : client.name}</p></div>`
          : ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', required: true, placeholder: 'Válassz ügyfelet', options: clientOptions })}
        ${ui.field({ name: 'sku', label: 'Cikkszám', required: true, value: p ? p.sku : '' })}
        ${ui.field({ name: 'name', label: 'Megnevezés', required: true, value: p ? p.name : '', span: 2 })}
        ${ui.field({ name: 'storage_mode', label: 'Tárolási mód', type: 'select', value: p ? p.storage_mode : 'piece', options: Object.entries(meta.storageModes) })}
        ${ui.field({ name: 'weight_g', label: 'Súly (g/db)', type: 'number', int: true, min: 1, optional: true, value: p ? p.weight_g : '', hint: 'Ha üres, betárolás előtt le kell mérni.' })}
        ${ui.field({ name: 'pallet_qty', label: 'Teli raklap (db/raklap)', type: 'number', int: true, min: 1, optional: true, value: p ? p.pallet_qty : '', hint: 'Átvételi ellenőrzés és a raklapcímke darabszáma.' })}
        ${ui.field({ name: 'box_qty', label: 'Teli doboz (db/doboz)', type: 'number', int: true, min: 1, optional: true, value: p ? p.box_qty : '', hint: 'Átvételi ellenőrzés és a dobozcímke darabszáma.' })}
        ${ui.field({ name: 'length_cm', label: 'Egy darab hossza (cm)', type: 'number', min: 0.1, step: 0.1, optional: true, value: p ? p.length_cm : '', hint: 'A darab mérete alapján nézi betároláskor, hogy befér-e a helyre.' })}
        ${ui.field({ name: 'width_cm', label: 'Egy darab szélessége (cm)', type: 'number', min: 0.1, step: 0.1, optional: true, value: p ? p.width_cm : '' })}
        ${ui.field({ name: 'height_cm', label: 'Egy darab magassága (cm)', type: 'number', min: 0.1, step: 0.1, optional: true, value: p ? p.height_cm : '' })}
        ${p ? '' : ui.field({ name: 'barcode', label: 'Vonalkód (EAN)', optional: true, hint: 'Üresen: EAN nélküli cikk, saját kispolcra kerül.' })}
        ${p ? '' : ui.field({ name: 'barcode_type', label: 'Kódtípus', type: 'select', value: 'EAN-13', options: meta.barcodeTypes.map((t) => [t, t]) })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: p ? p.active : true, span: 'all' })}
      </div>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        for (const k of ['weight_g', 'pallet_qty', 'box_qty', 'length_cm', 'width_cm', 'height_cm']) if (v[k] === undefined) v[k] = null;
        if (p) { await api.patch(`/api/products/${p.id}`, v); FL.reload(); }
        else {
          if (portal()) delete v.client_id; // the server takes the portal user's client
          else v.client_id = client ? client.id : Number(v.client_id);
          if (!v.barcode) delete v.barcode;
          const made = await api.post('/api/products', v);
          if (onCreated) onCreated(made);
          else FL.go(`${BASE}/cikkek/${made.id}`);
        }
        ui.toast('Cikk mentve.', 'ok');
      },
    });
  }

  FL.newProduct = (client, onCreated) => productDialog(null, null, { client, onCreated });

  // Készletjelzések: the article's low stock threshold and how many days before a batch's expiry the
  // client is told; set only here, on the article's page (the gear beside them). The client gets
  // them if Fogyó készlet / Lejáró készlet is on in its Értesítések tab.
  const gear = (label) => html` <button class="btn btn--ghost btn--icon btn--xs" type="button" data-action="alerts" aria-label="${label}" title="${label}">${FL.icon('gear-six')}</button>`;
  function alertsDialog(p) {
    ui.dialog({
      title: 'Készletjelzések',
      submitLabel: 'Mentés',
      body: html`<p class="small muted">${p.sku} ${p.name}</p>
        ${ui.field({ name: 'alert_qty', label: 'Fogyó készlet: jelzés, ha a szabad készlet ez alá esik (db)', type: 'number', int: true, min: 1, optional: true, value: p.alert_qty ?? '',
          hint: 'Üresen erről a cikkről nem megy fogyó készlet jelzés.' })}
        ${ui.field({ name: 'expiry_alert_days', label: 'Lejárati jelzés: ennyi nappal a lejárat előtt', type: 'number', int: true, min: 1, max: 3650, optional: true, value: p.expiry_alert_days ?? '',
          hint: 'A tételek, amelyek lejárata ennél közelebb van, a Lejáró készlet listába kerülnek. Üresen ez a cikk nem kerül bele.' })}
        <p class="small muted">Az ügyfél akkor kapja meg, ha az ügyfél Értesítések fülén be van kapcsolva a Fogyó készlet, illetve a Lejáró készlet értesítés.
          ${p.client_id && !portal() ? html`<a href="${BASE}/ugyfelek/${p.client_id}/ertesitesek">Az ügyfél értesítései</a>` : ''}</p>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        await api.patch(`/api/products/${p.id}`, { alert_qty: v.alert_qty ?? null, expiry_alert_days: v.expiry_alert_days ?? null });
        ui.toast('Készletjelzések mentve.', 'ok');
        FL.reload();
      },
    });
  }

  // The article's page: its photo top left, its data beside it, its codes under them. Its stock and
  // movements are on the Készlet and Rendeléstörténet pages.
  async function productPage(root, id) {
    const p = await api.get(`/api/products/${id}`);
    const meta = FL.state.meta;
    const codeCols = [
      { key: 'code', label: 'Kód', render: (b) => html`<span class="mono">${b.code}</span>` },
      { key: 'type', label: 'Típus' },
      { key: 'created_at', label: 'Felvéve', render: (b) => fmt.dateTime(b.created_at) },
      ...(portal() ? [] : [{ key: 'del', label: '', cls: 'w-actions', render: (b) => html`<button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del-code" data-id="${b.id}" aria-label="${b.code} törlése">${FL.icon('trash')}</button>` }]),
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
            ...(portal() ? [] : [{ label: 'Ügyfél', value: html`<a href="${BASE}/ugyfelek/${p.client_id}">${p.client_name}</a>` }]),
            { label: 'Tárolási mód', value: meta.storageModes[p.storage_mode] },
            { label: 'Súly', value: p.weight_g == null ? html`<span class="chip" data-tone="warn">nincs, betárolás előtt le kell mérni</span>` : gram(p.weight_g) },
            { label: 'Vonalkód', value: p.barcodes.length ? html`<span class="mono">${p.barcodes.map((b) => b.code).join(', ')}</span>` : 'nincs, saját kispolcra kerül' },
            { label: 'Teli raklap', value: p.pallet_qty ? `${fmt.int(p.pallet_qty)} db` : '' },
            { label: 'Teli doboz', value: p.box_qty ? `${fmt.int(p.box_qty)} db` : '' },
            { label: 'Darab mérete', value: cm([p.length_cm, p.width_cm, p.height_cm]) || html`<span class="muted">nincs megadva</span>` },
            { label: 'Kispolc', value: p.pickfaces.length ? html`<span class="mono">${p.pickfaces.map((l) => l.code).join(', ')}</span>` : '' },
            { label: 'Fogyó készlet jelzés', value: html`${p.alert_qty == null ? html`<span class="muted">nincs beállítva</span>` : `${fmt.int(p.alert_qty)} db szabad készlet alatt`}${gear('Fogyó készlet jelzés beállítása')}` },
            { label: 'Lejárati jelzés', value: html`${p.expiry_alert_days == null ? html`<span class="muted">nincs beállítva</span>` : `${fmt.int(p.expiry_alert_days)} nappal a lejárat előtt`}${gear('Lejárati jelzés beállítása')}` },
          ])}
        </div>
      </section>
      <section class="panel">
        <div class="panel__head"><h2>Vonalkódok</h2><button class="btn btn--sm" type="button" data-action="add-code">${FL.icon('plus')}Felvétel</button></div>
        ${ui.table({ caption: 'Vonalkódok', rows: p.barcodes, columns: codeCols, empty: 'Nincs kódja: EAN nélküli cikk, dedikált kispolcra kerül, a raktáros név vagy cikkszám alapján keresi.' })}
      </section>`);
    const file = root.querySelector('[data-photo-file]');
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      try {
        await api.upload(`/api/products/${p.id}/photo`, file.files[0]);
        ui.toast('Fotó feltöltve.', 'ok');
        FL.reload();
      } catch (err) { ui.toast(err.message, 'error'); }
    });
    ui.bind(root, {
      // a new EAN (or other code) in its own dialog, from the button right of the panel's heading
      'add-code': () => ui.dialog({
        title: `Új vonalkód: ${p.sku}`,
        size: 'narrow',
        submitLabel: 'Felvétel',
        body: html`${ui.field({ name: 'code', label: 'Kód', required: true, attrs: 'autocomplete="off" spellcheck="false"', hint: 'Szkenneld be, vagy írd be a dobozon lévő számot.' })}
          ${ui.field({ name: 'type', label: 'Kódtípus', type: 'select', value: 'EAN-13', options: meta.barcodeTypes.map((t) => [t, t]) })}`,
        onOpen: ({ form }) => form.code.focus(),
        onSubmit: async (form) => {
          await api.post(`/api/products/${p.id}/barcodes`, { code: form.code.value.trim(), type: form.type.value });
          ui.toast('Vonalkód felvéve.', 'ok');
          FL.reload();
        },
      }),
      edit: () => productDialog(p.id),
      alerts: () => alertsDialog(p),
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
    const [{ items }, clientOptions] = await Promise.all([api.get('/api/products', { q, client_id: clientId, no_weight: noWeight }), portal() ? [] : ui.clientOptions()]);
    const modes = FL.state.meta.storageModes;
    const columns = [
      ...(portal() ? [] : [{ key: 'client_name', label: 'Ügyfél' }]),
      { key: 'photo', label: '', cls: 'w-thumb', render: (p) => thumb(p) },
      { key: 'sku', label: 'Cikkszám', render: (p) => html`<a class="mono" href="${BASE}/cikkek/${p.id}">${p.sku}</a>` },
      { key: 'name', label: 'Megnevezés' },
      { key: 'codes', label: 'Vonalkód', render: (p) => html`<span class="mono">${p.codes || ''}</span>` },
      { key: 'storage_mode', label: 'Tárolási mód', render: (p) => modes[p.storage_mode] },
      { key: 'weight_g', label: 'Súly', align: 'r', cls: 'num', render: (p) => (p.weight_g == null ? html`<span class="chip" data-tone="warn">nincs</span>` : gram(p.weight_g)) },
      { key: 'pallet_qty', label: 'Teli raklap', align: 'r', cls: 'num', render: (p) => (p.pallet_qty ? fmt.int(p.pallet_qty) : '') },
      { key: 'box_qty', label: 'Teli doboz', align: 'r', cls: 'num', render: (p) => (p.box_qty ? fmt.int(p.box_qty) : '') },
      { key: 'on_hand', label: 'Készlet', align: 'r', cls: 'num', render: (p) => fmt.int(p.on_hand) },
      { key: 'active', label: 'Állapot', render: (p) => (p.active ? 'Aktív' : 'Inaktív') },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Cikkek', actions: html`${exportBtn}<button class="btn" type="button" data-action="import">${FL.icon('upload-simple')}Importálás</button>
        <button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új cikk</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="pr-q">Keresés</label><input class="input" id="pr-q" name="q" type="search" value="${q}" placeholder="Cikkszám, név vagy vonalkód" autocomplete="off"></div>
        ${portal() ? '' : ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: clientId, placeholder: 'Mind', options: clientOptions })}
        ${ui.field({ name: 'no_weight', label: 'Súly', type: 'select', value: noWeight, placeholder: 'Mind', options: [['1', 'Súly hiányzik']] })}
        ${ui.searchButtons(q || clientId || noWeight ? { href: `${BASE}/cikkek` } : {})}
      </form>
      ${ui.table({ caption: 'Cikkek', rows: items, columns, rowHref: (p) => `${BASE}/cikkek/${p.id}`, empty: 'Nincs a szűrésnek megfelelő cikk.' })}`);
    search(root, `${BASE}/cikkek`, ['q', 'client_id', 'no_weight']);
    ui.enableRowLinks(root);
    ui.bind(root, {
      new: () => productDialog(null, clientOptions),
      import: () => importProducts(clientOptions, clientId),
      export: () => ui.exportCsv('cikkek', columns, items),
    });
  }

  // The article master (cikktörzs) from a CSV file: the client's own, or the file a client sent (the
  // shift lead picks the client). A known article number updates that article.
  async function importProducts(clientOptions, clientId) {
    const res = await ui.csvImport({
      title: 'Cikkek importálása',
      endpoint: '/api/products/import',
      help: 'Kötelező oszlop: Cikkszám és Megnevezés; a többi üresen hagyható vagy el is hagyható. Ha egy cikkszám már szerepel, a cikk megnevezése és a kitöltött oszlopai frissülnek. Excelből: Mentés másként, CSV (pontosvesszővel tagolt).',
      templateName: 'cikktorzs-sablon.csv',
      templateColumns: FL.state.meta.productImportColumns,
      fields: portal() ? [] : [{ name: 'client_id', label: 'Ügyfél', type: 'select', required: true, value: clientId, placeholder: 'Válassz ügyfelet', options: clientOptions }],
      unit: 'cikk',
    });
    if (res) FL.reload();
  }

  /* ------------------------------------------------------------ Helytípusok */
  // The types of storage places (Polc M, EUR raklaphely, ...): a location may have one, and the
  // storage fee is priced per type in the client's price table.
  async function locationTypes(root) {
    const { items } = await api.get('/api/location-types');
    const kinds = FL.state.meta.locationKinds;
    const columns = [
      { key: 'code', label: 'Kód', render: (t) => html`<button class="link-btn mono" type="button" data-action="edit" data-id="${t.id}">${t.code}</button>` },
      { key: 'name', label: 'Megnevezés' },
      { key: 'kind', label: 'Helyfajta', render: (t) => kinds[t.kind] },
      { key: 'size', label: 'Belső méret', render: (t) => cm([t.width_cm, t.depth_cm, t.height_cm]) || (t.size ? html`<span class="muted" title="Szövegesen megadva: a befér-e ellenőrzéshez add meg számmal">${t.size}</span>` : '') },
      { key: 'volume', label: 'Térfogat', align: 'r', cls: 'num', render: (t) => ([t.width_cm, t.depth_cm, t.height_cm].every((x) => x > 0) ? `${fmt.num((t.width_cm * t.depth_cm * t.height_cm) / 1000, 0)} l` : '') },
      { key: 'locations', label: 'Helyek', align: 'r', cls: 'num', render: (t) => html`<a href="${BASE}/helyek${FL.qs({ type_id: t.id })}">${fmt.int(t.locations)}</a>` },
      { key: 'occupied', label: 'Foglalt', align: 'r', cls: 'num', render: (t) => fmt.int(t.occupied) },
      { key: 'notes', label: 'Megjegyzés' },
      { key: 'active', label: 'Állapot', render: (t) => (t.active ? 'Aktív' : 'Inaktív') },
    ];
    const dialog = (t) => {
      const dlg = ui.dialog({
        title: t ? t.name : 'Új helytípus',
        size: 'narrow',
        submitLabel: 'Mentés',
        body: html`<div class="form-grid">
          ${ui.field({ name: 'code', label: 'Kód', type: 'code', required: true, value: t ? t.code : '', hint: 'Rövid jel, pl. POLC-M.' })}
          ${ui.field({ name: 'name', label: 'Megnevezés', required: true, value: t ? t.name : '', hint: 'Így jelenik meg a díjtáblában és a számlán.' })}
          ${ui.field({ name: 'kind', label: 'Helyfajta', type: 'select', required: true, value: t ? t.kind : 'shelf', options: ['pallet', 'shelf', 'pickface', 'quarantine'].map((k) => [k, kinds[k]]) })}
          ${ui.field({ name: 'width_cm', label: 'Belső szélesség (cm)', type: 'number', min: 1, step: 0.1, optional: true, value: t ? t.width_cm : '', hint: 'A belső méret alapján nézi betároláskor, hogy befér-e az áru.' })}
          ${ui.field({ name: 'depth_cm', label: 'Belső mélység (cm)', type: 'number', min: 1, step: 0.1, optional: true, value: t ? t.depth_cm : '' })}
          ${ui.field({ name: 'height_cm', label: 'Belső magasság (cm)', type: 'number', min: 1, step: 0.1, optional: true, value: t ? t.height_cm : '' })}
          ${ui.field({ name: 'notes', label: 'Megjegyzés', type: 'textarea', rows: 2, optional: true, value: t ? t.notes : '', span: 'all' })}
          ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: t ? t.active : true, span: 'all' })}
        </div>
        ${t && !t.locations ? html`<p><button class="btn btn--danger btn--sm" type="button" data-del-type>${FL.icon('trash')}Típus törlése</button></p>` : ''}`,
        onSubmit: async (form) => {
          const v = ui.formValues(form);
          for (const k of ['width_cm', 'depth_cm', 'height_cm']) if (v[k] === undefined) v[k] = null;
          if (t) await api.patch(`/api/location-types/${t.id}`, v); else await api.post('/api/location-types', v);
          ui.toast('Helytípus mentve.', 'ok');
          FL.reload();
        },
      });
      const del = dlg.form.querySelector('[data-del-type]');
      if (del) del.addEventListener('click', async () => {
        if (!(await ui.confirm({ title: 'Típus törlése', text: `Törlöd: ${t.name}?`, confirmLabel: 'Törlés', tone: 'danger' }))) return;
        await ui.run(del, async () => { await api.del(`/api/location-types/${t.id}`); dlg.close(); FL.reload(); });
      });
    };
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Helytípusok', actions: html`${exportBtn}<button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új helytípus</button>` })}
      <p class="small muted list-note">A helyekhez rendelt típus szerint számolódik a tárolási díj; az árat az ügyfél díjtáblájában adod meg típusonként. A típus nélküli hely a helyfajta díját kapja. A belső méretből nézi betároláskor, hogy befér-e az áru (a cikk darabmérete alapján).</p>
      ${ui.table({ caption: 'Helytípusok', rows: items, columns, empty: 'Még nincs helytípus. Vegyél fel egyet, például Polc M vagy EUR raklaphely.' })}`);
    ui.bind(root, {
      new: () => dialog(null),
      edit: (el) => dialog(items.find((t) => t.id === Number(el.dataset.id))),
      export: () => ui.exportCsv('helytipusok', columns, items),
    });
  }

  /* ------------------------------------------------------------ Helyek */
  async function locations(root, ctx) {
    const q = ctx.query.get('q') || '';
    const kind = ctx.query.get('kind') || '';
    const typeId = ctx.query.get('type_id') || '';
    const [{ items }, { items: types }] = await Promise.all([api.get('/api/locations', { q, kind, type_id: typeId }), api.get('/api/location-types')]);
    const typeOptions = (k) => types.filter((t) => (!k || t.kind === k) && t.active).map((t) => [t.id, `${t.name} (${FL.state.meta.locationKinds[t.kind]})`]);
    const kinds = FL.state.meta.locationKinds;
    const carriers = FL.state.meta.carriers;
    const sel = new Set();
    const columns = [
      { key: 'code', label: 'Kód', render: (l) => html`<button class="link-btn mono" type="button" data-action="edit" data-id="${l.id}">${l.code}</button>` },
      { key: 'zone', label: 'Zóna' },
      { key: 'kind', label: 'Helyfajta', render: (l) => kinds[l.kind] },
      { key: 'type_name', label: 'Helytípus', render: (l) => l.type_name || '' },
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
          ${ui.field({ name: 'kind', label: 'Helyfajta', type: 'select', required: true, value: l ? l.kind : 'shelf', options: Object.entries(kinds) })}
          ${ui.field({ name: 'type_id', label: 'Helytípus', type: 'select', value: l ? l.type_id : '', placeholder: 'Nincs (a helyfajta díja)', options: typeOptions(''),
            hint: 'A tárolási díj a helytípus szerint számolódik (Törzsadatok > Helytípusok).' })}
          ${ui.field({ name: 'seq', label: 'Bejárási sorrend', type: 'number', int: true, min: 0, value: l ? l.seq : 0 })}
          ${ui.field({ name: 'product_id', label: 'Dedikált cikk (EAN nélküli cikk kispolca)', type: 'select', value: l ? l.product_id : '', placeholder: 'Nincs', options: prods.map((p) => [p.id, `${p.client_name}: ${p.sku} ${p.name}`]), span: 'all' })}
          ${ui.field({ name: 'carrier', label: 'Futár (kiadóhelynél)', type: 'select', value: l ? l.carrier : '', placeholder: 'Nincs', options: Object.entries(carriers) })}
          ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: l ? l.active : true, span: 'all' })}
        </div>`,
        onSubmit: async (form) => {
          const v = ui.formValues(form);
          v.product_id = v.product_id ? Number(v.product_id) : null;
          v.type_id = v.type_id ? Number(v.type_id) : null;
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
        ${ui.field({ name: 'kind', label: 'Helyfajta', type: 'select', value: 'shelf', options: Object.entries(kinds) })}
        ${ui.field({ name: 'type_id', label: 'Helytípus', type: 'select', value: '', placeholder: 'Nincs', options: typeOptions('') })}
        ${ui.field({ name: 'rack_from', label: 'Állvány -tól', type: 'number', int: true, min: 1, value: 1 })}
        ${ui.field({ name: 'rack_to', label: 'Állvány -ig', type: 'number', int: true, min: 1, value: 10 })}
        ${ui.field({ name: 'level_from', label: 'Szint -tól', type: 'number', int: true, min: 1, value: 1 })}
        ${ui.field({ name: 'level_to', label: 'Szint -ig', type: 'number', int: true, min: 1, value: 4 })}
        ${ui.field({ name: 'zone', label: 'Zóna', optional: true, hint: 'Üresen az előtag.' })}
        ${ui.field({ name: 'seq_start', label: 'Bejárási sorrend kezdete', type: 'number', int: true, min: 0, value: 0 })}
      </div>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        v.type_id = v.type_id ? Number(v.type_id) : null;
        const r = await api.post('/api/locations/bulk', v);
        ui.toast(`${r.created} új hely${r.skipped.length ? `, ${r.skipped.length} már létezett` : ''}.`, 'ok');
        FL.reload();
      },
    });
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Helyek', actions: html`<button class="btn" type="button" data-action="labels">${FL.icon('printer')}Címkék nyomtatása</button>${exportBtn}
        <button class="btn" type="button" data-action="bulk">${FL.icon('stack')}Tömeges felvétel</button><button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új hely</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="lo-q">Keresés</label><input class="input" id="lo-q" name="q" type="search" value="${q}" placeholder="Kód vagy zóna" autocomplete="off"></div>
        ${ui.field({ name: 'kind', label: 'Helyfajta', type: 'select', value: kind, placeholder: 'Mind', options: Object.entries(kinds) })}
        ${ui.field({ name: 'type_id', label: 'Helytípus', type: 'select', value: typeId, placeholder: 'Mind', options: types.map((t) => [t.id, t.name]) })}
        ${ui.searchButtons(q || kind || typeId ? { href: `${BASE}/helyek` } : {})}
      </form>
      ${ui.table({ caption: 'Helyek', rows: items, columns, selectable: true, selected: sel, empty: 'Nincs a szűrésnek megfelelő hely.' })}`);
    search(root, `${BASE}/helyek`, ['q', 'kind', 'type_id']);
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
    const [{ items, pricing }, locs] = await Promise.all([api.get('/api/packaging'), api.get('/api/lookup/locations', { kind: 'packaging' })]);
    const kinds = FL.state.meta.packagingKinds;
    const price = (n) => (n ? `${fmt.num(n, Number.isInteger(n) ? 0 : 2)} Ft` : '');
    const pct = (n) => `${fmt.num(n, Number.isInteger(n) ? 0 : 2)} %`;
    const columns = [
      { key: 'name', label: 'Megnevezés', render: (p) => html`<button class="link-btn" type="button" data-action="edit" data-id="${p.id}">${p.name}</button>` },
      { key: 'kind', label: 'Típus', render: (p) => kinds[p.kind] },
      { key: 'size', label: 'Méret' },
      { key: 'weight_g', label: 'Súly', align: 'r', cls: 'num', render: (p) => gram(p.weight_g) },
      { key: 'list_price', label: 'Listaár', align: 'r', cls: 'num', render: (p) => price(p.list_price) },
      { key: 'pallet_price', label: `Raklapos ár (-${pct(pricing.pallet_discount_pct)})`, align: 'r', cls: 'num', render: (p) => price(p.pallet_price) },
      { key: 'client_price', label: `Ügyfélár (+${pct(pricing.markup_pct)})`, align: 'r', cls: 'num', render: (p) => price(p.client_price) },
      { key: 'locations', label: 'Raktárhely', render: (p) => html`<span class="mono">${p.locations || ''}</span>` },
      { key: 'qty', label: 'Készlet', align: 'r', cls: 'num', render: (p) => (p.alert_qty != null && p.qty < p.alert_qty
        ? html`<span class="chip" data-tone="warn" title="A minimum ${fmt.int(p.alert_qty)} db: rendelni kell">${fmt.int(p.qty)}</span>` : fmt.int(p.qty)) },
      { key: 'alert_qty', label: 'Minimum', align: 'r', cls: 'num', render: (p) => (p.alert_qty != null ? fmt.int(p.alert_qty) : '') },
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
        ${ui.field({ name: 'list_price', label: 'Listaár (nettó Ft/db)', type: 'number', min: 0, value: p ? p.list_price : 0, hint: 'A beszállító listaára. Az ügyfél a felárral együtt fizeti (Csomagolóanyag díjtétel), teli raklapnál a raklapkedvezménnyel vesszük.' })}
        ${ui.field({ name: 'alert_qty', label: 'Fogyó készlet: teendő, ha a készlet ez alá esik (db)', type: 'number', int: true, min: 1, optional: true, value: p ? p.alert_qty ?? '' : '',
          hint: 'Rendelni kell teendő annak, akinek a szerepkörében be van kapcsolva a „Csomagolóanyagok: Fogyó készlet teendő” jog (Jogosultságok). Üresen nincs jelzés.', span: 'all' })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: p ? p.active : true, span: 'all' })}
      </div>`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        if (p) await api.patch(`/api/packaging/${p.id}`, v); else await api.post('/api/packaging', v);
        ui.toast('Csomagolóanyag mentve.', 'ok');
        FL.reload();
      },
    });
    // where a packaging is kept: a place added, or moved (its count goes with it), or an empty one
    // given up. The count is shown only: it changes by a BT (putaway) and by packing (CS5).
    // The place list is in two columns: the place, and the packaging on it (the server refuses one
    // another packaging holds).
    const holder = new Map(items.flatMap((p) => p.places.map((x) => [x.location_id, p])));
    const stockDialog = (p) => {
      const rows = p.places.length ? p.places.map((x) => ({ from: x.location_id, location_id: String(x.location_id), qty: x.qty })) : [{ from: null, location_id: '', qty: 0 }];
      const options = locs.items.map((l) => {
        const on = holder.get(l.id);
        return { value: l.id, label: l.code, data: { c0: l.code, c1: on ? on.name : '' } };
      });
      const row = (r, i) => html`<tr>
        <td class="num et-n muted">${i + 1}.</td>
        <td>${ui.field({ name: `location_id_${i}`, label: 'Csomagolóanyag-hely', type: 'select', placeholder: 'Válassz helyet', options, value: r.location_id, picker: { cols: ['Tárhely', 'Csomagolóanyag'], empty: 'üres' } })}</td>
        <td class="num et-fixed">${fmt.int(r.qty)}</td>
        <td><button class="btn btn--ghost btn--icon" type="button" data-drop="${i}" aria-label="Sor törlése" ${r.qty > 0 ? FL.raw('disabled title="Készletes hely nem törölhető, csak áthelyezhető."') : ''}>${FL.icon('trash')}</button></td>
      </tr>`;
      const dlg = ui.dialog({
        title: `${p.name}: hely és készlet`,
        size: 'narrow',
        submitLabel: 'Mentés',
        body: html`<p class="muted">A készlet csak betárolással (BT) és a csomagolásnál a felhasználással (CS5) változik. Itt a helyet rendelheted hozzá: áthelyezéshez írd át a helyet, a készlete vele megy; üres hely törölhető.</p>
          ${locs.items.length ? '' : ui.notice('Még nincs csomagolóanyag-hely. A Raktárhelyek között hozz létre egyet Csomagolóanyag típussal.', 'warn')}
          <div class="entry-lines" data-lines></div>
          <button class="btn" type="button" data-add>${FL.icon('plus')}Új hely</button>`,
        onOpen: (d) => {
          const form = d.form;
          const box = form.querySelector('[data-lines]');
          const keep = () => rows.forEach((r, i) => {
            if (form.elements[`location_id_${i}`]) r.location_id = form.elements[`location_id_${i}`].value;
          });
          const draw = (focus) => {
            box.innerHTML = String(html`<table class="table entry-table"><thead><tr><th class="et-n">#</th><th>Hely</th><th class="num et-qty">Készlet (db)</th><th class="et-del"></th></tr></thead>
              <tbody>${rows.map(row)}</tbody></table>`);
            box.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', () => { keep(); rows.splice(Number(b.dataset.drop), 1); draw(); }));
            if (focus) { const el = box.querySelector(focus); if (el) el.focus(); }
          };
          form.querySelector('[data-add]').addEventListener('click', () => { keep(); rows.push({ from: null, location_id: '', qty: 0 }); draw(`[name="location_id_${rows.length - 1}"]`); });
          d.keep = keep;
          draw();
        },
        onSubmit: async () => {
          dlg.keep();
          // an empty new row is skipped; the errors come back on the rows sent, so map them to the rows shown
          const sent = rows.map((r, i) => [r, i]).filter(([r]) => r.location_id || r.from);
          try {
            await api.put(`/api/packaging/${p.id}/locations`, { locations: sent.map(([r]) => ({ from_location_id: r.from, location_id: Number(r.location_id) || null })) });
          } catch (err) {
            if (err.fields) err.fields = Object.fromEntries(Object.entries(err.fields).map(([k, msg]) => [k.replace(/_(\d+)$/, (m, n) => `_${sent[Number(n)][1]}`), msg]));
            throw err;
          }
          ui.toast(sent.length ? 'Mentve.' : 'A csomagolóanyagnak most nincs helye.', 'ok');
          FL.reload();
        },
      });
    };
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Csomagolóanyagok', actions: html`${exportBtn}${FL.can('packaging.edit') ? html`<button class="btn" type="button" data-action="import">${FL.icon('upload-simple')}Importálás</button>` : ''}
        <button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új csomagolóanyag</button>` })}
      ${ui.table({ caption: 'Csomagolóanyagok', rows: items, columns, empty: 'Még nincs csomagolóanyag.' })}`);
    ui.bind(root, {
      new: () => dialog(null),
      edit: (el) => dialog(items.find((p) => p.id === Number(el.dataset.id))),
      stock: (el) => stockDialog(items.find((p) => p.id === Number(el.dataset.id))),
      export: () => ui.exportCsv('csomagoloanyagok', columns, items),
      // a supplier's price list, say: a known name updates that packaging, a new one is added
      import: async () => {
        const res = await ui.csvImport({
          title: 'Csomagolóanyagok importálása',
          endpoint: '/api/packaging/import',
          help: 'Kötelező oszlop: Megnevezés; új csomagolóanyagnál a Típus is (Doboz, Boríték, tasak vagy Töltőanyag). Ha a megnevezés már szerepel a listában, annak a kitöltött oszlopai frissülnek. A Raktárhely egy csomagolóanyag-hely kódja: ha nincs ilyen hely, létrejön; a Készlet az ott lévő darabszám. Excelből: Mentés másként, CSV (pontosvesszővel tagolt).',
          templateName: 'csomagoloanyag-sablon.csv',
          templateColumns: FL.state.meta.packagingImportColumns,
          unit: 'csomagolóanyag',
        });
        if (res) FL.reload();
      },
    });
  }

  FL.view('masterdata', {
    async render(root, ctx) {
      const [section, id] = ctx.params;
      if (portal() && section !== 'cikkek') { location.replace(`${BASE}/cikkek`); return undefined; }
      if (section === 'cikkek' && id) return productPage(root, Number(id));
      if (section === 'ugyfelek' && id) return clientPage(root, Number(id), ctx.params[2] === 'ertesitesek' ? 'ertesitesek' : 'dijtabla');
      root.classList.add('list-page');
      if (section === 'cikkek') return products(root, ctx);
      if (section === 'helyek') return locations(root, ctx);
      if (section === 'helytipusok') return locationTypes(root, ctx);
      if (section === 'csomagoloanyagok') return packaging(root, ctx);
      return clients(root, ctx);
    },
  });
})();
