// formats/pdf.view.js — how tdump shows a pdf tape: each object as one
// outline line (`12 0 obj << /Type /Page … >>`), the xref as one, the
// trailer with its dict; and for --report the checks that need inflating
// (a compressed xref stream's offsets, PDF 1.5) and a summary. A view reads
// the tape, never changes it.

import { KLASS } from '../tape-defs.js';
import { bytesLabel } from '../bytes.js';
import { decodeStream } from '../codecs/pdf-filters.js';
import { UniLexer } from '../unilexer.js';
import { fontDecoder, textObjects } from './pdf.text.js';

// a run of PDF tokens on a tape of its own (a content or object stream's data)
const bodyTape = (data) => new UniLexer().tokenizePdf(data, { body: true });

const isWs = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c) => '()<>[]{}/%'.includes(String.fromCharCode(c));
const isRegular = (c) => c >= 0 && !Number.isNaN(c) && !isWs(c) && !isDelim(c);
const OBJ_AT = /(\d+)[\0\t\n\f\r ]+(\d+)[\0\t\n\f\r ]+obj(?![^\0\t\n\f\r ()<>[\]{}/%])/y;
const objAt = (src, p) => { if (p < 0 || p >= src.length || isRegular(src.charCodeAt(p - 1))) return null; OBJ_AT.lastIndex = p; return OBJ_AT.exec(src); };

// ── values: a small reader for the dicts the report needs ──
// a literal string's bytes (escapes resolved), a hex string's bytes
function literalBytes(s) {
  let out = '';
  for (let i = 1; i < s.length - 1; i++) {
    const ch = s[i];
    if (ch !== '\\') { out += ch; continue; }
    const n = s[++i];
    if (n === undefined) break;
    const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
    if (n in map) out += map[n];
    else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(s[i + 1])) o += s[++i]; out += String.fromCharCode(parseInt(o, 8) & 0xFF); }
    else if (n === '\r') { if (s[i + 1] === '\n') i++; }
    else if (n !== '\n') out += n;
  }
  return out;
}
const hexBytes = (s) => { const h = s.slice(1, -1).replace(/[^0-9A-Fa-f]/g, ''); let out = ''; for (let i = 0; i < h.length; i += 2) out += String.fromCharCode(parseInt((h[i] + (h[i + 1] || '0')), 16)); return out; };
// text strings: UTF-16BE with its BOM, UTF-8 with its BOM (PDF 2.0), else PDFDocEncoding (read as Latin-1)
function textOf(bytes) {
  if (bytes.startsWith('\xFE\xFF')) return Buffer.from(bytes.slice(2, 2 + ((bytes.length - 2) & ~1)), 'latin1').swap16().toString('utf16le');
  if (bytes.startsWith('\xEF\xBB\xBF')) return Buffer.from(bytes.slice(3), 'latin1').toString('utf8');
  return bytes;
}
// a COS value at i: Map for a dict, array, { name }, { ref }, number,
// { str } (the bytes), true/false/null — [value, end]
function cos(s, i) {
  const skip = () => { for (;;) { while (i < s.length && isWs(s.charCodeAt(i))) i++; if (s[i] !== '%') return; while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; } };
  skip();
  if (s.startsWith('<<', i)) {
    const m = new Map();
    i += 2;
    for (let guard = 0; guard < 10000; guard++) {
      skip();
      if (i >= s.length || s.startsWith('>>', i)) { i += 2; break; }
      if (s[i] !== '/') { i++; continue; }
      const [k, e] = cos(s, i);
      const [v, e2] = cos(s, e);
      m.set(k.name, v);
      i = e2;
    }
    return [m, i];
  }
  if (s[i] === '[') {
    const a = [];
    i++;
    for (let guard = 0; guard < 100000; guard++) {
      skip();
      if (i >= s.length || s[i] === ']') { i++; break; }
      const [v, e] = cos(s, i);
      if (e <= i) { i++; continue; }
      a.push(v);
      i = e;
    }
    // n g R inside an array: fold the triples
    const out = [];
    for (let k = 0; k < a.length; k++) {
      if (typeof a[k] === 'number' && typeof a[k + 1] === 'number' && a[k + 2] === 'R') { out.push({ ref: a[k] }); k += 2; } else out.push(a[k]);
    }
    return [out, i];
  }
  if (s[i] === '(') {
    let j = i + 1;
    let n = 1;
    while (j < s.length && n > 0) { if (s[j] === '\\') j += 2; else { if (s[j] === '(') n++; else if (s[j] === ')') n--; j++; } }
    return [{ str: literalBytes(s.slice(i, j)) }, j];
  }
  if (s[i] === '<') { const j = s.indexOf('>', i); const e = j < 0 ? s.length : j + 1; return [{ str: hexBytes(s.slice(i, e)) }, e]; }
  if (s[i] === '/') { let j = i + 1; while (j < s.length && isRegular(s.charCodeAt(j))) j++; return [{ name: s.slice(i + 1, j).replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) }, j]; }
  let j = i;
  while (j < s.length && isRegular(s.charCodeAt(j))) j++;
  const w = s.slice(i, j);
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) {
    const r = /^[\0\t\n\f\r ]+(\d+)[\0\t\n\f\r ]+R(?![^\0\t\n\f\r ()<>[\]{}/%])/.exec(s.slice(j, j + 24));
    if (r && /^\d+$/.test(w)) return [{ ref: Number(w) }, j + r[0].length];
    return [Number(w), j];
  }
  return [w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : w, Math.max(j, i + 1)];
}
const dictOf = (src, o) => (o && o.dict ? cos(src, o.dict[0])[0] : new Map());
const nameOf = (v) => (v && typeof v === 'object' && 'name' in v ? v.name : null);

