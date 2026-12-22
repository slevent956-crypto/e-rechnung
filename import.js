// Nimmt eine Datei entgegen, erkennt PDF oder XML am Inhalt und liefert die gelesene Rechnung.
import { parseInvoice } from './invoice.js';

const XML_NAMES = /^(factur-x|zugferd-invoice|xrechnung)\.xml$/i;
let pdfjs;
async function loadPdfjs() {
  pdfjs ||= await import('./vendor/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.js', import.meta.url).href;
  return pdfjs;
}

async function pdfAttachments(bytes) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const found = [];
    const add = async (id, a) => { const c = id && await pdf.getAttachmentContent(id); if (c?.length) found.push({ name: a?.filename || a?.rawFilename || 'anlage', bytes: c }); };
    for (const [id, a] of await pdf.getAttachments() || []) await add(id, a);
    // Selten: XML hängt als Büroklammer-Anmerkung auf einer Seite.
    for (let i = 1; !found.some(f => /\.xml$/i.test(f.name)) && i <= Math.min(pdf.numPages, 20); i++) {
      for (const n of await (await pdf.getPage(i)).getAnnotations()) if (n.fileId) await add(n.fileId, n.file);
    }
    return found;
  } catch (e) {
    if (e.name === 'PasswordException') throw new Error('Dieses PDF ist mit einem Passwort geschützt.');
    if (/InvalidPDF|MissingPDF|FormatError/.test(e.name)) throw new Error('Dieses PDF ist beschädigt und kann nicht gelesen werden.');
    throw e;
  } finally { task.destroy(); }
}

const startsWithPdf = b => /%PDF-/.test(String.fromCharCode(...b.subarray(0, 1024)));
const looksLikeXml = b => { const s = String.fromCharCode(...b.subarray(0, 64)).replace(/[\0\s\u00ef\u00bb\u00bf\u00fe\u00ff]/g, ''); return s.startsWith('<'); };

export async function readFile(name, bytes) {
  if (!bytes.length) throw new Error('Die Datei ist leer.');
  if (looksLikeXml(bytes)) return { kind: 'xml', xml: bytes, xmlName: name.replace(/\.[^.]*$/, '') + '.xml', inv: parseInvoice(bytes) };
  if (!startsWithPdf(bytes)) throw new Error('Bitte nur PDF- oder XML-Dateien öffnen.');
  const xmls = (await pdfAttachments(bytes)).filter(a => /\.xml$/i.test(a.name) || looksLikeXml(a.bytes))
    .sort((a, b) => XML_NAMES.test(b.name) - XML_NAMES.test(a.name));
  if (!xmls.length) throw new Error('Dieses PDF enthält keine E-Rechnungsdaten. Es ist ein gewöhnliches PDF und kann direkt gedruckt werden.');
  let error;
  for (const a of xmls) {
    try { return { kind: 'pdf', xml: a.bytes, xmlName: a.name, inv: parseInvoice(a.bytes) }; } catch (e) { error ||= e; }
  }
  throw error;
}
