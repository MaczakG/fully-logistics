/* App shell: first-run setup, login, top bar with the main menu, hash router.
   Views register themselves in views/*.js:

     FL.view('stock', {
       async render(root, ctx) { ... }   // root: an empty <section>; ctx: { params, query, path }
     });

   Routes are "#/<route>/<param>/<param>?a=1". MODULES give each route its view and the roles that
   may open it; MENU is the main menu in the sidebar on the left (desktop). Three faces
   (docs/UJRAEPITES.md):
     - desktop: administrator and shift lead (menu in the sidebar, the page's own header on the right);
     - handheld (kézi eszköz): the operator always, the shift lead and the administrator on demand
       (button in the user menu), and everyone on a phone: big tiles, one step per screen;
     - client portal: the client's own to-dos and records. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, raw, ui } = FL;

  const STAFF = ['admin', 'shift_lead', 'operator'];
  const LEADS = ['admin', 'shift_lead'];
  const MODULES = [
    { key: 'handheld', route: 'kezi', label: 'Kézi eszköz', roles: STAFF },
    { key: 'overview', route: 'attekintes', label: 'Áttekintés', roles: ['client'] },
    { key: 'todos', route: 'teendok', label: 'Teendők', roles: ['admin', 'shift_lead', 'client'] },
    { key: 'receipts', route: 'atvetelek', label: 'Átvételek', roles: ['admin', 'shift_lead', 'client'] },
    { key: 'putaway', route: 'betarolas', label: 'Betárolás', roles: LEADS },
    { key: 'orders', route: 'rendelesek', label: 'Rendelések', roles: ['admin', 'shift_lead', 'client'] },
    { key: 'picking', route: 'kiszedes', label: 'Kiszedés', roles: LEADS },
    { key: 'handovers', route: 'atadasok', label: 'Átadások', roles: LEADS },
    { key: 'returns', route: 'visszaruk', label: 'Visszáruk', roles: ['admin', 'shift_lead', 'client'] },
    { key: 'requests', route: 'keresek', label: 'Kérések', roles: ['admin', 'shift_lead', 'client'] },
    { key: 'transfers', route: 'attar', label: 'Áttárolás', roles: LEADS },
    { key: 'stock', route: 'keszlet', label: 'Készlet', roles: [...STAFF, 'client'] },
    { key: 'history', route: 'rendelestortenet', label: 'Rendeléstörténet', roles: ['admin', 'shift_lead', 'client'] },
    { key: 'billing', route: 'szamlazas', label: 'Számlázás', roles: LEADS },
    { key: 'costs', route: 'koltsegek', label: 'Költségek', roles: ['client'] },
    { key: 'masterdata', route: 'torzsadatok', label: 'Törzsadatok', roles: ['admin', 'shift_lead', 'client'] },
    { key: 'settings', route: 'beallitasok', label: 'Beállítások', roles: LEADS },
  ];
  // The main menus and their entries; an entry opens a page (path) of a module (key). An entry may
  // narrow the module's roles; perm: the right it needs (the area's Megtekintés, lib/perm.js).
  const MENU = [
    // the client portal opens here
    { title: 'Áttekintés', items: [
      { key: 'overview', path: 'attekintes', label: 'Áttekintés', perm: 'overview.view' },
    ] },
    { title: 'Teendők', items: [
      { key: 'todos', path: 'teendok', label: 'Teendők', perm: 'todos.view' },
      // the client's instructions and complaints (utasítások és reklamációk)
      { key: 'requests', path: 'keresek', label: 'Kérések', perm: 'requests.view' },
    ] },
    { title: 'Folyamatok', items: [
      { key: 'receipts', path: 'atvetelek', label: 'Átvételek', perm: 'receipts.view' },
      { key: 'putaway', path: 'betarolas', label: 'Betárolás', perm: 'putaway.view' },
      { key: 'orders', path: 'rendelesek', label: 'Rendelések', perm: 'orders.view' },
      { key: 'picking', path: 'kiszedes', label: 'Kiszedés', perm: 'picking.view' },
      { key: 'picking', path: 'kiszedes/rekeszek', label: 'Rekeszek', perm: 'picking.view' },
      { key: 'handovers', path: 'atadasok', label: 'Átadások', perm: 'handovers.view' },
      { key: 'returns', path: 'visszaruk', label: 'Visszáruk', perm: 'returns.view' },
      { key: 'transfers', path: 'attar', label: 'Áttárolás', perm: 'transfers.view' },
    ] },
    { title: 'Készlet', items: [
      { key: 'stock', path: 'keszlet', label: 'Készlet', perm: 'stock.view' },
      // the client plans its reorders from what went out lately
      { key: 'stock', path: 'keszlet/utanrendeles', label: 'Utánrendelés', roles: ['client'], perm: 'stock.view' },
      { key: 'history', path: 'rendelestortenet', label: 'Rendeléstörténet', perm: 'history.view' },
      { key: 'stock', path: 'keszlet/szkennelesek', label: 'Szkennelésnapló', roles: LEADS, perm: 'scans.view' },
    ] },
    { title: 'Számlázás', items: [
      { key: 'billing', path: 'szamlazas', label: 'Számlázás', perm: 'billing.view' },
    ] },
    { title: 'Költségek', items: [
      { key: 'costs', path: 'koltsegek', label: 'Költségek', perm: 'costs.view' },
    ] },
    { title: 'Törzsadatok', items: [
      { key: 'masterdata', path: 'torzsadatok/ugyfelek', label: 'Ügyfelek', roles: LEADS, perm: 'clients.view' },
      // the client keeps its own article master (cikktörzs) here
      { key: 'masterdata', path: 'torzsadatok/cikkek', label: 'Cikkek', perm: 'products.view' },
      { key: 'masterdata', path: 'torzsadatok/helyek', label: 'Helyek', roles: LEADS, perm: 'locations.view' },
      { key: 'masterdata', path: 'torzsadatok/helytipusok', label: 'Helytípusok', roles: LEADS, perm: 'location_types.view' },
      { key: 'masterdata', path: 'torzsadatok/csomagoloanyagok', label: 'Csomagolóanyagok', roles: LEADS, perm: 'packaging.view' },
    ] },
    { title: 'Beállítások', items: [
      { key: 'settings', path: 'beallitasok/felhasznalok', label: 'Felhasználók', perm: 'users.view' },
      // the roles and their rights (jogosultság mátrix)
      { key: 'settings', path: 'beallitasok/jogosultsagok', label: 'Jogosultságok', roles: ['admin'], perm: 'roles.view' },
      { key: 'settings', path: 'beallitasok/altalanos', label: 'Általános', roles: ['admin'], perm: 'settings.view' },
      { key: 'settings', path: 'beallitasok/webshopok', label: 'Webshop kapcsolatok', perm: 'webshops.view' },
      { key: 'settings', path: 'beallitasok/futarok', label: 'Futárszolgálatok', perm: 'couriers.view' },
      { key: 'settings', path: 'beallitasok/emailek', label: 'Kimenő e-mailek', perm: 'emails.view' },
      { key: 'billing', path: 'szamlazas/beallitasok', label: 'Számlázás (Billingo)', roles: ['admin'], perm: 'billing_settings.view' },
    ] },
  ];
  const ENTRIES = MENU.flatMap((g) => g.items.map((i) => ({ ...i, group: g.title })));
  const byRoute = Object.fromEntries(MODULES.map((m) => [m.route, m]));
  FL.routes = Object.fromEntries(MODULES.map((m) => [m.key, `#/${m.route}`]));

  FL.state = { me: null, meta: null };
  FL.role = () => (FL.state.me ? FL.state.me.user.role.key : '');
  FL.allowed = (roles) => roles.includes(FL.role());
  FL.isLead = () => FL.allowed(LEADS);
  // A right of the user's role ("area.action", Beállítások > Jogosultságok); several: any of them.
  FL.can = (...perms) => {
    const mine = FL.state.me ? FL.state.me.user.permissions || [] : [];
    return perms.some((p) => mine.includes(p));
  };
  const moduleOf = (key) => MODULES.find((m) => m.key === key);
  const entryAllowed = (i) => FL.allowed(i.roles || moduleOf(i.key).roles) && (!i.perm || FL.can(i.perm));

  // Handheld (kézi eszköz): the operator always; a lead who switched to it; anyone on a phone.
  const pdaQuery = window.matchMedia('(max-width: 640px)');
  const HH_KEY = 'fl-handheld';
  const hhChosen = () => { try { return localStorage.getItem(HH_KEY) === '1'; } catch { return false; } };
  // The sidebar can be folded away on the desktop (more room for wide lists); it then opens over
  // the page with the menu button at the top left.
  const SIDE_KEY = 'fl-side';
  const sideFolded = () => { try { return localStorage.getItem(SIDE_KEY) === 'folded'; } catch { return false; } };
  // The menu's groups open and close on a click; which ones are open is kept in the browser. The
  // group of the page opened always opens.
  const NAV_KEY = 'fl-nav-open';
  const navOpen = () => { try { return new Set(JSON.parse(localStorage.getItem(NAV_KEY) || '[]')); } catch { return new Set(); } };
  FL.handheld = () => FL.role() === 'operator' || (STAFF.includes(FL.role()) && (hhChosen() || pdaQuery.matches));
  FL.pda = FL.handheld;
  FL.app = {};

  const appEl = () => document.getElementById('app');
  // The Fully mark (as on fully.hu): the yellow square with the F.
  const LOGO = raw('<svg class="logo" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect width="32" height="32" fill="#E8BE3C"/><path d="M8 7h17v5.5H14v3.5h9v5.5h-9V26H8z" fill="#121518"/></svg>');

  /* ------------------------------------------------------------ navigation */
  FL.go = (hash) => {
    if (location.hash === hash) render();
    else location.hash = hash;
  };
  FL.reload = () => render();
  FL.setTitle = (text) => {
    const t = document.querySelector('.topbar__title');
    if (t) t.textContent = text;
    document.title = `${text} | Fully Logistics WMS`;
  };

  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [path, query = ''] = raw.split('?');
    const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
    return { route: parts[0] || '', params: parts.slice(1), query: new URLSearchParams(query), path };
  }

  /* ------------------------------------------------------------ auth screens */
  function authScreen(title, sub, body) {
    appEl().removeAttribute('aria-busy');
    appEl().innerHTML = String(html`<main class="auth"><div class="auth__card">
      <div class="auth__body">
        <div class="auth__brand">${LOGO}<b>Fully Logistics</b><span>WMS</span></div>
        <div><h1>${title}</h1>${sub ? html`<p class="muted">${sub}</p>` : ''}</div>
        ${body}
      </div></div></main>`);
  }

  function showLogin(message) {
    liveStop();
    authScreen('Bejelentkezés', 'A raktárkezelő rendszer csak munkatársaknak érhető el.', html`
      <form class="form" id="login-form" novalidate>
        ${message ? html`<p>${message}</p>` : ''}
        ${ui.field({ name: 'email', label: 'E-mail cím', type: 'email', required: true, autocomplete: 'username' })}
        ${ui.field({ name: 'password', label: 'Jelszó', type: 'password', required: true, autocomplete: 'current-password' })}
        <button class="btn btn--primary btn--lg" type="submit">Belépés ${FL.icon('arrow-right')}</button>
      </form>`);
    const form = document.getElementById('login-form');
    form.querySelector('input[name="email"]').focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('[type="submit"]');
      btn.setAttribute('aria-busy', 'true');
      try {
        const v = ui.formValues(form);
        const res = await FL.api.post('/api/auth/login', v);
        // A temporary password, or one older than 30 days: the new one first, on its own form.
        if (res.must_change_password) showPasswordChange({ expired: res.password_expired, current: v.password });
        else await start();
      } catch (err) {
        ui.showErrors(form, err);
      } finally {
        btn.removeAttribute('aria-busy');
      }
    });
  }

  function showSetup(status) {
    authScreen('Első indítás', 'Hozd létre az első adminisztrátort. Ő tudja majd felvenni a többi munkatársat.', html`
      ${status.tokenConfigured ? '' : ui.notice('A Worker beállításaiban még nincs megadva a SETUP_TOKEN titok. Állítsd be (app/README.md), és töltsd újra az oldalt.', 'warn')}
      <form class="form" id="setup-form" novalidate>
        ${ui.field({ name: 'token', label: 'Telepítési kód (SETUP_TOKEN)', type: 'password', required: true })}
        ${ui.field({ name: 'name', label: 'Teljes név', required: true, autocomplete: 'name' })}
        ${ui.field({ name: 'email', label: 'E-mail cím', type: 'email', required: true, autocomplete: 'username' })}
        ${ui.field({ name: 'password', label: 'Jelszó', type: 'password', required: true, autocomplete: 'new-password', hint: 'Legalább 10 karakter.' })}
        <button class="btn btn--primary btn--lg" type="submit">Adminisztrátor létrehozása</button>
      </form>`);
    const form = document.getElementById('setup-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('[type="submit"]');
      btn.setAttribute('aria-busy', 'true');
      try {
        await FL.api.post('/api/setup', ui.formValues(form));
        await start();
      } catch (err) {
        ui.showErrors(form, err);
      } finally {
        btn.removeAttribute('aria-busy');
      }
    });
  }

  let loginShown = false;
  FL.app.onUnauthorized = () => {
    if (loginShown) return;
    loginShown = true;
    showLogin('A munkamenet lejárt. Jelentkezz be újra.');
  };

  FL.app.requirePasswordChange = () => {
    if (document.getElementById('password-form')) return; // several requests refused at once
    const u = FL.state.me && FL.state.me.user;
    showPasswordChange({ expired: !u || u.password_expired || !u.must_change_password });
  };

  // The password that must be changed before anything else (a temporary one, or one older than
  // 30 days): a form of its own instead of the app. Right after the login the password just typed
  // is the current one, so it is not asked again.
  function showPasswordChange({ expired, current } = {}) {
    liveStop();
    FL.state.me = null;
    authScreen('Új jelszó', expired
      ? 'A jelszavad 30 napnál régebbi. A belépéshez állíts be újat.'
      : 'Ideiglenes jelszóval léptél be. A belépéshez állíts be saját jelszót.', html`
      <form class="form" id="password-form" novalidate>
        ${current ? '' : ui.field({ name: 'current', label: expired ? 'Jelenlegi jelszó' : 'Kapott (ideiglenes) jelszó', type: 'password', required: true, autocomplete: 'current-password' })}
        ${ui.field({ name: 'next', label: 'Új jelszó', type: 'password', required: true, autocomplete: 'new-password', hint: 'Legalább 10 karakter, nem lehet ugyanaz, mint a régi.' })}
        ${ui.field({ name: 'next2', label: 'Új jelszó még egyszer', type: 'password', required: true, autocomplete: 'new-password' })}
        <button class="btn btn--primary btn--lg" type="submit">Jelszó mentése és belépés ${FL.icon('arrow-right')}</button>
        <button class="btn btn--ghost" type="button" data-logout>Kijelentkezés</button>
      </form>`);
    const form = document.getElementById('password-form');
    form.querySelector('input').focus();
    form.querySelector('[data-logout]').addEventListener('click', async () => {
      await FL.api.post('/api/auth/logout').catch(() => {});
      loginShown = true;
      showLogin('Kijelentkeztél.');
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = ui.formValues(form);
      if (v.next !== v.next2) {
        ui.showErrors(form, { fields: { next2: 'A két új jelszó nem egyezik.' } });
        return;
      }
      const btn = form.querySelector('[type="submit"]');
      btn.setAttribute('aria-busy', 'true');
      try {
        await FL.api.post('/api/me/password', { current: current || v.current, next: v.next });
        ui.toast('A jelszavad megváltozott.', 'ok');
        await start();
      } catch (err) {
        if (err.status === 401) { loginShown = true; showLogin('A munkamenet lejárt. Jelentkezz be újra.'); return; }
        // The password from the login is no longer right (changed elsewhere): ask for it.
        if (current && err.fields && err.fields.current) { showPasswordChange({ expired }); return; }
        ui.showErrors(form, err);
      } finally {
        btn.removeAttribute('aria-busy');
      }
    });
  }

  function changePassword() {
    return ui.dialog({
      title: 'Jelszó módosítása',
      size: 'narrow',
      submitLabel: 'Jelszó mentése',
      body: html`
        ${ui.field({ name: 'current', label: 'Jelenlegi jelszó', type: 'password', required: true, autocomplete: 'current-password' })}
        ${ui.field({ name: 'next', label: 'Új jelszó', type: 'password', required: true, autocomplete: 'new-password', hint: 'Legalább 10 karakter.' })}`,
      onSubmit: async (form) => {
        await FL.api.post('/api/me/password', ui.formValues(form));
        ui.toast('A jelszavad megváltozott.', 'ok');
      },
    });
  }

  function editProfile() {
    const u = FL.state.me.user;
    ui.dialog({
      title: 'Profil',
      size: 'narrow',
      body: html`
        ${ui.field({ name: 'name', label: 'Név', value: u.name, required: true })}
        ${ui.field({ name: 'phone', label: 'Telefon', type: 'tel', value: u.phone, optional: true })}
        <p class="small muted">E-mail: ${u.email} · Szerepkör: ${u.role.name}</p>`,
      onSubmit: async (form) => {
        FL.state.me = await FL.api.patch('/api/me', ui.formValues(form));
        renderShell();
        render();
        ui.toast('Profil mentve.', 'ok');
      },
    });
  }

  /* ------------------------------------------------------------ shell */
  function visibleGroups() {
    return MENU.map((g) => ({ ...g, items: g.items.filter(entryAllowed) })).filter((g) => g.items.length);
  }

  // The menu entry of a page: the longest entry path the page's path starts with (matched). A
  // module's own start page (e.g. #/beallitasok) gets its module's last entry, for the main menu only.
  function entryFor(path) {
    const hits = ENTRIES.filter((e) => path === e.path || path.startsWith(`${e.path}/`));
    if (hits.length) return { ...hits.reduce((a, b) => (b.path.length > a.path.length ? b : a)), matched: true };
    const route = path.split('/')[0];
    const own = ENTRIES.filter((e) => e.path.split('/')[0] === route);
    return own.length ? { ...own[own.length - 1], matched: false } : null;
  }
  function markNav(entry) {
    document.querySelectorAll('.nav__link').forEach((a) => (entry && entry.matched && a.dataset.path === entry.path ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    for (const g of document.querySelectorAll('.nav__group[data-group]')) {
      const cur = !!entry && entry.matched && g.dataset.group === entry.group;
      g.classList.toggle('is-current', cur);
      if (cur) setGroup(g, true);
    }
  }
  function setGroup(g, open) {
    g.dataset.open = String(open);
    g.querySelector('.nav__toggle').setAttribute('aria-expanded', String(open));
    g.querySelector('ul').hidden = !open;
    const set = navOpen();
    if (open) set.add(g.dataset.group); else set.delete(g.dataset.group);
    try { localStorage.setItem(NAV_KEY, JSON.stringify([...set])); } catch { /* the choice just is not kept */ }
  }

  // The figures next to the menu entries: what waits on the warehouse (GET /api/home), fetched on
  // navigation at most every 15 seconds and every two minutes meanwhile.
  const COUNTS = { teendok: 'todos', keresek: 'requests', atvetelek: 'receipts', betarolas: 'putaways', kiszedes: 'picking', atadasok: 'handover', visszaruk: 'returns', attar: 'transfers' };
  let countsAt = 0;
  let countsTimer;
  async function refreshCounts(force) {
    if (!FL.state.me || FL.handheld() || (!force && Date.now() - countsAt < 15000)) return;
    countsAt = Date.now();
    clearTimeout(countsTimer);
    countsTimer = setTimeout(() => refreshCounts(true), 120000);
    let counts;
    try { ({ counts } = await FL.api.get('/api/home')); } catch { return; }
    for (const el of document.querySelectorAll('.nav__count[data-count]')) {
      const n = counts[el.dataset.count] || 0;
      el.dataset.n = String(n);
      el.textContent = n ? FL.fmt.int(n) : '';
    }
    // a closed group shows what waits in it altogether
    for (const g of document.querySelectorAll('.nav__group[data-group]')) {
      const n = [...g.querySelectorAll('.nav__count[data-count]')].reduce((a, el) => a + Number(el.dataset.n || 0), 0);
      g.querySelector('.nav__count[data-group-count]').textContent = n ? FL.fmt.int(n) : '';
    }
  }
  FL.app.refreshCounts = () => refreshCounts(true);

  const userMenu = (me, where) => html`<div class="user-menu user-menu--${where}">
    <button class="user-menu__btn" type="button" data-action="user" aria-haspopup="true" aria-expanded="false">
      ${FL.icon('user-circle')}<span class="user-menu__text"><span class="user-menu__name">${me.user.name}</span><span class="user-menu__role">${me.user.role.name}</span></span>${FL.icon(where === 'side' ? 'caret-up' : 'caret-down')}
    </button>
    <div class="popover" hidden>
      <button type="button" data-action="profile">${FL.icon('identification-card')}Profil</button>
      <button type="button" data-action="password">${FL.icon('key')}Jelszó módosítása</button>
      ${FL.isLead() ? html`<button type="button" data-action="handheld">${FL.icon(hhChosen() ? 'squares-four' : 'phone')}${hhChosen() ? 'Asztali nézet' : 'Kézi eszköz nézet'}</button>` : ''}
      <hr>
      <button type="button" data-action="logout">${FL.icon('sign-out')}Kijelentkezés</button>
    </div>
  </div>`;

  /* The page: the sidebar on the left (brand, the menu by groups with the figures waiting, the daily
     cut-off and the user at the bottom), the content on the right. The handheld face and phones get
     a slim bar on top instead: back, the page's name, home (handheld) or the menu (phone). */
  function closePops(keep) {
    for (const m of document.querySelectorAll('.user-menu')) {
      if (m === keep) continue;
      m.querySelector('.popover').hidden = true;
      m.querySelector('.user-menu__btn').setAttribute('aria-expanded', 'false');
    }
  }
  const setNav = (open) => {
    appEl().dataset.nav = open ? 'open' : '';
    const btn = document.querySelector('.topbar__menu');
    if (btn) btn.setAttribute('aria-expanded', String(open));
  };
  const navLink = (i) => html`<li><a class="nav__link" href="#/${i.path}" data-path="${i.path}"><span class="nav__label">${i.label}</span><span class="nav__count" ${COUNTS[i.path] ? raw(`data-count="${COUNTS[i.path]}"`) : ''}></span></a></li>`;
  let docBound = false;
  // The taskbar at the bottom of the desktop holds every function button of the page (all but its
  // search): on the left the page's own new document (Új megrendelés on Rendelések, Új átvétel on
  // Átvételek, Új visszáru on Visszáruk, Új betárolás on Betárolás; the shift lead and the administrator, the operator works on
  // the handheld screens; the client portal its own Új megrendelés) and the buttons of the page's
  // head; on the right its Lezártak and Exportálás. So a page offers only what belongs to it
  // (syncTools). On the phone the buttons stay in the page head.
  const taskbar = () => (FL.handheld() ? '' : html`<nav class="taskbar" aria-label="Műveletek" hidden>
    <div class="taskbar__quick">
      ${FL.isLead() || FL.role() === 'client' ? html`<button class="btn" type="button" data-action="quick" data-kind="newOrder" data-route="rendelesek" hidden>${FL.icon('package')}Új megrendelés</button>` : ''}
      ${FL.isLead() ? html`<button class="btn" type="button" data-action="quick" data-kind="newReceipt" data-route="atvetelek" hidden>${FL.icon('truck')}Új átvétel</button>
      <button class="btn" type="button" data-action="quick" data-kind="newReturn" data-route="visszaruk" hidden>${FL.icon('arrow-u-up-left')}Új visszáru</button>
      <button class="btn" type="button" data-action="quick" data-kind="newPutaway" data-route="betarolas" hidden>${FL.icon('tray-arrow-down')}Új betárolás</button>` : ''}
      ${FL.isLead() || FL.role() === 'client' ? html`<button class="btn" type="button" data-action="quick" data-kind="newRequest" data-route="keresek" hidden>${FL.icon('paper-plane-tilt')}Új kérés</button>` : ''}
      <span class="taskbar__page"></span>
    </div>
    <div class="taskbar__tools"></div>
  </nav>`);

  // The page head's buttons and links, copied to the taskbar. They stay in the page, hidden by the
  // css, so the page's own handlers run: the copy of a button clicks the page's one (data-tb); a
  // plain link is just copied. Lezártak and Exportálás ([data-tool]) go to the right.
  let toolsKey = null;
  function syncTools() {
    const bar = document.querySelector('.taskbar');
    if (!bar) return;
    const acts = [...document.querySelectorAll('#content > section .page-head .page-actions > *')];
    const route = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
    acts.forEach((el, i) => { el.dataset.tb = String(i); });
    const key = route + acts.map((t) => t.outerHTML).join('');
    if (key === toolsKey) return;
    toolsKey = key;
    for (const b of bar.querySelectorAll('.taskbar__quick [data-route]')) b.hidden = b.dataset.route !== route;
    const copy = (t) => {
      const c = t.cloneNode(true);
      if (t.tagName !== 'A' || t.dataset.action) c.dataset.action = 'tool';
      // a submit button (form="...") is submitted by the page's own one only, not twice
      if (c.tagName === 'BUTTON') { c.type = 'button'; c.removeAttribute('form'); }
      return c;
    };
    bar.querySelector('.taskbar__page').replaceChildren(...acts.filter((t) => !t.hasAttribute('data-tool')).map(copy));
    bar.querySelector('.taskbar__tools').replaceChildren(...acts.filter((t) => t.hasAttribute('data-tool')).map(copy));
    bar.hidden = !bar.querySelector('.taskbar__quick [data-route]:not([hidden])') && !acts.length;
  }

  function renderShell() {
    const me = FL.state.me;
    const open = navOpen();
    appEl().removeAttribute('aria-busy');
    appEl().classList.toggle('app--handheld', FL.handheld());
    appEl().classList.toggle('app--portal', FL.role() === 'client');
    appEl().dataset.side = sideFolded() ? 'folded' : '';
    appEl().dataset.nav = '';
    appEl().innerHTML = String(html`<div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="sidebar__top">
          <a class="sidebar__brand" href="#/" title="Fully Logistics WMS">${LOGO}Fully Logistics</a>
          <button class="btn btn--ghost btn--icon sidebar__fold" type="button" data-action="fold" aria-label="${sideFolded() ? 'Menü rögzítése' : 'Menü elrejtése'}" title="${sideFolded() ? 'Menü rögzítése' : 'Menü elrejtése'}">${FL.icon(sideFolded() ? 'caret-right' : 'caret-left')}</button>
        </div>
        <nav class="nav" aria-label="Főmenü">
          ${visibleGroups().map((g, gi) => (g.items.length === 1 && g.items[0].label === g.title
    ? html`<div class="nav__group nav__group--single"><ul>${navLink(g.items[0])}</ul></div>`
    : html`<div class="nav__group" data-group="${g.title}" data-open="${String(open.has(g.title))}">
            <button class="nav__toggle" type="button" data-action="group" aria-expanded="${String(open.has(g.title))}" aria-controls="nav-g${gi}">
              <span class="nav__label">${g.title}</span><span class="nav__count" data-group-count></span>${FL.icon('caret-down')}
            </button>
            <ul id="nav-g${gi}" ${open.has(g.title) ? '' : raw('hidden')}>${g.items.map(navLink)}</ul>
          </div>`))}
        </nav>
        <div class="sidebar__foot">
          <p class="cutoff" data-cutoff title="Napi rendelési határidő: az eddig beérkező rendelések még aznap feladhatók"></p>
          ${userMenu(me, 'side')}
        </div>
      </aside>
      <div class="scrim" data-action="nav-close" aria-hidden="true"></div>
      <button class="btn btn--ghost btn--icon side-open" type="button" data-action="nav" aria-label="Menü" aria-controls="sidebar">${FL.icon('list')}</button>
      <div class="main">
        <header class="topbar">
          <button class="btn btn--ghost btn--icon topbar__menu" type="button" data-action="nav" aria-label="Menü" aria-controls="sidebar" aria-expanded="false">${FL.icon('list')}</button>
          <a class="btn btn--ghost btn--icon topbar__back" href="#/" aria-label="Vissza">${FL.icon('arrow-left')}</a>
          <p class="topbar__title"></p>
          <a class="btn btn--ghost btn--icon topbar__home" href="#/" aria-label="Kezdőképernyő">${FL.icon('squares-four')}</a>
          ${userMenu(me, 'top')}
        </header>
        <main class="content" id="content" tabindex="-1"></main>
        ${taskbar()}
      </div>
    </div>`);

    const root = appEl();
    const shellActions = {
      user: (el) => {
        const menu = el.closest('.user-menu');
        const pop = menu.querySelector('.popover');
        closePops(menu);
        pop.hidden = !pop.hidden;
        el.setAttribute('aria-expanded', String(!pop.hidden));
      },
      profile: () => { closePops(); editProfile(); },
      password: () => { closePops(); changePassword(false); },
      handheld: () => {
        try { localStorage.setItem(HH_KEY, hhChosen() ? '0' : '1'); } catch { /* the choice just is not kept */ }
        renderShell();
        FL.go('#/');
      },
      logout: async () => {
        liveStop();
        await FL.api.post('/api/auth/logout').catch(() => {});
        FL.state.me = null;
        loginShown = true;
        showLogin('Kijelentkeztél.');
      },
      fold: () => {
        try { localStorage.setItem(SIDE_KEY, sideFolded() ? '' : 'folded'); } catch { /* the choice just is not kept */ }
        renderShell();
        render();
      },
      group: (el) => setGroup(el.closest('.nav__group'), el.getAttribute('aria-expanded') !== 'true'),
      nav: () => setNav(root.dataset.nav !== 'open'),
      'nav-close': () => setNav(false),
      quick: (el) => ui.run(el, () => FL.actions[el.dataset.kind]()),
      tool: (el) => {
        const page = document.querySelector(`#content .page-head [data-tb="${el.dataset.tb}"]`);
        if (page) page.click();
      },
    };
    for (const el of root.querySelectorAll('.sidebar, .topbar, .scrim, .side-open, .taskbar')) ui.bind(el, shellActions);
    root.querySelector('.nav').addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
    if (!docBound) {
      docBound = true;
      bindRowOpen();
      document.addEventListener('click', (e) => { if (!e.target.closest('.user-menu')) closePops(); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePops(); setNav(false); } });
    }
    appEl().classList.toggle('app--taskbar', !!root.querySelector('.taskbar'));
    toolsKey = null;
    syncTools();
    new MutationObserver(FL.debounce(syncTools, 50)).observe(root.querySelector('#content'), { childList: true, subtree: true });
    countsAt = 0;
    tickCutoff();
    refreshCounts();
    watchScrollRegions(root.querySelector('#content'));
    watchEdits(root.querySelector('#content'));
    liveStart();
  }

  /* A row of any list opens what it is about (the owner's rule): its page (tr[data-href]), else its
     first link inside the app, else its edit button ([data-row-open] marks another one). A click on
     a control in the row does what that control does. Rows that open get data-opens (the pointer). */
  const OPENERS = ['[data-row-open]', 'a[href^="#/"]:not([target])', 'button[data-action="edit"]'];
  const ROW_OPENER = OPENERS.join(', ');
  const openerOf = (tr) => OPENERS.map((sel) => tr.querySelector(sel)).find(Boolean);
  const CONTROLS = 'a, button, input, select, textarea, label, summary';
  function bindRowOpen() {
    document.addEventListener('click', (e) => {
      const tr = e.target.closest('.table tbody tr');
      if (!tr || e.target.closest(CONTROLS) || String(window.getSelection() || '')) return;
      if (tr.dataset.href) { FL.go(tr.dataset.href); return; }
      const opener = openerOf(tr);
      if (opener) opener.click();
    });
  }
  const markRows = (root) => {
    for (const tr of root.querySelectorAll('.table tbody tr:not([data-href]):not([data-opens])')) if (tr.querySelector(ROW_OPENER)) tr.dataset.opens = '';
  };

  // Wide tables scroll sideways inside their wrapper (other scroll boxes carry data-scroll). A box
  // that actually scrolls gets tabindex="0", so keyboard users can reach it and scroll it with the
  // arrow keys.
  const SCROLLERS = '.table-wrap, .matrix-wrap, [data-scroll]';
  function watchScrollRegions(content) {
    if (!content) return;
    // Late layout changes (web fonts, images) resize the table without touching the DOM.
    let sizes = null;
    const mark = FL.debounce(() => {
      markRows(document);
      for (const form of content.querySelectorAll('form.toolbar[data-filters]')) collapsibleFilters(form);
      // one-line rows: a cut value shows in full as the cell's tooltip
      for (const td of content.querySelectorAll('.table td:not([title])')) if (td.scrollWidth > td.clientWidth) td.title = td.textContent.trim();
      for (const el of content.querySelectorAll(SCROLLERS)) {
        if (sizes && el.firstElementChild) sizes.observe(el.firstElementChild);
        const scrolls = el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;
        if (scrolls && !el.hasAttribute('tabindex')) { el.tabIndex = 0; el.dataset.flScroll = '1'; }
        else if (!scrolls && el.dataset.flScroll) { el.removeAttribute('tabindex'); delete el.dataset.flScroll; }
      }
    }, 150);
    if (window.ResizeObserver) sizes = new ResizeObserver(mark);
    new MutationObserver(mark).observe(content, { childList: true, subtree: true });
    window.addEventListener('resize', mark);
  }

  // On the phone a filter bar shows only its search field; the other filters open with a button
  // that also tells how many of them are set. Desktop ignores the button (css).
  function collapsibleFilters(form) {
    const fields = [...form.querySelectorAll(':scope > .field')];
    if (fields.length < 3) return;
    const keep = fields.find((f) => f.querySelector('input[type="search"]')) || fields[0];
    const rest = fields.filter((f) => f !== keep);
    keep.classList.add('toolbar__keep');
    const set = rest.filter((f) => [...f.querySelectorAll('input, select')].some((i) => (i.type === 'checkbox' ? i.checked : i.value !== ''))).length;
    let btn = form.querySelector(':scope > .toolbar__toggle');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn toolbar__toggle';
      btn.setAttribute('aria-expanded', 'false');
      btn.addEventListener('click', () => {
        const open = form.dataset.filtersOpen !== 'true';
        form.dataset.filtersOpen = String(open);
        btn.setAttribute('aria-expanded', String(open));
      });
      keep.after(btn);
    }
    if (btn.dataset.set === String(set)) return;
    btn.dataset.set = String(set);
    btn.innerHTML = String(html`${FL.icon('funnel')}Szűrők${set ? html` <span class="count">${set}</span>` : ''}`);
  }

  // Daily cut-off countdown in the top bar (and on the handheld home screen).
  let cutoffTimer;
  FL.app.tickCutoff = () => tickCutoff();
  function tickCutoff() {
    clearTimeout(cutoffTimer);
    const els = document.querySelectorAll('[data-cutoff]');
    if (!els.length || !FL.state.me) return;
    const [h, m] = (FL.state.me.rules.cutoff || '14:00').split(':').map(Number);
    const now = new Date();
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Budapest', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).map((p) => [p.type, p.value]));
    const minutesNow = Number(parts.hour) * 60 + Number(parts.minute);
    const left = h * 60 + m - minutesNow;
    const cut = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    const hh = Math.floor(left / 60);
    const mm = left % 60;
    const state = left <= 0 ? 'passed' : left <= 30 ? 'soon' : 'open';
    const text = String(left > 0
      ? html`${FL.icon('timer')}<span class="cutoff__label">Zárás ${cut}</span> <b>${hh ? `${hh} ó ` : ''}${mm} p</b>`
      : html`${FL.icon('timer')}<span class="cutoff__label">Mai zárás ${cut}</span> <b>lezárva</b>`);
    for (const el of els) { el.dataset.state = state; el.innerHTML = text; }
    cutoffTimer = setTimeout(tickCutoff, 30 * 1000);
  }

  // The top bar's back button: the page's own back link if it has one, else one level up.
  function updateBack(section) {
    const btn = document.querySelector('.topbar__back');
    if (!btn) return;
    const crumb = section.querySelector('.page-head .crumb[href]');
    const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
    btn.setAttribute('href', crumb ? crumb.getAttribute('href') : parts.length > 1 ? `#/${parts.slice(0, -1).join('/')}` : '#/');
  }

  /* ------------------------------------------------------------ release check */
  // A tab left open across an update keeps running the old scripts against the new server, and a
  // page whose API changed then fails (an answer without what the old code reads). On a page
  // change, at most once a minute, and after any page error, ask which release the server serves
  // (release.txt, written by build.mjs) and load the page afresh when it is a newer one.
  const RELEASE = document.querySelector('meta[name="fully-release"]')?.content;
  let releaseAt = Date.now();
  async function checkRelease(now) {
    if (!RELEASE || (!now && Date.now() - releaseAt < 60000)) return false;
    releaseAt = Date.now();
    let served;
    try {
      const res = await fetch('/release.txt', { cache: 'no-store' });
      served = res.ok ? (await res.text()).trim() : RELEASE;
    } catch { return false; }
    // One reload per release: if the page still names the old one after it, a cache in between
    // holds the old page, and reloading again would not help.
    let tried;
    try { tried = sessionStorage.getItem('fl-release'); sessionStorage.setItem('fl-release', served); } catch { return false; }
    if (served === RELEASE || tried === served) return false;
    location.reload();
    return true;
  }

  /* ------------------------------------------------------------ router */
  let current = null;
  let renders = 0;
  async function render() {
    if (!FL.state.me) return;
    renders += 1;
    touched.clear();
    checkRelease();
    const content = document.getElementById('content');
    if (!content) return;
    const { route, params, query, path } = parseHash();
    appEl().dataset.home = String(!route || (route === 'kezi' && !params.length));
    if (!route) {
      if (current && current.destroy) { try { current.destroy(); } catch { /* ignore */ } }
      current = null;
      markNav(null);
      if (FL.handheld()) { location.replace('#/kezi'); return; }
      const first = visibleGroups().flatMap((g) => g.items)[0];
      if (first) location.replace(`#/${first.path}`);
      else content.innerHTML = String(ui.empty('Ehhez a szerepkörhöz nincs oldal.', 'lock-simple'));
      return;
    }
    const item = byRoute[route];
    const entry = entryFor(path);
    markNav(entry);
    closePops();
    refreshCounts();
    if (current && current.destroy) { try { current.destroy(); } catch { /* ignore */ } }
    current = null;
    const section = document.createElement('section');
    content.replaceChildren(section);
    updateBack(section);
    if (!item) {
      FL.setTitle('Nem található');
      section.innerHTML = String(ui.empty('Ez az oldal nem létezik.', 'warning-circle'));
      return;
    }
    FL.setTitle(entry && entry.matched ? entry.label : item.label);
    if (!FL.allowed(item.roles) || (entry && entry.matched && !entryAllowed(entry))) {
      section.innerHTML = String(ui.empty(`Nincs jogosultságod ehhez: ${item.label}.`, 'lock-simple'));
      return;
    }
    const view = FL.views[item.key];
    if (!view) {
      section.innerHTML = String(ui.empty('Ez a modul még készül.', 'wrench'));
      return;
    }
    section.innerHTML = String(ui.loading());
    try {
      const out = await view.render(section, { params, query, path, route: item });
      current = out || null;
      updateBack(section);
      // Keep focus where the view put it (scan fields); else [data-autofocus]; else the content.
      if (!content.contains(document.activeElement) || document.activeElement === content) {
        const auto = section.querySelector('[data-autofocus]');
        if (auto) auto.focus({ preventScroll: true });
        else content.focus({ preventScroll: true });
      }
    } catch (err) {
      if (err instanceof FL.ApiError && err.status === 401) return;
      if (await checkRelease(true)) return;
      console.error(err);
      section.innerHTML = String(ui.notice(err && err.message ? err.message : 'Hiba történt az oldal betöltésekor.', 'danger'));
    }
  }

  /* ------------------------------------------------------------ live data
     Every page shows the database as it is now. The server tells the open pages when the
     database changed (GET /api/live, server/live.mjs, only the fact of a change, never data);
     the page then fetches again what it shows: the menu counts, and the open view, drawn in the
     background and swapped in place with the scroll position, the open tabs and the focus kept.
     The view waits while someone works in it: a dialog open, a field changed (not yet saved),
     text selected, an action running, or the browser tab hidden; it refreshes once that ends.
     A tab's own change is already on its screen, so only the counts refresh for it. The
     handheld's steps are left alone (the operator is in the middle of a flow); its home screen
     refreshes. A step that waits for someone else (an approval) listens to the 'fl:live' event on
     the document (another tab's change) and fetches what it waits for. A view can opt out with
     [data-live="off"]. */
  const FIELDS = 'input, select, textarea';
  const valueOf = (el) => (el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : el.type === 'file' ? String(el.files.length) : el.value);
  // the fields the user touched since the page was drawn, with their value before
  const touched = new Map();
  function watchEdits(content) {
    if (!content) return;
    const note = (e) => {
      const el = e.target;
      if (!el || !el.matches || !el.matches(FIELDS) || touched.has(el)) return;
      // a change without a touch first (a label clicked): the value before is not known
      touched.set(el, e.type === 'input' || e.type === 'change' ? undefined : valueOf(el));
    };
    for (const type of ['focusin', 'pointerdown', 'keydown', 'input', 'change']) content.addEventListener(type, note, true);
  }
  function edited() {
    for (const [el, before] of touched) {
      if (!el.isConnected) { touched.delete(el); continue; }
      // a field that saves itself (ui.bindInline) is clean once saved
      const ref = el.dataset.field !== undefined && el.dataset.saved !== undefined ? el.dataset.saved : before;
      if (valueOf(el) !== ref) return true;
    }
    return false;
  }
  function liveIdle() {
    const content = document.getElementById('content');
    if (!content || document.hidden || document.querySelector('dialog[open], [aria-busy="true"]')) return false;
    const sel = window.getSelection && window.getSelection();
    if (sel && !sel.isCollapsed && content.contains(sel.anchorNode)) return false;
    return !edited();
  }

  const live = { es: null, retry: null, timer: null, countsTimer: null, stale: false, busy: false, at: 0 };
  function liveStart() {
    if (live.es || !FL.state.me || !window.EventSource) return;
    clearTimeout(live.retry);
    const es = new EventSource(`/api/live?tab=${encodeURIComponent(FL.tab)}`);
    live.es = es;
    es.addEventListener('change', (e) => {
      let own = false;
      try { ({ own } = JSON.parse(e.data)); } catch { /* treat as someone else's */ }
      clearTimeout(live.countsTimer);
      live.countsTimer = setTimeout(() => { if (!document.hidden) refreshCounts(true); }, 600);
      if (!own) {
        liveSoon();
        document.dispatchEvent(new CustomEvent('fl:live'));
      }
    });
    es.addEventListener('error', () => {
      if (es.readyState !== EventSource.CLOSED) return; // the browser reconnects by itself
      // refused (logged out, an older server): try again later while logged in
      if (live.es === es) live.es = null;
      live.retry = setTimeout(liveStart, 30000);
    });
  }
  function liveStop() {
    clearTimeout(live.retry);
    clearTimeout(live.timer);
    clearTimeout(live.countsTimer);
    if (live.es) live.es.close();
    live.es = null;
    live.stale = false;
  }
  // at most one redraw every 2 seconds; changes meanwhile are one redraw
  function liveSoon() {
    live.stale = true;
    clearTimeout(live.timer);
    live.timer = setTimeout(liveRefresh, Math.max(400, 2000 - (Date.now() - live.at)));
  }
  async function liveRefresh() {
    clearTimeout(live.timer);
    if (!live.stale || live.busy || !FL.state.me) return;
    if (!liveIdle()) { live.timer = setTimeout(liveRefresh, 1500); return; }
    live.stale = false;
    live.busy = true;
    live.at = Date.now();
    try { await softRender(); } catch (err) { console.error(err); } finally { live.busy = false; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !FL.state.me) return;
    if (live.stale) liveRefresh();
    refreshCounts();
  });

  // The open view drawn again in the background (an invisible stage of the same width, so the
  // views that measure, like ui.masonry, work), then swapped in place.
  async function softRender() {
    const content = document.getElementById('content');
    const old = content && content.querySelector(':scope > section');
    if (!old) return;
    const { route, params, query, path } = parseHash();
    const item = byRoute[route];
    const view = item && FL.views[item.key];
    if (!view || (route === 'kezi' && params.length) || old.querySelector('[data-live="off"]')) return;
    if (!FL.allowed(item.roles)) return;
    const token = renders;
    const hash = location.hash;
    const stage = document.createElement('div');
    stage.className = 'live-stage';
    stage.setAttribute('aria-hidden', 'true');
    stage.inert = true;
    stage.style.width = `${old.getBoundingClientRect().width}px`;
    const section = document.createElement('section');
    stage.append(section);
    content.append(stage);
    let out;
    try {
      out = await view.render(section, { params, query, path, route: item });
    } catch (err) {
      stage.remove();
      if (err instanceof FL.ApiError && err.status === 401) return;
      throw err;
    }
    const drop = () => { stage.remove(); if (out && out.destroy) { try { out.destroy(); } catch { /* ignore */ } } };
    // navigated meanwhile: the new page is drawn by the router
    if (token !== renders || location.hash !== hash || !old.isConnected) { drop(); return; }
    // someone started working meanwhile: try again when they are done
    if (!liveIdle()) { drop(); liveSoon(); return; }

    // where the user was: scroll positions, open tabs and details, the focused field
    const scrollers = (root) => [...root.querySelectorAll('.table-wrap, .matrix-wrap, [data-scroll], .dialog__body')];
    const scrolls = scrollers(old).map((el) => [el.scrollLeft, el.scrollTop]);
    const page = [window.scrollX, window.scrollY, content.scrollTop];
    const tabs = [...old.querySelectorAll('[data-tabs] [role="tab"][aria-selected="true"]')].map((t) => t.id);
    const details = [...old.querySelectorAll('details')].map((d) => d.open);
    const a = document.activeElement;
    const focus = a && old.contains(a) && a !== old
      ? { id: a.id, name: a.getAttribute('name'), action: a.dataset.action, start: a.selectionStart, end: a.selectionEnd } : null;

    if (current && current.destroy) { try { current.destroy(); } catch { /* ignore */ } }
    current = out || null;
    old.replaceWith(section);
    stage.remove();
    touched.clear();
    updateBack(section);

    for (const id of tabs) {
      const t = id && section.querySelector(`#${CSS.escape(id)}`);
      if (t && t.getAttribute('aria-selected') !== 'true') ui.showTab(t);
    }
    const nd = section.querySelectorAll('details');
    if (nd.length === details.length) nd.forEach((d, i) => { d.open = details[i]; });
    const ns = scrollers(section);
    if (ns.length === scrolls.length) ns.forEach((el, i) => { [el.scrollLeft, el.scrollTop] = scrolls[i]; });
    content.scrollTop = page[2];
    window.scrollTo(page[0], page[1]);
    if (focus) {
      const sel = focus.id ? `#${CSS.escape(focus.id)}` : focus.name ? `[name="${CSS.escape(focus.name)}"]` : focus.action ? `[data-action="${CSS.escape(focus.action)}"]` : null;
      const el = sel && section.querySelector(sel);
      if (el) {
        el.focus({ preventScroll: true });
        if (focus.start != null && el.setSelectionRange) { try { el.setSelectionRange(focus.start, focus.end); } catch { /* not a text field */ } }
      } else content.focus({ preventScroll: true });
    }
  }
  FL.app.liveRefresh = () => { live.stale = true; return liveRefresh(); };

  /* ------------------------------------------------------------ boot */
  async function start() {
    loginShown = false;
    try {
      FL.state.me = await FL.api.get('/api/me');
    } catch (err) {
      if (err.status === 401) { loginShown = true; showLogin(); return; }
      if (err.code === 'password_change_required') return;
      authScreen('Hiba', '', ui.notice(err.message, 'danger'));
      return;
    }
    const u = FL.state.me.user;
    if (u.must_change_password || u.password_expired) { showPasswordChange({ expired: u.password_expired }); return; }
    FL.state.meta = await FL.api.get('/api/meta');
    renderShell();
    await render();
  }

  async function boot() {
    try {
      const status = await FL.api.get('/api/setup');
      if (status.needsSetup) { showSetup(status); return; }
    } catch (err) {
      authScreen('A szerver nem érhető el', '', ui.notice(err.message, 'danger'));
      return;
    }
    await start();
  }

  window.addEventListener('hashchange', render);
  // Crossing the phone width switches between desktop and handheld for the leads.
  pdaQuery.addEventListener('change', () => { if (FL.state.me && FL.isLead() && !hhChosen()) { renderShell(); render(); } });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
