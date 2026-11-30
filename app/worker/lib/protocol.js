// Átvételi jegyzőkönyv (docs/specifikacio.md 1., Jegyzőkönyv): made when a receipt is closed with at
// least one discrepancy. Header (client, carrier, plate, delivery note, date, time, receiver), the
// table of discrepancies, their photos, the two signatures or "A sofőr az aláírást megtagadta".

import { Pdf, PAGE } from './pdf.js';

const M = 40;
const R = PAGE.width - M;

// data: { company, number, receipt, client, receiver, issues: [{ sku, name, type, qty, description, photos: [jpeg] }],
//         warehouseSignature: jpeg, driverSignature: jpeg | null, driverRefused, at (Date) }
export function protocolPdf(data) {
  const pdf = new Pdf();
  let y = M + 10;
  const need = (h) => { if (y + h > PAGE.height - M) { pdf.addPage(); y = M + 10; } };

  pdf.text(data.company || 'Fully Logistics', M, y, { size: 9, gray: 0.35 });
  pdf.text(data.number, R, y, { size: 9, gray: 0.35, align: 'right' });
  y += 24;
  pdf.text('Átvételi jegyzőkönyv', M, y, { size: 20, bold: true });
  pdf.text(data.number, R, y, { size: 14, bold: true, align: 'right' });
  y += 22;

  const date = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', dateStyle: 'long' }).format(data.at);
  const time = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', timeStyle: 'short' }).format(data.at);
  const head = [
    ['Ügyfél', `${data.client.name} (${data.client.code})`],
    ['Fuvarozó', data.receipt.carrier_name || '-'],
    ['Rendszám', data.receipt.plate || '-'],
    ['Szállítólevél / CMR szám', data.receipt.delivery_note],
    ['Átvétel', data.receipt.number],
    ['Dátum, időpont', `${date}, ${time}`],
    ['Átvevő', data.receiver],
  ];
  for (const [k, v] of head) {
    pdf.text(k, M, y, { size: 10, gray: 0.35 });
    pdf.text(v, M + 150, y, { size: 10 });
    y += 15;
  }
  y += 10;

  pdf.text('Eltérések', M, y, { size: 13, bold: true });
  y += 10;
  const cols = [M, M + 190, M + 270, M + 330];
  pdf.rect(M, y, R - M, 18);
  ['Cikk', 'Típus', 'Mennyiség', 'Leírás'].forEach((t, i) => pdf.text(t, cols[i] + 4, y + 12, { size: 9, bold: true }));
  y += 18;
  for (const it of data.issues) {
    const desc = it.description || '-';
    const lines = Math.max(1, Math.ceil(pdf.width(desc, 9) / (R - cols[3] - 8)));
    const h = Math.max(18, lines * 12 + 6);
    need(h);
    pdf.paragraph(`${it.sku} ${it.name}`.slice(0, 60), cols[0] + 4, y + 12, cols[1] - cols[0] - 8, { size: 9, lineHeight: 1.3 });
    pdf.text(it.type, cols[1] + 4, y + 12, { size: 9 });
    pdf.text(String(it.qty), cols[2] + 4, y + 12, { size: 9 });
    pdf.paragraph(desc, cols[3] + 4, y + 12, R - cols[3] - 8, { size: 9, lineHeight: 1.3 });
    y += h;
    pdf.line(M, y, R, y);
  }
  y += 18;

  const photos = data.issues.flatMap((it) => it.photos.map((p) => ({ p, caption: `${it.sku}: ${it.type}` })));
  if (photos.length) {
    need(40);
    pdf.text('Fotók', M, y, { size: 13, bold: true });
    y += 12;
    let x = M;
    let rowH = 0;
    for (const { p, caption } of photos) {
      if (x + 160 > R) { x = M; y += rowH + 22; rowH = 0; }
      need(150);
      try {
        const h = pdf.image(p, x, y, 160, 130);
        pdf.text(caption, x, y + h + 11, { size: 8, gray: 0.35 });
        rowH = Math.max(rowH, h);
        x += 172;
      } catch { /* not a JPEG: left out */ }
    }
    y += rowH + 30;
  }

  need(140);
  pdf.text('Aláírások', M, y, { size: 13, bold: true });
  y += 14;
  const half = (R - M) / 2;
  if (data.warehouseSignature) pdf.image(data.warehouseSignature, M, y, 180, 70);
  if (data.driverSignature) pdf.image(data.driverSignature, M + half, y, 180, 70);
  else if (data.driverRefused) pdf.paragraph('A sofőr az aláírást megtagadta.', M + half, y + 30, half - 10, { size: 10, bold: true });
  y += 78;
  pdf.line(M, y, M + half - 20, y);
  pdf.line(M + half, y, R, y);
  pdf.text(`Raktáros: ${data.receiver}`, M, y + 12, { size: 9 });
  pdf.text('Sofőr', M + half, y + 12, { size: 9 });
  y += 34;
  need(30);
  pdf.paragraph(`A szállítólevélre / CMR-re a raktáros ráírja: „Átvétel fenntartással, lásd jegyzőkönyv sz. ${data.number}”.`, M, y, R - M, { size: 9, gray: 0.35 });
  return pdf.output();
}
