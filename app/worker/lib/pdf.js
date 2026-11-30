// A small PDF writer for the documents the WMS makes (átvételi jegyzőkönyv, átadási lista): A4 pages,
// Unicode text in Roboto (embedded, only the glyphs used), lines, JPEG images. No dependencies, runs
// in Node and in Workers alike.
//
//   const pdf = new Pdf();
//   pdf.text('Átvételi jegyzőkönyv', 40, 60, { size: 18, bold: true });
//   const y = pdf.paragraph('Hosszú szöveg ...', 40, 90, 515, { size: 10 });
//   pdf.image(jpegBytes, 40, y + 10, 160);          // width in points, height from the image
//   pdf.addPage();
//   const bytes = pdf.output();                      // Uint8Array
//
// Coordinates are points from the top left of the page (A4: 595 x 842).

import ROBOTO from './fonts/roboto-regular.js';

const W = 595.28;
const H = 841.89;

/* ------------------------------------------------------------ TrueType: parse and subset */
function b64(s) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseFont(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = {};
  const n = dv.getUint16(4);
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    const tag = String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    tables[tag] = { offset: dv.getUint32(o + 8), length: dv.getUint32(o + 12) };
  }
  const t = (tag) => tables[tag];
  const head = t('head').offset;
  const unitsPerEm = dv.getUint16(head + 18);
  const longLoca = dv.getInt16(head + 50) === 1;
  const numGlyphs = dv.getUint16(t('maxp').offset + 4);
  const hhea = t('hhea').offset;
  const ascent = dv.getInt16(hhea + 4);
  const descent = dv.getInt16(hhea + 6);
  const numH = dv.getUint16(hhea + 34);
  const hmtx = t('hmtx').offset;
  const advance = (gid) => dv.getUint16(hmtx + 4 * Math.min(gid, numH - 1));
  const loca = [];
  for (let i = 0; i <= numGlyphs; i++) loca.push(longLoca ? dv.getUint32(t('loca').offset + 4 * i) : dv.getUint16(t('loca').offset + 2 * i) * 2);
  // cmap: format 4 (BMP) is enough for Hungarian text
  const cmap = new Map();
  const c = t('cmap').offset;
  const subtables = dv.getUint16(c + 2);
  for (let i = 0; i < subtables; i++) {
    const platform = dv.getUint16(c + 4 + i * 8);
    const encoding = dv.getUint16(c + 6 + i * 8);
    const off = c + dv.getUint32(c + 8 + i * 8);
    if (dv.getUint16(off) !== 4 || !(platform === 3 && encoding === 1) && platform !== 0) continue;
    const segs = dv.getUint16(off + 6) / 2;
    const ends = off + 14;
    const starts = ends + segs * 2 + 2;
    const deltas = starts + segs * 2;
    const ranges = deltas + segs * 2;
    for (let s = 0; s < segs; s++) {
      const end = dv.getUint16(ends + s * 2);
      const start = dv.getUint16(starts + s * 2);
      const delta = dv.getInt16(deltas + s * 2);
      const range = dv.getUint16(ranges + s * 2);
      for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
        let gid;
        if (range === 0) gid = (cp + delta) & 0xffff;
        else {
          gid = dv.getUint16(ranges + s * 2 + range + (cp - start) * 2);
          if (gid) gid = (gid + delta) & 0xffff;
        }
        if (gid && !cmap.has(cp)) cmap.set(cp, gid);
      }
    }
    break;
  }
  return { bytes, dv, tables, unitsPerEm, numGlyphs, ascent, descent, advance, loca, cmap };
}