// a PDF date D:YYYYMMDDHHmmSSOHH'mm as 2026-12-01 09:30:00 +01:00
function pdfDate(s) {
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(s);
  if (!m) return s;
  const tz = m[7] && m[7] !== 'Z' && m[7] !== 'z' ? ` ${m[7]}${m[8] || '00'}:${m[9] || '00'}` : m[7] ? ' UTC' : '';
  return `${m[1]}-${m[2] || '01'}-${m[3] || '01'} ${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}${tz}`;
}

// ── the outline ──
const short = (s, max) => (s.length > max ? s.slice(0, max) + '…' : s);
// a run of tokens as compact PDF: `<< /Type /Page /Parent 2 0 R … >> stream <1031 bytes>`
function render(u, from, to, max = 110) {
  const parts = [];
  let size = 0;
  let t = from;
  for (; t < to && size <= max; t++) {
    const k = u.classOf(t);
    if (k === KLASS.WS || k === KLASS.COMMENT) continue;
    const lex = u.lexemeOf(t);
    let p;
    if (k === KLASS.TAG && lex === 'stream' && u.linkOf(t) > t) {
      let n = 0;
      for (let i = t + 1; i < u.linkOf(t); i++) if (u.classOf(i) === KLASS.TEXT) n += u.lexemeOf(i).length;
      p = `stream <${n} bytes>`;
      t = u.linkOf(t);
    } else if (k === KLASS.TAG && lex === 'stream') {
      let n = 0;
      for (let i = t + 1; i < to && u.classOf(i) !== KLASS.TAG; i++) if (u.classOf(i) === KLASS.TEXT) n += u.lexemeOf(i).length;
      p = `stream <${n} bytes, no endstream>`;
    } else if (k === KLASS.TAG && lex === 'dict') p = u.tagOf(t) === 0x7B ? '<<' : '>>';
    else if (k === KLASS.STRING) p = lex.startsWith('(') ? JSON.stringify(short(textOf(literalBytes(lex)), 40)) : JSON.stringify(short(textOf(hexBytes(lex)), 40));
    else if (k === KLASS.TEXT) p = bytesLabel(lex);
    else p = lex;
    parts.push(p);
    size += p.length + 1;
  }
  const s = parts.join(' ').replace(/\[ /g, '[').replace(/ \]/g, ']');
  // cut off: more tokens follow that are not just the closing >>s
  let more = false;
  for (let i = t; i < to && !more; i++) more = u.classOf(i) !== KLASS.WS && !(u.classOf(i) === KLASS.TAG && u.tagOf(i) !== 0x7B);
  return more || s.length > max ? `${short(s, max)}${s.length > max ? '' : ' …'}` : s;
}

