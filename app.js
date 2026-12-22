import { readFile } from './import.js';
import { parseInvoice, present, formatDate } from './invoice.js';
import { baseName, toText, toPdf, zip, crc32, loadPdfWriter } from './export.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

let items = [];      // { id, name, kind, pdf, xml, xmlName, added, inv }
let current = null;

/* ---------- Speicher auf dem Gerät (IndexedDB), damit die Liste erhalten bleibt ---------- */
const db = new Promise((ok, fail) => {
  const r = indexedDB.open('e-rechnung', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
}).catch(() => null);
async function store(mode, fn) {
  const d = await db; if (!d) return;
  return new Promise((ok, fail) => {
    const tx = d.transaction('files', mode), r = fn(tx.objectStore('files'));
    tx.oncomplete = () => ok(r?.result); tx.onerror = tx.onabort = () => fail(tx.error);
  });
}
const save = it => store('readwrite', s => s.put({ ...it, inv: undefined })).catch(() => toast('Die Rechnung konnte nicht dauerhaft gespeichert werden. Bis zum Schließen bleibt sie geöffnet.'));
const drop = list => store('readwrite', s => { list.forEach(it => s.delete(it.id)); }).catch(() => {});

/* ---------- Einlesen ---------- */
const busy = text => document.querySelectorAll('#open, [data-open]').forEach(b => { b.disabled = !!text; b.textContent = text || 'Rechnungen öffnen'; });
async function addFiles(files) {
  files = [...files]; if (!files.length) return;
  busy('Lese Rechnung …');
  const added = [], known = [];
  for (const [i, f] of files.entries()) {
    if (files.length > 1) busy(`Lese ${i + 1} von ${files.length} …`);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const r = await readFile(f.name, bytes);
      const id = `${r.kind}-${bytes.length}-${crc32(bytes)}`;
      const old = items.find(x => x.id === id);
      if (old) { known.push(old); continue; }
      const it = { id, name: f.name, added: Date.now() + i, pdf: r.kind === 'pdf' ? bytes : null, ...r };
      items.unshift(it); added.push(it); await save(it);
    } catch (e) { console.error(e); showError(f.name, e.message); }
  }
  busy(); $('file').value = '';
  renderList();
  const n = added.length;
  if (files.length === 1 && (n || known.length)) select((added[0] || known[0]).id, true);
  else if (n) { if (!isNarrow()) select(added[0].id); toast(`${n} ${n === 1 ? 'Rechnung' : 'Rechnungen'} geöffnet`); }
  if (known.length && files.length === 1) toast('Diese Rechnung war schon in der Liste.');
}
function showError(name, message) {
  const el = document.createElement('div'); el.className = 'error';
  el.innerHTML = `<p><strong>${esc(name)}</strong>${esc(message)}</p><button class="icon" type="button" aria-label="Hinweis schließen">✕</button>`;
  el.querySelector('button').onclick = () => el.remove(); $('errors').append(el);
  if (isNarrow() && current) history.back();
}

/* ---------- Liste ---------- */
const isNarrow = () => matchMedia('(max-width: 800px)').matches;
function renderList() {
  $('list').innerHTML = items.map(it => {
    const v = present(it.inv);
    return `<li><button type="button" data-id="${esc(it.id)}" ${it.id === current ? 'aria-current="true"' : ''}>
      <span class="who">${esc(it.inv.seller.name || it.name)}</span><span class="sum">${esc(v.due)}</span>
      <span class="sub">${esc(v.title)} ${esc(v.number)}</span><span class="sub date">${esc(formatDate(it.inv.issueDate))}</span></button></li>`;
  }).join('');
  $('bulk').hidden = items.length < 2; $('bulk-title').textContent = `Alle ${items.length} Rechnungen`;
  document.body.classList.toggle('empty', !items.length);
}
$('list').onclick = e => { const b = e.target.closest('button'); if (b) select(b.dataset.id, true); };

