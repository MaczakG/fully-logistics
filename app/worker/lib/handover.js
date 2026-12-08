// Átadási lista (docs/specifikacio.md 5., CS7): the parcels handed to one courier, with the
// driver's signature. Made when the handover is closed.

import { Pdf, PAGE } from './pdf.js';

const M = 40;
const R = PAGE.width - M;

// data: { company, number, carrier, at (Date), user, driver, plate, packages: [{ order, external, customer, city, tracking, weight_g, cod }],
//         signature: jpeg }
export function handoverPdf(data) {
  const pdf = new Pdf();
  let y = M + 10;
  const need = (h) => { if (y + h > PAGE.height - M) { pdf.addPage(); y = M + 10; } };
  const date = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', dateStyle: 'long', timeStyle: 'short' }).format(data.at);

  pdf.text(data.company || 'Fully Logistics', M, y, { size: 9, gray: 0.35 });
  pdf.text(data.number, R, y, { size: 9, gray: 0.35, align: 'right' });
  y += 24;
  pdf.text(`Átadási lista: ${data.carrier}`, M, y, { size: 20, bold: true });
  y += 20;
  pdf.text(`${date} · átadta: ${data.user} · ${data.packages.length} csomag`, M, y, { size: 10, gray: 0.35 });
  y += 16;
  if (data.driver || data.plate) {
    pdf.text(`Futár: ${data.driver || '-'} · rendszám: ${data.plate || '-'}`, M, y, { size: 10, bold: true });
    y += 16;
  }
  y += 6;

  const cols = [M, M + 28, M + 120, M + 270, M + 360, M + 450];
  const head = () => {
    pdf.rect(M, y, R - M, 18);
    ['#', 'Rendelés', 'Címzett', 'Csomagszám', 'Súly', 'Utánvét'].forEach((t, i) => pdf.text(t, cols[i] + 4, y + 12, { size: 9, bold: true }));
    y += 18;
  };
  head();
  let weight = 0;
  let cod = 0;
  data.packages.forEach((p, i) => {
    if (y + 16 > PAGE.height - M - 120) { pdf.addPage(); y = M + 10; head(); }
    pdf.text(String(i + 1), cols[0] + 4, y + 11, { size: 8 });
    pdf.text(p.order, cols[1] + 4, y + 11, { size: 8 });
    pdf.text(`${p.customer}, ${p.city}`.slice(0, 30), cols[2] + 4, y + 11, { size: 8 });
    pdf.text(p.tracking, cols[3] + 4, y + 11, { size: 8 });
    pdf.text(`${(p.weight_g / 1000).toFixed(2).replace('.', ',')} kg`, cols[4] + 4, y + 11, { size: 8 });
    pdf.text(p.cod ? `${Math.round(p.cod).toLocaleString('hu-HU')} Ft` : '', cols[5] + 4, y + 11, { size: 8 });
    y += 16;
    pdf.line(M, y, R, y);
    weight += p.weight_g;
    cod += p.cod || 0;
  });
  y += 14;
  pdf.text(`Összesen: ${data.packages.length} csomag, ${(weight / 1000).toFixed(2).replace('.', ',')} kg${cod ? `, utánvét ${Math.round(cod).toLocaleString('hu-HU')} Ft` : ''}`, M, y, { size: 10, bold: true });
  y += 30;
  need(120);
  pdf.text('A csomagokat átvettem:', M, y, { size: 10 });
  y += 10;
  if (data.signature) pdf.image(data.signature, M, y, 200, 70);
  y += 78;
  pdf.line(M, y, M + 240, y);
  pdf.text(`A futár aláírása (${data.carrier}${data.driver ? `, ${data.driver}` : ''}${data.plate ? `, ${data.plate}` : ''})`, M, y + 12, { size: 9 });
  return pdf.output();
}
