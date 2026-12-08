/* Visszáru (docs/specifikacio.md 3., VR1-VR8).
   Kézi eszköz (#/kezi/visszaru/...): the courier label scanned (VR1); found → the return (VR2), not
   found → a photo and the shift lead investigates (VR3); every item scanned or searched, checked
   against the order (VR4), sellable or not (VR5); not sellable: photo, the assigned quarantine
   location scanned (VR7); finishing sends the notice to the client (VR8).
   Asztali nézet és ügyfélportál (#/visszaruk): the returns, a return with its photos and decisions;
   the shift lead links an order or closes without one (VR3), marks a decision carried out. Staff
   can also start a return from the desktop (FL.actions.newReturn, the taskbar) and work an open
   one there: lines (VR4-VR5), quarantine (VR7), finish (VR8). */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const HH = '#/kezi/visszaru';
  const BASE = '#/visszaruk';
  const STAFF = ['admin', 'shift_lead', 'operator'];
  const photoUrl = (id) => api.documentUrl(id, true);
  const thumbs = (ids) => html`<span class="thumbs">${(ids || []).map((d) => html`<a href="${photoUrl(d)}" target="_blank" rel="noopener"><img src="${photoUrl(d)}" alt="Fotó" loading="lazy"></a>`)}</span>`;
  const lineState = (l) => (l.sellable ? 'Újra értékesíthető' : `Nem értékesíthető (${l.reason})`);

  /* ---------------------------------------------------------------- handheld */
  async function hhStart(root) {
    const [{ items: open }, { items: investigating }] = await Promise.all([api.get('/api/returns', { status: 'open' }), api.get('/api/returns', { status: 'investigating' })]);
    root.innerHTML = String(FL.hh.step({
      code: 'VR1', title: 'Visszáru', sub: 'A visszáru mindig a futárcímke szkennelésével indul.',
      body: html`${FL.hh.scan({ id: 'vr-scan', label: 'Futárcímke', placeholder: 'Futárcímke szkennelése' })}${FL.hh.msgBox()}
        ${open.length ? html`<h2 class="hh-sub">Feldolgozás alatt</h2><div class="hh-list">${open.map((r) => html`<a class="hh-item" href="${HH}/${r.id}">
          ${FL.icon('arrow-u-up-left')}<span><b>${r.number} · ${r.client_name}</b><small>${r.order_number} · ${r.customer_name} · ${fmt.int(r.pieces)} db</small></span></a>`)}</div>` : ''}
        ${investigating.length ? html`<h2 class="hh-sub">A műszakvezető vizsgálja</h2><div class="hh-list">${investigating.map((r) => html`<div class="hh-item hh-item--static">
          <span><b>${r.number}</b><small>${r.code}</small></span></div>`)}</div>` : ''}`,
    }));
    FL.hh.bindScan(root, 'vr-scan', async (code) => {
      const r = await api.post('/api/returns/scan', { code });
      if (!r.unmatched) { FL.go(`${HH}/${r.id}`); return; }
      if (navigator.vibrate) navigator.vibrate(200);
      root.innerHTML = String(FL.hh.step({
        code: 'VR3', title: 'Nincs ilyen csomagszám', sub: 'A csomagszám egyik rendeléshez sem tartozik. Fényképezd le a csomagot: a műszakvezető kivizsgálja.',
        body: html`<div class="hh-card hh-card--target"><p class="hh-big mono">${r.code}</p></div>
          <form class="hh-step" data-unmatched novalidate>${FL.hh.photoField({ name: 'photo_ids', label: 'Fotó a csomagról', required: true })}
            <div class="hh-actions"><a class="btn" href="${HH}">Mégse</a><button class="btn btn--primary" type="submit">${FL.icon('camera')}Kivizsgálásra</button></div></form>`,
      }));
      const form = root.querySelector('[data-unmatched]');
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = form.querySelector('[name="photo_ids"]');
        try {
          if (!input.files.length) throw Object.assign(new Error('Fényképezd le a csomagot.'), { fields: { photo_ids: 'Fotó kötelező.' } });
          const created = await api.post('/api/returns/unmatched', { code: r.code, photo_ids: await FL.hh.uploadPhotos(input, '') });
          ui.toast(`${created.number}: a műszakvezető Teendői közé került. Tedd félre a csomagot.`, 'ok');
          FL.go(HH);
        } catch (err) {
          ui.showErrors(form, err);
        }
      });
    });
    return null;
  }

  async function hhReturn(root, id) {
    let r = await api.get(`/api/returns/${id}`);
    if (r.status !== 'open') { FL.go(`${BASE}/${id}`); return null; }
    let product = null;
    let code = '';
    let sellable = null;
    let notes = [];

    const quarantineCards = () => r.lines.filter((l) => l.stock_status === 'to_quarantine').map((l) => html`<div class="hh-card hh-card--target">
      <span class="hh-step__code">Karantén</span><p>Vidd a nem értékesíthető árut (${l.sku}, ${fmt.int(l.qty)} db) ide, és szkenneld be a helyet:</p>
      <p class="hh-big">${l.quarantine_location}</p>${FL.hh.scan({ id: `q-${l.stock_id}`, label: 'Karantén hely', placeholder: 'Olvasd be a hely kódját' })}</div>`);

    const draw = () => {
      const form = product ? html`<form class="hh-step" data-line novalidate>
          <div class="hh-card hh-card--target"><div class="hh-prod">${FL.hh.photo(product.photo_id, product.name)}<span><b>${product.name}</b><span class="muted">${product.sku}</span></span></div></div>
          ${ui.field({ name: 'qty', label: 'Mennyiség (db)', type: 'number', int: true, min: 1, required: true, attrs: 'inputmode="numeric"' })}
          <div class="hh-choice hh-choice--2" role="group" aria-label="VR5">
            <button class="btn" type="button" data-action="sell" data-v="1" aria-pressed="${String(sellable === true)}">Újra értékesíthető</button>
            <button class="btn" type="button" data-action="sell" data-v="0" aria-pressed="${String(sellable === false)}">Nem értékesíthető</button></div>
          ${sellable === false ? html`${ui.field({ name: 'reason', label: 'Miért?', type: 'select', required: true, placeholder: 'Válassz', options: Object.entries(FL.state.meta.returnReasons) })}
            ${FL.hh.photoField({ name: 'photo_ids', label: 'Fotó', required: true })}` : ''}
          <div class="hh-actions"><button class="btn" type="button" data-action="cancel">Mégse</button><button class="btn btn--primary" type="submit">${FL.icon('check')}Rögzítés</button></div></form>`
        : html`${FL.hh.scan({ id: 'vr-prod', label: 'Termék', placeholder: 'Termék EAN szkennelése' })}${FL.hh.msgBox()}
          ${ui.field({ name: 'q', label: 'Nincs rajta kód? Keresés név vagy cikkszám alapján', type: 'search', id: 'vr-q' })}<div class="hh-list" data-results></div>`;
      root.innerHTML = String(FL.hh.step({
        code: 'VR4', title: `${r.number} · ${r.client_name}`, sub: `${r.order_number}${r.external_number ? ` (${r.external_number})` : ''} · ${r.customer_name}`,
        body: html`${notes.map((n) => ui.notice(n, 'warn'))}${quarantineCards()}${form}
          <h2 class="hh-sub">A rendelésben</h2><div class="hh-card">${r.shipped.map((s) => html`<div class="hh-row"><span>${s.sku} ${s.name}</span><b>${fmt.int(s.returned)} / ${fmt.int(s.shipped)} db</b></div>`)}</div>
          ${r.lines.length ? html`<h2 class="hh-sub">Rögzítve</h2><div class="hh-list">${r.lines.map((l) => html`<div class="hh-item hh-item--static">
            <span><b>${l.sku} ${l.name}</b><small>${fmt.int(l.qty)} db · ${lineState(l)}</small></span>
            <button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del" data-id="${l.id}" aria-label="Törlés">${FL.icon('trash')}</button></div>`)}</div>
            <button class="btn btn--primary hh-wide" type="button" data-action="finish">${FL.icon('check-circle')}Lezárás, értesítő az ügyfélnek</button>` : ''}`,
      }));
      notes = [];
      wire();
    };

    const wire = () => {
      for (const l of r.lines.filter((x) => x.stock_status === 'to_quarantine')) {
        ui.bindScan(root, `q-${l.stock_id}`, async (c) => {
          try {
            await api.post(`/api/stock/${l.stock_id}/quarantine`, { code: c });
            r = await api.get(`/api/returns/${r.id}`);
            draw();
          } catch (err) { ui.toast(err.message, 'error'); }
        });
      }
      if (!product) {
        FL.hh.bindScan(root, 'vr-prod', async (c) => {
          const { items } = await api.get('/api/products/find', { client_id: r.client_id, code: c });
          if (!items.length) throw new Error('Ismeretlen kód ennél az ügyfélnél. Keresd meg név alapján.');
          product = items[0];
          code = c;
          sellable = null;
          draw();
        });
        const q = root.querySelector('#vr-q');
        const box = root.querySelector('[data-results]');
        q.addEventListener('input', FL.debounce(async () => {
          if (q.value.trim().length < 2) { box.innerHTML = ''; return; }
          const { items } = await api.get('/api/products/find', { client_id: r.client_id, q: q.value.trim() });
          box.innerHTML = String(html`${items.map((p, i) => html`<button class="hh-item" type="button" data-pick="${i}">${FL.hh.photo(p.photo_id, p.name)}<span><b>${p.name}</b><small>${p.sku}</small></span></button>`)}`);
          box.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { product = items[Number(b.dataset.pick)]; code = ''; sellable = null; draw(); }));
        }, 250));
        return;
      }
      const form = root.querySelector('[data-line]');
      form.qty.focus();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (sellable === null) { ui.toast('Válaszd ki: újra értékesíthető, vagy nem.', 'error'); return; }
        const v = ui.formValues(form);
        const btn = form.querySelector('[type="submit"]');
        try {
          btn.disabled = true;
          const body = { qty: v.qty, sellable, reason: v.reason || null, ...(code ? { code } : { product_id: product.id }) };
          if (!sellable) {
            const input = form.querySelector('[name="photo_ids"]');
            if (!input.files.length) throw Object.assign(new Error('Nem értékesíthető árunál a fotó kötelező.'), { fields: { photo_ids: 'Fotó kötelező.' } });
            body.photo_ids = await FL.hh.uploadPhotos(input, r.client_id);
          }
          r = await api.post(`/api/returns/${r.id}/lines`, body);
          notes = r.warnings || [];
          ui.toast(r.quarantine ? `Rögzítve. Vidd a karantén helyre: ${r.quarantine.location}.` : 'Rögzítve: a betárolási listára került.', 'ok');
          product = null;
          draw();
        } catch (err) {
          btn.disabled = false;
          ui.showErrors(form, err);
        }
      });
    };

    ui.bind(root, {
      sell: (el) => { sellable = el.dataset.v === '1'; const qty = root.querySelector('[name="qty"]').value; draw(); root.querySelector('[name="qty"]').value = qty; },
      cancel: () => { product = null; draw(); },
      del: async (el) => {
        if (!(await ui.confirm({ title: 'Tétel törlése', text: 'Biztosan törlöd ezt a tételt?', confirmLabel: 'Törlés', tone: 'danger' }))) return;
        try { r = await api.del(`/api/returns/${r.id}/lines/${el.dataset.id}`); draw(); } catch (err) { ui.toast(err.message, 'error'); }
      },
      finish: (el) => ui.run(el, async () => {
        r = await api.post(`/api/returns/${r.id}/finish`);
        ui.toast(`${r.number} lezárva, az értesítő elkészült az ügyfélnek.`, 'ok');
        FL.go(HH);
      }),
    });
    draw();
    return null;
  }

  FL.hh.process({
    key: 'visszaru', label: 'Visszáru', icon: 'arrow-u-up-left', count: 'returns', order: 60, roles: STAFF,
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? hhReturn(root, Number(id)) : hhStart(root);
    },
  });

  /* ---------------------------------------------------------------- desktop and client portal */
  // The two buttons of VR7 with "Biztosan …?" (also used by Teendők on the portal).
  FL.returnDecision = async (lineId, choice) => {
    if (!(await ui.confirm({ title: 'Döntés', text: `Biztosan: ${choice}?`, confirmLabel: `Igen, ${choice.toLowerCase()}` }))) return false;
    await api.post(`/api/return-lines/${lineId}/decide`, { choice });
    ui.toast(`Döntés rögzítve: ${choice}. A raktár végrehajtja.`, 'ok');
    return true;
  };

  // Új visszáru from the desktop (the taskbar, the list): the parcel number (VR1); found → the return's
  // page (VR2), not found → a photo of the parcel, the shift lead investigates (VR3).
  FL.actions = FL.actions || {};
  // A draft (piszkozat) keeps the parcel number without a VR number; it opens in the same dialog.
  FL.actions.newReturn = async (draft = null) => {
    const data = (draft && draft.data) || {};
    let unmatched = '';
    const draftId = draft ? draft.id : null;
    const dlg = ui.dialog({
      title: draft ? 'Visszáru piszkozat' : 'Új visszáru',
      submitLabel: 'Véglegesítés',
      footNote: 'Sorszámot (VR-...) a véglegesítéskor kap; addig piszkozatként menthető és törölhető.',
      actions: ui.draftActions({ kind: 'return', draft, collect: (form) => ({ client_id: '', data: { code: unmatched || form.code.value.trim() } }) }),
      body: html`<div data-step>${ui.field({ name: 'code', label: 'Csomagszám', required: true, value: data.code || '', hint: 'Olvasd be a futárcímkét, vagy írd be a csomagszámot.' })}</div>`,
      onSubmit: async (form) => {
        if (!unmatched) {
          const r = await api.post('/api/returns/scan', { code: form.code.value, draft_id: draftId });
          if (!r.unmatched) return r;
          unmatched = r.code;
          form.querySelector('[data-step]').innerHTML = String(html`${ui.notice('A csomagszám egyik rendeléshez sem tartozik. Fényképezd le a csomagot: a műszakvezető kivizsgálja.', 'warn')}
            <p class="mono"><b>${r.code}</b></p>${FL.hh.photoField({ name: 'photo_ids', label: 'Fotó a csomagról', required: true })}`);
          form.querySelector('[type="submit"]').textContent = 'Kivizsgálásra';
          return false;
        }
        const input = form.querySelector('[name="photo_ids"]');
        if (!input.files.length) throw Object.assign(new Error('Fényképezd le a csomagot.'), { fields: { photo_ids: 'Fotó kötelező.' } });
        const created = await api.post('/api/returns/unmatched', { code: unmatched, photo_ids: await FL.hh.uploadPhotos(input, ''), draft_id: draftId });
        ui.toast(`${created.number}: a műszakvezető Teendői közé került. Tedd félre a csomagot.`, 'ok');
        return created;
      },
    });
    // the page opens once the dialog is gone, so its article field can take the focus
    const r = await dlg.done;
    if (r && r.draft) ui.afterDraft(BASE);
    else if (r && r.id) FL.go(`${BASE}/${r.id}`);
    else if (draft) history.replaceState(null, '', BASE);
  };

  // Archiválás: a return with nothing recorded on it leaves the open lists (Rendeléstörténet keeps it).
  const archiveReturn = async (r) => {
    if (!(await ui.confirm({ title: 'Visszáru archiválása', confirmLabel: 'Archiválás',
      text: `${r.number} (csomagszám: ${r.code}): nincs rajta tétel. Archiválás után lekerül a nyitott visszáruk közül; a Lezártak között Archivált állapottal megmarad.` }))) return null;
    try {
      const done = await api.post(`/api/returns/${r.id}/archive`);
      ui.toast(`${r.number} archiválva.`, 'ok');
      return done;
    } catch (err) { ui.toast(err.message, 'error'); return null; }
  };

  async function list(root, ctx) {
    root.classList.add('list-page');
    const portal = FL.role() === 'client';
    const q = ctx.query.get('q') || '';
    const [{ items }, drafts] = await Promise.all([api.get('/api/returns', { q, status: 'open' }), // the closed ones are in Rendeléstörténet
      FL.isLead() ? api.get('/api/drafts', { kind: 'return' }) : { items: [] }]);
    // the drafts (no number yet) on top, narrowed by the same search
    const draftRows = drafts.items.filter((d) => !q || String(d.data.code || '').toLowerCase().includes(q.toLowerCase()))
      .map((d) => ({ draft: d, client_name: '', code: d.data.code, pieces: 0, created_at: d.updated_at }));
    const hrefOf = (x) => (x.draft ? `${BASE}?piszkozat=${x.draft.id}` : `${BASE}/${x.id}`);
    const columns = [
      { key: 'number', label: 'Szám', render: (x) => html`<a href="${hrefOf(x)}">${x.draft ? ui.draftChip() : x.number}</a>` },
      ...(portal ? [] : [{ key: 'client_name', label: 'Ügyfél' }]),
      { key: 'order_number', label: 'Rendelés', render: (x) => x.external_number || x.order_number || '' },
      { key: 'customer_name', label: 'Vásárló' },
      { key: 'code', label: 'Csomagszám' },
      { key: 'pieces', label: 'Db', align: 'num', render: (x) => (x.draft ? '' : fmt.int(x.pieces)) },
      { key: 'unsellable', label: 'Nem értékesíthető', align: 'num', render: (x) => (x.unsellable ? fmt.int(x.unsellable) : '') },
      { key: 'undecided', label: 'Döntésre vár', align: 'num', render: (x) => (x.undecided ? fmt.int(x.undecided) : '') },
      { key: 'status', label: 'Állapot', render: (x) => (x.draft ? 'Sorszám nélkül' : FL.status('return', x.status)) },
      { key: 'created_at', label: 'Érkezett', render: (x) => fmt.dateTime(x.created_at) },
      // nothing recorded on it: it can only be archived
      ...(FL.can('returns.archive') ? [{ key: 'act', label: '', cls: 'w-actions', render: (x) => (!x.draft && !x.pieces && ['investigating', 'open'].includes(x.status)
        ? html`<button class="btn btn--sm" type="button" data-action="archive" data-id="${x.id}">${FL.icon('archive')}Archiválás</button>` : '') }] : []),
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Visszáruk', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=VR">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="vr-q">Keresés</label><input class="input" id="vr-q" name="q" type="search" value="${q}" placeholder="Szám, csomagszám, rendelés, vásárló" autocomplete="off"></div>
        ${ui.searchButtons(q ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Visszáruk', rows: [...draftRows, ...items], columns, rowHref: hrefOf, empty: 'Nincs nyitott visszáru.' })}`);
    ui.enableRowLinks(root);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => { e.preventDefault(); FL.go(`${BASE}${FL.qs({ q: e.target.q.value.trim() })}`); });
    ui.bind(root, {
      export: () => ui.exportCsv('visszaruk', columns, items),
      archive: async (el) => { if (await archiveReturn(items.find((x) => x.id === Number(el.dataset.id)))) FL.reload(); },
    });
    const draft = await ui.draftOf(ctx);
    if (draft) FL.actions.newReturn(draft);
    return null;
  }

  async function detail(root, id) {
    let r = await api.get(`/api/returns/${id}`);
    const lead = FL.isLead();
    const portal = FL.role() === 'client';
    const choices = FL.state.me.rules.return_choices;
    // staff can work an open return from the desktop too: lines (VR4-VR5), quarantine (VR7), finish (VR8)
    const editable = () => r.status === 'open' && STAFF.includes(FL.role());
    const cols = () => [
      { key: 'name', label: 'Cikk', render: (l) => `${l.sku} ${l.name}` },
      { key: 'qty', label: 'Db', align: 'num', render: (l) => fmt.int(l.qty) },
      { key: 'state', label: 'Állapot', render: (l) => lineState(l) },
      { key: 'lot', label: 'LOT' },
      { key: 'quarantine_location', label: 'Karantén', render: (l) => (l.quarantine_location ? html`${l.quarantine_location} ${FL.status('stock', l.stock_status)}
        ${editable() && l.stock_status === 'to_quarantine' ? html` <button class="btn btn--sm" type="button" data-action="quarantine" data-id="${l.id}">Karantén helyen</button>` : ''}` : '') },
      { key: 'photos', label: 'Fotó', render: (l) => thumbs(l.photos) },
      { key: 'decision', label: 'Döntés', render: (l) => (l.sellable ? '' : l.decision ? `${l.decision}${l.executed_at ? ' (végrehajtva)' : ''}`
        : r.status === 'done' && (portal || lead) ? html`${choices.map((c) => html`<button class="btn btn--sm" type="button" data-action="decide" data-id="${l.id}" data-choice="${c}">${c}</button> `)}` : 'Döntésre vár') },
      ...(lead || editable() ? [{ key: 'act', label: '', cls: 'w-actions', render: (l) => html`
        ${lead && l.decision && !l.executed_at ? html`<button class="btn btn--sm" type="button" data-action="execute" data-id="${l.id}">${FL.icon('check')}Végrehajtva</button>` : ''}
        ${editable() ? html`<button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del" data-id="${l.id}" aria-label="Tétel törlése">${FL.icon('trash')}</button>` : ''}` }] : []),
    ];
    const shippedCols = [
      { key: 'name', label: 'Cikk', render: (s) => `${s.sku} ${s.name}` },
      { key: 'shipped', label: 'Kiszállítva', align: 'num', render: (s) => fmt.int(s.shipped) },
      { key: 'returned', label: 'Visszajött', align: 'num', render: (s) => fmt.int(s.returned) },
    ];
    const draw = (focus) => {
      const edit = editable();
      // a redraw keeps the open tab
      const open = root.querySelector('[data-tabs] [role="tab"][aria-selected="true"]');
      const tab = open ? open.id.replace(/^tab-/, '') : 'lines';
      root.innerHTML = String(html`
        ${ui.pageHead({ title: `${r.number}${r.client_name ? ` · ${r.client_name}` : ''}`, crumb: { href: BASE, label: 'Visszáruk' },
          actions: html`${edit ? html`<button class="btn" type="button" data-action="add-line">${FL.icon('plus')}Tétel rögzítése</button>
            ${r.lines.length ? html`<button class="btn btn--primary" type="button" data-action="finish">${FL.icon('check-circle')}Lezárás</button>` : ''}` : ''}
            ${!r.lines.length && ['investigating', 'open'].includes(r.status) && FL.can('returns.archive')
              ? html`<button class="btn" type="button" data-action="archive">${FL.icon('archive')}Archiválás</button>` : ''}` })}
        ${r.status === 'investigating' && lead ? html`<section class="panel"><h2>Kivizsgálás (VR3)</h2>${thumbs(r.photos)}
          <form class="toolbar" data-link>${ui.field({ name: 'order_number', label: 'Megvan a rendelés? Rendelésszám vagy webshop szám', required: true })}
            <div class="actions toolbar__buttons"><button class="btn btn--primary" type="submit">${FL.icon('link-simple')}Hozzárendelés</button>
            <button class="btn" type="button" data-action="noorder">Lezárás rendelés nélkül</button></div></form></section>` : ''}
        <section class="panel">${ui.facts([
          { label: 'Állapot', value: FL.status('return', r.archived_at ? 'archived' : r.status) },
          { label: 'Csomagszám', value: r.code },
          { label: 'Rendelés', value: r.order_number ? (lead ? html`<a href="#/rendelesek/${r.order_id}">${r.order_number}</a>` : r.order_number) : '-' },
          ...(r.external_number ? [{ label: 'Webshop szám', value: r.external_number }] : []),
          { label: 'Vásárló', value: r.customer_name || '-' },
          { label: 'Érkezett', value: `${fmt.dateTime(r.created_at)}${r.created_by_name && !portal ? ` (${r.created_by_name})` : ''}` },
          ...(r.archived_at ? [{ label: 'Archiválva', value: `${fmt.dateTime(r.archived_at)}${r.archived_by_name ? ` (${r.archived_by_name})` : ''}` }]
            : r.done_at ? [{ label: 'Feldolgozva', value: fmt.dateTime(r.done_at) }] : []),
          ...(r.putaways && r.putaways.length && !portal ? [{ label: 'Betárolás', value: FL.putawayLinks(r.putaways) }] : []),
        ])}</section>
        ${ui.tabPanels([
          { key: 'lines', label: 'Tételek', count: r.lines.length, body: ui.table({ caption: 'Tételek', rows: r.lines, columns: cols(), empty: 'Még nincs rögzített tétel.' }) },
          ...(r.shipped.length ? [{ key: 'shipped', label: 'A rendelésből', count: r.shipped.length, body: ui.table({ caption: 'Kiszállítva', rows: r.shipped, columns: shippedCols }) }] : []),
        ], 'A visszáru listái', { active: tab })}`);
      const link = root.querySelector('[data-link]');
      if (link) {
        link.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await api.post(`/api/returns/${r.id}/link`, ui.formValues(link));
            ui.toast('Rendelés hozzárendelve: a raktáros feldolgozhatja.', 'ok');
            FL.reload();
          } catch (err) { ui.showErrors(link, err); }
        });
      }
      if (focus) { const el = root.querySelector(focus); if (el) el.focus(); }
    };

    // VR4-VR5 in a dialog that stays open for the next line
    const lineDialog = () => {
      let product = null; // the article chosen
      let form;
      const unsellable = () => { form.querySelectorAll('[data-unsellable]').forEach((el) => { el.hidden = form.sellable.value !== '0'; }); };
      return ui.dialog({
        title: 'Tétel rögzítése',
        submitLabel: 'Hozzáadás',
        cancelLabel: 'Bezárás',
        body: html`<div data-last role="status"></div>
          <div class="form-grid">
            ${ui.field({ name: 'product', id: 'vr-p', label: 'Cikk', type: 'search', placeholder: 'Cikkszám, név vagy vonalkód', required: true, span: 'all', hint: 'Vonalkódolvasóval is beolvashatod.' })}
            ${ui.field({ name: 'qty', label: 'Db', type: 'number', int: true, min: 1, required: true })}
            ${ui.field({ name: 'sellable', label: 'Állapot', type: 'select', required: true, placeholder: 'Válassz', options: [['1', 'Újra értékesíthető'], ['0', 'Nem értékesíthető']] })}
            <div class="span-all" data-unsellable hidden>${ui.field({ name: 'reason', label: 'Miért?', type: 'select', placeholder: 'Válassz', options: Object.entries(FL.state.meta.returnReasons) })}</div>
            <div class="span-all" data-unsellable hidden>${FL.hh.photoField({ name: 'photo_ids', label: 'Fotó', required: true })}</div>
          </div>`,
        onOpen: (dlg) => {
          form = dlg.form;
          ui.autocomplete(form.product, {
            source: async (q) => (await api.get('/api/products/find', { client_id: r.client_id, q })).items,
            label: (p) => `${p.sku} ${p.name}`,
            sub: (p) => p.codes || '',
            onSelect: (p) => { product = p; form.product.value = `${p.sku} ${p.name}`; form.qty.focus(); },
          });
          form.product.addEventListener('input', () => { product = null; });
          form.sellable.addEventListener('change', unsellable);
        },
        onSubmit: async (f) => {
          const v = ui.formValues(f);
          if (!product) product = await FL.productFromText(r.client_id, v.product);
          if (!product) throw Object.assign(new Error('Válassz cikket a listából.'), { fields: { product: 'Válassz a listából.' } });
          if (v.sellable === '') throw Object.assign(new Error('Válaszd ki: újra értékesíthető, vagy nem.'), { fields: { sellable: 'Kötelező.' } });
          const sellable = v.sellable === '1';
          const body = { product_id: product.id, qty: v.qty, sellable, reason: sellable ? null : v.reason || null };
          if (!sellable) {
            const input = f.querySelector('[name="photo_ids"]');
            if (!input.files.length) throw Object.assign(new Error('Nem értékesíthető árunál a fotó kötelező.'), { fields: { photo_ids: 'Fotó kötelező.' } });
            if (!body.reason) throw Object.assign(new Error('Add meg, miért nem értékesíthető.'), { fields: { reason: 'Kötelező.' } });
            body.photo_ids = await FL.hh.uploadPhotos(input, r.client_id);
          }
          r = await api.post(`/api/returns/${r.id}/lines`, body);
          const added = r.lines[r.lines.length - 1];
          draw();
          // what happened, the VR4 warnings of the line, and empty for the next one
          const done = r.quarantine ? `Rögzítve. Vidd a karantén helyre: ${r.quarantine.location}.` : 'Rögzítve: a betárolási listára került.';
          f.querySelector('[data-last]').innerHTML = String(html`${ui.notice(added ? `${added.sku} ${added.name}, ${fmt.int(added.qty)} db. ${done}` : done, 'ok')}${(r.warnings || []).map((n) => ui.notice(n, 'warn'))}`);
          product = null;
          for (const el of f.querySelectorAll('.dialog__body input, .dialog__body select')) el.value = '';
          unsellable();
          f.product.focus();
          return false;
        },
      });
    };

    ui.bind(root, {
      'add-line': () => lineDialog(),
      archive: async () => { const done = await archiveReturn(r); if (done) { r = done; draw(); } },
      decide: async (el) => { if (await FL.returnDecision(Number(el.dataset.id), el.dataset.choice)) FL.reload(); },
      execute: (el) => ui.run(el, async () => { await api.post(`/api/return-lines/${el.dataset.id}/execute`); ui.toast('Végrehajtva: az áru kikerült a karanténból.', 'ok'); FL.reload(); }),
      noorder: () => ui.dialog({
        title: 'Lezárás rendelés nélkül', size: 'narrow', submitLabel: 'Lezárás',
        body: html`${ui.field({ name: 'decision', label: 'Mi lesz a csomaggal?', type: 'textarea', rows: 3, required: true })}`,
        onSubmit: async (form) => { await api.post(`/api/returns/${r.id}/no-order`, ui.formValues(form)); FL.reload(); },
      }),
      del: async (el) => {
        const l = r.lines.find((x) => x.id === Number(el.dataset.id));
        if (!(await ui.confirm({ title: 'Tétel törlése', text: `${l.sku} ${l.name}, ${fmt.int(l.qty)} db. Biztosan törlöd?`, confirmLabel: 'Törlés', tone: 'danger' }))) return;
        try { r = await api.del(`/api/returns/${r.id}/lines/${l.id}`); draw(); } catch (err) { ui.toast(err.message, 'error'); }
      },
      quarantine: (el) => {
        const l = r.lines.find((x) => x.id === Number(el.dataset.id));
        ui.dialog({
          title: 'Karantén hely',
          size: 'narrow',
          submitLabel: 'A helyén van',
          body: html`<p>Vidd a nem értékesíthető árut (${l.sku}, ${fmt.int(l.qty)} db) erre a helyre, és olvasd be vagy írd be a hely kódját:</p><p class="mono"><b>${l.quarantine_location}</b></p>
            ${ui.field({ name: 'code', label: 'Karantén hely kódja', required: true })}`,
          onSubmit: async (form) => {
            const res = await api.post(`/api/stock/${l.stock_id}/quarantine`, { code: form.code.value });
            ui.toast(`Az áru a karantén helyen van: ${res.location}.`, 'ok');
            r = await api.get(`/api/returns/${r.id}`);
            draw();
          },
        });
      },
      finish: async () => {
        if (!(await ui.confirm({ title: 'Visszáru lezárása', text: `${r.lines.length} tétel. Lezárás után az értesítő elkészül az ügyfélnek (VR8).`, confirmLabel: 'Lezárás' }))) return;
        try {
          r = await api.post(`/api/returns/${r.id}/finish`);
          ui.toast(`${r.number} lezárva, az értesítő elkészült az ügyfélnek.`, 'ok');
          draw();
        } catch (err) { ui.toast(err.message, 'error'); }
      },
    });
    draw();
    // an open return without lines yet: its first line straight away
    if (editable() && !r.lines.length) lineDialog();
    return null;
  }

  FL.view('returns', {
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? detail(root, Number(id)) : list(root, ctx);
    },
  });
})();
