/* Kézi eszköz (#/kezi): the operator's screens. The home screen shows a tile per process; each
   process file registers its tile and its screens:

     FL.hh.process({ key: 'atvetel', label: 'Átvétel', icon: 'truck', count: 'receipts', order: 10,
                     roles: [...], render(root, ctx) { ... } })   // #/kezi/atvetel/...

   ctx.params are the parts after the process key. Shared pieces for the steps: FL.hh.step (a
   screen's frame), FL.hh.scan (a scan field that keeps the focus), FL.hh.msg (the result line),
   FL.hh.photo (an article photo). */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, raw, ui, api } = FL;
  const processes = [];

  FL.hh = {
    process(p) { processes.push(p); processes.sort((a, b) => (a.order || 99) - (b.order || 99)); },

    // The frame of a step: the step code and title on top, then the body.
    step: ({ code, title, sub = '', body }) => html`<div class="hh-step">
      <div class="hh-step__head">${code ? html`<span class="hh-step__code">${code}</span>` : ''}<h1>${title}</h1>${sub ? html`<p class="muted">${sub}</p>` : ''}</div>
      ${body}</div>`,

    // A scan field: hand scanners type the code and press Enter. Keeps the focus for the next scan.
    scan: ({ id = 'hh-scan', label = 'Szkenneld be', placeholder = 'Olvasd be a vonalkódot, vagy írd be' } = {}) => ui.scan({ id, label, placeholder }),
    bindScan(root, id, onScan) {
      ui.bindScan(root, id, async (code) => {
        try {
          await onScan(code);
        } catch (err) {
          FL.hh.msg(root, 'error', err.message);
          if (navigator.vibrate) navigator.vibrate(200);
        }
      });
      const input = root.querySelector(`#${id}`);
      if (input) input.focus();
    },

    // The result line under the scan field: tone ok | warn | error.
    msg(root, tone, text) {
      const box = root.querySelector('[data-hh-msg]');
      if (!box) { if (text) ui.toast(text, tone === 'error' ? 'error' : 'ok'); return; }
      box.hidden = !text;
      box.dataset.tone = tone;
      box.textContent = text || '';
    },
    msgBox: () => html`<p class="hh-msg" data-hh-msg role="status" hidden></p>`,

    photo: (id, alt = '') => (id ? html`<img class="hh-photo" src="/api/documents/${id}?inline=1" alt="${alt}" loading="lazy">`
      : html`<span class="hh-photo" aria-hidden="true"></span>`),
  };

  async function home(root) {
    const me = FL.state.me;
    FL.setTitle('Kézi eszköz');
    const mine = processes.filter((p) => !p.roles || FL.allowed(p.roles)).filter((p) => !p.visible || p.visible(me));
    const counts = mine.some((p) => p.count) ? (await api.get('/api/home')).counts : {};
    root.innerHTML = String(html`<div class="hh">
      <div class="hh-me">${FL.icon('user-circle')}<p><b>${me.user.name}</b><span class="muted">${me.user.role.name} · ${FL.device()}</span></p></div>
      <p class="cutoff" data-cutoff></p>
      ${mine.length ? html`<nav aria-label="Folyamatok"><ul class="hh-tiles">${mine.map((p) => html`<li><a class="hh-tile" href="#/kezi/${p.key}">
        ${FL.icon(p.icon || 'squares-four')}<b>${p.label}</b>${p.count && counts[p.count] ? html`<span class="hh-tile__count">${counts[p.count]}</span>` : ''}</a></li>`)}</ul></nav>`
        : ui.empty('A folyamatok lépésenként kerülnek ide, ahogy elkészülnek.', 'wrench')}
      <p class="small"><button class="link-btn" type="button" data-action="device">Eszköz neve: ${FL.device()}</button></p>
    </div>`);
    FL.app.tickCutoff();
    ui.bind(root, {
      device: () => ui.dialog({
        title: 'Az eszköz neve',
        size: 'narrow',
        body: html`${ui.field({ name: 'name', label: 'Név a naplóban', value: FL.device(), required: true, hint: 'Pl. Kézi 3. Ezzel a névvel kerül a naplóba minden szkennelés erről az eszközről.' })}`,
        onSubmit: (form) => { FL.setDevice(ui.formValues(form).name.trim() || FL.device()); FL.reload(); },
      }),
    });
    return null;
  }

  FL.view('handheld', {
    async render(root, ctx) {
      root.classList.add('hh-page');
      const [key, ...rest] = ctx.params;
      if (!key) return home(root);
      const p = processes.find((x) => x.key === key);
      if (!p || (p.roles && !FL.allowed(p.roles))) {
        root.innerHTML = String(ui.empty('Ez a lépés nem létezik, vagy nincs hozzá jogosultságod.', 'warning-circle'));
        return null;
      }
      FL.setTitle(p.label);
      return p.render(root, { ...ctx, params: rest });
    },
  });

  // keep raw referenced for process files that build markup by hand
  FL.hh.raw = raw;
})();
