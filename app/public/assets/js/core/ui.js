/* UI kit. Views build their markup with FL.html and these helpers, so every screen looks and
   behaves the same. Main pieces:
     FL.icon(name)                     inline icon from the sprite
     FL.allowed(roles), FL.isLead()    the role of the signed-in user (core/app.js)
     FL.status(kind, key)              status chip (labels and colours from /api/meta)
     FL.ui.pageHead / facts / table / empty / tabs / tabPanels / pager
     FL.ui.field(...)                  labelled form field; FL.ui.formValues(form); FL.ui.showErrors(form, err)
     FL.ui.dialog(...) / confirm(...)  modal dialogs on the native <dialog>
     FL.ui.toast(text, tone)           short message bottom right
     FL.ui.bind(root, handlers)        click delegation: <button data-action="save"> calls handlers.save(el, ev)
     FL.ui.autocomplete(input, ...)    search-as-you-type picker (products, locations, partners)
     FL.ui.scan(...)                   barcode input: hand scanners type the code and press Enter
     FL.ui.csvImport(...)              upload, preview with errors, then import
     FL.ui.run(button, fn)             busy state + error toast around an async action */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, raw } = FL;
  const ui = (FL.ui = {});

  FL.icon = (name, cls = '') => raw(`<svg class="icon${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`);


  FL.status = (kind, key) => {
    const s = FL.state && FL.state.meta && FL.state.meta.statuses[kind] && FL.state.meta.statuses[kind][key];
    return html`<span class="chip" data-tone="${s ? s.tone : 'neutral'}">${s ? s.label : key}</span>`;
  };
  FL.statusLabel = (kind, key) => {
    const s = FL.state.meta.statuses[kind] && FL.state.meta.statuses[kind][key];
    return s ? s.label : key;
  };

  /* ------------------------------------------------------------ layout pieces */

  // { title, crumb: { href, label }, actions: html }: the page's header row. On the left the record's
  // way back (crumb) and the page's name, on the right the page's buttons, the main one last.
  // chips: the record's state after its name (an Aktív / Inaktív chip ...).
  ui.pageHead = ({ title, crumb, actions, chips }) => html`<header class="page-head">
    <div class="page-head__text">
      ${crumb ? html`<a class="crumb" href="${crumb.href}">${crumb.label}</a><span class="crumb__sep" aria-hidden="true">/</span>` : ''}
      <h1 class="page-head__title" data-out="title">${title}</h1>${chips ? html`<span class="page-head__chips" data-out="chips">${chips}</span>` : ''}
    </div>
    ${actions ? html`<div class="page-actions" role="toolbar" aria-label="Műveletek">${actions}</div>` : ''}
  </header>`;

  // Figures as a plain label: value list. [{ label, value, hint }]
  ui.facts = (items) => html`<dl class="dl">${items.map((k) => html`<dt>${k.label}</dt><dd>${k.value}${k.hint ? html` (${k.hint})` : ''}</dd>`)}</dl>`;

  /* ------------------------------------------------------------ record pages as cards
     masonry(grid): the cards of a record page (the client page) dealt into columns, each to the
       shortest one: 3 columns on wide screens, 2 on medium, 1 on phones. Cards marked data-wide
       (the tables) are not dealt into a column; they run full width below the columns.
     inline({ name, label, value, type, options, empty, placeholder, maxlength, suffix, link, checkLabel,
              list, confirm, hint, readonly }): one label: value row of a card (<dl class="props">),
       edited in place: the value reads as text and turns into a field on hover and focus.
       type: text | email | tel | numeric | select | textarea | checkbox; link: mailto | url (a
       button that opens the value); confirm: asked before the change is saved (declined: reverts).
     bindInline(root, { save(field, value) -> saved record, after(field, saved, el) }): a change
       saves on its own when the field is left (or on Enter); Escape puts back the saved value;
       "Mentés…" then "Mentve" at the end of the row, the server's message under the field. */
  ui.masonry = (grid) => {
    const cards = [...grid.children];
    const wide = cards.filter((c) => c.hasAttribute('data-wide'));
    const narrow = cards.filter((c) => !c.hasAttribute('data-wide'));
    let count = 0;
    const observer = new ResizeObserver(() => layout());
    function layout() {
      if (!grid.isConnected) { observer.disconnect(); return; }
      const width = grid.clientWidth;
      const n = width >= 1100 ? 3 : width >= 680 ? 2 : 1;
      if (n === count) return;
      count = n;
      const cols = Array.from({ length: n }, () => Object.assign(document.createElement('div'), { className: 'masonry__col' }));
      grid.replaceChildren(...cols, ...wide);
      grid.style.setProperty('--cols', String(n));
      grid.classList.add('is-laid-out');
      for (const card of narrow) cols.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a)).append(card);
    }
    layout();
    observer.observe(grid);
  };

  ui.inline = (f) => {
    const id = `in-${f.name}`;
    const text = f.value == null || typeof f.value === 'boolean' ? '' : String(f.value);
    const attrs = html`id="${id}" data-field="${f.name}" ${f.confirm ? html`data-confirm="${f.confirm}"` : ''} ${f.readonly ? raw('disabled') : ''}`;
    const max = f.maxlength ? raw(`maxlength="${f.maxlength}"`) : '';
    let control;
    if (f.type === 'select') control = html`<select class="iinput" ${attrs}>${ui.options(f.options || [], text, f.empty ? '-' : undefined)}</select>`;
    else if (f.type === 'textarea') control = html`<textarea class="iinput" ${attrs} rows="3" placeholder="${f.placeholder ?? '-'}" ${max}>${text}</textarea>`;
    else if (f.type === 'checkbox') control = html`<label class="check"><input type="checkbox" ${attrs} ${f.value ? raw('checked') : ''}><span>${f.checkLabel || ''}</span></label>`;
    else {
      control = html`<input class="iinput${f.suffix != null ? ' iinput--short' : ''}" ${attrs} type="${f.type === 'email' || f.type === 'tel' ? f.type : 'text'}"
        ${f.type === 'numeric' ? raw('inputmode="numeric"') : ''} value="${text}" placeholder="${f.placeholder ?? '-'}" ${max} ${f.list ? html`list="${f.list}"` : ''} autocomplete="off">`;
    }
    const href = linkOf(f.link, text);
    return html`<div class="irow">
      <dt><label for="${id}">${f.label}</label></dt>
      <dd class="ifield"><div class="icontrol">${control}${f.suffix != null ? html`<span class="isuffix">${f.suffix}</span>` : ''}${f.link ? html`<a class="btn btn--ghost btn--sm btn--icon" data-link="${f.link}" href="${href}"
          ${f.link === 'url' ? raw('target="_blank" rel="noopener noreferrer"') : ''} ${href ? '' : raw('hidden')} title="Megnyitás" aria-label="${f.label} megnyitása">${FL.icon(f.link === 'mailto' ? 'envelope-simple' : 'arrow-square-out')}</a>` : ''}
        <span class="istate" aria-live="polite"></span></div>
        <p class="field__error" hidden></p>${f.hint ? html`<p class="field__hint ihint">${f.hint}</p>` : ''}</dd>
    </div>`;
  };
  // the first address of a list ("a@x.hu, b@x.hu") for mailto
  const linkOf = (kind, text) => (!kind || !text ? '' : kind === 'mailto' ? `mailto:${text.split(/\s*[,;]\s*/)[0]}` : text);

  ui.bindInline = (root, { save, after }) => {
    root.querySelectorAll('[data-field]').forEach((el) => {
      const field = el.dataset.field;
      const wrap = el.closest('.ifield');
      const state = wrap.querySelector('.istate');
      const error = wrap.querySelector('.field__error');
      const isCheck = el.type === 'checkbox';
      const value = () => (isCheck ? String(el.checked) : el.value);
      const revert = () => { if (isCheck) el.checked = el.dataset.saved === 'true'; else el.value = el.dataset.saved; };
      el.dataset.saved = value();
      el.addEventListener('change', async () => {
        if (el.dataset.confirm && !(await ui.confirm({ title: 'Módosítás', text: el.dataset.confirm, confirmLabel: 'Igen, módosítom' }))) { revert(); return; }
        state.textContent = 'Mentés…';
        state.className = 'istate';
        let saved;
        try {
          saved = await save(field, isCheck ? el.checked : el.value);
        } catch (err) {
          state.textContent = '';
          error.textContent = (err && err.fields && err.fields[field]) || (err && err.message) || 'A mentés nem sikerült.';
          error.hidden = false;
          el.setAttribute('aria-invalid', 'true');
          return;
        }
        error.hidden = true;
        el.removeAttribute('aria-invalid');
        state.textContent = 'Mentve';
        state.className = 'istate istate--ok';
        setTimeout(() => { if (state.textContent === 'Mentve') state.textContent = ''; }, 1800);
        // the stored value as the field should show it (the code in capitals ...)
        if (!isCheck && el.tagName !== 'SELECT' && saved && typeof saved[field] === 'string') el.value = saved[field];
        el.dataset.saved = value();
        const link = wrap.querySelector('[data-link]');
        if (link) {
          link.href = linkOf(link.dataset.link, el.value);
          link.hidden = !el.value;
        }
        if (after) after(field, saved, el);
      });
      if (isCheck || el.tagName === 'SELECT') return;
      el.addEventListener('keydown', (e) => {
        // no default: the confirm dialog opening on the blur would take the Enter as a click on its first button
        if (e.key === 'Enter' && el.tagName !== 'TEXTAREA') { e.preventDefault(); el.blur(); }
        if (e.key === 'Escape') {
          el.value = el.dataset.saved;
          error.hidden = true;
          el.removeAttribute('aria-invalid');
          el.blur();
        }
      });
    });
  };

  ui.empty = (text = 'Nincs megjeleníthető adat.', icon = 'info') => html`<div class="empty">${FL.icon(icon)}<p>${text}</p></div>`;
  ui.loading = (text = 'Betöltés...') => html`<div class="loading" role="status">${text}</div>`;

  ui.notice = (text, tone = 'info', icon = tone === 'danger' || tone === 'warn' ? 'warning-circle' : 'info') =>
    html`<div class="notice" data-tone="${tone}">${FL.icon(icon)}<div>${text}</div></div>`;

  /* table({ columns, rows, empty, rowHref, rowAttrs, footer, selectable, selected, caption, cls })
       columns: [{ key, label, align: 'r'|'c', cls, render(row) -> value|html, width }]
       rowHref(row): makes the row clickable (the first link is the keyboard target)
       selectable: adds checkboxes (data-action="select-row"/"select-all"), selected: Set of ids
       Every row is one line (app.css); a wide table scrolls sideways in its wrapper. */
  ui.table = ({ columns, rows, empty, rowHref, rowAttrs, footer, selectable, selected, caption, cls = '' }) => {
    if (!rows || !rows.length) return html`<div class="table-wrap">${ui.empty(empty)}</div>`;
    const allSel = selectable && rows.every((r) => selected && selected.has(r.id));
    const label = (c) => (typeof c.label === 'string' ? c.label : '');
    return html`<div class="table-wrap"><table class="table ${cls}">
      ${caption ? html`<caption class="visually-hidden">${caption}</caption>` : ''}
      <thead><tr>
        ${selectable ? html`<th class="w-check"><input type="checkbox" aria-label="Összes kijelölése" data-action="select-all" ${allSel ? raw('checked') : ''}></th>` : ''}
        ${columns.map((c) => html`<th class="${c.align || ''} ${c.cls || ''}" ${c.width ? raw(`style="width:${c.width}"`) : ''} scope="col">${c.label}</th>`)}
      </tr></thead>
      <tbody>${rows.map((r) => {
        const href = rowHref ? rowHref(r) : null;
        const sel = selectable && selected && selected.has(r.id);
        return html`<tr ${href ? raw(`data-href="${FL.esc(href)}"`) : ''} ${sel ? raw('data-selected="true"') : ''} ${rowAttrs ? raw(rowAttrs(r)) : ''}>
          ${selectable ? html`<td class="w-check"><input type="checkbox" aria-label="Kijelölés" data-action="select-row" data-id="${r.id}" ${sel ? raw('checked') : ''}></td>` : ''}
          ${columns.map((c) => html`<td class="${c.align || ''} ${c.cls || ''} ${c.cardTitle ? 'td-title' : ''}" data-label="${label(c)}">${c.render ? c.render(r) : r[c.key]}</td>`)}
        </tr>`;
      })}</tbody>
      ${footer ? html`<tfoot>${footer}</tfoot>` : ''}
    </table></div>`;
  };

  // exportCsv(name, columns, rows): the list as its table shows it (ui.table columns) saved as
  // name-YYYY-MM-DD.csv; columns without a label, or with nothing in them (buttons), are left out.
  ui.exportCsv = (name, columns, rows) => {
    const text = (v) => {
      if (v == null) return '';
      if (typeof v !== 'object') return String(v).trim();
      const t = document.createElement('template');
      t.innerHTML = String(v);
      // a second line (.sub) follows after a comma, other inner elements after a space
      for (const el of t.content.querySelectorAll('*')) el.before(el.matches('.sub') ? ', ' : ' ');
      return t.content.textContent.replace(/\s+/g, ' ').replace(/ ,/g, ',').replace(/^[ ,]+|[ ,]+$/g, '');
    };
    const cols = columns.filter((c) => typeof c.label === 'string' && c.label)
      .map((c) => ({ label: c.label, values: rows.map((r) => text(c.render ? c.render(r) : r[c.key])) }))
      .filter((c) => !rows.length || c.values.some(Boolean));
    const cell = (s) => (/[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const lines = [cols.map((c) => cell(c.label)), ...rows.map((_, i) => cols.map((c) => cell(c.values[i])))];
    FL.downloadBlob(new Blob([`\ufeff${lines.map((l) => l.join(';')).join('\r\n')}\r\n`], { type: 'text/csv' }), `${name}-${new Date().toLocaleDateString('sv')}.csv`);
  };

  // Clickable rows: core/app.js opens every list's rows (tr[data-href], else the row's first link or
  // edit button); kept so the views that call it need no change.
  ui.enableRowLinks = () => {};

  // tabs([{ key, label, count, href }], activeKey): links (hash routes) styled as tabs.
  ui.tabs = (items, active, label = 'Fülek') => html`<nav class="tabs" aria-label="${label}">${items.map((t) => html`
    <a class="tab" href="${t.href}" ${t.key === active ? raw('aria-current="page"') : ''}>${t.label}${t.count != null ? html` <span class="count">${t.count}</span>` : ''}</a>`)}</nav>`;

  // tabPanels([{ key, label, count, body, actions, href }], label, { active, card }): the tables of a
  // record page as tabs on the page itself (no route change), one shown at a time (active, or the
  // first). actions: the open tab's buttons, on the right of the tab row; href: the address the page
  // shows while the tab is open (a reload comes back to it); card: in a framed box (the client page).
  ui.tabPanels = (items, label = 'Fülek', { active, card } = {}) => {
    const on = items.some((t) => t.key === active) ? active : items[0].key;
    return html`<div class="tab-panels${card ? ' tab-panels--card' : ''}" data-tabs>
    <div class="tabs-bar"><div class="tabs" role="tablist" aria-label="${label}">${items.map((t) => html`<button class="tab" type="button" role="tab" id="tab-${t.key}"
      aria-controls="tp-${t.key}" aria-selected="${t.key === on ? 'true' : 'false'}" ${t.key === on ? '' : raw('tabindex="-1"')} ${t.href ? html`data-href="${t.href}"` : ''}>${t.label}${t.count != null ? html` <span class="count">${t.count}</span>` : ''}</button>`)}</div>
      ${items.some((t) => t.actions) ? html`<div class="tab-actions">${items.map((t) => (t.actions ? html`<span class="actions" data-tab-action="${t.key}" ${t.key === on ? '' : raw('hidden')}>${t.actions}</span>` : ''))}</div>` : ''}</div>
    ${items.map((t) => html`<section class="tab-panel" role="tabpanel" id="tp-${t.key}" aria-labelledby="tab-${t.key}" ${t.key === on ? '' : raw('hidden')}>${t.body}</section>`)}
  </div>`;
  };
  const TAB = '[data-tabs] > .tabs-bar > .tabs > [role="tab"]';
  const showTab = (tab) => {
    const box = tab.closest('[data-tabs]');
    for (const t of tab.parentElement.children) {
      t.setAttribute('aria-selected', String(t === tab));
      t.tabIndex = t === tab ? 0 : -1;
    }
    for (const p of box.querySelectorAll(':scope > [role="tabpanel"]')) p.hidden = p.id !== tab.getAttribute('aria-controls');
    const key = tab.id.replace(/^tab-/, '');
    for (const a of box.querySelectorAll(':scope > .tabs-bar [data-tab-action]')) a.hidden = a.dataset.tabAction !== key;
    if (tab.dataset.href) history.replaceState(null, '', tab.dataset.href);
  };
  ui.showTab = showTab;
  document.addEventListener('click', (e) => {
    const tab = e.target.closest(TAB);
    if (tab) showTab(tab);
  });
  // the arrow keys move between the tabs
  document.addEventListener('keydown', (e) => {
    const tab = e.target.closest && e.target.closest(TAB);
    if (!tab || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const tabs = [...tab.parentElement.children];
    const next = tabs[(tabs.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    showTab(next);
    next.focus();
    e.preventDefault();
  });

  // The end of a filter form above a list: Keresés submits it; the reset is a link ({ href }) or a
  // data-action button ({ action }), or left out.
  ui.searchButtons = ({ href, action } = {}) => html`<div class="actions toolbar__buttons">
    <button class="btn btn--primary" type="submit">${FL.icon('magnifying-glass')}Keresés</button>
    ${href ? html`<a class="btn" href="${href}">Szűrők törlése</a>` : action ? html`<button class="btn" type="button" data-action="${action}">Szűrők törlése</button>` : ''}
  </div>`;

  // pager({ total, limit, offset }) with buttons data-action="page" data-offset="N"
  ui.pager = ({ total, limit, offset }) => {
    if (total <= limit) return html`<div class="table-foot"><span>${FL.fmt.int(total)} tétel</span></div>`;
    const from = offset + 1;
    const to = Math.min(offset + limit, total);
    return html`<div class="table-foot">
      <span>${FL.fmt.int(from)}-${FL.fmt.int(to)} / ${FL.fmt.int(total)} tétel</span>
      <span class="actions">
        <button class="btn btn--sm" type="button" data-action="page" data-offset="${Math.max(offset - limit, 0)}" ${offset === 0 ? raw('disabled') : ''}>${FL.icon('caret-left')}Előző</button>
        <button class="btn btn--sm" type="button" data-action="page" data-offset="${offset + limit}" ${to >= total ? raw('disabled') : ''}>Következő${FL.icon('caret-right')}</button>
      </span>
    </div>`;
  };

  /* ------------------------------------------------------------ forms
     field({ name, label, type, value, required, options, placeholder, hint, optional, span, attrs, id, rows })
       type: text | number | email | tel | date | time | password | textarea | select | checkbox | hidden | code
       options (select): [{ value, label, data }] or [[value, label]]; data: { key: value } -> data-key="value"
       a select named client_id (or picker: true) becomes the searchable client picker;
       picker: { cols: ['Tárhely', 'Csomagolóanyag'], empty } the same list in the columns given, each
       option's cells in data: { c0, c1, ... } (an empty cell shows empty, default "-")
       data-type="int" | "num" | "bool" on inputs makes formValues return numbers/booleans */
  let uid = 0;
  ui.field = (f) => {
    const id = f.id || `f-${f.name}-${++uid}`;
    const errId = `${id}-err`;
    const common = html`id="${id}" name="${f.name}" ${f.required ? raw('required') : ''} aria-describedby="${errId}" ${f.attrs ? raw(f.attrs) : ''}`;
    const opt = f.optional ? html` <span class="field__opt">(nem kötelező)</span>` : '';
    const span = f.span ? (f.span === 'all' ? 'span-all' : `span-${f.span}`) : '';
    if (f.type === 'hidden') return html`<input type="hidden" name="${f.name}" value="${f.value ?? ''}">`;
    if (f.type === 'checkbox') {
      return html`<div class="field ${span}"><label class="check"><input type="checkbox" ${common} data-type="bool" value="1" ${f.value ? raw('checked') : ''}><span>${f.label}</span></label>
        ${f.hint ? html`<span class="field__hint">${f.hint}</span>` : ''}<p class="field__error" id="${errId}" hidden></p></div>`;
    }
    let control;
    if (f.type === 'select') {
      // a client select (client_id) becomes the searchable client picker (ui.clientPicker)
      const picker = f.picker ?? f.name === 'client_id';
      const cols = picker && picker.cols ? html` data-cols="${picker.cols.join('|')}" data-cols-empty="${picker.empty || ''}"` : '';
      control = html`<select class="select" ${common} ${picker ? raw('data-client-picker') : ''}${cols}>${ui.options(f.options || [], f.value, f.placeholder)}</select>`;
    } else if (f.type === 'textarea') {
      control = html`<textarea class="textarea" rows="${f.rows || 4}" ${common} placeholder="${f.placeholder || ''}">${f.value ?? ''}</textarea>`;
    } else {
      const type = f.type === 'code' ? 'text' : f.type || 'text';
      const isNum = type === 'number';
      const cls = isNum ? 'input input--num' : f.type === 'code' ? 'input input--code' : 'input';
      const dtype = isNum ? raw(`data-type="${f.int ? 'int' : 'num'}"`) : '';
      const step = isNum ? raw(`step="${f.step || (f.int ? 1 : 'any')}"`) : '';
      control = html`<input class="${cls}" type="${type}" ${common} ${dtype} ${step} value="${f.value ?? ''}" placeholder="${f.placeholder || ''}" ${f.min != null ? raw(`min="${f.min}"`) : ''} ${f.max != null ? raw(`max="${f.max}"`) : ''} autocomplete="${f.autocomplete || 'off'}">`;
    }
    return html`<div class="field ${span}">
      <label for="${id}">${f.label}${opt}</label>
      ${control}
      ${f.hint ? html`<span class="field__hint">${f.hint}</span>` : ''}
      <p class="field__error" id="${errId}" hidden></p>
    </div>`;
  };

  ui.options = (list, value, placeholder) => {
    const items = list.map((o) => (Array.isArray(o) ? { value: o[0], label: o[1] } : o));
    return html`${placeholder !== undefined ? html`<option value="">${placeholder}</option>` : ''}${items.map((o) =>
      html`<option value="${o.value}" ${String(o.value) === String(value ?? '') ? raw('selected') : ''}${o.data ? Object.entries(o.data).filter(([, v]) => v).map(([k, v]) => html` data-${k}="${v}"`) : ''}>${o.label}</option>`)}`;
  };

  // Reads a form into an object. Respects data-type on inputs; unchecked checkboxes are false.
  ui.formValues = (form) => {
    const out = {};
    for (const el of form.elements) {
      if (!el.name || el.disabled || el.type === 'button' || el.type === 'submit') continue;
      const t = el.dataset.type;
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
      else if (t === 'int') out[el.name] = el.value === '' ? null : parseInt(el.value, 10);
      else if (t === 'num') out[el.name] = el.value === '' ? null : Number(String(el.value).replace(',', '.'));
      else out[el.name] = el.value;
    }
    return out;
  };

  ui.clearErrors = (form) => {
    form.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
    form.querySelectorAll('.field__error').forEach((el) => { el.hidden = true; el.textContent = ''; });
  };

  // Shows ApiError.fields next to the inputs with those names; other errors as a toast.
  ui.showErrors = (form, err) => {
    ui.clearErrors(form);
    let shown = false;
    if (err && err.fields) {
      for (const [name, msg] of Object.entries(err.fields)) {
        let el = form.querySelector(`[name="${CSS.escape(name)}"]`);
        if (!el) continue;
        if (el.hidden && el.nextElementSibling && el.nextElementSibling.classList.contains('cp')) el = el.nextElementSibling.querySelector('input'); // a client picker
        el.setAttribute('aria-invalid', 'true');
        const box = el.closest('.field') && el.closest('.field').querySelector('.field__error');
        if (box) { box.hidden = false; box.textContent = msg; }
        if (!shown) el.focus();
        shown = true;
      }
    }
    ui.toast(err && err.message ? err.message : 'Hiba történt.', 'error');
  };

  /* ------------------------------------------------------------ actions */

  // Click delegation for [data-action] elements inside root.
  ui.bind = (root, handlers) => {
    const onEvent = (e) => {
      const el = e.target.closest('[data-action]');
      if (!el || !root.contains(el)) return;
      const fn = handlers[el.dataset.action];
      if (!fn) return;
      if (e.type === 'change' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return;
      if (e.type === 'click' && ['SELECT'].includes(el.tagName)) return;
      if (e.type === 'click' && el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'radio') return;
      if (e.type === 'change' && el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) return;
      if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
      fn(el, e);
    };
    root.addEventListener('click', onEvent);
    root.addEventListener('change', onEvent);
  };

  // Runs an async action with a busy button and an error toast. Returns the result or undefined.
  ui.run = async (button, fn) => {
    if (button) { button.setAttribute('aria-busy', 'true'); button.disabled = true; }
    try {
      return await fn();
    } catch (err) {
      ui.toast(err && err.message ? err.message : 'Hiba történt.', 'error');
      if (!(err instanceof FL.ApiError)) console.error(err);
      return undefined;
    } finally {
      if (button) { button.removeAttribute('aria-busy'); button.disabled = false; }
    }
  };

  /* ------------------------------------------------------------ toasts */
  ui.toast = (text, tone = 'info') => {
    const box = document.getElementById('toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = 'toast';
    t.dataset.tone = tone;
    t.innerHTML = String(html`${FL.icon(tone === 'error' ? 'warning-circle' : tone === 'ok' ? 'check-circle' : 'info')}<p>${text}</p>`);
    box.appendChild(t);
    setTimeout(() => t.remove(), tone === 'error' ? 7000 : 3500);
  };

  /* ------------------------------------------------------------ dialogs
     dialog({ title, body, size: 'wide'|'narrow', submitLabel, submitTone: 'primary'|'danger',
              cancelLabel, hideSubmit, onSubmit(form, api) -> false keeps it open, onOpen(api),
              actions: [{ key, label, icon, tone: 'danger', left, run(form, api) -> result (false keeps it open) }] })
     body is markup; the dialog content is a <form>, so fields with FL.ui.field work directly.
     api: { el, form, close(), setBusy(bool) }. Returns api; api.done is a Promise resolved on close
     with the onSubmit result (or undefined when cancelled). */
  ui.dialog = (opts) => {
    const d = document.createElement('dialog');
    d.className = `dialog${opts.size ? ` dialog--${opts.size}` : ''}`;
    const titleId = `dlg-${++uid}`;
    d.setAttribute('aria-labelledby', titleId);
    d.innerHTML = String(html`<form class="dialog__inner" novalidate>
      <div class="dialog__head"><h2 id="${titleId}">${opts.title}</h2>
        <button class="btn btn--ghost btn--icon btn--sm" type="button" data-close aria-label="Bezárás">${FL.icon('x')}</button></div>
      <div class="dialog__body">${opts.body}</div>
      <div class="dialog__foot"><div class="form-actions">
        ${(opts.actions || []).filter((a) => a.left).map((a) => html`<button class="btn ${a.tone === 'danger' ? 'btn--danger' : ''} form-actions__left" type="button" data-dlg-act="${a.key}">${a.icon ? FL.icon(a.icon) : ''}${a.label}</button>`)}
        ${opts.footNote ? html`<span class="muted small">${opts.footNote}</span>` : ''}
        <button class="btn" type="button" data-close>${opts.cancelLabel || 'Mégse'}</button>
        ${(opts.actions || []).filter((a) => !a.left).map((a) => html`<button class="btn" type="button" data-dlg-act="${a.key}">${a.icon ? FL.icon(a.icon) : ''}${a.label}</button>`)}
        ${opts.hideSubmit ? '' : html`<button class="btn ${opts.submitTone === 'danger' ? 'btn--danger' : 'btn--primary'}" type="submit">${opts.submitLabel || 'Mentés'}</button>`}
      </div></div>
    </form>`);
    document.body.appendChild(d);
    const form = d.querySelector('form');
    const submit = form.querySelector('[type="submit"]');
    let resolveDone;
    let closing = false;
    const api = {
      el: d,
      form,
      done: new Promise((r) => (resolveDone = r)),
      result: undefined,
      // slides out to the right first (app.css), unless the user asked for less motion
      close: (result) => {
        if (closing) return;
        closing = true;
        api.result = result;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { d.close(); return; }
        d.classList.add('is-closing');
        d.addEventListener('animationend', (e) => { if (e.target === d) d.close(); });
        setTimeout(() => d.close(), 300);
      },
      setBusy: (busy) => {
        for (const b of form.querySelectorAll('[type="submit"], [data-dlg-act]')) b.disabled = busy;
        if (submit) submit.toggleAttribute('aria-busy', busy);
      },
    };
    d.addEventListener('cancel', (e) => { e.preventDefault(); api.close(); }); // Escape
    d.addEventListener('close', () => { resolveDone(api.result); d.remove(); });
    form.addEventListener('click', async (e) => {
      if (e.target.closest('[data-close]')) { api.close(); return; }
      const btn = e.target.closest('[data-dlg-act]');
      const act = btn && (opts.actions || []).find((a) => a.key === btn.dataset.dlgAct);
      if (!act) return;
      ui.clearErrors(form);
      api.setBusy(true);
      try {
        const r = await act.run(form, api);
        if (r !== false) api.close(r === undefined ? true : r);
      } catch (err) {
        ui.showErrors(form, err);
      } finally {
        if (d.open) api.setBusy(false);
      }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!opts.onSubmit) { api.close(true); return; }
      ui.clearErrors(form);
      api.setBusy(true);
      try {
        const r = await opts.onSubmit(form, api);
        if (r !== false) api.close(r === undefined ? true : r);
      } catch (err) {
        ui.showErrors(form, err);
      } finally {
        if (d.open) api.setBusy(false);
      }
    });
    ui.enhancePickers(d);
    d.showModal();
    if (opts.onOpen) opts.onOpen(api);
    const first = form.querySelector('.dialog__body input:not([type="hidden"]), .dialog__body select:not([hidden]), .dialog__body textarea');
    if (first && !opts.noAutofocus) first.focus();
    return api;
  };

  /* ------------------------------------------------------------ drafts (piszkozatok)
     A receipt, order or return typed in by hand is saved as a draft first, without a number
     (worker/routes/drafts.js); it gets its number when it is finalized (the dialog's submit, with
     draft_id). draftActions({ kind, draft, collect(form) -> { client_id, data } }): the dialog's
     Mentés piszkozatként and, for a saved draft, Piszkozat törlése; the dialog then resolves with
     { draft: 'saved' | 'deleted' }. afterDraft(base): back to the list, the drafts on its top. */
  ui.draftActions = ({ kind, draft, collect }) => [
    ...(draft ? [{ key: 'draft-del', label: 'Piszkozat törlése', icon: 'trash', tone: 'danger', left: true, run: async () => {
      if (!(await ui.confirm({ title: 'Piszkozat törlése', text: 'A piszkozat végleg törlődik. Sorszáma még nincs, így nem marad utána semmi.', confirmLabel: 'Törlés', tone: 'danger' }))) return false;
      await FL.api.del(`/api/drafts/${draft.id}`);
      ui.toast('A piszkozat törölve.', 'ok');
      return { draft: 'deleted' };
    } }] : []),
    { key: 'draft-save', label: 'Mentés piszkozatként', icon: 'pencil-simple', run: async (form) => {
      const { client_id: clientId, data } = collect(form);
      const body = { client_id: Number(clientId) || null, data };
      const saved = draft ? await FL.api.put(`/api/drafts/${draft.id}`, body) : await FL.api.post('/api/drafts', { kind, ...body });
      ui.toast('Piszkozat mentve, még sorszám nélkül. A lista tetején találod.', 'ok');
      return { draft: 'saved', id: saved.id };
    } },
  ];
  ui.afterDraft = (base) => { history.replaceState(null, '', base); FL.reload(); };
  ui.draftChip = () => html`<span class="chip" data-tone="neutral">Piszkozat</span>`;
  // the draft named in the list's address (#/atvetelek?piszkozat=12), or null
  ui.draftOf = async (ctx) => {
    const id = Number(ctx.query.get('piszkozat'));
    if (!id) return null;
    try { return await FL.api.get(`/api/drafts/${id}`); } catch (err) { ui.toast(err.message, 'error'); return null; }
  };

  // confirm({ title, text, confirmLabel, tone }) -> Promise<boolean>
  ui.confirm = ({ title = 'Biztos vagy benne?', text = '', confirmLabel = 'Igen', tone = 'primary' } = {}) => {
    const dlg = ui.dialog({ title, size: 'narrow', body: html`<p>${text}</p>`, submitLabel: confirmLabel, submitTone: tone, noAutofocus: true });
    return dlg.done.then((r) => r === true);
  };

  /* ------------------------------------------------------------ autocomplete
     autocomplete(input, { source: async (q) => items, label: (item) => text, sub: (item) => text,
                           onSelect: (item) => void, minLength: 1 })
     Keyboard: arrows to move, Enter to pick, Escape to close. */
  ui.autocomplete = (input, { source, label, sub, onSelect, minLength = 1 }) => {
    const list = document.createElement('ul');
    list.className = 'ac-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;
    const lid = `ac-${++uid}`;
    list.id = lid;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', lid);
    input.setAttribute('aria-expanded', 'false');
    input.parentElement.style.position = 'relative';
    input.insertAdjacentElement('afterend', list);
    let items = [];
    let active = -1;
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
    const paint = () => {
      list.innerHTML = String(html`${items.map((it, i) => html`<li role="option" id="${lid}-${i}" data-i="${i}" aria-selected="${i === active}">
        <b>${label(it)}</b>${sub ? html`<span>${sub(it)}</span>` : ''}</li>`)}`);
      if (!items.length) list.innerHTML = '<li class="ac-none">Nincs találat</li>';
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      if (active >= 0) input.setAttribute('aria-activedescendant', `${lid}-${active}`);
      else input.removeAttribute('aria-activedescendant');
    };
    const pick = (i) => { const it = items[i]; if (!it) return; close(); onSelect(it); };
    const search = FL.debounce(async () => {
      const q = input.value.trim();
      if (q.length < minLength) { close(); return; }
      try { items = await source(q); } catch { items = []; }
      active = items.length ? 0 : -1;
      if (document.activeElement === input) paint();
    }, 200);
    input.addEventListener('input', search);
    input.addEventListener('keydown', (e) => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); paint(); }
      else if (e.key === 'Enter') { if (active >= 0) { e.preventDefault(); pick(active); } }
      else if (e.key === 'Escape') close();
    });
    input.addEventListener('blur', () => setTimeout(close, 150));
    list.addEventListener('mousedown', (e) => { const li = e.target.closest('li[data-i]'); if (li) { e.preventDefault(); pick(Number(li.dataset.i)); } });
    return { close };
  };

  /* ------------------------------------------------------------ client picker
     Every client select (<select data-client-picker>, a field named client_id) as a searchable list,
     as on the management: a text field showing the chosen client; clicking or typing in it opens the
     list under it, in columns (Név, Adószám, Irsz. Helység, Utca), narrowed by what is typed (name,
     code, tax number, postcode, town or street, accents or not). The arrow keys move, Enter picks,
     Escape closes. The <select> stays (hidden) and carries the value: picking sets it and fires its
     "change", so the forms and the scripts listening to it work as before. Built for every such
     select that appears on the page (a MutationObserver below; ui.dialog builds its own first).
     A select with data-cols="A|B" is the same list in those columns (cells from data-c0, data-c1),
     e.g. the packaging places: Tárhely, Csomagolóanyag. */
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let openPicker = null;

  ui.clientPicker = (select) => {
    if (select.dataset.pickerReady) return;
    select.dataset.pickerReady = '1';
    const heads = select.dataset.cols ? select.dataset.cols.split('|') : null;
    const rows = [...select.options].map((option) => {
      const d = option.dataset;
      const name = option.textContent.trim();
      if (heads) {
        const cells = heads.map((h, k) => d[`c${k}`] || '');
        // an empty cell is found by its word too ("üres": the free places)
        return { option, name, cells, haystack: fold([name, ...cells.map((c) => c || select.dataset.colsEmpty)].join(' ')) };
      }
      const place = [d.zip, d.city].filter(Boolean).join(' ');
      return { option, name, tax: d.tax || '', place, street: d.street || '', haystack: fold([name, d.code, d.tax, place, d.street].join(' ')) };
    });
    const empty = rows.find((r) => r.option.value === '');
    const box = document.createElement('div');
    box.className = heads ? `cp cp--cols cp--cols-${heads.length}` : 'cp';
    const input = document.createElement('input');
    input.className = 'input cp-input';
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-autocomplete', 'list');
    const list = document.createElement('div');
    list.className = 'cp-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;
    list.id = `${select.id || `cp${++uid}`}-list`;
    input.setAttribute('aria-controls', list.id);
    // the field's label names the text field now
    if (select.id) {
      input.id = `${select.id}-kereso`;
      const label = select.closest('.field') && select.closest('.field').querySelector(`label[for="${CSS.escape(select.id)}"]`);
      if (label) label.htmlFor = input.id;
    }
    select.hidden = true;
    select.tabIndex = -1;
    select.after(box);
    box.append(input, list);

    const PLACEHOLDER = heads ? 'Keresés…' : 'Keresés: név, adószám, cím…';
    const showChosen = () => {
      const r = rows.find((x) => x.option.value === select.value);
      input.value = r && r.option.value !== '' ? r.name : '';
      input.placeholder = empty && (!r || r.option.value === '') ? `${empty.name} · keresés…` : PLACEHOLDER;
    };
    let visible = [];
    let active = -1;
    const items = () => [...list.querySelectorAll('.cp-row[role="option"]')];
    const setActive = (i) => {
      active = i;
      items().forEach((el, j) => el.classList.toggle('is-active', j === i));
      const el = items()[i];
      if (el) { input.setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
    };
    const render = (query) => {
      const words = fold(query).split(/\s+/).filter(Boolean);
      visible = rows.filter((r) => r.option.value === '' || words.every((w) => r.haystack.includes(w)));
      const blank = (heads && select.dataset.colsEmpty) || '-';
      const cells = (r) => (heads ? r.cells.map((t, k) => [t, k ? 'cp-sub' : 'cp-name'])
        : [[r.name, 'cp-name'], [r.tax, 'cp-tax'], [r.place, 'cp-place'], [r.street, 'cp-street']]);
      list.innerHTML = String(html`<div class="cp-row cp-head">${(heads || ['Név', 'Adószám', 'Irsz. Helység', 'Utca']).map((h) => html`<span>${h}</span>`)}</div>
        ${visible.map((r, i) => html`<div class="cp-row ${r.option.value === '' ? 'cp-none' : ''}" role="option" id="${list.id}-${i}" data-i="${i}" aria-selected="${String(r.option.value === select.value)}">${r.option.value === ''
    ? html`<span>${r.name}</span>`
    : cells(r).map(([t, cls]) => html`<span class="${cls}${t ? '' : ' cp-dim'}" title="${t}">${t || blank}</span>`)}</div>`)}
        ${visible.length === (empty ? 1 : 0) && query.trim() ? html`<p class="cp-nothing">${heads ? 'Nincs találat.' : 'Nincs ilyen ügyfél.'}</p>` : ''}`);
      // without a search the chosen one is lit; with one, the first match
      setActive(query.trim() ? visible.findIndex((r) => r.option.value !== '') : visible.findIndex((r) => r.option.value === select.value));
    };
    // the list floats over the page (also over a dialog's edge), under the field, or over it when
    // there is more room above; as wide as its columns want, within the window
    const place = () => {
      const r = input.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      const width = Math.min(Math.max(r.width, heads ? 180 * heads.length : 720), vw - 16);
      list.style.width = `${width}px`;
      list.style.left = `${Math.max(8, Math.min(r.left, vw - width - 8))}px`;
      const below = vh - r.bottom - 10;
      const above = r.top - 10;
      const up = below < 220 && above > below;
      list.style.maxHeight = `${Math.max(160, Math.min(360, up ? above : below))}px`;
      list.style.top = up ? '' : `${r.bottom + 2}px`;
      list.style.bottom = up ? `${vh - r.top + 2}px` : '';
    };
    const follow = () => { if (!list.hidden) place(); };
    const close = () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      if (openPicker === close) openPicker = null;
      showChosen();
    };
    const open = (query = '') => {
      if (openPicker && openPicker !== close) openPicker();
      openPicker = close;
      render(query);
      list.hidden = false;
      place();
      window.addEventListener('scroll', follow, true);
      window.addEventListener('resize', follow);
      input.setAttribute('aria-expanded', 'true');
    };
    const pick = (r) => {
      const changed = select.value !== r.option.value;
      select.value = r.option.value;
      close();
      input.removeAttribute('aria-invalid');
      const err = box.closest('.field') && box.closest('.field').querySelector('.field__error');
      if (err) { err.hidden = true; err.textContent = ''; }
      if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    list.addEventListener('mousedown', (e) => e.preventDefault()); // the field keeps the focus
    list.addEventListener('click', (e) => { const row = e.target.closest('[data-i]'); if (row) pick(visible[Number(row.dataset.i)]); });
    input.addEventListener('focus', () => { if (list.hidden) showChosen(); input.select(); });
    input.addEventListener('click', () => { if (list.hidden) open(); });
    input.addEventListener('input', () => open(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (list.hidden) { open(); return; }
        const n = items().length;
        if (n) setActive(e.key === 'ArrowDown' ? (active + 1) % n : (active - 1 + n) % n);
      } else if (e.key === 'Enter') {
        if (!list.hidden) { e.preventDefault(); if (visible[active]) pick(visible[active]); }
      } else if (e.key === 'Escape') {
        if (!list.hidden) { e.preventDefault(); e.stopPropagation(); close(); } // not the dialog
      } else if (e.key === 'Tab') close();
    });
    input.addEventListener('blur', () => setTimeout(() => { if (!box.contains(document.activeElement)) close(); }, 120));
    select.addEventListener('change', showChosen); // a script changed the select
    showChosen();
  };

  ui.enhancePickers = (root) => {
    if (root.matches && root.matches('select[data-client-picker]')) ui.clientPicker(root);
    if (root.querySelectorAll) root.querySelectorAll('select[data-client-picker]').forEach(ui.clientPicker);
  };
  new MutationObserver((records) => {
    for (const rec of records) for (const n of rec.addedNodes) if (n.nodeType === 1) ui.enhancePickers(n);
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('mousedown', (e) => { if (openPicker && !e.target.closest('.cp')) openPicker(); });

  /* printLabels([{ code, title, flag, lines: [] }], { width, height }) prints one label per page for a
     label printer (millimetres, default 100 x 50): the code as a Code 128 barcode (vendor/jsbarcode),
     the code in big letters, a title and a few short lines (a dedicated pick face shows its
     article's name, BT6; a unit its content, BT2). flag: a warning in big letters ("BONTOTT"). */
  ui.printLabels = (labels, { width = 100, height = 50 } = {}) => {
    const sheet = document.createElement('div');
    sheet.className = 'label-sheet';
    sheet.innerHTML = String(html`${labels.map((l) => html`<div class="label">
      <svg class="label__bars" data-code="${l.code}"></svg>
      <p class="label__code">${l.code}</p>
      ${l.title ? html`<p class="label__title">${l.title}</p>` : ''}
      ${l.flag ? html`<p class="label__flag">${l.flag}</p>` : ''}
      ${(l.lines || []).map((x) => html`<p class="label__line">${x}</p>`)}
    </div>`)}`);
    for (const svg of sheet.querySelectorAll('svg[data-code]')) {
      window.JsBarcode(svg, svg.dataset.code, { format: 'CODE128', displayValue: false, margin: 0, height: 60, width: 2 });
    }
    const page = document.createElement('style');
    page.textContent = `@page { size: ${width}mm ${height}mm; margin: 3mm; }`;
    document.head.append(page);
    document.body.append(sheet);
    document.body.classList.add('printing-labels');
    const done = () => { sheet.remove(); page.remove(); document.body.classList.remove('printing-labels'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
    setTimeout(done, 60000);
  };

  // Client <select> options: clientOptions() -> [{ value, label, data }]; data feeds the picker's columns.
  // The clients by default; kind 'packaging' the packaging suppliers, 'all' both (the filters of the
  // lists that hold both: Betárolás, Rendeléstörténet).
  // With both, a supplier is marked (beszállító).
  ui.clientOptions = async (kind) => (await FL.api.get('/api/lookup/clients', kind ? { kind } : {})).items.map((c) => ({
    value: c.id, label: kind === 'all' && c.kind === 'packaging' ? `${c.name} (beszállító)` : c.name,
    data: { code: c.code, tax: c.tax_number, zip: c.zip, city: c.city, street: c.address, kind: c.kind },
  }));

  /* ------------------------------------------------------------ barcode scanning
     scan({ id, label, placeholder }) renders the input; bindScan(root, id, onScan) sends the code.
     Hand scanners act as keyboards: they type the code in a burst (a few ms per character) or put
     it in at once, with or without an Enter after it. A burst is sent by itself SCAN_IDLE ms after
     its last character, so no Enter is needed; typing by hand is slower and ends with Enter. On the
     phone (PDA) two
     buttons sit next to the field: the camera reads the code where the browser can (BarcodeDetector,
     e.g. Chrome on Android), and the keyboard button hides the on-screen keyboard for devices with
     a built-in scanner (remembered on the device). */
  const canCamera = () => 'BarcodeDetector' in window && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const keyboardOff = () => { try { return localStorage.getItem('fl-scan-keyboard') === 'off'; } catch { return false; } };
  ui.scan = ({ id = 'scan', label = 'Vonalkód vagy kód beolvasása', placeholder = 'Olvasd be a vonalkódot, vagy írd be és nyomj Entert' } = {}) => html`
    <div class="scan">${FL.icon('barcode')}<label class="visually-hidden" for="${id}">${label}</label>
      <input id="${id}" type="text" inputmode="${keyboardOff() ? 'none' : 'text'}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="${placeholder}">
      <button class="scan__btn scan__kbd" type="button" data-scan-keyboard aria-pressed="${String(!keyboardOff())}" aria-label="Képernyő-billentyűzet">${FL.icon('keyboard')}</button>
      ${canCamera() ? html`<button class="scan__btn scan__cam" type="button" data-scan-camera aria-label="Beolvasás kamerával">${FL.icon('camera')}</button>` : ''}</div>`;
  const SCAN_GAP = 50; // ms between two characters: more than this is typing by hand
  const SCAN_IDLE = 150; // ms after the last character of a burst before it is sent
  const SCAN_MIN = 3; // a burst shorter than this waits for Enter
  ui.bindScan = (root, id, onScan) => {
    const input = root.querySelector(`#${id}`);
    if (!input) return null;
    let prev = 0;
    let last = 0;
    let manual = false;
    let timer = null;
    const submit = async (raw) => {
      clearTimeout(timer);
      const code = raw.trim();
      input.value = '';
      prev = 0;
      if (code) await onScan(code);
      // Back to the scan field, unless the handler moved focus on purpose (quantity, tracking ...).
      if (!document.activeElement || document.activeElement === document.body || document.activeElement === input) input.focus();
    };
    input.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      await submit(input.value);
    });
    input.addEventListener('input', () => {
      const now = performance.now();
      const len = input.value.length;
      if (prev === 0) manual = false; // a new code starts (one character, or the whole code at once)
      else if (len <= prev || now - last > SCAN_GAP) manual = true; // deleting, or a pause: by hand
      prev = len;
      last = now;
      clearTimeout(timer);
      if (!manual && input.value.trim().length >= SCAN_MIN) timer = setTimeout(() => { if (input.isConnected) submit(input.value); }, SCAN_IDLE);
    });
    const box = input.closest('.scan');
    const kbd = box.querySelector('[data-scan-keyboard]');
    if (kbd) {
      kbd.addEventListener('click', () => {
        const off = !keyboardOff();
        try { localStorage.setItem('fl-scan-keyboard', off ? 'off' : 'on'); } catch { /* storage blocked */ }
        input.setAttribute('inputmode', off ? 'none' : 'text');
        kbd.setAttribute('aria-pressed', String(!off));
        input.blur();
        input.focus();
        ui.toast(off ? 'Képernyő-billentyűzet kikapcsolva: a beépített szkenner olvas.' : 'Képernyő-billentyűzet bekapcsolva.', 'info');
      });
    }
    const cam = box.querySelector('[data-scan-camera]');
    if (cam) cam.addEventListener('click', async () => { const code = await ui.cameraScan(); if (code) await submit(code); else input.focus(); });
    return input;
  };

  // Full screen camera view that resolves with the first barcode it reads (or null when closed).
  ui.cameraScan = () => new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'camscan';
    d.setAttribute('aria-label', 'Beolvasás kamerával');
    d.innerHTML = String(html`<video class="camscan__video" playsinline muted></video>
      <div class="camscan__frame" aria-hidden="true"></div>
      <p class="camscan__status" role="status">Tartsd a vonalkódot a keretbe.</p>
      <button class="btn btn--primary btn--lg camscan__close" type="button" data-close>${FL.icon('x')}Mégse</button>`);
    document.body.appendChild(d);
    const video = d.querySelector('video');
    const status = d.querySelector('.camscan__status');
    let stream = null;
    let timer = null;
    let result = null;
    const finish = (code) => { result = code; if (d.open) d.close(); };
    d.addEventListener('close', () => {
      clearTimeout(timer);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      d.remove();
      resolve(result);
    });
    d.querySelector('[data-close]').addEventListener('click', () => finish(null));
    d.showModal();
    (async () => {
      try {
        const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix'];
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const detector = new window.BarcodeDetector({ formats: wanted.filter((f) => supported.includes(f)) });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (!d.open) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.srcObject = stream;
        await video.play();
        const tick = async () => {
          if (!d.open) return;
          try {
            const found = await detector.detect(video);
            const code = found.map((b) => b.rawValue).find(Boolean);
            if (code) { if (navigator.vibrate) navigator.vibrate(60); finish(code); return; }
          } catch { /* frame not ready yet */ }
          timer = setTimeout(tick, 120);
        };
        tick();
      } catch (err) {
        status.textContent = err && err.name === 'NotAllowedError'
          ? 'A kamerához nem kaptunk engedélyt. Engedélyezd a böngésző beállításaiban, vagy írd be a kódot.'
          : 'A kamera nem indítható ezen az eszközön. Írd be a kódot.';
        d.dataset.error = 'true';
      }
    })();
  });

  /* ------------------------------------------------------------ CSV import
     csvImport({ title, endpoint, help, templateName, templateColumns: [label...], extra: {...}, fields: [ui.field config], unit: 'tétel' })
     fields: form fields above the file (e.g. the client), sent along with the file.
     Flow: choose file -> POST endpoint with preview=1 -> server answers
       { rows: n, valid: n, errors: [{ line, message }], created?: n, updated?: n }
     -> user confirms -> POST again with preview=0 -> { imported: n, ... }.
     Resolves with the final server response, or undefined if cancelled. */
  ui.csvImport = ({ title, endpoint, help, templateName = 'sablon.csv', templateColumns = [], extra = {}, fields = [], unit = 'tétel' }) => new Promise((resolve) => {
    let file = null;
    const dlg = ui.dialog({
      title,
      size: 'wide',
      submitLabel: 'Ellenőrzés',
      body: html`
        ${help ? html`<p>${help}</p>` : ''}
        ${templateColumns.length ? html`<p class="small muted">Oszlopok: ${templateColumns.join('; ')}. Elválasztó: pontosvessző vagy vessző. <button class="link-btn" type="button" data-template>Sablon letöltése</button></p>` : ''}
        ${fields.map((f) => ui.field(f))}
        <div class="field"><label for="csv-file">CSV fájl</label><input class="input" id="csv-file" name="file" type="file" accept=".csv,text/csv" required></div>
        <div data-preview></div>`,
      onOpen: ({ form }) => {
        const t = form.querySelector('[data-template]');
        if (t) t.addEventListener('click', () => FL.downloadBlob(new Blob([`﻿${templateColumns.join(';')}\r\n`], { type: 'text/csv' }), templateName));
        form.querySelector('#csv-file').addEventListener('change', (e) => {
          file = e.target.files[0] || null;
          form.querySelector('[type="submit"]').textContent = 'Ellenőrzés';
          form.dataset.stage = 'check';
          form.querySelector('[data-preview]').innerHTML = '';
        });
      },
      onSubmit: async (form) => {
        if (!file) throw new FL.ApiError(400, 'bad_request', 'Válassz ki egy CSV fájlt.', { file: 'Válassz ki egy fájlt.' });
        const preview = form.dataset.stage !== 'commit';
        const more = Object.fromEntries(fields.map((f) => [f.name, form.elements[f.name] ? form.elements[f.name].value : '']));
        const res = await FL.api.upload(endpoint, file, { ...extra, ...more, preview: preview ? '1' : '0' });
        if (!preview) { ui.toast(`Importálva: ${FL.fmt.int(res.imported)} ${unit}.`, 'ok'); resolve(res); return true; }
        const box = form.querySelector('[data-preview]');
        box.innerHTML = String(html`
          ${ui.facts([{ label: 'Sorok', value: FL.fmt.int(res.rows) }, { label: 'Importálható', value: FL.fmt.int(res.valid) },
            ...(res.created !== undefined ? [{ label: 'Ebből új', value: FL.fmt.int(res.created) }, { label: 'Ebből frissül', value: FL.fmt.int(res.updated) }] : []),
            { label: 'Hibás', value: FL.fmt.int(res.errors.length) }])}
          ${res.errors.length ? ui.table({ columns: [{ key: 'line', label: 'Sor', align: 'r', cls: 'num' }, { key: 'message', label: 'Hiba' }], rows: res.errors.slice(0, 100) }) : ''}
          ${res.warnings && res.warnings.length ? ui.table({ caption: 'Figyelmeztetések (ezek a sorok is importálódnak)', columns: [{ key: 'line', label: 'Sor', align: 'r', cls: 'num' }, { key: 'message', label: 'Figyelmeztetés' }], rows: res.warnings.slice(0, 100) }) : ''}
          ${res.valid ? ui.notice(res.errors.length ? 'A hibás sorok kimaradnak. Az importálás a többit rögzíti.' : 'Minden sor rendben. Indíthatod az importálást.', res.errors.length ? 'warn' : 'ok') : ui.notice('Nincs importálható sor.', 'danger')}`);
        if (res.valid) {
          form.dataset.stage = 'commit';
          form.querySelector('[type="submit"]').textContent = `Importálás (${FL.fmt.int(res.valid)} sor)`;
        }
        return false;
      },
    });
    dlg.done.then((r) => { if (r === undefined) resolve(undefined); });
  });

  /* ------------------------------------------------------------ small helpers */

  // Selection set for tables with checkboxes. bind with ui.bind handlers 'select-row' / 'select-all'.
  ui.selection = (getRows, onChange) => {
    const set = new Set();
    return {
      set,
      handlers: {
        'select-row': (el) => { const id = Number(el.dataset.id); if (el.checked) set.add(id); else set.delete(id); onChange(set); },
        'select-all': (el) => { for (const r of getRows()) { if (el.checked) set.add(r.id); else set.delete(r.id); } onChange(set); },
      },
    };
  };


  // Disabled-looking button that explains why, for actions the user may not perform.
})();
