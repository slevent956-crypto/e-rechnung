// Erzeugt PDF, Text und ZIP – alles im Browser.
import { present } from './invoice.js';

/* ---------- Dateinamen ---------- */
export function baseName(inv) {
  const s = `${inv.typeName.split(' ')[0]} ${inv.number} ${inv.seller.name}`.normalize('NFC');
  return s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Rechnung';
}

/* ---------- Text ---------- */
const W = 78;
function wrap(text, width) {
  return String(text).split('\n').flatMap(par => {
    const out = ['']; 
    for (let word of par.split(/ +/)) {
      while (word.length > width) { if (out.at(-1)) out.push(''); out[out.length - 1] = word.slice(0, width); word = word.slice(width); out.push(''); }
      const cur = out.at(-1);
      if (!cur) out[out.length - 1] = word; else if (cur.length + 1 + word.length <= width) out[out.length - 1] += ' ' + word; else out.push(word);
    }
    return out;
  });
}
export function toText(inv) {
  const v = present(inv), out = [];
  const pairs = (rows, pad = 24) => rows.forEach(([k, val]) => wrap(val, W - pad).forEach((l, i) => out.push((i ? '' : k + ':').padEnd(pad) + l)));
  const head = s => out.push('', s.toUpperCase(), '-'.repeat(W));
  const right = (l, r) => { const ls = wrap(l, W - r.length - 2); ls.forEach((x, i) => out.push(i === ls.length - 1 ? x.padEnd(W - r.length) + r : x)); };
  out.push('='.repeat(W), ...wrap(`${v.title.toUpperCase()} ${v.number}`, W), '='.repeat(W), '');
  pairs(v.facts);
  for (const p of [v.seller, v.buyer, ...v.others].filter(Boolean)) { head(p.label); [p.name, ...p.lines].filter(Boolean).forEach(l => out.push(...wrap(l, W))); pairs(p.details, 16); }
  if (v.notes.length) { head('Bemerkungen'); v.notes.forEach((n, i) => { if (i) out.push(''); out.push(...wrap(n, W)); }); }
  if (v.lines.length) {
    head('Positionen');
    v.lines.forEach((l, i) => {
      if (i) out.push('');
      const pad = ' '.repeat(4 + l.depth * 2);
      const ownLine = l.id.length + 2 > pad.length; if (ownLine) out.push(`Pos. ${l.id}`);
      wrap(l.name, W - pad.length).forEach((x, j) => out.push(j || ownLine ? pad + x : `${l.id}  `.padEnd(pad.length) + x));
      l.details.forEach(d => wrap(d, W - pad.length).forEach(x => out.push(pad + x)));
      const calc = [l.qty && l.price ? `${l.qty} x ${l.price}` : l.qty || l.price, l.rate && `USt. ${l.rate}`].filter(Boolean).join('   ');
      if (calc || l.total) out.push((pad + calc).padEnd(W - l.total.length) + l.total);
    });
  }
  head('Summen');
  v.sums.forEach(([k, val]) => right(k, val));
  out.push('='.repeat(W)); right(v.dueLabel.toUpperCase(), v.due); out.push('='.repeat(W));
  v.taxNotes.forEach(n => out.push(...wrap(n, W)));
  if (v.payment.length) { head('Zahlung'); pairs(v.payment); }
  if (v.attachments.length) { head('Anlagen'); v.attachments.forEach(a => out.push(...wrap([a.name, a.description, a.url].filter(Boolean).join(' – '), W))); }
  return out.map(l => l.replace(/\u00a0/g, ' ').trimEnd()).join('\n') + '\n';
}

/* ---------- PDF ---------- */
let ready;
export const loadPdfWriter = () => ready ||= (async () => {
  const script = new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = './vendor/jspdf.umd.min.js'; s.onload = ok; s.onerror = fail; document.head.append(s);
  });
  const font = async f => {
    const res = await fetch(`./fonts/${f}.ttf`); if (!res.ok) throw new Error('Schrift fehlt');
    const b = new Uint8Array(await res.arrayBuffer()); let s = '';
    for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
    return btoa(s);
  };
  const [regular, bold] = await Promise.all([font('regular'), font('bold'), script]);
  return { regular, bold };
})().catch(e => { ready = null; throw e; });