function init(u) {
  const xref = new Map((u.pdf ? u.pdf.xrefs : []).map((x) => [x.at, x]));
  return { xref };
}
function line(ctx, t, s) {
  const { u } = ctx;
  const lex = u.lexemeOf(t);
  if (s.klass === KLASS.TAG && u.tagOf(t) === 0x7B && s.isOpener && lex === 'obj') {
    const head = /^(\d+)[\0\t\n\f\r ]+(\d+)/.exec(u.rawOf(t));
    let text = `${head ? `${head[1]} ${head[2]}` : '?'} obj ${render(u, t + 1, s.link)}${u.tagOf(s.link) === 0x7E ? ' (no endobj)' : ''}`;
    // an object stream: the objects in it, one level deeper
    const stm = objectStreams(u, u.src).get(u.offsetOf(t));
    if (stm && s.d + 1 < s.maxDepth) {
      const indent = '\n' + '  '.repeat(s.d + 1);
      for (const e of stm.entries) text += `${indent}${e.num} 0 obj ${stm.u ? render(stm.u, e.from, e.to) : ''}`;
      for (const f of stm.errors) text += `${indent}(${f.kind}: ${f.char})`;
    }
    // a page's content stream: the text it shows, one level deeper
    const cs = s.d + 1 < s.maxDepth && contentStreams(u, u.src).byAt.get(u.offsetOf(t));
    if (cs) text += `\n${'  '.repeat(s.d + 1)}${csLabel(cs)}`;
    return { text, next: s.link + 1 };
  }
  if (s.klass === KLASS.TAG && u.tagOf(t) === 0x7B && s.isOpener && lex === 'xref') {
    const x = ctx.xref.get(u.offsetOf(t));
    const inUse = x ? x.entries.filter((e) => e.type === 'n').length : 0;
    const subs = new Set();
    for (let i = t + 1; i < s.link; i++) if (u.classOf(i) === KLASS.NUMBER) subs.add(i);
    return { text: `xref: ${x ? x.entries.length : 0} entries, ${inUse} in use, in ${subs.size / 2} subsection${subs.size === 2 ? '' : 's'}`, next: s.link + 1 };
  }
  if (s.klass === KLASS.KEYWORD && lex === 'trailer') {
    let d = t + 1;
    while (d < u.length && (u.classOf(d) === KLASS.WS || u.classOf(d) === KLASS.COMMENT)) d++;
    if (u.classOf(d) === KLASS.TAG && u.lexemeOf(d) === 'dict' && u.linkOf(d) > d) return { text: `trailer ${render(u, d, u.linkOf(d) + 1)}`, next: u.linkOf(d) + 1 };
    return { text: 'trailer', next: t + 1 };
  }
  if (s.klass === KLASS.KEYWORD && lex === 'startxref') {
    let d = t + 1;
    while (d < u.length && u.classOf(d) === KLASS.WS) d++;
    if (u.classOf(d) === KLASS.NUMBER) return { text: `startxref ${u.lexemeOf(d)}`, next: d + 1 };
    return { text: 'startxref', next: t + 1 };
  }
  if (s.klass === KLASS.KEYWORD && (lex === '%%EOF' || lex.startsWith('%PDF-'))) return { text: lex, next: t + 1 };
  if (s.klass === KLASS.TEXT) return { text: bytesLabel(lex), next: t + 1 };
  return null;
}

// ── streams decoded ──
// a stream object's data with its filters undone (codecs/pdf-filters.js)
function streamData(src, o, d = dictOf(src, o)) {
  if (!o.stream) throw new Error('no stream');
  const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
  const filters = list(d.get('Filter')).map((f) => nameOf(f) ?? String(f));
  const parms = list(d.get('DecodeParms')).map((p) => (p instanceof Map ? Object.fromEntries(p) : {}));
  return decodeStream(Buffer.from(src.slice(o.stream[0], o.stream[1]), 'latin1'), filters, parms);
}