// The font with only these glyphs filled in (glyph ids stay the same, so the text needs no
// remapping). Composite glyphs bring their parts.
function subsetFont(f, used) {
  const glyf = f.tables.glyf.offset;
  const keep = new Set([0, ...used]);
  const stack = [...keep];
  while (stack.length) {
    const gid = stack.pop();
    const start = f.loca[gid];
    if (f.loca[gid + 1] === start) continue;
    let o = glyf + start;
    if (f.dv.getInt16(o) >= 0) continue; // simple glyph
    o += 10;
    for (;;) {
      const flags = f.dv.getUint16(o);
      const part = f.dv.getUint16(o + 2);
      if (!keep.has(part)) { keep.add(part); stack.push(part); }
      o += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      if (!(flags & 0x20)) break;
    }
  }
  const pieces = [];
  const loca = new Uint32Array(f.numGlyphs + 1);
  let size = 0;
  for (let gid = 0; gid < f.numGlyphs; gid++) {
    loca[gid] = size;
    if (keep.has(gid)) {
      const piece = f.bytes.subarray(glyf + f.loca[gid], glyf + f.loca[gid + 1]);
      pieces.push(piece);
      size += piece.length;
      if (size % 4) { const pad = 4 - (size % 4); pieces.push(new Uint8Array(pad)); size += pad; }
    }
  }
  loca[f.numGlyphs] = size;
  const glyfBytes = concat(pieces);
  const locaBytes = new Uint8Array((f.numGlyphs + 1) * 4);
  const ldv = new DataView(locaBytes.buffer);
  loca.forEach((v, i) => ldv.setUint32(i * 4, v));
  const copy = (tag) => f.bytes.slice(f.tables[tag].offset, f.tables[tag].offset + f.tables[tag].length);
  const head = copy('head');
  new DataView(head.buffer).setInt16(50, 1); // long loca
  new DataView(head.buffer).setUint32(8, 0); // checksum adjustment: not checked by PDF readers
  const out = { head, hhea: copy('hhea'), maxp: copy('maxp'), hmtx: copy('hmtx'), loca: locaBytes, glyf: glyfBytes };
  for (const tag of ['cvt ', 'fpgm', 'prep']) if (f.tables[tag]) out[tag] = copy(tag);
  return sfnt(out);
}

function sfnt(tables) {
  const tags = Object.keys(tables).sort();
  const headerLen = 12 + tags.length * 16;
  let offset = headerLen;
  const dir = new Uint8Array(headerLen);
  const dv = new DataView(dir.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, tags.length);
  const body = [];
  tags.forEach((tag, i) => {
    const data = tables[tag];
    const o = 12 + i * 16;
    for (let k = 0; k < 4; k++) dir[o + k] = tag.charCodeAt(k);
    dv.setUint32(o + 4, checksum(data));
    dv.setUint32(o + 8, offset);
    dv.setUint32(o + 12, data.length);
    const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
    padded.set(data);
    body.push(padded);
    offset += padded.length;
  });
  return concat([dir, ...body]);
}

function checksum(data) {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum = (sum + ((data[i] << 24) | ((data[i + 1] || 0) << 16) | ((data[i + 2] || 0) << 8) | (data[i + 3] || 0))) >>> 0;
  return sum;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/* ------------------------------------------------------------ JPEG size */
function jpegInfo(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('not a JPEG');
  let o = 2;
  while (o < bytes.length) {
    if (bytes[o] !== 0xff) { o++; continue; }
    const marker = bytes[o + 1];
    const len = (bytes[o + 2] << 8) | bytes[o + 3];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: (bytes[o + 5] << 8) | bytes[o + 6], width: (bytes[o + 7] << 8) | bytes[o + 8], components: bytes[o + 9] };
    }
    o += 2 + len;
  }
  throw new Error('JPEG without size');
}

/* ------------------------------------------------------------ the document */
let FONT = null;
const enc = new TextEncoder();

export class Pdf {
  constructor() {
    FONT ||= parseFont(b64(ROBOTO));
    this.font = FONT;
    this.pages = [];
    this.images = [];
    this.used = new Set();
    this.addPage();
  }

  addPage() {
    this.ops = [];
    this.pages.push(this.ops);
    return this;
  }

  // Width of a text in points at a size.
  width(str, size = 10) {
    let w = 0;
    for (const ch of String(str)) w += this.font.advance(this.font.cmap.get(ch.codePointAt(0)) || 0);
    return (w / this.font.unitsPerEm) * size;
  }

  hex(str) {
    let out = '';
    for (const ch of String(str)) {
      const gid = this.font.cmap.get(ch.codePointAt(0)) || 0;
      this.used.add(gid);
      this.chars ||= new Map();
      if (gid) this.chars.set(gid, ch);
      out += gid.toString(16).padStart(4, '0');
    }
    return out;
  }

  // One line of text; y is the baseline. bold: drawn with a thin outline as well.
  text(str, x, y, { size = 10, bold = false, gray = 0, align = 'left' } = {}) {
    if (align === 'right') x -= this.width(str, size);
    this.ops.push(`BT /F1 ${size} Tf ${gray} g ${bold ? `2 Tr ${(size / 40).toFixed(2)} w ${gray} G` : '0 Tr'} ${x.toFixed(2)} ${(H - y).toFixed(2)} Td <${this.hex(str)}> Tj ET`);
    return this;
  }

