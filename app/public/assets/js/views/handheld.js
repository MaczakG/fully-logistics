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

    // A scan field: a scanned code goes by itself (no Enter needed), a typed one with Enter. Keeps the focus for the next scan.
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

    // Taking photos: the camera on a phone, a file chooser elsewhere. uploadPhotos() shrinks each
    // to a JPEG of at most 1600 px and uploads it; returns the document ids.
    photoField: ({ name = 'photos', label = 'Fotó', required = false, hint = '' } = {}) => html`<div class="field">
      <label for="hh-${name}">${label}${required ? '' : html` <span class="field__opt">(nem kötelező)</span>`}</label>
      <input class="input" id="hh-${name}" name="${name}" type="file" accept="image/*" capture="environment" multiple>
      ${hint ? html`<span class="field__hint">${hint}</span>` : ''}<p class="field__error" hidden></p></div>`,
    async uploadPhotos(input, clientId) {
      const ids = [];
      for (const file of input ? input.files : []) {
        const jpeg = await toJpeg(file);
        ids.push((await api.upload('/api/photos', jpeg, { client_id: clientId || '' })).id);
      }
      return ids;
    },

    // A signature pad: draw with a finger. pad.empty, pad.clear(), pad.jpeg() -> data URL.
    signature(canvas) {
      const g = canvas.getContext('2d');
      let drawing = false;
      let empty = true;
      const fit = () => {
        const r = canvas.getBoundingClientRect();
        canvas.width = Math.round(r.width * 2);
        canvas.height = Math.round(r.height * 2);
        g.fillStyle = '#fff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.lineWidth = 5;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.strokeStyle = '#000';
        empty = true;
      };
      const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * 2, (e.clientY - r.top) * 2]; };
      canvas.addEventListener('pointerdown', (e) => { drawing = true; canvas.setPointerCapture(e.pointerId); g.beginPath(); g.moveTo(...at(e)); e.preventDefault(); });
      canvas.addEventListener('pointermove', (e) => { if (!drawing) return; g.lineTo(...at(e)); g.stroke(); empty = false; e.preventDefault(); });
      const end = () => { drawing = false; };
      canvas.addEventListener('pointerup', end);
      canvas.addEventListener('pointercancel', end);
      fit();
      return { get empty() { return empty; }, clear: fit, jpeg: () => canvas.toDataURL('image/jpeg', 0.8) };
    },
  };

  async function toJpeg(file) {
    try {
      const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
      return new File([blob], 'foto.jpg', { type: 'image/jpeg' });
    } catch {
      throw new Error('A fotót nem sikerült beolvasni. Próbáld újra, vagy válassz másik képet.');
    }
  }

  // The rights a step needs (any of them, Beállítások > Jogosultságok).
  const PERMS = {
    atvetel: ['receipts.create'], betarolas: ['putaway.work'], kiszedes: ['picking.work'], csomagolas: ['packing.work'],
    atadas: ['handovers.work'], visszaru: ['returns.create'], attar: ['transfers.work', 'transfers.free'],
  };
  const mayDo = (p) => (!p.roles || FL.allowed(p.roles)) && (!PERMS[p.key] || FL.can(...PERMS[p.key]));

  async function home(root) {
    const me = FL.state.me;
    FL.setTitle('Kézi eszköz');
    const mine = processes.filter(mayDo).filter((p) => !p.visible || p.visible(me));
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
      if (!p || !mayDo(p)) {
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