// An object stream (PDF 1.5, /Type /ObjStm): its data decoded, the header
// of /N pairs (object number, offset from /First), and the objects in it,
// each with its value's span in the data. The data is tokenized as PDF on a
// tape of its own (never the file's), for the outline to render. Problems
// are in .errors, as findings at the object stream's offset.
function objectStream(src, o, d) {
  const stm = { num: o.num, at: o.at, entries: [], errors: [] };
  const err = (kind, char) => stm.errors.push({ kind, char: `object stream ${o.num}: ${char}`, offset: o.at });
  try { stm.data = streamData(src, o, d).toString('latin1'); } catch (e) { err('objstm-unreadable', e.message); return stm; }
  const n = d.get('N');
  const first = d.get('First');
  if (typeof n !== 'number' || typeof first !== 'number' || first > stm.data.length) { err('objstm-bad-header', `/N ${n} /First ${first}, ${stm.data.length} bytes`); return stm; }
  const ints = stm.data.slice(0, first).trim().split(/[\0\t\n\f\r ]+/).filter(Boolean);
  if (ints.length < 2 * n || ints.slice(0, 2 * n).some((x) => !/^\d+$/.test(x))) { err('objstm-bad-header', `/N ${n} but ${ints.length} numbers before /First`); return stm; }
  for (let i = 0; i < n; i++) stm.entries.push({ num: Number(ints[2 * i]), index: i, start: first + Number(ints[2 * i + 1]) });
  let bad = 0;
  stm.entries.forEach((e, i) => {
    const next = stm.entries[i + 1];
    e.end = next && next.start > e.start ? next.start : stm.data.length;
    if (e.start >= stm.data.length || (next && next.start <= e.start)) { if (!bad++) err('objstm-offset-mismatch', `object ${e.num} at ${e.start - first}`); }
  });
  stm.u = bodyTape(stm.data);
  // a token index by offset into the data, for each entry's span
  const at = (off) => { let lo = 0, hi = stm.u.length; while (lo < hi) { const m = (lo + hi) >> 1; if (stm.u.offsetOf(m) < off) lo = m + 1; else hi = m; } return lo; };
  for (const e of stm.entries) { e.from = at(e.start); e.to = at(e.end); }
  return stm;
}

// every object stream of the file, once per tape
const STREAMS = new WeakMap();
function objectStreams(u, src) {
  if (STREAMS.has(u)) return STREAMS.get(u);
  const all = new Map();
  for (const o of u.pdf ? u.pdf.objects : []) {
    if (!o.stream || !o.dict) continue;
    const d = dictOf(src, o);
    if (nameOf(d.get('Type')) === 'ObjStm') all.set(o.at, objectStream(src, o, d));
  }
  STREAMS.set(u, all);
  return all;
}

// ── the document: objects by number, the trailer, the page tree ──
const isRef = (v) => v !== null && typeof v === 'object' && 'ref' in v;
const MODELS = new WeakMap();
// Objects by number, the way a reader looks them up: a direct object (the
// last definition, as an incremental update's), else one in an object
// stream. get(num) → { value, o (a direct object's record), at (the file
// offset of the object or of its object stream), packed } or null.
function model(u, src) {
  if (MODELS.has(u)) return MODELS.get(u);
  const pdf = u.pdf;
  const direct = new Map();
  for (const o of pdf.objects) direct.set(o.num, o);
  const packed = new Map();
  for (const s of objectStreams(u, src).values()) for (const e of s.entries) packed.set(e.num, [s, e]);
  const cache = new Map();
  const get = (num) => {
    if (cache.has(num)) return cache.get(num);
    let r = null;
    const o = direct.get(num);
    const m = o && objAt(src, o.at);
    if (m) r = { value: cos(src, o.at + m[0].length)[0], o, at: o.at, num };
    else if (packed.has(num)) { const [s, e] = packed.get(num); r = { value: cos(s.data, e.start)[0], at: s.at, num, packed: s.num }; }
    cache.set(num, r);
    return r;
  };
  const deref = (v) => (isRef(v) ? get(v.ref)?.value : v);
  // the trailer: the last classic one, or the last xref stream's dict
  const lastTrailer = [...pdf.trailers].reverse().find((t) => t.dict);
  const trailer = lastTrailer ? cos(src, lastTrailer.dict[0])[0] : pdf.xrefStreams.length ? dictOf(src, pdf.xrefStreams[pdf.xrefStreams.length - 1]) : new Map();
  const m = { get, deref, trailer, packed, direct };
  MODELS.set(u, m);
  return m;
}

