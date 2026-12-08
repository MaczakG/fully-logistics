/* Áruátvétel (docs/specifikacio.md 1., ÁT1-ÁT9).
   Kézi eszköz (#/kezi/atvetel/...): the open receipts, a new one (client, delivery note / CMR is
   required: the goods are received against it), scanning (client + code), the unit chosen with three buttons, the
   number of units and the delivery note's pieces typed in, ÁT6 the check (all full, the one broken
   unit pointed out, or a discrepancy), unknown codes (ÁT5, shift lead; an article missing from the master is added on the desktop), discrepancies
   (ÁT7, damaged goods to the assigned quarantine location), closing with signatures (ÁT8).
   Asztali nézet és ügyfélportál (#/atvetelek): the list and a receipt with its lines,
   discrepancies, photos and protocol; the shift lead gives a pending line its new article. Staff
   can also start a receipt from the desktop (FL.actions.newReceipt, the taskbar) and work an open
   one there: lines typed or scanned into a form, ÁT6, ÁT7, quarantine, ÁT8 with signatures. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const HH = '#/kezi/atvetel';
  const STAFF = ['admin', 'shift_lead', 'operator'];

  const unitLabel = (u) => FL.state.meta.unitTypes[u] || u;
  const lineName = (l) => (l.product_id ? `${l.sku} ${l.name}` : `Függőben: ${l.pending_text}`);
  const lineQty = (l) => `${fmt.int(l.qty)} ${unitLabel(l.unit_type).toLowerCase()}`;
  // ÁT6, the article of a line: its check as a chip, what it says
  const CHECK = { ok: ['Rendben', 'ok'], broken: ['Bontott egység: válaszd ki', 'warn'], broken_confirmed: ['Bontott', 'info'], mismatch: ['Eltérés', 'danger'], unknown: ['Nincs ellenőrizve', 'neutral'] };
  const checkOf = (rc, l) => (rc.checks || []).find((c) => c.product_id === l.product_id);
  const brokenText = (c) => {
    const line = c.broken && c.broken.line_id ? c.broken.candidates.find((x) => x.line_id === c.broken.line_id) : null;
    return line ? `${c.broken.no}. ${unitLabel(line.unit_type).toLowerCase()}, ${fmt.int(c.broken.qty)} db` : `${fmt.int(c.broken.qty)} db`;
  };
  const checkChip = (c) => (c ? html`<span class="chip" data-tone="${CHECK[c.state][1]}" title="${c.note_qty != null ? `Szállítólevél: ${c.note_qty} db${c.full_qty != null ? `, egységekből: ${c.full_qty} db` : ''}` : ''}">${CHECK[c.state][0]}${c.state === 'broken_confirmed' ? `: ${brokenText(c)}` : ''}${c.state === 'mismatch' && c.has_issue ? ', rögzítve' : ''}</span>` : '');
  const tracking = (l) => [l.lot && `LOT ${l.lot}`, l.expiry && `lejárat ${fmt.date(l.expiry)}`, l.serial && `s/n ${l.serial}`].filter(Boolean).join(' · ');
  const photoUrl = (id) => api.documentUrl(id, true);

  /* ================================================================ handheld */

  async function hhList(root) {
    const { items } = await api.get('/api/receipts', { status: 'open' });
    root.innerHTML = String(FL.hh.step({
      code: 'ÁT1', title: 'Átvétel', sub: 'Áru érkezett: indíts új átvételt, vagy folytasd a megkezdettet.',
      body: html`<a class="btn btn--primary hh-wide" href="${HH}/uj">${FL.icon('plus')}Új átvétel</a>
        ${items.length ? html`<h2 class="hh-sub">Folyamatban</h2><div class="hh-list">${items.map((r) => html`<a class="hh-item" href="${HH}/${r.id}">
          ${FL.icon('truck')}<span><b>${r.client_name}</b><small>${r.number} · ${r.delivery_note} · ${fmt.int(r.lines)} tétel${r.issues ? ` · ${r.issues} eltérés` : ''}</small></span></a>`)}</div>`
          : ui.empty('Nincs folyamatban lévő átvétel.', 'truck')}`,
    }));
  }

  async function hhStart(root) {
    const clients = await ui.clientOptions();
    root.innerHTML = String(FL.hh.step({
      code: 'ÁT2', title: 'Új átvétel', sub: 'Egy átvétel = egy ügyfél. Az árut a szállítólevél vagy a CMR alapján vesszük át.',
      body: html`<form class="hh-step" data-start novalidate>
        ${ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', required: true, placeholder: 'Válassz', options: clients })}
        ${ui.field({ name: 'delivery_note', label: 'Szállítólevél / CMR szám', required: true })}
        ${ui.field({ name: 'carrier_name', label: 'Fuvarozó', optional: true })}
        ${ui.field({ name: 'plate', label: 'Rendszám', optional: true })}
        <div class="hh-actions"><button class="btn btn--primary" type="submit">${FL.icon('check')}Átvétel indítása</button></div>
      </form>`,
    }));
    const form = root.querySelector('[data-start]');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = ui.formValues(form);
      try {
        const rc = await api.post('/api/receipts', { ...v, client_id: v.client_id ? Number(v.client_id) : null });
        FL.go(`${HH}/${rc.id}`);
      } catch (err) {
        ui.showErrors(form, err);
      }
    });
  }

  // The receiving screen: one receipt, one panel at a time (scan, article, unknown code, search,
  // discrepancy).
  async function hhReceive(root, id) {
    let rc = await api.get(`/api/receipts/${id}`);
    if (rc.status === 'closed') { location.replace(`${HH}/${id}/lezaras`); return; }
    const lead = FL.isLead();
    const codeTypes = FL.state.meta.barcodeTypes;
    const issueTypes = FL.state.meta.issueTypes;
    let mode = 'scan';
    let product = null;
    let code = '';
    let line = null;
    let unit = '';
    let found = [];
    let check = null;

    const unitButtons = () => html`<div class="hh-choice" role="group" aria-label="Egység">${Object.entries(FL.state.meta.unitTypes).map(([k, label]) =>
      html`<button class="btn" type="button" data-action="unit" data-unit="${k}" aria-pressed="${String(unit === k)}">${label}</button>`)}</div>`;
    const productCard = (p) => html`<div class="hh-card hh-card--target"><div class="hh-prod">${FL.hh.photo(p.photo_id, p.name)}
      <span><b>${p.name}</b><span class="muted">${p.sku}${p.pallet_qty ? ` · teli raklap ${fmt.int(p.pallet_qty)} db` : ''}${p.box_qty ? ` · teli doboz ${fmt.int(p.box_qty)} db` : ''}</span></span></div></div>`;
    // the pieces of a full unit when the article has none: asked here (ÁT6 needs it), saved to it
    const sizeMissing = () => product && ((unit === 'pallet' && !product.pallet_qty) || (unit === 'box' && !product.box_qty));
    const quantityFields = () => html`
        ${ui.field({ name: 'qty', label: 'Egységek száma (darabnál a darabszám)', type: 'number', int: true, min: 1, required: true, attrs: 'inputmode="numeric"' })}
        ${ui.field({ name: 'note_qty', label: 'Szállítólevél szerinti darabszám (db)', type: 'number', int: true, min: 0, required: true, attrs: 'inputmode="numeric"',
    hint: 'A papírról. Ha a cikk több sorban jön (pl. doboz és darab), a cikk teljes darabszáma.' })}
        <div data-size-field ${sizeMissing() ? '' : FL.raw('hidden')}>${ui.field({ name: 'unit_size', label: `Hány darab van egy teli ${unit === 'pallet' ? 'raklapon' : 'dobozban'}?`, type: 'number', int: true, min: 1,
    hint: 'A cikknél nincs megadva; a cikktörzsbe mentjük.', attrs: 'inputmode="numeric"' })}</div>`;

    const panels = {
      scan: () => html`${FL.hh.scan({ id: 'rc-scan', label: 'Termék kódja' })}${FL.hh.msgBox()}
        <div class="hh-actions"><button class="btn" type="button" data-action="search">${FL.icon('magnifying-glass')}Keresés név vagy cikkszám alapján</button></div>`,

      product: () => html`<form class="hh-step" data-line novalidate>
        <span class="hh-step__code">ÁT4</span>${productCard(product)}
        ${unitButtons()}
        ${quantityFields()}
        ${rc.track_lot ? ui.field({ name: 'lot', label: 'LOT', required: true }) : ''}
        ${rc.track_expiry ? ui.field({ name: 'expiry', label: 'Lejárat', type: 'date', required: true }) : ''}
        ${rc.track_serial ? ui.field({ name: 'serial', label: 'Sorozatszám', required: true }) : ''}
        <div class="hh-actions"><button class="btn" type="button" data-action="cancel">Mégse</button>
          <button class="btn btn--primary" type="submit">${FL.icon('check')}Rögzítés</button></div></form>`,

      unknown: () => html`<div class="hh-card hh-card--target"><span class="hh-step__code">ÁT5</span><p class="hh-big">Ismeretlen kód</p>
          <p class="mono">${code}</p><p class="muted">Ennél az ügyfélnél ez a kód egyik cikkhez sincs hozzárendelve.</p></div>
        ${lead ? html`<form class="hh-step" data-assign novalidate>
            ${ui.field({ name: 'type', label: 'A kód típusa', type: 'select', required: true, value: code.length === 14 ? 'ITF-14' : code.length === 8 ? 'EAN-8' : 'EAN-13', options: codeTypes.map((t) => [t, t]) })}
            ${ui.field({ name: 'q', label: 'Melyik cikk? Keresés név vagy cikkszám alapján', type: 'search' })}
            <div class="hh-list" data-results></div></form>`
          : ui.notice('Új kódot csak műszakvezető rendelhet cikkhez. Keresd ki a cikket név vagy cikkszám alapján, vagy hívd a műszakvezetőt. Ha a cikk nincs a cikktörzsben, az asztali felületen veszik fel.', 'warn')}
        <div class="hh-actions">${lead ? '' : html`<button class="btn" type="button" data-action="search">${FL.icon('magnifying-glass')}Keresés név vagy cikkszám alapján</button>`}
          <button class="btn" type="button" data-action="cancel">Vissza</button></div>`,

      search: () => html`<div class="hh-step"><span class="hh-step__code">ÁT4</span>
        ${ui.field({ name: 'q', label: 'Keresés név vagy cikkszám alapján', type: 'search', id: 'rc-q' })}
        <div class="hh-list" data-results></div>
        <div class="hh-actions"><button class="btn" type="button" data-action="cancel">Vissza</button></div></div>`,

      // ÁT6: one broken unit: which one is it
      broken: () => {
        const c = check;
        return html`<div class="hh-step"><span class="hh-step__code">ÁT6 Bontott egység</span>
          <div class="hh-card hh-card--target"><b>${c.sku} ${c.name}</b>
            <p>A szállítólevél szerint ${fmt.int(c.note_qty)} db, a teli egységekből ${fmt.int(c.full_qty)} db lenne: <b>egy bontott egység, ${fmt.int(c.broken.qty)} db</b>.</p>
            <p class="muted">Melyik az? Válaszd ki, és erősítsd meg.</p></div>
          ${c.broken.candidates.map((x) => html`<div class="hh-choice hh-choice--many" role="group" aria-label="Melyik egység">${Array.from({ length: x.units }, (_, k) => html`
            <button class="btn" type="button" data-action="pick-broken" data-line="${x.line_id}" data-no="${k + 1}">${k + 1}. ${unitLabel(x.unit_type).toLowerCase()}</button>`)}</div>`)}
          <div class="hh-actions"><button class="btn" type="button" data-action="cancel">Később</button>
            <button class="btn" type="button" data-action="issue" data-id="${c.line_ids[c.line_ids.length - 1]}">Nem ez a helyzet: eltérés</button></div></div>`;
      },
      // ÁT6: anything else is a discrepancy (ÁT7)
      mismatch: () => {
        const c = check;
        return html`<div class="hh-step"><span class="hh-step__code">ÁT6 Eltérés</span>
          <div class="hh-card hh-card--target"><b>${c.sku} ${c.name}</b>
            <p>A szállítólevél szerint <b>${fmt.int(c.note_qty)} db</b>, a beírt egységekből <b>${fmt.int(c.full_qty)} db</b> jön ki.</p>
            <p class="muted">Rögzítsd a valós helyzetet eltérésként; jegyzőkönyv készül.</p></div>
          <div class="hh-actions"><button class="btn" type="button" data-action="cancel">Később</button>
            <button class="btn btn--primary" type="button" data-action="issue" data-id="${c.line_ids[c.line_ids.length - 1]}">${FL.icon('warning')}Eltérés rögzítése</button></div></div>`;
      },

      issue: () => html`<form class="hh-step" data-issue novalidate>
        <span class="hh-step__code">ÁT7 Eltérés</span>
        <div class="hh-card"><b>${lineName(line)}</b><span class="muted">${lineQty(line)}${tracking(line) ? ` · ${tracking(line)}` : ''}</span></div>
        ${ui.field({ name: 'type', label: 'Típus', type: 'select', required: true, placeholder: 'Válassz', options: Object.entries(issueTypes) })}
        ${ui.field({ name: 'qty', label: 'Mennyiség (db)', type: 'number', int: true, min: 0, required: true, attrs: 'inputmode="numeric"' })}
        ${ui.field({ name: 'description', label: 'Leírás', type: 'textarea', rows: 3, optional: true })}
        ${FL.hh.photoField({ name: 'photo_ids', label: 'Fotó', hint: 'Sérült árunál kötelező.' })}
        <div class="hh-actions"><button class="btn" type="button" data-action="cancel">Mégse</button>
          <button class="btn btn--primary" type="submit">${FL.icon('check')}Eltérés rögzítése</button></div></form>`,
    };

    const quarantineCards = () => rc.issues.filter((i) => i.quarantine_status === 'to_quarantine').map((i) => html`<div class="hh-card hh-card--target">
      <span class="hh-step__code">Karantén</span>
      <p>Vidd a sérült árut (${i.sku}, ${fmt.int(i.qty)} db) erre a helyre, és szkenneld be a helyet:</p><p class="hh-big">${i.quarantine_location}</p>
      ${FL.hh.scan({ id: `q-${i.stock_id}`, label: 'Karantén hely', placeholder: 'Olvasd be a hely kódját' })}</div>`);

    const lines = () => (rc.lines.length ? html`<h2 class="hh-sub">Rögzített tételek (${rc.lines.length})</h2><div class="hh-list">${rc.lines.map((l) => {
      const n = rc.issues.filter((i) => i.line_id === l.id).length;
      const c = checkOf(rc, l);
      return html`<div class="hh-item hh-item--static"><span><b>${lineName(l)}</b>
        <small>${lineQty(l)}${l.note_qty != null ? ` · szállítólevél ${fmt.int(l.note_qty)} db` : ''}${tracking(l) ? ` · ${tracking(l)}` : ''}${n ? ` · ${n} eltérés` : ''}</small>
        ${c && c.state !== 'ok' ? html`<button class="link-btn" type="button" data-action="check" data-product="${l.product_id}">${checkChip(c)}</button>` : checkChip(c)}</span>
        <button class="btn btn--sm" type="button" data-action="issue" data-id="${l.id}">Eltérés</button>
        <button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del" data-id="${l.id}" aria-label="Tétel törlése">${FL.icon('trash')}</button></div>`;
    })}</div>` : html`<p class="muted">Még nincs rögzített tétel. Szkenneld be az első terméket.</p>`);

    const draw = () => {
      root.innerHTML = String(FL.hh.step({
        code: rc.number, title: rc.client_name, sub: `Szállítólevél / CMR: ${rc.delivery_note}${rc.plate ? ` · ${rc.plate}` : ''}`,
        body: html`${quarantineCards()}${panels[mode]()}${mode === 'scan' ? html`${lines()}
          <a class="btn btn--primary hh-wide" href="${HH}/${rc.id}/lezaras">${FL.icon('check-circle')}Lezárás</a>` : ''}`,
      }));
      wire();
    };
    const go = (m) => { mode = m; draw(); };
    const pick = (p) => { product = p; unit = ''; go('product'); };

    const results = (box, items, onPick) => {
      found = items;
      box.innerHTML = String(items.length ? html`${items.map((p, i) => html`<button class="hh-item" type="button" data-pick="${i}">${FL.hh.photo(p.photo_id, p.name)}
        <span><b>${p.name}</b><small>${p.sku}${p.codes ? ` · ${p.codes}` : ''}</small></span></button>`)}` : html`<p class="muted">Nincs találat.</p>`);
      box.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => onPick(found[Number(b.dataset.pick)])));
    };
    const searchInto = (input, box, onPick) => {
      const run = FL.debounce(async () => {
        const q = input.value.trim();
        if (q.length < 2) { box.innerHTML = ''; return; }
        results(box, (await api.get('/api/products/find', { client_id: rc.client_id, q })).items, onPick);
      }, 250);
      input.addEventListener('input', run);
      input.focus();
    };

    function wire() {
      if (mode === 'scan') {
        FL.hh.bindScan(root, 'rc-scan', async (c) => {
          const r = await api.post(`/api/receipts/${rc.id}/scan`, { code: c });
          if (r.unknown) { code = r.code; go('unknown'); if (navigator.vibrate) navigator.vibrate(200); return; }
          pick(r.product);
        });
      }
      for (const i of rc.issues.filter((x) => x.quarantine_status === 'to_quarantine')) {
        ui.bindScan(root, `q-${i.stock_id}`, async (c) => {
          try {
            const r = await api.post(`/api/stock/${i.stock_id}/quarantine`, { code: c });
            ui.toast(`A sérült áru a karantén helyen van: ${r.location}.`, 'ok');
            rc = await api.get(`/api/receipts/${rc.id}`);
            draw();
          } catch (err) {
            ui.toast(err.message, 'error');
            if (navigator.vibrate) navigator.vibrate(200);
          }
        });
      }
      if (mode === 'search') searchInto(root.querySelector('#rc-q'), root.querySelector('[data-results]'), pick);
      if (mode === 'unknown' && lead) {
        const form = root.querySelector('[data-assign]');
        searchInto(form.q, form.querySelector('[data-results]'), async (p) => {
          if (!(await ui.confirm({ title: 'Kód hozzárendelése', text: `A(z) ${code} kódot a(z) ${p.sku} ${p.name} cikkhez rendeled. Biztosan?`, confirmLabel: 'Hozzárendelés' }))) return;
          try {
            await api.post(`/api/receipts/${rc.id}/codes`, { product_id: p.id, code, type: form.querySelector('[name="type"]').value });
            ui.toast('A kód a cikkhez került.', 'ok');
            pick(p);
          } catch (err) {
            ui.toast(err.message, 'error');
          }
        });
      }
      if (mode === 'product') {
        const form = root.querySelector('form');
        form.qty.focus();
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!unit) { ui.toast('Válaszd ki az egységet: Raklap, Doboz vagy Darab.', 'error'); return; }
          const v = ui.formValues(form);
          const btn = form.querySelector('[type="submit"]');
          try {
            btn.disabled = true;
            const body = { product_id: product.id, unit_type: unit, qty: v.qty, note_qty: v.note_qty ?? null, lot: v.lot || '', expiry: v.expiry || null, serial: v.serial || '' };
            if (sizeMissing()) body.unit_size = v.unit_size ?? null;
            rc = await api.post(`/api/receipts/${rc.id}/lines`, body);
            const added = rc.lines[rc.lines.length - 1];
            code = '';
            // ÁT6: the article's check right away
            check = checkOf(rc, added);
            if (check && check.state === 'broken') { if (navigator.vibrate) navigator.vibrate(200); go('broken'); return; }
            if (check && check.state === 'mismatch' && !check.has_issue) { if (navigator.vibrate) navigator.vibrate(200); go('mismatch'); return; }
            ui.toast(`Rögzítve: ${lineName(added)}, ${lineQty(added)}${check && check.state === 'ok' ? `. Egyezik a szállítólevéllel (${fmt.int(check.note_qty)} db).` : '.'}`, 'ok');
            go('scan');
          } catch (err) {
            btn.disabled = false;
            ui.showErrors(form, err);
          }
        });
      }
      if (mode === 'issue') {
        const form = root.querySelector('[data-issue]');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = ui.formValues(form);
          const btn = form.querySelector('[type="submit"]');
          try {
            btn.disabled = true;
            const input = form.querySelector('[name="photo_ids"]');
            if (v.type === 'damaged' && !input.files.length) throw Object.assign(new Error('Sérült árunál a fotó kötelező.'), { fields: { photo_ids: 'Fotó kötelező.' } });
            const photoIds = await FL.hh.uploadPhotos(input, rc.client_id);
            rc = await api.post(`/api/receipts/${rc.id}/issues`, { line_id: line.id, type: v.type, qty: v.qty, description: v.description, photo_ids: photoIds });
            ui.toast(rc.quarantine ? `Eltérés rögzítve. Vidd a sérült árut ide: ${rc.quarantine.location}.` : 'Eltérés rögzítve.', 'ok');
            go('scan');
          } catch (err) {
            btn.disabled = false;
            ui.showErrors(form, err);
          }
        });
      }
    }

    ui.bind(root, {
      unit: (el) => {
        unit = el.dataset.unit;
        root.querySelectorAll('[data-action="unit"]').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
        const box = root.querySelector('[data-size-field]');
        if (box) {
          box.hidden = !sizeMissing();
          box.querySelector('label').textContent = `Hány darab van egy teli ${unit === 'pallet' ? 'raklapon' : 'dobozban'}?`;
        }
        const qty = root.querySelector('[name="qty"]');
        if (qty) qty.focus();
      },
      check: (el) => {
        check = (rc.checks || []).find((c) => c.product_id === Number(el.dataset.product));
        if (check && check.state === 'broken') go('broken');
        else if (check && check.state === 'mismatch') go('mismatch');
        else if (check && check.state === 'broken_confirmed') ui.toast(`${check.sku}: a bontott egység ${brokenText(check)}. Ha nem ez, válaszd ki újra.`, 'info');
      },
      'pick-broken': async (el) => {
        const lineId = Number(el.dataset.line);
        const no = Number(el.dataset.no);
        const cand = check.broken.candidates.find((x) => x.line_id === lineId);
        if (!(await ui.confirm({ title: 'Bontott egység', text: `A(z) ${no}. ${unitLabel(cand.unit_type).toLowerCase()} a bontott, benne ${fmt.int(cand.qty)} db. Biztosan?`, confirmLabel: 'Igen, ez' }))) return;
        try {
          rc = await api.post(`/api/receipts/${rc.id}/lines/${lineId}/broken`, { no });
          ui.toast(`Rögzítve: a(z) ${no}. ${unitLabel(cand.unit_type).toLowerCase()} bontott, ${fmt.int(cand.qty)} db. A címkéjén ez áll majd.`, 'ok');
          go('scan');
        } catch (err) {
          ui.toast(err.message, 'error');
        }
      },
      search: () => go('search'),
      cancel: () => { code = ''; go('scan'); },
      issue: (el) => { line = rc.lines.find((l) => l.id === Number(el.dataset.id)); go('issue'); },
      del: async (el) => {
        const l = rc.lines.find((x) => x.id === Number(el.dataset.id));
        if (!(await ui.confirm({ title: 'Tétel törlése', text: `${lineName(l)}, ${lineQty(l)}. Biztosan törlöd?`, confirmLabel: 'Törlés', tone: 'danger' }))) return;
        try {
          rc = await api.del(`/api/receipts/${rc.id}/lines/${l.id}`);
          draw();
        } catch (err) {
          ui.toast(err.message, 'error');
        }
      },
    });
    draw();
  }

  // ÁT8: the summary, the protocol with two signatures when there was a discrepancy; then the result.
  async function hhClose(root, id) {
    const rc = await api.get(`/api/receipts/${id}`);
    if (rc.status === 'closed') return hhDone(root, rc);
    const issues = rc.issues.length > 0;
    root.innerHTML = String(FL.hh.step({
      code: 'ÁT8', title: 'Lezárás', sub: `${rc.number} · ${rc.client_name} · ${rc.delivery_note}`,
      body: html`<div class="hh-card">${rc.lines.length ? rc.lines.map((l) => html`<div class="hh-row"><span>${lineName(l)}</span><b>${lineQty(l)}</b></div>`)
        : html`<p class="muted">Nincs rögzített tétel.</p>`}</div>
        ${issues ? html`<div class="hh-card"><b>Eltérések: jegyzőkönyv készül</b>${rc.issues.map((i) => html`<div class="hh-row">
            <span>${i.sku || 'Függőben'}: ${FL.state.meta.issueTypes[i.type]}</span><b>${fmt.int(i.qty)} db</b></div>`)}</div>
          <form class="hh-step" data-close novalidate>
            <div class="field"><label>Raktáros aláírása</label><canvas class="hh-sign" data-sign="warehouse" aria-label="Raktáros aláírása"></canvas>
              <button class="link-btn" type="button" data-clear="warehouse">Törlés</button></div>
            <div class="field" data-driver><label>Sofőr aláírása</label><canvas class="hh-sign" data-sign="driver" aria-label="Sofőr aláírása"></canvas>
              <button class="link-btn" type="button" data-clear="driver">Törlés</button></div>
            ${ui.field({ name: 'driver_refused', label: 'A sofőr megtagadta az aláírást', type: 'checkbox' })}
            <div class="hh-actions"><a class="btn" href="${HH}/${rc.id}">Vissza</a><button class="btn btn--primary" type="submit">${FL.icon('check')}Lezárás</button></div>
          </form>`
        : html`<p>Eltérés nem volt, jegyzőkönyv nem készül. Írd alá a papír szállítólevelet / CMR-t.</p>
          <form data-close><div class="hh-actions"><a class="btn" href="${HH}/${rc.id}">Vissza</a><button class="btn btn--primary" type="submit">${FL.icon('check')}Lezárás</button></div></form>`}`,
    }));
    const form = root.querySelector('[data-close]');
    const pads = {};
    root.querySelectorAll('[data-sign]').forEach((c) => { pads[c.dataset.sign] = FL.hh.signature(c); });
    root.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => pads[b.dataset.clear].clear()));
    const refused = form.querySelector('[name="driver_refused"]');
    if (refused) refused.addEventListener('change', () => { root.querySelector('[data-driver]').hidden = refused.checked; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('[type="submit"]');
      const body = {};
      if (issues) {
        if (pads.warehouse.empty) { ui.toast('A raktárosnak alá kell írnia a jegyzőkönyvet.', 'error'); return; }
        body.warehouse_signature = pads.warehouse.jpeg();
        body.driver_refused = refused.checked;
        if (!refused.checked) {
          if (pads.driver.empty) { ui.toast('Kell a sofőr aláírása, vagy jelöld, hogy megtagadta.', 'error'); return; }
          body.driver_signature = pads.driver.jpeg();
        }
      }
      try {
        btn.disabled = true;
        hhDone(root, await api.post(`/api/receipts/${rc.id}/close`, body));
      } catch (err) {
        btn.disabled = false;
        ui.toast(err.message, 'error');
      }
    });
    return null;
  }

  function hhDone(root, rc) {
    root.innerHTML = String(FL.hh.step({
      code: 'ÁT9', title: 'Átvétel lezárva', sub: `${rc.number} · ${rc.client_name}`,
      body: html`${rc.protocol_number ? html`<div class="hh-card hh-card--target"><p>Jegyzőkönyv</p><p class="hh-big">${rc.protocol_number}</p>
          <p>Írd rá a papír szállítólevélre / CMR-re: <b>„Átvétel fenntartással, lásd jegyzőkönyv sz. ${rc.protocol_number}”</b>.</p>
          ${rc.protocol_status === 'refused' ? html`<p class="muted">A sofőr az aláírást megtagadta: ez a jegyzőkönyvön szerepel.</p>` : ''}
          <a class="btn" href="${photoUrl(rc.protocol_id)}" target="_blank" rel="noopener">${FL.icon('file-text')}Jegyzőkönyv (PDF)</a></div>` : ''}
        <p>Az átvételi értesítő elkészült az ügyfélnek${rc.protocol_number ? ' a jegyzőkönyvvel és a fotókkal' : ''}. A tételek a betárolási listára kerültek.</p>
        ${rc.lines.some((l) => l.status === 'pending') ? ui.notice('Függőben lévő tétel is van: a műszakvezető a Teendők között látja, és az új cikk felvétele után kerül betárolásra.', 'warn') : ''}
        <div class="hh-actions"><a class="btn" href="#/kezi">Kezdőképernyő</a><a class="btn btn--primary" href="${HH}/uj">${FL.icon('plus')}Új átvétel</a></div>`,
    }));
    return null;
  }

  FL.hh.process({
    key: 'atvetel', label: 'Átvétel', icon: 'truck', count: 'receipts', order: 10, roles: STAFF,
    render(root, ctx) {
      const [id, sub] = ctx.params;
      if (!id) return hhList(root);
      if (id === 'uj') return hhStart(root);
      if (sub === 'lezaras') return hhClose(root, Number(id));
      return hhReceive(root, Number(id));
    },
  });

  /* ================================================================ desktop and client portal */

  const BASE = '#/atvetelek';
  const thumbs = (ids) => html`<span class="thumbs">${ids.map((d) => html`<a href="${photoUrl(d)}" target="_blank" rel="noopener"><img src="${photoUrl(d)}" alt="Fotó" loading="lazy"></a>`)}</span>`;

  async function list(root, ctx) {
    root.classList.add('list-page');
    const portal = FL.role() === 'client';
    const q = ctx.query.get('q') || '';
    const client = ctx.query.get('client_id') || '';
    // only the open ones; the closed ones are in Rendeléstörténet
    const [{ items }, clients, drafts] = await Promise.all([api.get('/api/receipts', { q, status: 'open', client_id: client }), portal ? [] : ui.clientOptions(),
      FL.isLead() ? api.get('/api/drafts', { kind: 'receipt' }) : { items: [] }]);
    // the drafts (no number yet) on top, narrowed by the same search
    const hit = (d) => (!client || String(d.client_id) === client) && (!q || [d.data.delivery_note, d.data.plate, d.data.carrier_name].some((t) => String(t || '').toLowerCase().includes(q.toLowerCase())));
    const draftRows = drafts.items.filter(hit).map((d) => ({ draft: d, client_name: d.client_name || '-', delivery_note: d.data.delivery_note, carrier_name: d.data.carrier_name, plate: d.data.plate,
      lines: (d.data.lines || []).length, created_at: d.updated_at, created_by_name: d.updated_by_name || d.created_by_name }));
    const hrefOf = (r) => (r.draft ? `${BASE}?piszkozat=${r.draft.id}` : `${BASE}/${r.id}`);
    const columns = [
      { key: 'number', label: 'Szám', render: (r) => html`<a href="${hrefOf(r)}">${r.draft ? ui.draftChip() : r.number}</a>` },
      ...(portal ? [] : [{ key: 'client_name', label: 'Ügyfél' }]),
      { key: 'delivery_note', label: 'Szállítólevél / CMR' },
      { key: 'carrier_name', label: 'Fuvarozó' },
      { key: 'plate', label: 'Rendszám' },
      { key: 'lines', label: 'Tételek', align: 'num', render: (r) => fmt.int(r.lines) },
      { key: 'pending', label: 'Függőben', align: 'num', render: (r) => (r.pending ? fmt.int(r.pending) : '') },
      { key: 'issues', label: 'Eltérés', align: 'num', render: (r) => (r.issues ? fmt.int(r.issues) : '') },
      { key: 'protocol_number', label: 'Jegyzőkönyv', render: (r) => (r.protocol_id ? html`<a href="${photoUrl(r.protocol_id)}" target="_blank" rel="noopener">${r.protocol_number}</a>` : '') },
      { key: 'status', label: 'Állapot', render: (r) => (r.draft ? 'Sorszám nélkül' : FL.status('receipt', r.status)) },
      { key: 'created_at', label: 'Érkezett', render: (r) => fmt.dateTime(r.created_at) },
      ...(portal ? [] : [{ key: 'created_by_name', label: 'Átvevő' }]),
      // nothing received on it: it can only be archived (no items, no discrepancy)
      ...(FL.can('receipts.archive') ? [{ key: 'act', label: '', cls: 'w-actions', render: (r) => (!r.draft && !r.lines && !r.issues
        ? html`<button class="btn btn--sm" type="button" data-action="archive" data-id="${r.id}">${FL.icon('archive')}Archiválás</button>` : '') }] : []),
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Átvételek', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=AT">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="rc-q">Keresés</label><input class="input" id="rc-q" name="q" type="search" value="${q}" placeholder="Szám, szállítólevél, rendszám, fuvarozó" autocomplete="off"></div>
        ${portal ? '' : ui.field({ name: 'client_id', label: 'Ügyfél', type: 'select', value: client, placeholder: 'Mind', options: clients })}
        ${ui.searchButtons(q || client ? { href: BASE } : {})}
      </form>
      ${ui.table({ caption: 'Átvételek', rows: [...draftRows, ...items], columns, rowHref: hrefOf, empty: 'Nincs nyitott átvétel.' })}`);
    ui.enableRowLinks(root);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      FL.go(`${BASE}${FL.qs({ q: f.q.value.trim(), client_id: f.client_id ? f.client_id.value : '' })}`);
    });
    ui.bind(root, {
      export: () => ui.exportCsv('atvetelek', columns, items),
      archive: async (el) => { if (await FL.archiveReceipt(items.find((r) => r.id === Number(el.dataset.id)))) FL.reload(); },
    });
    const draft = await ui.draftOf(ctx);
    if (draft) FL.actions.newReceipt(draft);
    return null;
  }

  // Archiválás: a receipt with nothing on it leaves the open lists (Rendeléstörténet keeps it).
  FL.archiveReceipt = async (rc) => {
    if (!(await ui.confirm({ title: 'Átvétel archiválása', confirmLabel: 'Archiválás',
      text: `${rc.number} (${rc.client_name}, ${rc.delivery_note}): nincs rajta tétel. Archiválás után lekerül a nyitott átvételek közül; a Lezártak között Archivált állapottal megmarad.` }))) return null;
    try {
      const done = await api.post(`/api/receipts/${rc.id}/archive`);
      ui.toast(`${rc.number} archiválva.`, 'ok');
      return done;
    } catch (err) { ui.toast(err.message, 'error'); return null; }
  };

  // The article typed or scanned into a desktop line form when nothing was picked from the list (a
  // scanner sends Enter before the list shows): an exact code first, else a search with one hit.
  FL.productFromText = async (clientId, text) => {
    const t = String(text || '').trim();
    if (!t) return null;
    const exact = (await api.get('/api/products/find', { client_id: clientId, code: t })).items;
    if (exact.length) return exact[0];
    const { items } = await api.get('/api/products/find', { client_id: clientId, q: t });
    return items.length === 1 ? items[0] : null;
  };

  // Új átvétel from the desktop (the taskbar): the same start as ÁT2, with the lines (ÁT4) in the
  // same form if the delivery note is at hand; then the receipt page, where ÁT6 shows what to check
  // (a broken unit to point out, a discrepancy to record) and more lines can follow.
  FL.actions = FL.actions || {};
  // A draft (piszkozat) opens in the same dialog: saved without a number, finalized here.
  // A packaging supplier is in the partner list too (for those who store packaging): its delivery
  // is packaging, its rows those of Új betárolás (FL.packagingEntry), and the BT is stored at once.
  FL.actions.newReceipt = async (draft = null) => {
    const data = (draft && draft.data) || {};
    const [partners, draftClient] = await Promise.all([ui.clientOptions('all'), draft && draft.client_id ? api.get(`/api/clients/${draft.client_id}`).catch(() => null) : null]);
    const entry = !draft && FL.can('putaway.work') && partners.some((o) => o.data.kind === 'packaging') ? await FL.packagingEntry().catch(() => null) : null;
    const clients = entry ? partners : partners.filter((o) => o.data.kind !== 'packaging');
    const supplierOf = (id) => !!entry && clients.some((o) => String(o.value) === String(id) && o.data.kind === 'packaging');
    const units = Object.entries(FL.state.meta.unitTypes);
    const MODE_UNIT = { pallet: 'pallet', box: 'box', piece: 'piece' };
    const blank = () => ({ product: null, text: '', unit_type: '', qty: '', note_qty: '', unit_size: '', lot: '', expiry: '', serial: '' });
    const lines = Array.isArray(data.lines) && data.lines.length ? data.lines.map((l) => ({ ...blank(), ...l })) : [blank()];
    let client = draftClient; // the chosen client: its LOT / expiry / serial switches
    const fullSize = (l) => (l.product ? (l.unit_type === 'pallet' ? l.product.pallet_qty : l.unit_type === 'box' ? l.product.box_qty : null) : null);
    const sizeNeeded = (l) => l.unit_type && l.unit_type !== 'piece' && l.product && !fullSize(l);
    const track = () => [client && client.track_lot && ['lot', 'LOT', 'text'], client && client.track_expiry && ['expiry', 'Lejárat', 'date'],
      client && client.track_serial && ['serial', 'Sorozatszám', 'text']].filter(Boolean);
    // the lines as a table: a row per delivery note line, the inputs in the cells (the labels stay for
    // screen readers); the article search opens its list over the rows below
    const head = () => html`<tr><th class="et-n">#</th><th>Cikk</th><th class="rc-unit">Egység</th><th class="num rc-qty">Egységek</th>
      <th class="num rc-note">Szállítólevél (db)</th><th class="num rc-size">Db / egység</th>${track().map(([k, t]) => html`<th class="rc-${k}">${t}</th>`)}<th class="et-del"></th></tr>`;
    const row = (l, i) => html`<tr data-i="${i}">
      <td class="et-n muted">${i + 1}.</td>
      <td>${ui.field({ name: `p_${i}`, label: 'Cikk', type: 'search', value: l.text, placeholder: client ? 'Cikkszám, név vagy vonalkód' : 'Előbb válassz ügyfelet' })}</td>
      <td>${ui.field({ name: `u_${i}`, label: 'Egység', type: 'select', value: l.unit_type, placeholder: 'Válassz', options: units })}</td>
      <td>${ui.field({ name: `q_${i}`, label: 'Egységek', type: 'number', int: true, min: 1, value: l.qty })}</td>
      <td>${ui.field({ name: `n_${i}`, label: 'Szállítólevél (db)', type: 'number', int: true, min: 0, value: l.note_qty })}</td>
      ${sizeNeeded(l) ? html`<td>${ui.field({ name: `s_${i}`, label: 'Db / egység', type: 'number', int: true, min: 1, value: l.unit_size, placeholder: 'kötelező' })}</td>`
    : html`<td class="num et-fixed muted">${fullSize(l) ? fmt.int(fullSize(l)) : '-'}</td>`}
      ${track().map(([k, t, type]) => html`<td>${ui.field({ name: `${k}_${i}`, label: t, type, value: l[k] })}</td>`)}
      <td><button class="btn btn--ghost btn--icon" type="button" data-drop="${i}" aria-label="Sor törlése" ${lines.length === 1 ? 'disabled' : ''}>${FL.icon('trash')}</button></td>
    </tr>`;
    // the draft's content: the header as typed, the lines with something in them
    const collect = (form) => {
      if (supplierOf(form.client_id.value)) throw new FL.ApiError(400, 'bad_request', 'Beszállítónál nincs piszkozat: a csomagolóanyag a Betárolással egyből a helyére kerül.', { client_id: 'Beszállító.' });
      if (dlg.keep) dlg.keep();
      const used = lines.filter((l) => l.text.trim() || l.qty || l.note_qty);
      return { client_id: form.client_id.value, data: { delivery_note: form.delivery_note.value.trim(), carrier_name: form.carrier_name.value.trim(), plate: form.plate.value.trim(), lines: used } };
    };
    const dlg = ui.dialog({
      title: draft ? 'Átvétel piszkozat' : 'Új átvétel',
      size: 'xwide',
      submitLabel: 'Véglegesítés',
      footNote: 'Sorszámot (AT-...) a véglegesítéskor kap; addig piszkozatként menthető és törölhető.',
      actions: ui.draftActions({ kind: 'receipt', draft, collect }),
      body: html`<div class="form-grid">
          ${ui.field({ name: 'client_id', label: entry ? 'Partner' : 'Ügyfél', type: 'select', required: true, placeholder: 'Válassz', options: clients, value: draft ? draft.client_id : '' })}
          ${ui.field({ name: 'delivery_note', label: 'Szállítólevél / CMR szám', required: true, value: data.delivery_note || '' })}
          ${ui.field({ name: 'carrier_name', label: 'Fuvarozó', optional: true, value: data.carrier_name || '' })}
          ${ui.field({ name: 'plate', label: 'Rendszám', optional: true, value: data.plate || '' })}
        </div>
        <div data-goods>
          <h3>Tételek</h3>
          <p class="small muted">A szállítólevél tételei (ÁT4): cikk, egység (raklap, doboz, darab), hány egység jött, és a szállítólevél szerinti darabszám. Üresen is indítható, a tételek az átvétel oldalán is rögzíthetők. Ami nincs a cikktörzsben, azt az átvétel oldalán, fotóval rögzítsd.</p>
          <div class="entry-lines" data-lines></div>
          <button class="btn" type="button" data-add>${FL.icon('plus')}Új sor</button>
        </div>
        ${entry ? html`<div data-supplier hidden>${entry.body}</div>` : ''}`,
      onOpen: (api2) => {
        const form = api2.form;
        const box = form.querySelector('[data-lines]');
        // the values typed so far, before a redraw
        const keep = () => lines.forEach((l, i) => {
          const val = (n) => (form.elements[n] ? form.elements[n].value : '');
          l.text = val(`p_${i}`); l.unit_type = val(`u_${i}`); l.qty = val(`q_${i}`); l.note_qty = val(`n_${i}`); l.unit_size = val(`s_${i}`) || l.unit_size;
          for (const [k] of track()) l[k] = val(`${k}_${i}`);
        });
        const draw = (focus) => {
          box.innerHTML = String(html`<table class="table entry-table"><thead>${head()}</thead><tbody>${lines.map(row)}</tbody></table>`);
          lines.forEach((l, i) => {
            const input = box.querySelector(`[name="p_${i}"]`);
            input.disabled = !client;
            ui.autocomplete(input, {
              source: async (q) => (client ? (await api.get('/api/products/find', { client_id: client.id, q })).items : []),
              label: (p) => `${p.sku} ${p.name}`,
              sub: (p) => [p.codes, p.pallet_qty && `raklap ${fmt.int(p.pallet_qty)} db`, p.box_qty && `doboz ${fmt.int(p.box_qty)} db`].filter(Boolean).join(' · '),
              onSelect: (p) => {
                keep();
                l.product = p; l.text = `${p.sku} ${p.name}`;
                if (!l.unit_type) l.unit_type = MODE_UNIT[p.storage_mode] || '';
                draw(`[name="${l.unit_type ? 'q' : 'u'}_${i}"]`);
              },
            });
            input.addEventListener('input', () => { if (l.product) { l.product = null; } });
            box.querySelector(`[name="u_${i}"]`).addEventListener('change', () => { keep(); draw(`[name="q_${i}"]`); });
          });
          box.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', () => { keep(); lines.splice(Number(b.dataset.drop), 1); draw(); }));
          if (focus) { const el = box.querySelector(focus); if (el) el.focus(); }
        };
        // a supplier: its packaging rows instead of the receipt's header and lines
        const side = () => {
          const supplier = supplierOf(form.client_id.value);
          for (const n of ['delivery_note', 'carrier_name', 'plate']) form.elements[n].closest('.field').hidden = supplier;
          form.querySelector('[data-goods]').hidden = supplier;
          if (entry) form.querySelector('[data-supplier]').hidden = !supplier;
          const submit = form.querySelector('[type="submit"]');
          if (submit) submit.textContent = supplier ? 'Betárolás' : 'Véglegesítés';
          for (const b of form.querySelectorAll('[data-dlg-act="draft-save"], .dialog__foot .muted')) b.hidden = supplier;
        };
        form.client_id.addEventListener('change', async (e) => {
          keep();
          client = e.target.value && !supplierOf(e.target.value) ? await api.get(`/api/clients/${e.target.value}`) : null;
          lines.forEach((l) => { l.product = null; l.text = ''; l.unit_size = ''; });
          draw();
          side();
        });
        if (entry) entry.mount(form.querySelector('[data-supplier]'));
        form.querySelector('[data-add]').addEventListener('click', () => { keep(); lines.push(blank()); draw(`[name="p_${lines.length - 1}"]`); });
        api2.keep = keep;
        draw();
      },
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        if (supplierOf(v.client_id)) {
          const made = await entry.post(v.client_id);
          ui.toast(`${made.number} betárolva.`, 'ok');
          return { putaway: made.id };
        }
        if (dlg.keep) dlg.keep();
        // the lines filled in, checked before the receipt is made
        const fields = {};
        const todo = [];
        if (!client) throw new FL.ApiError(400, 'bad_request', 'Válassz ügyfelet.', { client_id: 'Válassz ügyfelet.' });
        for (const [i, l] of lines.entries()) {
          if (!l.text.trim() && !l.qty && !l.note_qty) continue;
          if (!l.product && l.text.trim()) l.product = await FL.productFromText(client.id, l.text);
          if (!l.product) { fields[`p_${i}`] = 'Válassz cikket a listából.'; continue; }
          if (!l.unit_type) fields[`u_${i}`] = 'Kötelező.';
          if (!(Number(l.qty) >= 1)) fields[`q_${i}`] = 'Kötelező.';
          if (l.note_qty === '') fields[`n_${i}`] = 'Kötelező.';
          if (sizeNeeded(l) && !(Number(l.unit_size) >= 1)) fields[`s_${i}`] = 'Kötelező.';
          for (const [k] of track()) if (!l[k]) fields[`${k}_${i}`] = 'Kötelező.';
          todo.push(l);
        }
        if (Object.keys(fields).length) {
          const extra = [Object.keys(fields).some((k) => k.startsWith('s_')) && 'a cikktörzsben nincs megadva, hány darab van egy teli egységben', track().length && `ennél az ügyfélnél kötelező: ${track().map(([, t]) => t).join(', ')}`].filter(Boolean);
          throw new FL.ApiError(400, 'bad_request', `Ellenőrizd a megjelölt tételeket${extra.length ? ` (${extra.join('; ')})` : ''}.`, fields);
        }
        let rc = await api.post('/api/receipts', { client_id: Number(v.client_id) || null, delivery_note: v.delivery_note, carrier_name: v.carrier_name || '', plate: v.plate || '', draft_id: draft ? draft.id : null });
        let saved = 0;
        try {
          for (const l of todo) {
            rc = await api.post(`/api/receipts/${rc.id}/lines`, {
              product_id: l.product.id, unit_type: l.unit_type, qty: Number(l.qty), note_qty: Number(l.note_qty),
              unit_size: sizeNeeded(l) ? Number(l.unit_size) : null, lot: l.lot || '', expiry: l.expiry || null, serial: l.serial || '',
            });
            saved++;
          }
        } catch (err) {
          // the receipt is there: the rest of the lines go on its page
          ui.toast(`${rc.number} elindult, ${saved} tétel rögzítve. A(z) ${saved + 1}. sor nem ment át: ${err.message}`, 'error');
          return rc;
        }
        const checks = (rc.checks || []).filter((c) => c.state === 'broken' || (c.state === 'mismatch' && !c.has_issue)).length;
        ui.toast(saved ? `${rc.number} elindult, ${saved} tétel rögzítve.${checks ? ` ${checks} cikknél ellenőrizd az eltérést (ÁT6).` : ''}` : `${rc.number} elindult: rögzítsd a tételeket.`, checks ? 'info' : 'ok');
        return rc;
      },
    });
    // the page opens once the dialog is gone, so its article field can take the focus
    const rc = await dlg.done;
    if (rc && rc.putaway) FL.go(`#/betarolas/${rc.putaway}`);
    else if (rc && rc.draft) ui.afterDraft(BASE);
    else if (rc && rc.id) FL.go(`${BASE}/${rc.id}`);
    else if (draft) history.replaceState(null, '', BASE);
  };

  async function detail(root, id) {
    let rc = await api.get(`/api/receipts/${id}`);
    const lead = FL.isLead();
    const issueTypes = FL.state.meta.issueTypes;
    // staff can work an open receipt from the desktop too: lines (ÁT4), the check (ÁT6),
    // discrepancies (ÁT7), quarantine, closing (ÁT8)
    const editable = () => rc.status !== 'closed' && STAFF.includes(FL.role());
    const lineCols = () => [
      { key: 'name', label: 'Cikk', render: (l) => lineName(l) },
      { key: 'qty', label: 'Mennyiség', align: 'num', render: (l) => lineQty(l) },
      { key: 'note_qty', label: 'Szállítólevél', align: 'num', render: (l) => (l.note_qty == null ? '' : `${fmt.int(l.note_qty)} db`) },
      { key: 'check', label: 'Ellenőrzés (ÁT6)', render: (l) => {
        const c = checkOf(rc, l);
        return c && editable() && c.state !== 'ok' ? html`<button class="link-btn" type="button" data-action="check" data-product="${l.product_id}">${checkChip(c)}</button>` : checkChip(c);
      } },
      ...(rc.track_lot ? [{ key: 'lot', label: 'LOT' }] : []),
      ...(rc.track_expiry ? [{ key: 'expiry', label: 'Lejárat', render: (l) => fmt.date(l.expiry) }] : []),
      ...(rc.track_serial ? [{ key: 'serial', label: 'Sorozatszám' }] : []),
      { key: 'status', label: 'Állapot', render: (l) => FL.status('receipt_line', l.status) },
      { key: 'photos', label: 'Fotó', render: (l) => thumbs(l.photos) },
      { key: 'created_by_name', label: 'Rögzítette' },
      ...(lead || editable() ? [{ key: 'act', label: '', cls: 'w-actions', render: (l) => html`
        ${lead && l.status === 'pending' ? html`<button class="btn btn--sm" type="button" data-action="resolve" data-id="${l.id}">${FL.icon('link-simple')}Cikk hozzárendelése</button>` : ''}
        ${editable() ? html`<button class="btn btn--sm" type="button" data-action="issue" data-id="${l.id}">Eltérés</button>
          <button class="btn btn--sm btn--ghost btn--icon" type="button" data-action="del" data-id="${l.id}" aria-label="Tétel törlése">${FL.icon('trash')}</button>` : ''}` }] : []),
    ];
    const issueCols = () => [
      { key: 'name', label: 'Cikk', render: (i) => (i.sku ? `${i.sku} ${i.name}` : 'Függőben') },
      { key: 'type', label: 'Típus', render: (i) => issueTypes[i.type] || i.type },
      { key: 'qty', label: 'Mennyiség', align: 'num', render: (i) => `${fmt.int(i.qty)} db` },
      { key: 'description', label: 'Leírás' },
      { key: 'quarantine_location', label: 'Karantén', render: (i) => (i.quarantine_location ? html`${i.quarantine_location} ${FL.status('stock', i.quarantine_status)}
        ${editable() && i.quarantine_status === 'to_quarantine' ? html` <button class="btn btn--sm" type="button" data-action="quarantine" data-id="${i.id}">Karantén helyen</button>` : ''}` : '') },
      { key: 'photos', label: 'Fotó', render: (i) => thumbs(i.photos) },
    ];
    const doc = (docId, label) => (docId ? html`<a href="${photoUrl(docId)}" target="_blank" rel="noopener">${label}</a>` : '');
    const draw = (focus) => {
      const edit = editable();
      // a redraw (new line, new issue) keeps the open tab
      const open = root.querySelector('[data-tabs] [role="tab"][aria-selected="true"]');
      const tab = open ? open.id.replace(/^tab-/, '') : 'lines';
      root.innerHTML = String(html`
        ${ui.pageHead({ title: `${rc.number} · ${rc.client_name}`, crumb: { href: BASE, label: 'Átvételek' },
          actions: edit ? html`<button class="btn" type="button" data-action="add-line">${FL.icon('plus')}Tétel rögzítése</button>
            ${rc.lines.length || rc.issues.length ? html`<button class="btn btn--primary" type="button" data-action="close">${FL.icon('check-circle')}Lezárás</button>`
              : FL.can('receipts.archive') ? html`<button class="btn" type="button" data-action="archive">${FL.icon('archive')}Archiválás</button>` : ''}` : '' })}
        <section class="panel">${ui.facts([
          { label: 'Állapot', value: FL.status('receipt', rc.archived_at ? 'archived' : rc.status) },
          { label: 'Szállítólevél / CMR', value: rc.delivery_note },
          { label: 'Fuvarozó', value: rc.carrier_name || '-' },
          { label: 'Rendszám', value: rc.plate || '-' },
          { label: 'Érkezett', value: fmt.dateTime(rc.created_at) },
          { label: 'Átvevő', value: rc.created_by_name || '-' },
          rc.archived_at ? { label: 'Archiválva', value: `${fmt.dateTime(rc.archived_at)}${rc.archived_by_name ? ` (${rc.archived_by_name})` : ''}` }
            : { label: 'Lezárva', value: rc.closed_at ? fmt.dateTime(rc.closed_at) : '-' },
          { label: 'Jegyzőkönyv', value: rc.protocol_number ? html`${doc(rc.protocol_id, `${rc.protocol_number} (PDF)`)} ${FL.status('protocol', rc.protocol_status)}` : (edit ? 'Eltérésnél a lezáráskor készül' : 'Nincs (eltérés nélkül)') },
          ...(rc.putaways && rc.putaways.length && FL.role() !== 'client' ? [{ label: 'Betárolás', value: FL.putawayLinks(rc.putaways) }] : []),
          ...(rc.warehouse_signature_id ? [{ label: 'Aláírások', value: html`${doc(rc.warehouse_signature_id, 'Raktáros')}${rc.driver_signature_id ? html`, ${doc(rc.driver_signature_id, 'Sofőr')}` : ', a sofőr megtagadta'}` }] : []),
        ])}</section>
        ${ui.tabPanels([
          { key: 'lines', label: 'Tételek', count: rc.lines.length, body: ui.table({ caption: 'Tételek', rows: rc.lines, columns: lineCols(), empty: 'Nincs rögzített tétel.' }) },
          { key: 'issues', label: 'Eltérések', count: rc.issues.length, body: ui.table({ caption: 'Eltérések', rows: rc.issues, columns: issueCols(), empty: 'Eltérés nem volt.' }) },
        ], 'Az átvétel listái', { active: tab })}`);
      if (focus) { const el = root.querySelector(focus); if (el) el.focus(); }
    };
    const refresh = async () => { rc = await api.get(`/api/receipts/${rc.id}`); draw(); };

    // ÁT4 in a dialog that stays open for the next line. The ÁT6 check of a line (the broken unit,
    // a discrepancy) opens on top of it and comes back to the article field.
    const lineDialog = () => {
      let product = null; // the article chosen
      let form;
      const sizeMissing = (unit) => product && ((unit === 'pallet' && !product.pallet_qty) || (unit === 'box' && !product.box_qty));
      const showSize = () => { form.unit_size.closest('.field').hidden = !sizeMissing(form.unit_type.value); };
      const pick = (p) => { product = p; form.product.value = `${p.sku} ${p.name}`; showSize(); form.unit_type.focus(); };
      const said = (text) => { form.querySelector('[data-last]').innerHTML = String(ui.notice(text, 'ok')); };
      return ui.dialog({
        title: 'Tétel rögzítése',
        submitLabel: 'Hozzáadás',
        cancelLabel: 'Bezárás',
        actions: [{ key: 'new-product', label: 'Új cikk felvétele', icon: 'plus', left: true, run: () => { FL.newProduct({ id: rc.client_id, name: rc.client_name }, pick); return false; } }],
        body: html`<div data-last role="status"></div>
          <div class="form-grid">
            ${ui.field({ name: 'product', id: 'rc-p', label: 'Cikk', type: 'search', placeholder: 'Cikkszám, név vagy vonalkód', required: true, span: 'all', hint: 'Vonalkódolvasóval is beolvashatod.' })}
            ${ui.field({ name: 'unit_type', label: 'Egység', type: 'select', required: true, placeholder: 'Válassz', options: Object.entries(FL.state.meta.unitTypes) })}
            ${ui.field({ name: 'qty', label: 'Egységek száma', type: 'number', int: true, min: 1, required: true })}
            ${ui.field({ name: 'note_qty', label: 'Szállítólevél szerint (db)', type: 'number', int: true, min: 0, required: true })}
            ${ui.field({ name: 'unit_size', label: 'Db egy teli egységben', type: 'number', int: true, min: 1, hint: 'A cikktörzsben nincs megadva.' })}
            ${rc.track_lot ? ui.field({ name: 'lot', label: 'LOT', required: true }) : ''}
            ${rc.track_expiry ? ui.field({ name: 'expiry', label: 'Lejárat', type: 'date', required: true }) : ''}
            ${rc.track_serial ? ui.field({ name: 'serial', label: 'Sorozatszám', required: true }) : ''}
          </div>
          <p class="muted small">A szállítólevél szerinti darabszám a cikk teljes darabszáma, ha több sorban jön (pl. doboz és darab).</p>`,
        onOpen: (dlg) => {
          form = dlg.form;
          ui.autocomplete(form.product, {
            source: async (q) => (await api.get('/api/products/find', { client_id: rc.client_id, q })).items,
            label: (p) => `${p.sku} ${p.name}`,
            sub: (p) => [p.codes, p.pallet_qty && `raklap ${fmt.int(p.pallet_qty)} db`, p.box_qty && `doboz ${fmt.int(p.box_qty)} db`].filter(Boolean).join(' · '),
            onSelect: pick,
          });
          form.product.addEventListener('input', () => { product = null; showSize(); });
          form.unit_type.addEventListener('change', showSize);
          showSize();
        },
        onSubmit: async (f) => {
          const v = ui.formValues(f);
          if (!product) product = await FL.productFromText(rc.client_id, v.product);
          if (!product) throw Object.assign(new Error('Válassz cikket a listából.'), { fields: { product: 'Válassz a listából.' } });
          rc = await api.post(`/api/receipts/${rc.id}/lines`, {
            product_id: product.id, unit_type: v.unit_type, qty: v.qty, note_qty: v.note_qty ?? null,
            unit_size: sizeMissing(v.unit_type) ? v.unit_size ?? null : null, lot: v.lot || '', expiry: v.expiry || null, serial: v.serial || '',
          });
          const added = rc.lines[rc.lines.length - 1];
          draw();
          // empty for the next line
          product = null;
          for (const el of f.querySelectorAll('.dialog__body input, .dialog__body select')) el.value = '';
          showSize();
          const next = afterLine(added, said);
          if (next) next.done.then(() => f.product.focus());
          else f.product.focus();
          return false;
        },
      });
    };

    // ÁT6 right after a line: the one broken unit to point out, or a discrepancy to record
    const afterLine = (added, said) => {
      const c = checkOf(rc, added);
      if (c && c.state === 'broken') return brokenDialog(c);
      if (c && c.state === 'mismatch' && !c.has_issue) return issueDialog(rc.lines.find((l) => l.id === c.line_ids[c.line_ids.length - 1]), c);
      said(`Rögzítve: ${lineName(added)}, ${lineQty(added)}${c && c.state === 'ok' ? `. Egyezik a szállítólevéllel (${fmt.int(c.note_qty)} db).` : '.'}`);
      return null;
    };

    const brokenDialog = (c) => {
      let next = null; // "not this": the discrepancy dialog instead
      const opts = c.broken.candidates.flatMap((x) => {
        const l = rc.lines.find((y) => y.id === x.line_id);
        return Array.from({ length: x.units }, (_, k) => [`${x.line_id}:${k + 1}`, `${k + 1}. ${unitLabel(x.unit_type).toLowerCase()}${l ? ` (${lineQty(l)} sorból)` : ''}, benne ${fmt.int(x.qty)} db`]);
      });
      const dlg = ui.dialog({
        title: 'Bontott egység (ÁT6)',
        submitLabel: 'Ez a bontott',
        body: html`<p><b>${c.sku} ${c.name}</b></p>
          <p>A szállítólevél szerint ${fmt.int(c.note_qty)} db, a teli egységekből ${fmt.int(c.full_qty)} db lenne: <b>egy bontott egység, ${fmt.int(c.broken.qty)} db</b>.</p>
          ${ui.field({ name: 'unit', label: 'Melyik egység a bontott?', type: 'select', required: true, placeholder: 'Válassz', options: opts })}
          <p><button class="link-btn" type="button" data-to-issue>Nem ez a helyzet: eltérés rögzítése</button></p>`,
        onOpen: (dlg) => {
          dlg.form.querySelector('[data-to-issue]').addEventListener('click', () => {
            next = rc.lines.find((l) => l.id === c.line_ids[c.line_ids.length - 1]);
            dlg.close();
          });
        },
        onSubmit: async (form) => {
          const [lineId, no] = form.unit.value.split(':').map(Number);
          if (!lineId) throw Object.assign(new Error('Válaszd ki a bontott egységet.'), { fields: { unit: 'Kötelező.' } });
          rc = await api.post(`/api/receipts/${rc.id}/lines/${lineId}/broken`, { no });
          ui.toast(`Rögzítve: a(z) ${no}. egység bontott. A címkéjén ez áll majd.`, 'ok');
          draw();
        },
      });
      // the discrepancy dialog opens once this one is gone; done waits for both
      return { done: dlg.done.then(() => (next ? issueDialog(next, null).done : null)) };
    };

    const issueDialog = (line, c) => ui.dialog({
      title: 'Eltérés (ÁT7)',
      submitLabel: 'Eltérés rögzítése',
      body: html`${c ? ui.notice(`A szállítólevél szerint ${fmt.int(c.note_qty)} db, a beírt egységekből ${fmt.int(c.full_qty)} db jön ki. Rögzítsd a valós helyzetet eltérésként; jegyzőkönyv készül.`, 'warn') : ''}
        <p><b>${lineName(line)}</b> · ${lineQty(line)}${tracking(line) ? ` · ${tracking(line)}` : ''}</p>
        ${ui.field({ name: 'type', label: 'Típus', type: 'select', required: true, placeholder: 'Válassz', options: Object.entries(issueTypes) })}
        ${ui.field({ name: 'qty', label: 'Mennyiség (db)', type: 'number', int: true, min: 0, required: true })}
        ${ui.field({ name: 'description', label: 'Leírás', type: 'textarea', rows: 3, optional: true })}
        ${FL.hh.photoField({ name: 'photo_ids', label: 'Fotó', hint: 'Sérült árunál kötelező.' })}`,
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        const input = form.querySelector('[name="photo_ids"]');
        if (v.type === 'damaged' && !input.files.length) throw Object.assign(new Error('Sérült árunál a fotó kötelező.'), { fields: { photo_ids: 'Fotó kötelező.' } });
        const photoIds = await FL.hh.uploadPhotos(input, rc.client_id);
        rc = await api.post(`/api/receipts/${rc.id}/issues`, { line_id: line.id, type: v.type, qty: v.qty, description: v.description, photo_ids: photoIds });
        ui.toast(rc.quarantine ? `Eltérés rögzítve. Vidd a sérült árut ide: ${rc.quarantine.location}.` : 'Eltérés rögzítve.', 'ok');
        draw();
      },
    });

    // ÁT8: without a discrepancy just a confirmation; with one the protocol and two signatures
    const closeReceipt = async () => {
      const done = (r) => {
        rc = r;
        ui.toast(`${rc.number} lezárva${rc.protocol_number ? `, jegyzőkönyv: ${rc.protocol_number}` : ''}. Az értesítő elkészült az ügyfélnek, a tételek a betárolási listára kerültek.`, 'ok');
        draw();
      };
      if (!rc.issues.length) {
        if (!(await ui.confirm({ title: 'Átvétel lezárása', text: `${rc.lines.length} tétel. Eltérés nem volt, jegyzőkönyv nem készül. Írd alá a papír szállítólevelet / CMR-t.`, confirmLabel: 'Lezárás' }))) return;
        try { done(await api.post(`/api/receipts/${rc.id}/close`, {})); } catch (err) { ui.toast(err.message, 'error'); }
        return;
      }
      const pads = {};
      ui.dialog({
        title: 'Lezárás jegyzőkönyvvel (ÁT8)',
        submitLabel: 'Lezárás',
        body: html`<p>${rc.issues.length} eltérés: jegyzőkönyv készül, a raktáros és a sofőr aláírásával.</p>
          <div class="field"><label>Raktáros aláírása</label><canvas class="hh-sign" data-sign="warehouse" aria-label="Raktáros aláírása"></canvas>
            <button class="link-btn" type="button" data-clear="warehouse">Törlés</button></div>
          <div class="field" data-driver><label>Sofőr aláírása</label><canvas class="hh-sign" data-sign="driver" aria-label="Sofőr aláírása"></canvas>
            <button class="link-btn" type="button" data-clear="driver">Törlés</button></div>
          ${ui.field({ name: 'driver_refused', label: 'A sofőr megtagadta az aláírást', type: 'checkbox' })}`,
        onOpen: (dlg) => {
          dlg.form.querySelectorAll('[data-sign]').forEach((cv) => { pads[cv.dataset.sign] = FL.hh.signature(cv); });
          dlg.form.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => pads[b.dataset.clear].clear()));
          dlg.form.driver_refused.addEventListener('change', (e) => { dlg.form.querySelector('[data-driver]').hidden = e.target.checked; });
        },
        onSubmit: async (form) => {
          const refused = form.driver_refused.checked;
          if (pads.warehouse.empty) throw new Error('A raktárosnak alá kell írnia a jegyzőkönyvet.');
          if (!refused && pads.driver.empty) throw new Error('Kell a sofőr aláírása, vagy jelöld, hogy megtagadta.');
          done(await api.post(`/api/receipts/${rc.id}/close`, {
            warehouse_signature: pads.warehouse.jpeg(), driver_refused: refused, ...(refused ? {} : { driver_signature: pads.driver.jpeg() }),
          }));
        },
      });
    };

    ui.bind(root, {
      close: closeReceipt,
      archive: async () => { const done = await FL.archiveReceipt(rc); if (done) { rc = done; draw(); } },
      check: (el) => {
        const c = (rc.checks || []).find((x) => x.product_id === Number(el.dataset.product));
        if (!c) return;
        if (c.state === 'broken') brokenDialog(c);
        else if (c.state === 'mismatch') issueDialog(rc.lines.find((l) => l.id === c.line_ids[c.line_ids.length - 1]), c);
        else if (c.state === 'broken_confirmed') ui.toast(`${c.sku}: a bontott egység ${brokenText(c)}. Ha nem ez, válaszd ki újra.`, 'info');
      },
      issue: (el) => issueDialog(rc.lines.find((l) => l.id === Number(el.dataset.id)), null),
      del: async (el) => {
        const l = rc.lines.find((x) => x.id === Number(el.dataset.id));
        if (!(await ui.confirm({ title: 'Tétel törlése', text: `${lineName(l)}, ${lineQty(l)}. Biztosan törlöd?`, confirmLabel: 'Törlés', tone: 'danger' }))) return;
        try { rc = await api.del(`/api/receipts/${rc.id}/lines/${l.id}`); draw(); } catch (err) { ui.toast(err.message, 'error'); }
      },
      quarantine: (el) => {
        const i = rc.issues.find((x) => x.id === Number(el.dataset.id));
        ui.dialog({
          title: 'Karantén hely',
          size: 'narrow',
          submitLabel: 'A helyén van',
          body: html`<p>Vidd a sérült árut (${i.sku}, ${fmt.int(i.qty)} db) erre a helyre, és olvasd be vagy írd be a hely kódját:</p><p class="mono"><b>${i.quarantine_location}</b></p>
            ${ui.field({ name: 'code', label: 'Karantén hely kódja', required: true })}`,
          onSubmit: async (form) => {
            const r = await api.post(`/api/stock/${i.stock_id}/quarantine`, { code: form.code.value });
            ui.toast(`A sérült áru a karantén helyen van: ${r.location}.`, 'ok');
            await refresh();
          },
        });
      },
      'add-line': () => lineDialog(),
      resolve: (el) => {
        const l = rc.lines.find((x) => x.id === Number(el.dataset.id));
        let chosen = null;
        ui.dialog({
          title: 'Cikk hozzárendelése',
          submitLabel: 'Hozzárendelés',
          body: html`<p>${l.pending_text}: ${lineQty(l)}</p>${thumbs(l.photos)}
            ${ui.field({ name: 'q', label: 'Cikk (név, cikkszám vagy kód)', type: 'search', required: true, hint: 'Ha még nincs a cikktörzsben, előbb vedd fel a Törzsadatok > Cikkek alatt (súllyal együtt).' })}`,
          onOpen: (dlg) => {
            ui.autocomplete(dlg.form.q, {
              source: async (q) => (await api.get('/api/products/find', { client_id: rc.client_id, q })).items,
              label: (p) => `${p.sku} ${p.name}`,
              sub: (p) => p.codes || '',
              onSelect: (p) => { chosen = p; dlg.form.q.value = `${p.sku} ${p.name}`; },
            });
          },
          onSubmit: async () => {
            if (!chosen) throw Object.assign(new Error('Válassz cikket a listából.'), { fields: { q: 'Válassz a listából.' } });
            await api.post(`/api/receipt-lines/${l.id}/resolve`, { product_id: chosen.id });
            ui.toast(`A tétel cikke: ${chosen.sku}.`, 'ok');
            await refresh();
          },
        });
      },
    });
    draw();
    // a receipt without lines yet: its first line straight away
    if (editable() && !rc.lines.length) lineDialog();
    return null;
  }

  FL.view('receipts', {
    render(root, ctx) {
      const [id] = ctx.params;
      return id ? detail(root, Number(id)) : list(root, ctx);
    },
  });
})();