export async function toPdf(inv) {
  const fonts = await loadPdfWriter();
  const v = present(inv);
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
  for (const style of ['regular', 'bold']) { doc.addFileToVFS(`${style}.ttf`, fonts[style]); doc.addFont(`${style}.ttf`, 'Sans', style === 'bold' ? 'bold' : 'normal'); }
  doc.setProperties({ title: `${v.title} ${v.number}`, author: inv.seller.name, creator: 'E-Rechnung' });
  const L = 20, R = 190, BOTTOM = 276, INK = 25, GREY = 105;
  let y = 22;
  const lh = size => size * 0.3528 * 1.36;
  const style = (size, bold, color = INK) => { doc.setFont('Sans', bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.setTextColor(color); };
  const tidy = s => String(s).replace(/\t/g, ' ').replace(/\u202f/g, '\u00a0');
  const split = (s, w) => doc.splitTextToSize(tidy(s), w);
  const space = h => { if (y + h > BOTTOM) { doc.addPage(); y = 22; return true; } return false; };
  // Textblock mit automatischem Seitenumbruch
  const block = (s, x, w, size = 9, bold = false, color = INK) => {
    style(size, bold, color);
    for (const line of split(s, w)) { if (space(lh(size))) style(size, bold, color); doc.text(line, x, y); y += lh(size); }
  };
  const rule = (color = 215, width = 0.2) => { doc.setDrawColor(color); doc.setLineWidth(width); doc.line(L, y, R, y); };
  const heading = s => { y += 5; space(16); style(10.5, true); doc.text(s, L, y); y += 2.2; rule(); y += 5; };
  const pairs = (rows, x, labelW, w, size = 8.5) => rows.forEach(([k, val]) => {
    style(size); const ls = split(val, w - labelW);
    ls.forEach((l, i) => { space(lh(size)); if (!i) { style(size, false, GREY); doc.text(k, x, y); } style(size); doc.text(l, x + labelW, y); y += lh(size); });
  });

  // Kopf
  style(18, true); split(`${v.title} ${v.number}`, R - L).forEach(l => { doc.text(l, L, y); y += lh(18); });
  y += 4;
  const top = y; let end = y;
  const partyBlock = (p, x, w) => {
    block(p.label, x, w, 8, false, GREY); if (p.name) block(p.name, x, w, 10, true);
    p.lines.forEach(l => block(l, x, w)); if (p.details.length) { y += 1.5; pairs(p.details, x, 24, w, 8); }
  };
  [v.seller, v.buyer].forEach((p, i) => { if (!p) return; y = top; partyBlock(p, L + i * 88, 80); end = Math.max(end, y); });
  y = end + 3;
  v.others.forEach(p => { y += 2; space(20); partyBlock(p, L, 80); });
  if (v.facts.length) { y += 1; rule(); y += 6; pairs(v.facts, L, 45, R - L, 9); }
  if (v.notes.length) { heading('Bemerkungen'); v.notes.forEach(n => { block(n, L, R - L); y += 1.5; }); }

  // Positionen
  if (v.lines.length) {
    const X = { id: L, name: L + 12, qty: 128, price: 154, rate: 168, total: R };
    const tableHead = () => {
      style(8, false, GREY); doc.text('Pos.', X.id, y); doc.text('Bezeichnung', X.name, y);
      for (const [k, t] of [['qty', 'Menge'], ['price', 'Einzelpreis'], ['rate', 'USt.'], ['total', 'Betrag']]) doc.text(t, X[k], y, { align: 'right' });
      y += 2; rule(); y += 4.8;
    };
    y += 5; space(24); style(10.5, true); doc.text('Positionen', L, y); y += 6; tableHead();
    for (const l of v.lines) {
      const ind = l.depth * 3;
      style(9, true); const names = split(l.name, 80 - ind);
      const right = [['price', l.price, 26], ['rate', l.rate, 13], ['total', l.total, 21]];
      style(9); const qty = split(l.qty, 20), id = split(l.id, 11);
      if (space(Math.max(names.length, qty.length) * lh(9) + 2)) tableHead();
      const y0 = y;
      style(9); id.forEach((s, i) => doc.text(s, X.id, y0 + i * lh(9)));
      qty.forEach((s, i) => doc.text(s, X.qty, y0 + i * lh(9), { align: 'right' }));
      for (const [k, s, w] of right) { let size = 9; style(size); while (doc.getTextWidth(s) > w && size > 5) style(size -= 0.5); doc.text(s, X[k], y0, { align: 'right' }); }
      style(9, true); names.forEach(s => { if (space(lh(9))) { tableHead(); style(9, true); } doc.text(s, X.name + ind, y); y += lh(9); });
      for (const d of l.details) { style(8, false, GREY); for (const s of split(d, 80 - ind)) { if (space(lh(8))) { tableHead(); style(8, false, GREY); } doc.text(s, X.name + ind, y); y += lh(8); } }
      y = Math.max(y, y0 + qty.length * lh(9), y0 + id.length * lh(9)); // kurze Namen, lange Menge
      if (y > BOTTOM) continue;
      y -= 1.4; rule(230, 0.15); y += 5;
    }
  }

  // Summen
  y += 3; space(Math.min(v.sums.length * 6 + 14, 90));
  for (const [k, val] of v.sums) {
    style(9); const ls = split(k, 88); space(ls.length * lh(9));
    ls.forEach((s, i) => { if (i === ls.length - 1) doc.text(val, R, y, { align: 'right' }); doc.text(s, 70, y); y += lh(9); });
    y += 0.6;
  }
  space(12); doc.setDrawColor(INK); doc.setLineWidth(0.4); doc.line(70, y - 1.5, R, y - 1.5); y += 4.5;
  style(12, true); doc.text(v.dueLabel, 70, y); doc.text(v.due, R, y, { align: 'right' }); y += 5;
  v.taxNotes.forEach(n => block(n, 70, R - 70, 8, false, GREY));
  if (v.payment.length) { heading('Zahlung'); pairs(v.payment, L, 45, R - L, 9); }
  if (v.attachments.length) { heading('Anlagen in der Rechnungsdatei'); v.attachments.forEach(a => block([a.name, a.description, a.url].filter(Boolean).join(' – '), L, R - L)); }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); style(7.5, false, GREY);
    doc.text('Lesbare Ansicht der E-Rechnung. Rechtlich maßgeblich ist die Originaldatei.', L, 287); doc.text(`Seite ${i} von ${pages}`, R, 287, { align: 'right' });
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

/* ---------- ZIP (unkomprimiert, ohne Bibliothek) ---------- */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
export const crc32 = b => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
export function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = []; let offset = 0;
  const d = new Date(), time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, day = (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
  const header = (sig, central, name, f, crc, at) => {
    const b = new DataView(new ArrayBuffer(central ? 46 : 30)); let p = 0;
    const u16 = n => { b.setUint16(p, n, true); p += 2; }, u32 = n => { b.setUint32(p, n, true); p += 4; };
    u32(sig); if (central) u16(20); u16(20); u16(0x0800); u16(0); u16(time); u16(day); u32(crc); u32(f.bytes.length); u32(f.bytes.length); u16(name.length); u16(0);
    if (central) { u16(0); u16(0); u16(0); u32(0); u32(at); }
    return new Uint8Array(b.buffer);
  };
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.bytes), local = header(0x04034b50, false, name, f, crc);
    parts.push(local, name, f.bytes); dir.push(header(0x02014b50, true, name, f, crc, offset), name); offset += local.length + name.length + f.bytes.length;
  }
  const size = dir.reduce((n, b) => n + b.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...dir, end.buffer], { type: 'application/zip' });
}