// The page tree from /Root /Pages, the way a viewer walks it: the leaves in
// order, each with what it inherits (MediaBox, CropBox, Resources, Rotate),
// and findings where a reader trusting another field would differ — a
// /Count that is not the number of pages, a /Parent that does not point
// back, a kid that is missing or no page, a loop.
const INHERITED = ['MediaBox', 'CropBox', 'Resources', 'Rotate'];
function pageTree(u, src) {
  const m = model(u, src);
  if (m.pages) return m.pages;
  const pages = [];
  const findings = [];
  const seen = new Set();
  const find = (kind, char, at) => findings.push({ kind, char, offset: at ?? 0 });
  // no trailer /Root (a cut-off file): the catalog by its /Type, as readers' repair finds it
  let catalog = m.deref(m.trailer.get('Root'));
  if (!(catalog instanceof Map)) for (const num of [...m.direct.keys(), ...m.packed.keys()]) { const v = m.get(num)?.value; if (v instanceof Map && nameOf(v.get('Type')) === 'Catalog') catalog = v; }
  const rootRef = catalog instanceof Map ? catalog.get('Pages') : undefined;
  const walk = (ref, inherited, parent, depth) => {
    if (!isRef(ref)) { find('page-missing', `a kid that is not a reference (${JSON.stringify(ref) ?? 'nothing'})`, parent?.at); return 0; }
    const node = m.get(ref.ref);
    if (!node || !(node.value instanceof Map)) { find('page-missing', `${ref.ref} 0 R: ${node ? 'not a dict' : 'no such object'}`, parent?.at); return 0; }
    if (seen.has(ref.ref) || depth > 64) { find('page-tree-loop', `${ref.ref} 0 R reached again`, node.at); return 0; }
    seen.add(ref.ref);
    const d = node.value;
    const p = d.get('Parent');
    if (parent && !(isRef(p) && p.ref === parent.num)) find('page-parent-mismatch', `${ref.ref} 0 obj: /Parent ${isRef(p) ? `${p.ref} 0 R` : 'missing'}, its parent is ${parent.num} 0 obj`, node.at);
    const inh = { ...inherited };
    for (const k of INHERITED) if (d.has(k)) inh[k] = d.get(k);
    const type = nameOf(d.get('Type'));
    const kids = m.deref(d.get('Kids'));
    if (type === 'Pages' || (type !== 'Page' && Array.isArray(kids))) {
      let n = 0;
      for (const k of Array.isArray(kids) ? kids : []) n += walk(k, inh, node, depth + 1);
      const count = m.deref(d.get('Count'));
      if (count !== n) find('page-count-mismatch', `${ref.ref} 0 obj: /Count ${count ?? 'missing'}, ${n} page${n === 1 ? '' : 's'} below it`, node.at);
      return n;
    }
    if (type !== 'Page') find('page-missing', `${ref.ref} 0 obj: /Type ${type ?? 'missing'} in the page tree`, node.at);
    pages.push({ num: ref.ref, node, dict: d, ...inh });
    return 1;
  };
  if (!u.pdf.objects.length) { /* not a PDF at all: no tree to report */ } else if (rootRef === undefined) find('no-page-tree', catalog instanceof Map ? 'the catalog has no /Pages' : 'no catalog (/Root)', 0);
  else walk(rootRef, {}, null, 0);
  m.pages = { pages, findings };
  return m.pages;
}

