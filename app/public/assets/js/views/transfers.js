/* Áttár (docs/specifikacio.md 6., ÁTT3-ÁTT7: the tasks still open from before; the pick face is not
   replenished any more, no new task is made) and Szabad áttárolás (7., SZ1-SZ5).
   Kézi eszköz (#/kezi/attar/...): the tasks (urgent first); a task: the source location, the article
   or unit label, the quantity, the pick face (another one needs a confirmation); "less on the
   source" puts it on the shift lead's list and the rest comes from another source.
   Szabad áttárolás (#/kezi/attar/szabad): only with the right; source, article or unit label,
   quantity, target; the rules are checked by the system.
   Asztali nézet (#/attar): the tasks; a task left half done goes back to open. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const HH = '#/kezi/attar';
  const STAFF = ['admin', 'shift_lead', 'operator'];
  const urgentChip = (t) => (t.urgent ? html`<span class="chip" data-tone="danger">Sürgős</span>` : '');

  async function withConfirm(send) {
    try {
      return await send(false);
    } catch (err) {
      if (err.code !== 'needs_confirm') throw err;
      if (!(await ui.confirm({ title: 'Nem a javasolt hely', text: err.message, confirmLabel: 'Igen, ide' }))) return null;
      return send(true);
    }
  }

  async function hhList(root) {
    const { items } = await api.get('/api/transfers');
    const free = FL.state.me.user.free_transfer;
    root.innerHTML = String(FL.hh.step({
      code: 'SZ1', title: 'Áttár', sub: items.length ? 'Szabad áttárolás, és a korábbról nyitva maradt áttár feladatok.' : 'Szabad áttárolás: forráshely, termék vagy egység, mennyiség, célhely.',
      body: html`${free ? html`<a class="btn hh-wide" href="${HH}/szabad">${FL.icon('arrows-left-right')}Szabad áttárolás</a>` : ''}
        ${items.length ? html`<div class="hh-list">${items.map((t) => html`<button class="hh-item" type="button" data-action="open" data-id="${t.id}">
          ${FL.hh.photo(t.photo_id, t.name)}<span><b>${t.sku} ${t.name}</b><small>${t.from_code} → ${t.to_code} · ${fmt.int(t.remaining)} db${t.status === 'in_progress' ? ` · ${t.user_name}` : ''}</small></span>${urgentChip(t)}</button>`)}</div>`
          : ''}`,
    }));
    ui.bind(root, {
      open: (el) => ui.run(el, async () => { await api.post(`/api/transfers/${el.dataset.id}/start`); FL.go(`${HH}/${el.dataset.id}`); }),
    });
    return null;
  }

  async function hhTask(root, id) {
    let t = await api.get(`/api/transfers/${id}`);
    let phase = 'source';
    let qty = null;
    let short = false;
    const draw = () => {
      if (!['in_progress'].includes(t.status)) { ui.toast(t.status === 'short' ? 'A feladat hiánnyal lezárult.' : 'A feladat kész.', t.status === 'short' ? 'info' : 'ok'); FL.go(HH); return; }
      const titles = { source: 'Menj a forráshelyre', product: 'Szkenneld a terméket', qty: 'Mennyiség', target: 'Tedd a kispolcra' };
      root.innerHTML = String(FL.hh.step({
        code: `${t.number}${phase === 'target' ? ' · ÁTT7' : ' · ÁTT4'}`, title: titles[phase],
        body: html`<div class="hh-card hh-card--target">${urgentChip(t)}
            <div class="hh-row"><span class="muted">Honnan</span><span class="muted">Hova</span></div>
            <div class="hh-row"><b class="hh-big">${t.from_code}</b><b class="hh-big">${t.to_code}</b></div>
            <div class="hh-prod">${FL.hh.photo(t.photo_id, t.name)}<span><b>${t.name}</b><span class="muted">${t.sku}</span></span></div>
            <div class="hh-row"><span>Áttárolandó</span><b class="hh-big">${fmt.int(t.remaining)} db</b></div></div>
          ${phase === 'qty' ? html`<form class="hh-step" data-qty novalidate>
              ${ui.field({ name: 'qty', label: 'Mennyit viszel? (db)', type: 'number', int: true, min: 0, max: t.remaining, required: true, attrs: 'inputmode="numeric"' })}
              ${ui.field({ name: 'short', label: 'Kevesebb van a forráshelyen, mint amennyit a feladat kér', type: 'checkbox' })}
              <button class="btn btn--primary hh-wide" type="submit">${FL.icon('check')}Tovább</button></form>`
            : html`${FL.hh.scan({ id: 'tt-scan', label: 'Szkennelés', placeholder: phase === 'source' ? 'Forráshely szkennelése' : phase === 'product' ? 'Termék EAN vagy egységcímke' : 'Kispolc szkennelése' })}${FL.hh.msgBox()}`}
          ${phase !== 'source' ? html`<button class="btn" type="button" data-action="restart">${FL.icon('arrow-left')}Újra a forrástól</button>` : ''}`,
      }));
      if (phase === 'qty') {
        const form = root.querySelector('[data-qty]');
        form.qty.focus();
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = ui.formValues(form);
          if (v.qty == null || v.qty < 0 || v.qty > t.remaining) { ui.toast(`0 és ${t.remaining} közötti számot írj.`, 'error'); return; }
          qty = v.qty;
          short = v.short || qty < t.remaining && (await ui.confirm({ title: 'Kevesebb van?', text: `${t.remaining} db helyett ${qty} db van a(z) ${t.from_code} helyen?`, confirmLabel: 'Igen, kevesebb', tone: 'primary' }));
          if (qty === 0) { await move(''); return; }
          phase = 'target';
          draw();
        });
        return;
      }
      FL.hh.bindScan(root, 'tt-scan', async (code) => {
        if (phase === 'source') {
          const r = await api.post(`/api/transfers/${t.id}/source`, { code });
          phase = r.identified ? 'qty' : 'product';
        } else if (phase === 'product') {
          await api.post(`/api/transfers/${t.id}/product`, { code });
          phase = 'qty';
        } else {
          await move(code);
          return;
        }
        draw();
      });
    };
    const move = async (target) => {
      try {
        const r = await withConfirm((confirm) => api.post(`/api/transfers/${t.id}/move`, { qty, target, short, confirm }));
        if (!r) return;
        t = r;
        if (r.next) ui.toast(`A maradék innen jön: ${r.next}. A hiányos hely a műszakvezetőhöz került.`, 'info');
        phase = 'source';
        qty = null;
        short = false;
        draw();
      } catch (err) {
        FL.hh.msg(root, 'error', err.message);
        if (navigator.vibrate) navigator.vibrate(200);
      }
    };
    ui.bind(root, { restart: () => { phase = 'source'; qty = null; short = false; draw(); } });
    draw();
    return null;
  }

  /* ---------------------------------------------------------------- free transfer */
  function hhFree(root) {
    if (!FL.state.me.user.free_transfer) {
      root.innerHTML = String(ui.empty('Szabad áttároláshoz külön jog kell (a műszakvezető állítja be).', 'lock-simple'));
      return null;
    }
    let src = null;
    let pick = null; // { code | product_id, label, unit }
    let qty = null;
    const draw = () => {
      let body;
      if (!src) {
        body = html`${FL.hh.scan({ id: 'sz-scan', label: 'Forráshely', placeholder: 'Forráshely szkennelése' })}${FL.hh.msgBox()}`;
      } else if (!pick) {
        body = html`<div class="hh-card"><b class="hh-big">${src.location.code}</b>${src.stock.length ? src.stock.map((s) => html`<div class="hh-row">
            <span>${s.sku} ${s.name}${s.unit ? ` · ${s.unit}` : ''}${s.status === 'quarantine' ? ' · karantén' : ''}</span><b>${fmt.int(s.qty)} db${s.picking ? ` (${fmt.int(s.picking)} kiszedés alatt)` : ''}</b></div>`)
          : html`<p class="muted">Üres hely.</p>`}</div>
          ${FL.hh.scan({ id: 'sz-scan', label: 'Termék vagy egység', placeholder: 'Termék EAN vagy egységcímke' })}${FL.hh.msgBox()}
          ${src.stock.filter((s) => !s.has_barcode).map((s) => html`<button class="hh-item" type="button" data-action="nobar" data-id="${s.product_id}">${FL.hh.photo(s.photo_id, s.name)}
            <span><b>${s.name}</b><small>${s.sku} · EAN nélkül: ez az</small></span></button>`)}`;
      } else if (!pick.unit && qty == null) {
        body = html`<div class="hh-card"><b>${pick.label}</b><span class="muted">${src.location.code}</span></div>
          <form class="hh-step" data-qty novalidate>${ui.field({ name: 'qty', label: 'Mennyiség (db)', type: 'number', int: true, min: 1, required: true, attrs: 'inputmode="numeric"' })}
          <button class="btn btn--primary hh-wide" type="submit">Tovább</button></form>`;
      } else {
        body = html`<div class="hh-card"><b>${pick.label}${pick.unit ? ' (teljes egység)' : `, ${fmt.int(qty)} db`}</b><span class="muted">${src.location.code} →</span></div>
          ${FL.hh.scan({ id: 'sz-scan', label: 'Célhely', placeholder: 'Célhely szkennelése' })}${FL.hh.msgBox()}`;
      }
      root.innerHTML = String(FL.hh.step({
        code: 'SZ', title: 'Szabad áttárolás', sub: 'Forrás, termék vagy egység, mennyiség, cél. A szabályokat a rendszer ellenőrzi.',
        body: html`${body}${src ? html`<button class="btn" type="button" data-action="reset">${FL.icon('arrow-left')}Elölről</button>` : ''}`,
      }));
      const form = root.querySelector('[data-qty]');
      if (form) {
        form.qty.focus();
        form.addEventListener('submit', (e) => { e.preventDefault(); const v = Number(form.qty.value); if (v > 0) { qty = v; draw(); } });
        return;
      }
      FL.hh.bindScan(root, 'sz-scan', async (code) => {
        if (!src) { src = await api.post('/api/free-transfer/source', { code }); draw(); return; }
        if (!pick) {
          const unit = src.stock.find((x) => x.unit && x.unit.toUpperCase() === code.toUpperCase());
          const item = unit ? null : src.stock.find((x) => String(x.codes || '').split(' ').includes(code));
          if (!unit && !item) throw new Error('Ez a termék vagy egység nincs ezen a helyen.');
          pick = unit ? { code, label: unit.unit, unit: true } : { code, label: `${item.sku} ${item.name}` };
          draw();
          return;
        }
        const r = await api.post('/api/free-transfer/move', { source: src.location.code, code: pick.code || '', product_id: pick.product_id || null, qty: pick.unit ? null : qty, target: code });
        ui.toast(`Áttárolva: ${r.unit || pick.label} ${fmt.int(r.moved)} db, ${r.from} → ${r.to}.`, 'ok');
        src = null; pick = null; qty = null;
        draw();
      });
    };
    ui.bind(root, {
      nobar: (el) => { const s = src.stock.find((x) => x.product_id === Number(el.dataset.id)); pick = { product_id: s.product_id, label: `${s.sku} ${s.name}` }; draw(); },
      reset: () => { src = null; pick = null; qty = null; draw(); },
    });
    draw();
    return null;
  }

  FL.hh.process({
    key: 'attar', label: 'Áttár', icon: 'arrows-left-right', count: 'transfers', order: 70, roles: STAFF,
    render(root, ctx) {
      const [id] = ctx.params;
      if (id === 'szabad') return hhFree(root);
      return id ? hhTask(root, Number(id)) : hhList(root);
    },
  });

  /* ---------------------------------------------------------------- desktop */
  FL.view('transfers', {
    async render(root, ctx) {
      root.classList.add('list-page');
      const { items } = await api.get('/api/transfers', { status: 'active' }); // the closed ones are in Rendeléstörténet
      const columns = [
        { key: 'number', label: 'Feladat', render: (t) => html`<a class="mono" href="#/rendelestortenet/att/${t.id}">${t.number}</a>` },
        { key: 'urgent', label: '', render: (t) => urgentChip(t) },
        { key: 'name', label: 'Cikk', render: (t) => `${t.sku} ${t.name}` },
        { key: 'from_code', label: 'Honnan' },
        { key: 'to_code', label: 'Hova' },
        { key: 'qty', label: 'Mennyiség', align: 'num', render: (t) => `${fmt.int(t.moved_qty)} / ${fmt.int(t.qty)}` },
        { key: 'status', label: 'Állapot', render: (t) => FL.status('transfer', t.status) },
        { key: 'user_name', label: 'Raktáros' },
        { key: 'order_number', label: 'Rendelés' },
        { key: 'created_at', label: 'Készült', render: (t) => fmt.dateTime(t.created_at) },
        { key: 'act', label: '', cls: 'w-actions', render: (t) => (t.status === 'in_progress' ? html`<button class="btn btn--sm" type="button" data-action="reset" data-id="${t.id}">Vissza nyitottra</button>` : '') },
      ];
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Áttárolás', actions: html`<a class="btn" data-tool="closed" href="#/rendelestortenet?type=ATT">${FL.icon('clock-counter-clockwise')}Lezártak</a><button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
        <p class="list-note small muted">A kispolcot a rendszer nem tölti fel: a rendelés FIFO, illetve FEFO szerint bármelyik helyről szedhető. Itt a korábbról nyitva maradt áttár feladatok látszanak; áttárolni a kézi eszközön, a Szabad áttárolással lehet.</p>
        ${ui.table({ caption: 'Áttár feladatok', rows: items, columns, rowHref: (t) => `#/rendelestortenet/att/${t.id}`, empty: 'Nincs nyitott áttár feladat.' })}`);
      ui.bind(root, {
        reset: async (el) => {
          if (!(await ui.confirm({ title: 'Vissza nyitottra', text: 'A félbehagyott feladat újra nyitott lesz, és más is megnyithatja.', confirmLabel: 'Visszaállítás' }))) return;
          await api.post(`/api/transfers/${el.dataset.id}/reset`);
          FL.reload();
        },
        export: () => ui.exportCsv('attar', columns, items),
      });
      return null;
    },
  });
})();
