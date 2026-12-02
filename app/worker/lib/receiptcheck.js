// ÁT6 mennyiségi ellenőrzés (docs/specifikacio.md 1.): per article of a receipt, the units typed in
// against the delivery note's pieces. A unit's pieces come from the article (full pallet: pallet_qty,
// full box: box_qty; a piece is 1).
//   full = Σ units × unit pieces
//   delivery note = full                     -> ok: every unit full
//   full − unit < delivery note < full       -> one broken unit of (delivery note − (units − 1) × unit)
//                                               pieces; the operator chooses which one and confirms
//   anything else                            -> mismatch: a discrepancy (ÁT7) is recorded, a protocol is made
// With several lines (3 boxes + 5 pieces) their sum is compared. A line whose unit pieces are not
// known, or no delivery note number (lines from before), is not checked.

export const unitSize = (unitType, p) => (unitType === 'piece' ? 1 : unitType === 'pallet' ? p.pallet_qty : p.box_qty) || null;

// lines: the receipt's lines with product_id, unit_type, qty, note_qty, broken_no, broken_qty,
// pallet_qty, box_qty, sku, name, status; issues: the receipt's discrepancies (line_id).
export function articleChecks(lines, issues = []) {
  const byProduct = new Map();
  for (const l of lines) {
    if (!l.product_id || l.status === 'pending') continue;
    if (!byProduct.has(l.product_id)) byProduct.set(l.product_id, []);
    byProduct.get(l.product_id).push(l);
  }
  const out = [];
  for (const [productId, ls] of byProduct) {
    const last = ls[ls.length - 1];
    const note = [...ls].reverse().find((l) => l.note_qty != null);
    const c = { product_id: productId, sku: last.sku, name: last.name, line_ids: ls.map((l) => l.id), note_qty: note ? note.note_qty : null,
      full_qty: null, state: 'unknown', broken: null, has_issue: issues.some((i) => ls.some((l) => l.id === i.line_id)) };
    const sizes = ls.map((l) => unitSize(l.unit_type, l));
    if (c.note_qty == null || sizes.some((s) => !s)) { out.push(c); continue; }
    c.full_qty = ls.reduce((a, l, i) => a + l.qty * sizes[i], 0);
    const d = c.full_qty - c.note_qty;
    if (d === 0) c.state = 'ok';
    else {
      // one broken unit: a pallet or box line whose unit is bigger than what is missing
      const candidates = ls.map((l, i) => ({ line_id: l.id, unit_type: l.unit_type, units: l.qty, qty: sizes[i] - d, size: sizes[i] }))
        .filter((x) => x.unit_type !== 'piece' && d > 0 && d < x.size);
      if (candidates.length) {
        const chosen = ls.find((l) => l.broken_no && candidates.some((x) => x.line_id === l.id && x.qty === l.broken_qty && l.broken_no <= l.qty));
        c.state = chosen ? 'broken_confirmed' : 'broken';
        c.broken = { candidates, line_id: chosen ? chosen.id : null, no: chosen ? chosen.broken_no : null, qty: chosen ? chosen.broken_qty : candidates[0].qty };
      } else c.state = 'mismatch';
    }
    out.push(c);
  }
  return out;
}

// What keeps the receipt from closing (ÁT8): a broken unit not chosen, a mismatch with no discrepancy.
export function closeProblems(checks) {
  const out = [];
  for (const c of checks) {
    if (c.state === 'broken') out.push(`${c.sku}: válaszd ki a bontott egységet (${c.broken.qty} db).`);
    if (c.state === 'mismatch' && !c.has_issue) out.push(`${c.sku}: a szállítólevél szerint ${c.note_qty} db, a beírt egységekből ${c.full_qty} db. Rögzítsd az eltérést (ÁT7).`);
  }
  return out;
}
