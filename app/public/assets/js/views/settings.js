/* Beállítások (#/beallitasok/...): Felhasználók (role, the client of a portal user, the
   "Szabad áttárolás" right), Jogosultságok (the roles and their rights as a matrix), Általános (company, 14:00 cut-off, putaway hours, the two buttons of
   VR7, how often the articles come from the webshops, e-mail sending through Mailgun), Kimenő e-mailek (ÁT9, VR8); other files
   add sections with FL.settingsSection. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;
  const BASE = '#/beallitasok';

  async function users(root, ctx) {
    const q = ctx.query.get('q') || '';
    const role = ctx.query.get('role') || '';
    const [{ items }, clients] = await Promise.all([api.get('/api/users', { q, role }), ui.clientOptions()]);
    const { roles, roleBases } = FL.state.meta;
    const isAdmin = FL.role() === 'admin';
    // a role built on the administrator only an administrator gives
    const roleOptions = Object.entries(roles).filter(([k]) => isAdmin || roleBases[k] !== 'admin');
    const columns = [
      { key: 'name', label: 'Név', render: (u) => html`<button class="link-btn" type="button" data-action="edit" data-id="${u.id}">${u.name}</button>` },
      { key: 'email', label: 'E-mail' },
      { key: 'role_name', label: 'Szerepkör' },
      { key: 'client_name', label: 'Ügyfél' },
      { key: 'free_transfer', label: 'Szabad áttárolás', render: (u) => (u.free_transfer ? 'igen' : '') },
      { key: 'last_login_at', label: 'Utolsó belépés', render: (u) => (u.last_login_at ? fmt.dateTime(u.last_login_at) : '') },
      { key: 'active', label: 'Állapot', render: (u) => (!u.active ? 'Letiltva' : u.locked ? 'Zárolva' : u.must_change_password ? 'Jelszócserére vár' : 'Aktív') },
    ];
    const showPassword = (name, password) => ui.dialog({
      title: 'Ideiglenes jelszó',
      size: 'narrow',
      hideSubmit: true,
      cancelLabel: 'Bezárás',
      body: html`<p>${name} ideiglenes jelszava (csak most látszik):</p><p class="hh-big mono">${password}</p>
        <p class="muted">Az első belépéskor sajátot kell beállítania.</p>`,
    });
    const dialog = (u) => ui.dialog({
      title: u ? u.name : 'Új felhasználó',
      submitLabel: 'Mentés',
      body: html`<div class="form-grid">
        ${ui.field({ name: 'name', label: 'Név', required: true, value: u ? u.name : '' })}
        ${ui.field({ name: 'email', label: 'E-mail (belépési név)', type: 'email', required: true, value: u ? u.email : '' })}
        ${ui.field({ name: 'role', label: 'Szerepkör', type: 'select', required: true, value: u ? u.role : 'operator', options: roleOptions })}
        ${ui.field({ name: 'client_id', label: 'Ügyfél (az ügyfélportálon ezt látja)', type: 'select', value: u ? u.client_id : '', placeholder: 'Nincs', options: clients })}
        ${ui.field({ name: 'phone', label: 'Telefon', optional: true, value: u ? u.phone : '' })}
        ${ui.field({ name: 'free_transfer', label: 'Szabad áttárolás joga', type: 'checkbox', value: u ? u.free_transfer : false, span: 'all' })}
        ${ui.field({ name: 'active', label: 'Aktív', type: 'checkbox', value: u ? u.active : true, span: 'all' })}
      </div>
      ${u ? html`<div class="actions"><button class="btn" type="button" data-reset>${FL.icon('key')}Új ideiglenes jelszó</button></div>` : ''}`,
      onOpen: (dlg) => {
        // the client only for a role built on the client (portal)
        const clientField = dlg.form.client_id.closest('.field');
        const showClient = () => { clientField.hidden = roleBases[dlg.form.role.value] !== 'client'; };
        dlg.form.role.addEventListener('change', showClient);
        showClient();
        const reset = dlg.form.querySelector('[data-reset]');
        if (reset) {
          reset.addEventListener('click', () => ui.run(reset, async () => {
            const r = await api.post(`/api/users/${u.id}/reset-password`);
            dlg.close();
            showPassword(u.name, r.password);
          }));
        }
      },
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        v.client_id = v.client_id && roleBases[v.role] === 'client' ? Number(v.client_id) : null;
        if (u) {
          await api.patch(`/api/users/${u.id}`, v);
          ui.toast('Felhasználó mentve.', 'ok');
          FL.reload();
          return true;
        }
        const r = await api.post('/api/users', v);
        FL.reload();
        setTimeout(() => showPassword(r.name, r.password), 300);
        return true;
      },
    });
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Felhasználók', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>
        <button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új felhasználó</button>` })}
      <form class="toolbar" data-filters role="search">
        <div class="field field--grow"><label for="us-q">Keresés</label><input class="input" id="us-q" name="q" type="search" value="${q}" placeholder="Név vagy e-mail" autocomplete="off"></div>
        ${ui.field({ name: 'role', label: 'Szerepkör', type: 'select', value: role, placeholder: 'Mind', options: Object.entries(roles) })}
        ${ui.searchButtons(q || role ? { href: `${BASE}/felhasznalok` } : {})}
      </form>
      ${ui.table({ caption: 'Felhasználók', rows: items, columns, empty: 'Nincs a szűrésnek megfelelő felhasználó.' })}`);
    root.querySelector('[data-filters]').addEventListener('submit', (e) => {
      e.preventDefault();
      FL.go(`${BASE}/felhasznalok${FL.qs({ q: e.target.q.value.trim(), role: e.target.role.value })}`);
    });
    ui.bind(root, {
      new: () => dialog(null),
      edit: (el) => dialog(items.find((u) => u.id === Number(el.dataset.id))),
      export: () => ui.exportCsv('felhasznalok', columns, items),
    });
  }

  /* Jogosultságok: the roles as columns, the rights (areas × actions) as rows; a tick saves at once.
     No role is built in. A role's Felület (level) gives its face (desktop, handheld, portal) and the
     most it can reach; the full level has every right. An action needs the area's Megtekintés. */
  async function rolesPage(root, ctx) {
    let d = await api.get('/api/roles');
    const reachable = (role, key) => d.reach[role.base].includes(key);
    const refreshMeta = async () => { FL.state.meta = await api.get('/api/meta'); };
    // the first role on a level (the starting rights of a new one)
    const sameLevel = (level) => { const x = d.items.find((r) => r.base === level); return x ? x.key : ''; };
    const cell = (role, a, area) => {
      if (!reachable(role, a.key)) return html`<td class="perm-na" title="${role.base_name} felületen nem érhető el"></td>`;
      const view = `${area.key}.view`;
      const needsView = a.key !== view && reachable(role, view) && !role.rights.includes(view);
      const on = role.rights.includes(a.key);
      const title = role.locked ? 'Teljes körű: mindenhez hozzáfér.' : needsView ? 'Előbb a Megtekintést kapcsold be.' : `${role.name}: ${area.label}, ${a.label}`;
      return html`<td class="perm-cell"><input type="checkbox" data-role="${role.id}" data-perm="${a.key}" title="${title}" aria-label="${role.name}: ${area.label}, ${a.label}"
        ${on && !needsView ? FL.raw('checked') : ''} ${role.locked || needsView ? FL.raw('disabled') : ''}></td>`;
    };
    const matrix = () => {
      let group = '';
      const rows = [];
      for (const area of d.catalogue) {
        if (area.group !== group) {
          group = area.group;
          rows.push(html`<tr class="perm-group"><th scope="rowgroup" colspan="${d.items.length + 1}">${group}</th></tr>`);
        }
        area.actions.forEach((a, i) => rows.push(html`<tr ${i === 0 ? FL.raw('class="perm-area"') : ''}>
          <th scope="row">${i === 0 ? html`<b>${area.label}</b> <span class="muted">${a.label}</span>` : html`<span class="perm-action">${a.label}</span>`}</th>
          ${d.items.map((role) => cell(role, a, area))}</tr>`));
      }
      return html`<div class="table-wrap perm-wrap"><table class="table perm-matrix">
        <caption class="visually-hidden">Jogosultság mátrix</caption>
        <thead><tr><th scope="col">Jogosultság</th>${d.items.map((role) => html`<th scope="col" class="perm-role">${role.name}<span class="sub">${role.base_name}</span></th>`)}</tr></thead>
        <tbody>${rows}</tbody></table></div>`;
    };
    const roleCols = [
      { key: 'name', label: 'Szerepkör', render: (x) => html`<button class="link-btn" type="button" data-action="edit" data-id="${x.id}">${x.name}</button>` },
      { key: 'base_name', label: 'Felület' },
      { key: 'description', label: 'Leírás', cls: 'cap-m' },
      { key: 'rights', label: 'Jogok', align: 'num', render: (x) => `${fmt.int(x.rights.length)} / ${fmt.int(d.reach[x.base].length)}` },
      { key: 'users', label: 'Felhasználók', align: 'num', render: (x) => (x.users ? html`<a href="${BASE}/felhasznalok${FL.qs({ role: x.key })}">${fmt.int(x.users)}</a>` : '0') },
    ];
    const draw = () => {
      const open = root.querySelector('[data-tabs] [role="tab"][aria-selected="true"]');
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Jogosultságok', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>
          <button class="btn btn--primary" type="button" data-action="new">${FL.icon('plus')}Új szerepkör</button>` })}
        ${ui.tabPanels([
          { key: 'matrix', label: 'Jogosultság mátrix', body: matrix() },
          { key: 'roles', label: 'Szerepkörök', count: d.items.length, body: ui.table({ caption: 'Szerepkörök', rows: d.items, columns: roleCols }) },
        ], 'Jogosultságok', { active: open ? open.id.replace(/^tab-/, '') : 'matrix' })}`);
    };
    const roleDialog = (role) => ui.dialog({
      title: role ? role.name : 'Új szerepkör',
      submitLabel: 'Mentés',
      body: html`<div class="form-grid">
        ${ui.field({ name: 'name', label: 'Név', required: true, value: role ? role.name : '', span: 'all' })}
        ${ui.field({ name: 'base', label: 'Felület', type: 'select', required: true, value: role ? role.base : 'operator', options: Object.entries(d.levels),
    hint: 'Asztali: iroda és raktárvezetés (a kézi eszközre is átválthat); kézi eszköz: a raktári lépések; ügyfélportál: egy ügyfél saját adatai. A teljes körű mindenhez hozzáfér.' })}
        ${role ? '' : ui.field({ name: 'copy_from', label: 'Kezdő jogok', type: 'select', value: sameLevel('operator'), placeholder: 'Egyik sem (mindent én kapcsolok be)',
    options: d.items.map((x) => [x.key, `mint a(z) ${x.name}`]) })}
        ${ui.field({ name: 'description', label: 'Leírás', type: 'textarea', optional: true, value: role ? role.description : '', span: 'all' })}
      </div>`,
      actions: role ? [{ key: 'delete', label: 'Törlés', tone: 'danger', left: true, icon: 'trash', run: async () => {
        if (!(await ui.confirm({ title: `${role.name} törlése`, text: role.users ? `${role.users} felhasználó ezt használja: előbb tedd át őket egy másik szerepkörbe.` : 'A szerepkör törlődik.', confirmLabel: 'Törlés', tone: 'danger' }))) return false;
        await api.del(`/api/roles/${role.id}`);
        d = await api.get('/api/roles');
        await refreshMeta();
        draw();
        ui.toast('Szerepkör törölve.', 'ok');
        return true;
      } }] : [],
      onOpen: (dlg) => {
        // the starting rights follow the level unless chosen
        if (!role) dlg.form.base.addEventListener('change', () => { dlg.form.copy_from.value = sameLevel(dlg.form.base.value); });
      },
      onSubmit: async (form) => {
        const v = ui.formValues(form);
        if (role) {
          await api.patch(`/api/roles/${role.id}`, { name: v.name, base: v.base, description: v.description || '' });
        } else {
          await api.post('/api/roles', { name: v.name, base: v.base, copy_from: v.copy_from || '', description: v.description || '' });
        }
        d = await api.get('/api/roles');
        await refreshMeta();
        draw();
        ui.toast(role ? 'Szerepkör mentve.' : 'Szerepkör létrehozva: a mátrixban állíthatod a jogait.', 'ok');
        return true;
      },
    });
    draw();
    root.addEventListener('change', async (e) => {
      const box = e.target.closest('input[data-perm]');
      if (!box) return;
      const role = d.items.find((x) => x.id === Number(box.dataset.role));
      box.disabled = true;
      try {
        const saved = await api.patch(`/api/roles/${role.id}`, { permissions: { [box.dataset.perm]: box.checked } });
        Object.assign(role, saved);
        if (role.key === FL.state.me.user.role.code) FL.state.me = await api.get('/api/me');
      } catch (err) {
        ui.toast(err.message, 'danger');
      }
      const y = root.querySelector('.perm-wrap') ? root.querySelector('.perm-wrap').scrollLeft : 0;
      draw();
      const wrap = root.querySelector('.perm-wrap');
      if (wrap) wrap.scrollLeft = y;
      const again = root.querySelector(`input[data-role="${role.id}"][data-perm="${box.dataset.perm}"]`);
      if (again && !again.disabled) again.focus();
    });
    ui.bind(root, {
      new: () => roleDialog(null),
      edit: (el) => roleDialog(d.items.find((x) => x.id === Number(el.dataset.id))),
      export: () => {
        const cols = [{ key: 'perm', label: 'Jogosultság' }, ...d.items.map((role) => ({ key: role.key, label: role.name }))];
        const rows = d.catalogue.flatMap((area) => area.actions.map((a) => ({
          perm: `${area.label}: ${a.label}`,
          ...Object.fromEntries(d.items.map((role) => [role.key, !reachable(role, a.key) ? '' : role.rights.includes(a.key) ? 'igen' : 'nem'])),
        })));
        ui.exportCsv('jogosultsagok', cols, rows);
      },
    });
    return null;
  }

  async function general(root) {
    const s = await api.get('/api/settings');
    const m = s.email;
    const choices = s.rules.return_choices || ['Selejtezés', 'Visszakérem'];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Általános', actions: html`<button class="btn btn--primary" type="submit" form="set-form">${FL.icon('check')}Mentés</button>` })}
      <form class="form" id="set-form" novalidate>
        <section class="panel"><h2>Cég</h2><div class="form-grid">
          ${ui.field({ name: 'name', label: 'Név (a jegyzőkönyvön és az értesítőkön)', required: true, value: s.company.name || '' })}
          ${ui.field({ name: 'address', label: 'Raktár címe', optional: true, value: s.company.address || '' })}
          ${ui.field({ name: 'email', label: 'E-mail', type: 'email', optional: true, value: s.company.email || '' })}
          ${ui.field({ name: 'phone', label: 'Telefon', optional: true, value: s.company.phone || '' })}
        </div></section>
        <section class="panel"><h2>Szabályok</h2><div class="form-grid">
          ${ui.field({ name: 'cutoff', label: 'Napi zárás', type: 'time', required: true, value: s.rules.cutoff || '14:00', hint: 'Az eddig beérkezett rendelés aznap megy, és elsőbbséget kap a kiszedésben.' })}
          ${ui.field({ name: 'putaway_hours', label: 'Betárolási határidő (óra)', type: 'number', int: true, min: 1, value: s.rules.putaway_hours || 24 })}
          ${ui.field({ name: 'choice_a', label: 'Visszáru döntés: első gomb', required: true, value: choices[0], hint: 'A nem értékesíthető visszárunál az ügyfél e két gomb közül választ (VR7).' })}
          ${ui.field({ name: 'choice_b', label: 'Visszáru döntés: második gomb', required: true, value: choices[1] })}
        </div></section>
        <section class="panel"><h2>Webshopok</h2><div class="form-grid">
          ${ui.field({ name: 'product_import_hours', label: 'Cikkek átvétele a webshopból', type: 'select', value: s.rules.product_import_hours ?? 1,
    options: [[0, 'Kikapcsolva (csak az ügyfél adatlapjának gombjával)'], [1, 'Óránként'], [2, '2 óránként'], [4, '4 óránként'], [6, '6 óránként'], [12, '12 óránként'], [24, 'Naponta']],
    hint: 'Az ügyfelek webshopjaiból az új cikkek felvétele, a meglévők nevének frissítése; a súlyt és a méretet csak akkor tölti ki, ha még nincs megadva.' })}
        </div></section>
        <section class="panel"><h2>E-mail küldés (Mailgun)</h2>
          <p class="small muted">${m.configured ? 'Bekapcsolva: a kimenő e-mailek 10 percenként mennek ki.' : 'Kikapcsolva: a levelek a Kimenő e-mailek listájában várnak. A domain, a feladó és az API kulcs megadásával kapcsol be; a bekapcsolás előtt sorba került levelek nem mennek ki.'}</p>
          <div class="form-grid">
          ${ui.field({ name: 'mail_domain', label: 'Küldő domain', optional: true, value: m.domain, hint: 'A Mailgunban hitelesített domain, például mg.fully.hu. Üresen a küldés ki van kapcsolva.' })}
          ${ui.field({ name: 'mail_region', label: 'Régió', type: 'select', value: m.region, options: [['eu', 'EU (api.eu.mailgun.net)'], ['us', 'US (api.mailgun.net)']] })}
          ${ui.field({ name: 'mail_from', label: 'Feladó címe', type: 'email', optional: true, value: m.from, hint: 'A küldő domain egy címe, például noreply@mg.fully.hu.' })}
          ${ui.field({ name: 'mail_from_name', label: 'Feladó neve', optional: true, value: m.from_name, placeholder: s.company.name || 'Fully Logistics' })}
          ${ui.field({ name: 'mail_reply_to', label: 'Válaszcím', type: 'email', optional: true, value: m.reply_to, hint: 'Ide érkezik, ha az ügyfél válaszol.' })}
          ${ui.field({ name: 'mail_api_key', label: 'API kulcs', type: 'password', optional: true, placeholder: m.api_key ? `Mentve: ${m.api_key}` : '', hint: m.api_key ? 'Hagyd üresen, ha nem változik.' : 'Mailgun: Sending > Domain settings > Sending API keys.', attrs: 'autocomplete="new-password"' })}
          </div>
          <div class="actions"><button class="btn" type="button" data-action="mail-test">${FL.icon('paper-plane-tilt')}Mentés és próbalevél nekem</button></div>
        </section>
      </form>`);
    const form = root.querySelector('#set-form');
    const save = async () => {
      const v = ui.formValues(form);
      await api.put('/api/settings', {
        company: { name: v.name, address: v.address, email: v.email, phone: v.phone },
        rules: { cutoff: v.cutoff, putaway_hours: v.putaway_hours, product_import_hours: Number(v.product_import_hours), return_choices: [v.choice_a, v.choice_b] },
        email: { domain: v.mail_domain || '', region: v.mail_region, from: v.mail_from || '', from_name: v.mail_from_name || '', reply_to: v.mail_reply_to || '', api_key: v.mail_api_key || '' },
      });
      FL.state.me = await api.get('/api/me');
    };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await save();
        ui.toast('Beállítások mentve.', 'ok');
        FL.reload();
      } catch (err) {
        ui.showErrors(form, err);
      }
    });
    ui.bind(root, {
      'mail-test': (el) => ui.run(el, async () => {
        try { await save(); } catch (err) { ui.showErrors(form, err); return; }
        try {
          const r = await api.post('/api/settings/email-test', {});
          ui.toast(r.message, 'ok');
        } finally { FL.reload(); }
      }),
    });
  }

  async function emails(root) {
    const { items } = await api.get('/api/emails');
    const columns = [
      { key: 'created_at', label: 'Készült', render: (e) => fmt.dateTime(e.created_at) },
      { key: 'client_name', label: 'Ügyfél' },
      { key: 'to_address', label: 'Címzett' },
      { key: 'subject', label: 'Tárgy' },
      { key: 'status', label: 'Állapot', render: (e) => FL.status('email', e.status) },
      { key: 'sent_at', label: 'Elküldve', render: (e) => (e.sent_at ? fmt.dateTime(e.sent_at) : '') },
      { key: 'error', label: 'Hiba' },
    ];
    root.innerHTML = String(html`
      ${ui.pageHead({ title: 'Kimenő e-mailek', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
      ${ui.table({ caption: 'Kimenő e-mailek', rows: items, columns, empty: 'Még nincs kimenő e-mail.' })}`);
    ui.bind(root, { export: () => ui.exportCsv('emailek', columns, items) });
  }

  // Sections other files add (views/orders.js: webshopok).
  const extra = {};
  FL.settingsSection = (key, render) => { extra[key] = render; };

  FL.view('settings', {
    async render(root, ctx) {
      const [section] = ctx.params;
      if (extra[section]) return extra[section](root, ctx);
      if (section === 'altalanos') return general(root, ctx);
      if (section === 'jogosultsagok') return rolesPage(root, ctx);
      root.classList.add('list-page');
      if (section === 'emailek') return emails(root, ctx);
      return users(root, ctx);
    },
  });
})();