// ── content streams: what the pages show ──
// Each page's content streams decoded and tokenized on tapes of their own,
// the text objects read with the page's fonts. Returns { list, byAt, byPage }:
// a content stream { num, at, page, u, texts, error }, by the offset of its
// object in the file, and each page's texts in order.
function contentStreams(u, src) {
  const m = model(u, src);
  if (m.contents) return m.contents;
  const list = [];
  const byAt = new Map();
  const byPage = [];
  const streamText = (ref) => { const r = isRef(ref) ? m.get(ref.ref) : null; return r?.o?.stream ? streamData(src, r.o).toString('latin1') : null; };
  pageTree(u, src).pages.forEach((pg, i) => {
    const res = m.deref(pg.Resources);
    const fontDict = res instanceof Map ? m.deref(res.get('Font')) : null;
    const fonts = new Map();
    const fontOf = (name) => {
      if (!fonts.has(name)) {
        const f = fontDict instanceof Map ? m.deref(fontDict.get(name)) : null;
        fonts.set(name, f instanceof Map ? fontDecoder(f, m.deref, streamText, nameOf) : null);
      }
      return fonts.get(name);
    };
    const c = pg.dict.get('Contents');
    const refs = Array.isArray(m.deref(c)) ? m.deref(c) : c === undefined ? [] : [c];
    const state = {};
    const texts = [];
    for (const ref of refs) {
      const r = isRef(ref) ? m.get(ref.ref) : null;
      if (!r?.o?.stream) continue;
      let cs = byAt.get(r.o.at);
      if (!cs) {
        cs = { num: ref.ref, at: r.o.at, page: i + 1, texts: [] };
        try { cs.u = bodyTape(streamData(src, r.o).toString('latin1')); cs.texts = textObjects(cs.u, fontOf, state); } catch (e) { cs.error = e.message; }
        byAt.set(r.o.at, cs);
        list.push(cs);
      }
      texts.push(...cs.texts);
    }
    byPage.push(texts);
  });
  m.contents = { list, byAt, byPage };
  return m.contents;
}
// the text a page shows, as one line: text "…", codes without meaning counted
function textLabel(texts, max = 100) {
  const all = texts.map((x) => x.text).join(' ');
  const unknown = texts.reduce((n, x) => n + x.unknown, 0);
  return `text ${JSON.stringify(short(all, max))}${unknown ? ` (${unknown} code${unknown === 1 ? '' : 's'} without a meaning)` : ''}`;
}
const csLabel = (cs) => (cs.error ? `content of page ${cs.page}: unreadable (${cs.error})` : `content of page ${cs.page}: ${cs.texts.length ? textLabel(cs.texts) : 'no text'}`);

// For tfind: the tapes of their own inside the file, each with units to
// match by text — an object stream's objects (their source), the text
// objects the pages show (their decoded text) — and how to show a match.
function inner(u, src) {
  const out = [];
  for (const s of objectStreams(u, src).values()) {
    if (!s.u) continue;
    out.push({
      label: `object stream ${s.num} 0 obj`,
      units: s.entries.map((e) => ({ text: s.data.slice(e.start, e.end), label: `${e.num} 0 obj`, crumb: `${e.num} 0 obj <- object stream ${s.num} 0 obj`, what: `the object (decoded from object stream ${s.num})`, zoom: [`${e.num} 0 obj ${render(s.u, e.from, e.to)}`] })),
    });
  }
  for (const cs of contentStreams(u, src).list) {
    if (!cs.u) continue;
    out.push({
      label: `content of page ${cs.page} (${cs.num} 0 obj)`,
      units: cs.texts.map((x) => ({ text: x.text, label: JSON.stringify(short(x.text, 60)), crumb: `text object (BT … ET) <- content ${cs.num} 0 obj <- page ${cs.page}`, what: 'the text object (decoded)', zoom: [`text ${JSON.stringify(short(x.text, 200))}`, render(cs.u, x.from, x.to + 1, 200)] })),
    });
  }
  return out;
}

// one page as a line: its object, size, contents, fonts, annotations
function pageLine(m, pg, i) {
  const box = m.deref(pg.CropBox ?? pg.MediaBox);
  const nums = Array.isArray(box) ? box.map(m.deref) : [];
  const size = nums.length === 4 && nums.every((x) => typeof x === 'number') ? `${+(nums[2] - nums[0]).toFixed(2)}×${+(nums[3] - nums[1]).toFixed(2)}` : 'no MediaBox';
  const rot = m.deref(pg.Rotate);
  const c = pg.dict.get('Contents');
  const cs = Array.isArray(m.deref(c)) ? m.deref(c) : c === undefined ? [] : [c];
  const res = m.deref(pg.Resources);
  const fontDict = res instanceof Map ? m.deref(res.get('Font')) : null;
  const fonts = fontDict instanceof Map ? [...fontDict].map(([k, v]) => { const f = m.deref(v); const base = f instanceof Map ? nameOf(f.get('BaseFont')) : null; return `${k}${base ? ` ${base.replace(/^[A-Z]{6}\+/, '')}` : ''}`; }) : [];
  const annots = m.deref(pg.dict.get('Annots'));
  const bits = [`${pg.num} 0 obj`, size];
  if (typeof rot === 'number' && rot % 360) bits.push(`rotated ${rot}`);
  const refs = cs.map((r) => (isRef(r) ? `${r.ref} 0 R` : '?'));
  bits.push(!cs.length ? 'no contents' : cs.length > 3 ? `contents ${refs[0]} … (${cs.length} streams)` : `contents ${refs.join(' ')}`);
  if (fonts.length) bits.push(`fonts ${short(fonts.join(', '), 80)}`);
  if (Array.isArray(annots) && annots.length) bits.push(`annotations ${annots.length}`);
  return `    page ${i + 1}: ${bits.join(', ')}`;
}

