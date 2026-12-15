// Pull readable text out of a PDF: joins lines into paragraphs, fixes
// hyphenation, and drops page numbers and repeated headers/footers.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export async function pdfToText(data, onPage) {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const lines = [];
    let cur = null;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const y = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 10;
      if (!cur || Math.abs(cur.y - y) > h * 0.5) {
        cur = { y, h, text: '' };
        lines.push(cur);
      }
      cur.text += it.str;
      if (it.hasEOL) cur = null;
    }
    pages.push(lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text));
    onPage && onPage(p, doc.numPages);
  }
  // header/footer lines that repeat on many pages
  const count = new Map();
  const key = (t) => t.replace(/\d+/g, '#');
  for (const ls of pages) {
    const edge = [...ls.slice(0, 2), ...ls.slice(-2)];
    for (const k of new Set(edge.map((l) => key(l.text)))) count.set(k, (count.get(k) || 0) + 1);
  }
  const rep = new Set([...count].filter(([, n]) => pages.length >= 2 && n >= Math.max(2, pages.length * 0.5)).map(([k]) => k));
  const paras = [];
  let buf = '';
  const flush = () => { if (buf.trim()) paras.push(buf.trim()); buf = ''; };
  for (const ls of pages) {
    const kept = ls.filter((l, i) => {
      const edge = i < 2 || i >= ls.length - 2;
      if (edge && rep.has(key(l.text))) return false;
      if (edge && /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i.test(l.text)) return false;
      return true;
    });
    for (let i = 0; i < kept.length; i++) {
      const l = kept[i], prev = kept[i - 1];
      const gap = prev ? prev.y - l.y : 0;
      const newPara = prev && (gap > Math.max(prev.h, l.h) * 1.8 || gap < 0);
      if (newPara) flush();
      if (buf && /[A-Za-z]-$/.test(buf) && /^[a-z]/.test(l.text)) buf = buf.slice(0, -1) + l.text;
      else buf += (buf ? ' ' : '') + l.text;
      // a short line ending a sentence usually ends a paragraph
      if (/[.!?:"”]$/.test(l.text) && prev && l.text.length < prev.text.length * 0.7) flush();
    }
  }
  flush();
  return paras.join('\n\n');
}