  // Wraps a text into the width; returns the y below the last line.
  paragraph(str, x, y, width, { size = 10, lineHeight = 1.35, bold = false, gray = 0 } = {}) {
    for (const para of String(str).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (line && this.width(next, size) > width) {
          this.text(line, x, y, { size, bold, gray });
          y += size * lineHeight;
          line = word;
        } else line = next;
      }
      this.text(line, x, y, { size, bold, gray });
      y += size * lineHeight;
    }
    return y;
  }

  line(x1, y1, x2, y2, { width = 0.5, gray = 0.6 } = {}) {
    this.ops.push(`${gray} G ${width} w ${x1.toFixed(2)} ${(H - y1).toFixed(2)} m ${x2.toFixed(2)} ${(H - y2).toFixed(2)} l S`);
    return this;
  }

  rect(x, y, w, h, { fill = 0.95 } = {}) {
    this.ops.push(`${fill} g ${x.toFixed(2)} ${(H - y - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    return this;
  }

  // A JPEG image, w points wide (height from its proportions). Returns its height.
  image(jpeg, x, y, w, maxH = Infinity) {
    const info = jpegInfo(jpeg);
    let h = (w * info.height) / info.width;
    if (h > maxH) { w = (w * maxH) / h; h = maxH; }
    const name = `Im${this.images.length + 1}`;
    this.images.push({ name, bytes: jpeg, ...info });
    this.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(H - y - h).toFixed(2)} cm /${name} Do Q`);
    return h;
  }

  output() {
    const objects = []; // [id, bytes parts]
    const add = (parts) => { objects.push(parts); return objects.length; };
    const str = (s) => enc.encode(s);
    const stream = (dict, data) => [str(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, str('\nendstream')];

    const fontBytes = subsetFont(this.font, this.used);
    const fontFile = add(stream('', fontBytes));
    const scale = 1000 / this.font.unitsPerEm;
    const gids = [...this.used].sort((a, b) => a - b);
    const widths = gids.map((g) => `${g} [${Math.round(this.font.advance(g) * scale)}]`).join(' ');
    const descriptor = add([str(`<< /Type /FontDescriptor /FontName /AAAAAA+Roboto /Flags 32 /FontBBox [-737 -271 1148 1056] /ItalicAngle 0
      /Ascent ${Math.round(this.font.ascent * scale)} /Descent ${Math.round(this.font.descent * scale)} /CapHeight 711 /StemV 80 /FontFile2 ${fontFile} 0 R >>`)]);
    const cid = add([str(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+Roboto /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >>
      /FontDescriptor ${descriptor} 0 R /W [${widths}] /CIDToGIDMap /Identity >>`)]);
    const bf = [...(this.chars || new Map())].map(([g, ch]) => `<${g.toString(16).padStart(4, '0')}> <${[...ch].map((c) => c.codePointAt(0).toString(16).padStart(4, '0')).join('')}>`);
    const cmapText = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange
${bf.length} beginbfchar ${bf.join(' ')} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
    const toUnicode = add(stream('', str(cmapText)));
    const font = add([str(`<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Roboto /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUnicode} 0 R >>`)]);
    const xobjects = this.images.map((im) => `/${im.name} ${add(stream(`/Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /${im.components === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode`, im.bytes))} 0 R`).join(' ');
    const pagesId = objects.length + 1 + this.pages.length * 2;
    const kids = [];
    for (const ops of this.pages) {
      const content = add(stream('', str(ops.join('\n'))));
      kids.push(add([str(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${content} 0 R
        /Resources << /Font << /F1 ${font} 0 R >> /XObject << ${xobjects} >> >> >>`)]));
    }
    add([str(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`)]);
    const catalog = add([str(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)]);

    const parts = [str('%PDF-1.7\n%âãÏÓ\n')];
    const offsets = [];
    let pos = parts[0].length;
    objects.forEach((obj, i) => {
      offsets.push(pos);
      const chunk = [str(`${i + 1} 0 obj\n`), ...obj, str('\nendobj\n')];
      for (const c of chunk) { parts.push(c); pos += c.length; }
    });
    const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    parts.push(str(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${pos}\n%%EOF\n`));
    return concat(parts);
  }
}

export const PAGE = { width: W, height: H };