// ── --report ──
// a compressed xref stream's entries (PDF 1.5): inflated, the PNG
// predictor undone, rows of /W widths
function xrefStreamEntries(src, o) {
  const d = dictOf(src, o);
  const w = d.get('W');
  if (!Array.isArray(w) || w.length !== 3 || w.some((x) => typeof x !== 'number')) throw new Error('no /W');
  const data = streamData(src, o, d);
  const size = typeof d.get('Size') === 'number' ? d.get('Size') : 0;
  const index = Array.isArray(d.get('Index')) ? d.get('Index') : [0, size];
  const row = w[0] + w[1] + w[2];
  const field = (p, n, dflt) => { if (!n) return dflt; let v = 0; for (let k = 0; k < n; k++) v = v * 256 + data[p + k]; return v; };
  const entries = [];
  let p = 0;
  for (let s = 0; s + 1 < index.length; s += 2) {
    for (let k = 0; k < index[s + 1] && p + row <= data.length; k++, p += row) {
      entries.push({ num: index[s] + k, type: field(p, w[0], 1), f2: field(p + w[0], w[1], 0), f3: field(p + w[0] + w[1], w[2], 0) });
    }
  }
  return entries;
}

function report(u, lang, src) {
  const pdf = u.pdf;
  const findings = [];
  // the compressed xref streams' offsets, as the tokenizer checks a table's
  let ok = 0;
  let bad = 0;
  let entries = 0;
  let inUse = 0;
  const listed = new Set();
  const badList = [];
  for (const x of pdf.xrefs) for (const e of x.entries) { entries++; if (e.type !== 'n') continue; inUse++; listed.add(e.num); const m = objAt(src, e.off); if (m && Number(m[1]) === e.num) ok++; else bad++; }
  const packedRefs = [];
  for (const o of pdf.xrefStreams) {
    if (!o.stream) continue;
    let es;
    try { es = xrefStreamEntries(src, o); } catch (e) { findings.push({ kind: 'xref-stream-unreadable', char: e.message, offset: o.at }); continue; }
    for (const e of es) {
      entries++;
      if (e.type === 1) {
        inUse++;
        listed.add(e.num);
        const m = objAt(src, e.f2);
        if (m && Number(m[1]) === e.num) ok++;
        else { bad++; badList.push({ num: e.num, off: e.f2, at: o.at }); }
      } else if (e.type === 2) { inUse++; listed.add(e.num); packedRefs.push({ num: e.num, stm: e.f2, index: e.f3, at: o.at }); }
    }
  }
  for (const e of badList.slice(0, 20)) findings.push({ kind: 'xref-offset-mismatch', char: `object ${e.num} at ${e.off} (xref stream)`, offset: e.at });
  if (badList.length > 20) findings.push({ kind: 'xref-offset-mismatch', char: `and ${badList.length - 20} more (xref stream)`, offset: badList[20].at });
  // object streams: their own damage, then the xref against what they hold
  const stms = objectStreams(u, src);
  const byNum = new Map();
  for (const s of stms.values()) { findings.push(...s.errors); byNum.set(s.num, s); }
  const packedNums = new Set(packedRefs.map((r) => r.num));
  const mism = [];
  for (const r of packedRefs) {
    const s = byNum.get(r.stm);
    if (packedNums.has(r.stm)) findings.push({ kind: 'objstm-in-objstm', char: `object ${r.num} in object stream ${r.stm}, itself in an object stream`, offset: r.at });
    else if (!s) mism.push({ ...r, char: `object ${r.num}: object ${r.stm} is not an object stream` });
    else if (s.entries.length && s.entries[r.index]?.num !== r.num) mism.push({ ...r, char: `object ${r.num}: index ${r.index} of object stream ${r.stm} holds ${s.entries[r.index]?.num ?? 'nothing'}` });
  }
  for (const m of mism.slice(0, 20)) findings.push({ kind: 'xref-objstm-mismatch', char: m.char, offset: m.at });
  if (mism.length > 20) findings.push({ kind: 'xref-objstm-mismatch', char: `and ${mism.length - 20} more`, offset: mism[20].at });
  if (pdf.xrefStreams.length) {
    const missing = pdf.objects.filter((o) => !listed.has(o.num)).map((o) => ({ char: `${o.num} ${o.gen} obj`, offset: o.at }));
    for (const s of stms.values()) for (const e of s.entries) if (!listed.has(e.num)) missing.push({ char: `${e.num} 0 obj (in object stream ${s.num})`, offset: s.at });
    for (const m of missing.slice(0, 20)) findings.push({ kind: 'object-not-in-xref', ...m });
  }

  // objects by /Type, streams, object streams (their objects counted too)
  const types = new Map();
  const typeOf = (d) => { const ty = nameOf(d.get('Type')); if (ty) types.set(ty, (types.get(ty) || 0) + 1); };
  let streams = 0;
  let packed = 0;
  for (const o of pdf.objects) {
    if (o.stream) streams++;
    typeOf(dictOf(src, o));
  }
  for (const s of stms.values()) {
    for (const e of s.entries) {
      packed++;
      const v = cos(s.data, e.start)[0];
      if (v instanceof Map) typeOf(v);
    }
  }
  const doc = model(u, src);
  const td = doc.trailer;
  const ref = (v) => (isRef(v) ? `${v.ref} 0 R` : null);
  const trailerBits = ['Root', 'Info', 'Size'].map((k) => (td.has(k) ? `/${k} ${ref(td.get(k)) ?? td.get(k)}` : null)).filter(Boolean);
  // the Info dict, direct or in an object stream
  const info = [];
  if (isRef(td.get('Info'))) {
    const d = doc.deref(td.get('Info'));
    if (d instanceof Map) {
      for (const k of ['Title', 'Author', 'Subject', 'Creator', 'Producer', 'CreationDate', 'ModDate']) {
        const v = d.get(k);
        if (v && typeof v === 'object' && 'str' in v) {
          const s = textOf(v.str);
          info.push(`${k} ${/Date$/.test(k) ? pdfDate(s) : JSON.stringify(short(s, 60))}`);
        }
      }
    }
  }
  // the page tree (an encrypted file's dicts read all the same: only strings and streams are encrypted)
  const tree = pageTree(u, src);
  findings.push(...tree.findings);
  const PAGES_SHOWN = 20;
  const texts = contentStreams(u, src).byPage;
  const pageLines = tree.pages.slice(0, PAGES_SHOWN).flatMap((pg, i) => [pageLine(doc, pg, i), ...(texts[i]?.length ? [`      ${textLabel(texts[i], 80)}`] : [])]);
  if (tree.pages.length > PAGES_SHOWN) pageLines.push(`    … and ${tree.pages.length - PAGES_SHOWN} more`);
  const revisions = pdf.eofs.length;
  const updates = Math.max(0, revisions - 1 - (pdf.linearized ? 1 : 0));
  const list = (m) => [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ');
  return {
    findings,
    lines: [
      'pdf:',
      `  version: ${pdf.version ?? 'none'}${pdf.linearized ? ', linearized' : ''}; %%EOF markers: ${revisions}${updates ? ` (incremental updates: ${updates})` : ''}`,
      `  objects: ${pdf.objects.length} (streams ${streams}${types.size ? `; by /Type: ${list(types)}` : ''})${packed ? `; in ${stms.size} object stream${stms.size === 1 ? '' : 's'}: ${packed}` : ''}`,
      `  xref: ${pdf.xrefs.length} table${pdf.xrefs.length === 1 ? '' : 's'}, ${pdf.xrefStreams.length} stream${pdf.xrefStreams.length === 1 ? '' : 's'}; ${entries} entries, ${inUse} in use; offsets: ${ok} ok, ${bad} bad`,
      `  trailer: ${trailerBits.join(', ') || 'none'}; encrypted: ${td.has('Encrypt') ? 'yes' : 'no'}`,
      ...(info.length ? [`  info: ${info.join(', ')}`] : []),
      `  pages: ${tree.pages.length}`,
      ...pageLines,
    ],
  };
}

const view = { binary: true, init, line, report, inner };
export { view };