function select(id, navigate) {
  current = id; const it = items.find(x => x.id === id);
  $('list').querySelectorAll('button').forEach(b => b.toggleAttribute('aria-current', b.dataset.id === id));
  document.body.classList.toggle('detail', !!it);
  if (it && navigate && isNarrow() && !history.state?.detail) history.pushState({ detail: true }, '');
  renderMain(it);
}
addEventListener('popstate', () => { if (isNarrow() && !history.state?.detail) select(null); });
const back = () => history.state?.detail ? history.back() : select(null);

/* ---------- Rechnungsansicht ---------- */
const nl = s => esc(s).replace(/\n/g, '<br>');
const pairs = (rows, copy) => `<dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${nl(v)}${copy && /^(IBAN|Verwendungszweck)$/.test(k) ? ` <button class="copy" type="button" data-copy="${esc(k === 'IBAN' ? v.replace(/ /g, '') : v)}">Kopieren</button>` : ''}</dd></div>`).join('')}</dl>`;

function invoiceHtml(it) {
  const v = present(it.inv);
  const party = p => p ? `<section class="party"><h3>${esc(p.label)}</h3><p class="name">${esc(p.name)}</p><p>${p.lines.map(esc).join('<br>')}</p>${p.details.length ? pairs(p.details) : ''}</section>` : '';
  const iban = v.payment.find(p => p[0] === 'IBAN');
  const files = [...(it.kind === 'pdf' ? [{ name: 'Original-PDF', description: it.name, key: 'pdf' }] : []), ...v.attachments.map((a, i) => ({ ...a, key: a.base64 ? i : null }))];
  return `<article class="paper">
    <header class="top"><div><h2>${esc(v.title)} <span>${esc(v.number)}</span></h2><p class="from">${esc(it.inv.seller.name)}</p></div><span class="format">${esc(v.format)}</span></header>
    <section class="due"><div><h3>${esc(v.dueLabel)}</h3><p class="big">${esc(v.due) || '–'}</p></div>
      ${v.dueDate ? `<div><h3>Fällig am</h3><p>${esc(v.dueDate)}</p></div>` : ''}
      ${iban ? `<div class="iban"><h3>IBAN</h3><p>${esc(iban[1])}</p></div>` : ''}</section>
    <div class="cols">${party(v.seller)}${party(v.buyer)}${v.others.map(party).join('')}</div>
    ${v.facts.length ? `<section class="facts">${pairs(v.facts)}</section>` : ''}
    ${v.notes.length ? `<section><h3>Bemerkungen</h3>${v.notes.map(n => `<p class="note">${nl(n)}</p>`).join('')}</section>` : ''}
    ${v.lines.length ? `<section><h3>Positionen</h3><table><thead><tr><th>Pos.</th><th>Bezeichnung</th><th class="r">Menge</th><th class="r">Einzelpreis</th><th class="r">USt.</th><th class="r">Betrag</th></tr></thead><tbody>
      ${v.lines.map(l => `<tr><td class="pos">${esc(l.id)}</td><td class="what" style="--depth:${+l.depth}"><strong>${nl(l.name)}</strong>${l.details.map(d => `<small>${nl(d)}</small>`).join('')}</td><td class="r qty">${esc(l.qty)}</td><td class="r price">${esc(l.price)}</td><td class="r rate">${esc(l.rate)}</td><td class="r total">${esc(l.total)}</td></tr>`).join('')}
      </tbody></table></section>` : '<p class="hint">Diese Rechnungsdatei enthält nur Summen, keine einzelnen Positionen.</p>'}
    <section class="sums">${pairs([...v.sums, [v.dueLabel, v.due]])}${v.taxNotes.map(n => `<p class="hint">${nl(n)}</p>`).join('')}</section>
    ${v.payment.length ? `<section class="pay"><h3>Zahlung</h3>${pairs(v.payment, true)}</section>` : ''}
    ${files.length ? `<section class="files"><h3>Dateien</h3><ul>${files.map(f => `<li><span><strong>${esc(f.name)}</strong>${f.description ? `<small>${esc(f.description)}</small>` : ''}${f.url ? `<small>${esc(f.url)}</small>` : ''}</span>${f.key != null ? `<button type="button" data-file="${esc(f.key)}">Sichern</button>` : ''}</li>`).join('')}</ul></section>` : ''}
  </article>`;
}

function renderMain(it) {
  if (!it) {
    $('main').innerHTML = `<div class="welcome"><div><img src="icons/icon.svg" alt=""><h2>E-Rechnungen. Einfach lesbar.</h2>
      <p>${isIOS ? 'Öffne eine PDF- oder XML-Datei.' : 'Ziehe PDF- oder XML-Dateien hierher.'} ZUGFeRD und XRechnung werden automatisch erkannt.</p>
      <div class="go"><button class="primary" type="button" data-open>Rechnungen öffnen</button><button id="example" class="link" type="button">Beispiel ansehen</button></div>
      <p class="fine">Alle Rechnungen bleiben auf diesem Gerät.</p></div></div>`;
    $('main').querySelector('[data-open]').onclick = () => $('file').click();
    $('example').onclick = async () => {
      try { const r = await fetch('beispiele/beispiel-xrechnung.xml'); if (!r.ok) throw 0; addFiles([new File([await r.blob()], 'beispiel-xrechnung.xml')]); } catch { toast('Das Beispiel konnte nicht geladen werden.'); }
    };
    return;
  }
  $('main').innerHTML = `<nav class="bar"><button class="back" type="button">Zurück</button><div class="actions" data-scope="one">${actionButtons}</div></nav>${invoiceHtml(it)}<p class="remove"><button class="link" type="button" id="remove">Aus der Liste entfernen</button></p>`;
  $('main').querySelector('.back').onclick = back; $('remove').onclick = () => remove([it]);
  $('main').scrollTop = 0; if (isNarrow()) scrollTo(0, 0);
}
$('main').addEventListener('click', async e => {
  const c = e.target.closest('[data-copy]'), f = e.target.closest('[data-file]'), it = items.find(x => x.id === current);
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast('Kopiert'); } catch { toast('Kopieren ist hier nicht möglich.'); } }
  if (f && it) {
    if (f.dataset.file === 'pdf') return deliver([{ name: it.name, bytes: it.pdf, type: 'application/pdf' }]);
    const a = it.inv.attachments[+f.dataset.file];
    try { deliver([{ name: a.name, bytes: Uint8Array.from(atob(a.base64), ch => ch.charCodeAt(0)), type: a.mime }]); } catch { toast('Diese Anlage ist beschädigt.'); }
  }
});

function remove(list) {
  const before = items; items = items.filter(x => !list.includes(x)); drop(list);
  if (document.body.classList.contains('detail') && isNarrow()) back(); else select(isNarrow() ? null : items[0]?.id ?? null);
  renderList();
  toast(list.length === 1 ? 'Rechnung entfernt' : 'Liste geleert', ['Rückgängig', () => { items = [...before, ...items.filter(x => !before.includes(x))].sort((a, b) => b.added - a.added); list.forEach(save); renderList(); if (!isNarrow()) select(list[0].id); }]);
}
$('clear').onclick = () => remove(items);

/* ---------- Ausgabe ---------- */
const actionButtons = [['print', 'Drucken'], ['pdf', 'PDF'], ['text', 'Text'], ['xml', 'XML']].map(([k, t]) => `<button type="button" data-do="${k}">${t}</button>`).join('');
document.querySelector('#bulk .actions').innerHTML = actionButtons;

const make = {
  pdf: async it => ({ name: `${baseName(it.inv)}.pdf`, bytes: await toPdf(it.inv), type: 'application/pdf' }),
  // BOM, damit Umlaute in jedem Programm stimmen
  text: async it => ({ name: `${baseName(it.inv)}.txt`, bytes: new TextEncoder().encode('\ufeff' + toText(it.inv)), type: 'text/plain' }),
  xml: async it => ({ name: `${baseName(it.inv)}.xml`, bytes: it.xml, type: 'text/xml' }),
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-do]'); if (!b) return;
  const list = b.parentElement.dataset.scope === 'all' ? items : items.filter(x => x.id === current);
  let kind = b.dataset.do;
  if (!list.length) return;
  if (kind === 'print') {
    if (!(isIOS && isInstalled)) return printInvoices(list);
    kind = 'pdf'; toast('Wähle im nächsten Menü „Drucken“.'); // in der iPhone-App druckt das Teilen-Menü zuverlässig
  }
  b.disabled = true;
  try {
    const files = [], used = new Set();
    for (const it of list) {
      const f = await make[kind](it); const dot = f.name.lastIndexOf('.'), stem = f.name.slice(0, dot), ext = f.name.slice(dot);
      for (let n = 2; used.has(f.name.toLowerCase()); n++) f.name = `${stem} (${n})${ext}`;
      used.add(f.name.toLowerCase()); files.push(f);
    }
    await deliver(files);
  } catch (err) { console.error(err); toast('Das hat nicht geklappt. Bitte noch einmal versuchen.'); }
  b.disabled = false;
});

async function deliver(files) {
  if (isIOS && navigator.canShare) {
    const shared = files.map(f => new File([f.bytes], f.name, { type: f.type }));
    if (navigator.canShare({ files: shared })) {
      try { return await navigator.share({ files: shared }); } catch (e) {
        if (e.name === 'AbortError') return;
        // Safari verlangt einen frischen Fingertipp, wenn die Vorbereitung zu lange gedauert hat.
        if (e.name === 'NotAllowedError') return toast(files.length > 1 ? 'Dateien sind fertig.' : 'Datei ist fertig.', ['Teilen', () => navigator.share({ files: shared }).catch(() => {})], 30000);
      }
    }
  }
  const one = files.length === 1;
  const url = URL.createObjectURL(one ? new Blob([files[0].bytes], { type: files[0].type }) : zip(files));
  const a = document.createElement('a'); a.href = url; a.download = one ? files[0].name : `Rechnungen ${files[0].name.split('.').pop().toUpperCase()} ${new Date().toLocaleDateString('sv-SE')}.zip`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(one ? 'In „Downloads“ gesichert' : `${files.length} Dateien als ZIP in „Downloads“ gesichert`);
}

function printInvoices(list) {
  $('print').innerHTML = list.map(invoiceHtml).join('');
  const title = document.title; document.title = list.length === 1 ? baseName(list[0].inv) : 'Rechnungen';
  addEventListener('afterprint', () => { document.title = title; }, { once: true });
  print();
}

/* ---------- Hinweise ---------- */
let toastTimer;
function toast(text, action, ms = action ? 8000 : 3000) {
  const t = $('toast'); t.textContent = text; clearTimeout(toastTimer);
  if (action) { const b = document.createElement('button'); b.type = 'button'; b.textContent = action[0]; b.onclick = () => { t.classList.remove('on'); action[1](); }; t.append(b); }
  t.classList.add('on'); toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

/* ---------- Bedienung ---------- */
$('open').onclick = () => $('file').click();
$('file').onchange = e => addFiles(e.target.files);
$('theme').onclick = () => window.toggleTheme();
let dragDepth = 0;
const hasFiles = e => e.dataTransfer?.types.includes('Files');
const dragging = on => document.body.classList.toggle('dragging', on);
addEventListener('dragenter', e => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; dragging(true); } });
addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; dragging(false); } });
addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; dragging(false); addFiles(e.dataTransfer.files); });

/* ---------- Start ---------- */
if (history.state?.detail) history.replaceState(null, '');
const saved = await store('readonly', s => s.getAll()).catch(() => []) || [];
for (const it of saved.sort((a, b) => b.added - a.added)) { try { it.inv = parseInvoice(it.xml); items.push(it); } catch (e) { console.error(e); } }
renderList(); select(isNarrow() ? null : items[0]?.id ?? null);
navigator.storage?.persist?.().catch(() => {});
// PDF-Baustein im Hintergrund vorladen, damit der erste Export sofort reagiert.
setTimeout(() => loadPdfWriter().catch(() => {}), 1200);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
