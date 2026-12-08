/* Teendők (#/teendok): the shift lead's to-dos, or on the client portal the client's own. Every
   to-do closes with a decision (docs/specifikacio.md 0.). A to-do that has its own screen (a return
   to decide on, a short location ...) links there; the rest close here with a written decision. */
(() => {
  'use strict';
  const FL = window.FL;
  const { html, ui, api, fmt } = FL;

  FL.view('todos', {
    async render(root, ctx) {
      root.classList.add('list-page');
      const status = ctx.query.get('status') || 'open';
      const kind = ctx.query.get('kind') || '';
      const kinds = FL.state.meta.todoKinds;
      const { items } = await api.get('/api/todos', { status, kind });
      const portal = FL.role() === 'client';
      const columns = [
        { key: 'created_at', label: 'Mikor', render: (t) => fmt.dateTime(t.created_at) },
        { key: 'kind', label: 'Típus', render: (t) => kinds[t.kind] || t.kind },
        { key: 'title', label: 'Teendő', render: (t) => html`${t.link ? html`<a href="${t.link}">${t.title}</a>` : t.title}
          ${t.details && t.details.photos && t.details.photos.length ? html` <span class="thumbs">${t.details.photos.map((d) => html`<a href="${api.documentUrl(d, true)}" target="_blank" rel="noopener"><img src="${api.documentUrl(d, true)}" alt="Fotó" loading="lazy"></a>`)}</span>` : ''}` },
        ...(portal ? [] : [{ key: 'client_name', label: 'Ügyfél' }]),
        { key: 'status', label: 'Állapot', render: (t) => FL.status('todo', t.status) },
        { key: 'decision', label: 'Döntés', render: (t) => (t.status === 'closed' ? `${t.decision}${t.decided_by_name ? ` (${t.decided_by_name})` : ''}` : '') },
        {
          key: 'act', label: '', cls: 'w-actions', render: (t) => {
            if (t.status !== 'open') return '';
            // VR7: the client chooses one of the two buttons
            if (t.kind === 'return_decision') return html`${(t.details.choices || []).map((c) => html`<button class="btn btn--sm" type="button" data-action="decide" data-id="${t.ref_id}" data-choice="${c}">${c}</button> `)}`;
            if (['return_unmatched', 'return_action', 'client_request'].includes(t.kind)) return t.link ? html`<a class="btn btn--sm" href="${t.link}">Megnyitás</a>` : '';
            // an overweight package goes to the courier once approved
            if (t.kind === 'overweight') return html`<button class="btn btn--sm" type="button" data-action="approve" data-id="${t.id}">${FL.icon('check')}Jóváhagyás</button>`;
            return html`<button class="btn btn--sm" type="button" data-action="close" data-id="${t.id}" ${t.link ? '' : FL.raw('data-row-open')}>${FL.icon('check')}Lezárás döntéssel</button>`;
          },
        },
      ];
      root.innerHTML = String(html`
        ${ui.pageHead({ title: 'Teendők', actions: html`<button class="btn" type="button" data-action="export" data-tool="export">${FL.icon('download-simple')}Exportálás</button>` })}
        <form class="toolbar" data-filters role="search">
          ${ui.field({ name: 'status', label: 'Állapot', type: 'select', value: status, options: [['open', 'Nyitott'], ['closed', 'Lezárt'], ['all', 'Mind']] })}
          ${portal ? '' : ui.field({ name: 'kind', label: 'Típus', type: 'select', value: kind, placeholder: 'Mind', options: Object.entries(kinds) })}
          ${ui.searchButtons(status !== 'open' || kind ? { href: '#/teendok' } : {})}
        </form>
        ${ui.table({ caption: 'Teendők', rows: items, columns, empty: status === 'open' ? 'Nincs nyitott teendő.' : 'Nincs ilyen teendő.' })}`);
      root.querySelector('[data-filters]').addEventListener('submit', (e) => {
        e.preventDefault();
        const f = e.target;
        FL.go(`#/teendok${FL.qs({ status: f.status.value === 'open' ? '' : f.status.value, kind: f.kind ? f.kind.value : '' })}`);
      });
      ui.bind(root, {
        close: (el) => {
          const t = items.find((x) => x.id === Number(el.dataset.id));
          ui.dialog({
            title: t.title,
            size: 'narrow',
            submitLabel: 'Lezárás',
            body: html`${t.details && t.details.text ? html`<p>${t.details.text}</p>` : ''}
              ${ui.field({ name: 'decision', label: 'Döntés', type: 'textarea', rows: 3, required: true, hint: 'Mi lett a teendővel? Ez marad meg a naplóban.' })}`,
            onSubmit: async (form) => {
              await api.post(`/api/todos/${t.id}/close`, ui.formValues(form));
              ui.toast('Teendő lezárva.', 'ok');
              FL.reload();
            },
          });
        },
        decide: async (el) => { if (await FL.returnDecision(Number(el.dataset.id), el.dataset.choice)) FL.reload(); },
        approve: (el) => {
          const t = items.find((x) => x.id === Number(el.dataset.id));
          ui.dialog({
            title: t.title,
            size: 'narrow',
            submitLabel: 'Jóváhagyás',
            body: html`${t.details && t.details.text ? html`<p>${t.details.text}</p>` : ''}`,
            onSubmit: async () => {
              await api.post(`/api/packing/${t.ref_id}/approve-weight`);
              ui.toast('Jóváhagyva: a csomag mehet a futárnak.', 'ok');
              FL.reload();
            },
          });
        },
        export: () => ui.exportCsv('teendok', columns, items),
      });
      return null;
    },
  });
})();
