// formats/pdf.js — the pdf mode: a UniLexer method (unilexer.js installs it
// on the prototype), building the tape with this._tape() like every other
// mode.
//
// Source: ISO 32000-2 (PDF 2.0) §7, the file's syntax and structure.

import { TAG_IMPLIED, KLASS, TAG_COMMENT, TAG_CLASS_PDF } from '../tape-defs.js';
import { T } from '../token-tags.js';

// ── pdf mode — text and binary mixed ──────────────────────────────────────
// The source is the file read as latin1 (one char per byte, offsets are
// byte offsets). A PDF is a token language — names /Type, numbers,
// strings (…) and <…>, dicts << >>, arrays [ ], keywords — laid out as
// numbered objects, a cross-reference table giving each object's byte
// offset, and a trailer; an incremental update appends objects, an xref
// and a trailer again. On the tape:
//   %PDF-1.7, %%EOF      keywords (k): the header and each revision's end
//   obj { … }            `12 0 obj` (the tag spans it) … `endobj`; a missing
//                        endobj closes zero-width (~) where the next object,
//                        xref or trailer starts
//   dict { … }           << … >>, arrays [ … ] as brackets, inside them the
//                        tokens: names I, integers N, reals D, strings ",
//                        keywords k (true, null, R, …), whitespace, comments
//   stream { … }         `stream`, its end of line, the data (one TEXT,
//                        never decoded here), `endstream`
//   xref ~ … ~           its subsection headers as numbers, each 20-byte
//                        entry one TEXT; closed zero-width before the trailer
//   trailer, startxref   keywords, the trailer's dict, startxref's number
//   bytes that are no PDF — garbage between objects — are TEXT up to the
//   next line that starts an object, xref, trailer or startxref
// The xref table says where each object is; the objects are where they
// are. Comparing the two, as zip's two views, gives the findings that
// matter, because readers silently rebuild a broken xref by scanning for
// `obj`: an xref offset that does not land on its object (or all of them
// shifted by the same amount), an object no xref lists, a startxref or
// /Prev that lands on neither an xref nor an object, a subsection with
// fewer entries than it says or entries that are not 20 bytes, a stream
// whose /Length does not reach `endstream` (or that has none), a stream
// cut off, a stream keyword not followed by an end of line, a missing
// endobj, an unterminated string, stray bytes, a missing header (or bytes
// before it), no %%EOF, bytes after the last one. Compressed xref streams
// and object streams (PDF 1.5) are checked by the view, which inflates.
const isWs = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c) => c === 0x28 || c === 0x29 || c === 0x3C || c === 0x3E || c === 0x5B || c === 0x5D || c === 0x7B || c === 0x7D || c === 0x2F || c === 0x25;
const isRegular = (c) => c >= 0 && !isWs(c) && !isDelim(c);
const isHex = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
const W = '[\\0\\t\\n\\f\\r ]';
const OBJ_AT = new RegExp(`(\\d+)${W}+(\\d+)${W}+obj(?![^\\0\\t\\n\\f\\r ()<>\\[\\]{}/%])`, 'y');
const OBJ_ANY = new RegExp(`(\\d+)${W}+(\\d+)${W}+obj(?![^\\0\\t\\n\\f\\r ()<>\\[\\]{}/%])`, 'g');
const SYNC = new RegExp(`[\\r\\n](?=${W}*(?:\\d+${W}+\\d+${W}+obj|xref|trailer|startxref|%%EOF))`, 'g');
const XREF_HEAD = /(\d+)[\0\t\f ]+(\d+)[\0\t\f ]*(?=[\r\n])/y;
const XREF_ENTRY = /(\d{10}) (\d{5}) ([nf])(\r\n| \r| \n|\r|\n)?/y;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const LENGTH = new RegExp(`/Length(?![^\\0\\t\\n\\f\\r ()<>\\[\\]{}/%])${W}*(\\d+)(?:${W}+(\\d+)${W}+R)?`);
const KEY_INT = (key) => new RegExp(`/${key}(?![^\\0\\t\\n\\f\\r ()<>\\[\\]{}/%])${W}*(\\d+)`);
const TYPE_XREF = new RegExp(`/Type${W}*/XRef(?![^\\0\\t\\n\\f\\r ()<>\\[\\]{}/%])`);
const CAP = 20;                                                 // per kind, then a count

export function tokenizePdf(src, { body = false } = {}) {
  const tp = this._tape();
  const { emit, link } = tp;
  const len = src.length;
  const found = [];
  const c = (p) => (p >= 0 && p < len ? src.charCodeAt(p) : -1);
  const kwAt = (p, w) => src.startsWith(w, p) && !isRegular(c(p + w.length));
  const objAt = (p) => { if (p < 0 || p >= len || isRegular(c(p - 1))) return null; OBJ_AT.lastIndex = p; return OBJ_AT.exec(src); };

  // where each object number is defined (the last definition wins, as an
  // incremental update's does): for indirect /Length values and the checks
  const objOffsets = new Map();
  for (const m of src.matchAll(OBJ_ANY)) if (!isRegular(c(m.index - 1))) objOffsets.set(Number(m[1]), m.index);
  const intObject = (num) => {
    const m = objAt(objOffsets.get(num) ?? -1);
    if (!m) return null;
    const v = new RegExp(`${W}*(\\d+)`, 'y');
    v.lastIndex = m.index + m[0].length;
    const r = v.exec(src);
    return r ? Number(r[1]) : null;
  };

  let depth = 0;
  const stack = [];                                            // open obj / dict / array
  const objects = [];
  const xrefs = [];
  const trailers = [];
  const startxrefs = [];
  const eofs = [];
  let version = null;
  let trailerPending = false;

  const wsRun = (p) => {
    let q = p;
    while (q < len && isWs(c(q))) q++;
    if (q > p) this._emitWs((tg, lx, of, dp) => emit(tg, KLASS.WS, lx, of, dp), src, p, q, depth);
    return q;
  };
  const comment = (p) => {
    let q = p;
    while (q < len && c(q) !== 10 && c(q) !== 13) q++;
    const text = src.slice(p, q);
    if (text.startsWith('%%EOF')) { emit(0x6B, KLASS.KEYWORD, '%%EOF', p, depth); eofs.push(p); return p + 5; }
    emit(TAG_COMMENT, KLASS.COMMENT, text, p, depth);
    return q;
  };
  const open = (kind, tag, klass, lexeme, p) => {
    const idx = emit(tag, klass, lexeme, p, depth);
    stack.push({ kind, idx, depth, at: p });
    depth++;
    return stack[stack.length - 1];
  };
  // the innermost open `kind` within the current object, or -1
  const findOpen = (kind) => {
    for (let i = stack.length - 1; i >= 0; i--) { if (stack[i].kind === kind) return i; if (stack[i].kind === 'obj') return -1; }
    return -1;
  };
  const closeTo = (i) => { const e = stack[i]; stack.length = i; depth = e.depth; return e; };

  // one token of the language (a value, a bracket, a keyword); returns the
  // offset after it
  const token = (p) => {
    const ch = c(p);
    if (isWs(ch)) return wsRun(p);
    if (ch === 0x25) return comment(p);
    if (ch === 0x3C && c(p + 1) === 0x3C) { open('dict', 0x7B, KLASS.TAG, 'dict', p); return p + 2; }
    if (ch === 0x3E && c(p + 1) === 0x3E) {
      const i = findOpen('dict');
      if (i < 0) { emit(0x7D, KLASS.TAG, 'dict', p, depth); return p + 2; }   // orphan
      const e = closeTo(i);
      link(e.idx, emit(0x7D, KLASS.TAG, 'dict', p, depth));
      const o = stack[stack.length - 1];
      if (o && o.kind === 'obj') o.dict = [e.at, p + 2];
      if (!o && trailerPending) { trailers[trailers.length - 1].dict = [e.at, p + 2]; trailerPending = false; }
      return p + 2;
    }
    if (ch === 0x3C) {                                         // hex string
      let q = p + 1;
      while (q < len && (isHex(c(q)) || isWs(c(q)))) q++;
      if (c(q) === 0x3E) q++;
      else found.push({ kind: 'bad-hex-string', offset: p });
      emit(T.STRING, KLASS.STRING, src.slice(p, q), p, depth);
      return q;
    }
    if (ch === 0x28) {                                         // literal string: nested (), \ escapes
      let q = p + 1;
      let n = 1;
      while (q < len && n > 0) {
        const k = c(q);
        if (k === 0x5C) q += 2;
        else { if (k === 0x28) n++; else if (k === 0x29) n--; q++; }
      }
      if (n > 0) { found.push({ kind: 'string-cut-off', offset: p }); q = len; }
      emit(T.STRING, KLASS.STRING, src.slice(p, Math.min(q, len)), p, depth);
      return Math.min(q, len);
    }
    if (ch === 0x5B) { open('array', 0x5B, KLASS.BRACKET, '[', p); return p + 1; }
    if (ch === 0x5D) {
      const i = findOpen('array');
      if (i < 0) { emit(0x5D, KLASS.BRACKET, ']', p, depth); return p + 1; }
      const e = closeTo(i);
      link(e.idx, emit(0x5D, KLASS.BRACKET, ']', p, depth));
      return p + 1;
    }
    if (ch === 0x2F) {                                         // a name
      let q = p + 1;
      while (isRegular(c(q))) q++;
      emit(T.IDENT, KLASS.IDENT, src.slice(p, q), p, depth);
      return q;
    }
    if (!isRegular(ch)) {                                      // ) > { } where no token starts
      found.push({ kind: 'bad-token', char: src[p], offset: p });
      emit(0x2B, KLASS.PUNCT, src[p], p, depth);
      return p + 1;
    }
    let q = p;
    while (isRegular(c(q))) q++;
    const word = src.slice(p, q);
    if (NUMBER.test(word)) emit(/[.]/.test(word) ? T.DOUBLE : T.NUMBER, KLASS.NUMBER, word, p, depth);
    else emit(0x6B, KLASS.KEYWORD, word, p, depth);
    return q;
  };

  // `stream`, its end of line, the data up to `endstream`
  const stream = (p, o) => {
    const sidx = emit(0x7B, KLASS.TAG, 'stream', p, depth);
    depth++;
    let ds = p + 6;
    if (src.startsWith('\r\n', ds)) ds += 2;
    else if (c(ds) === 10) ds += 1;
    else { found.push({ kind: 'stream-eol', char: c(ds) === 13 ? 'CR alone' : 'none', offset: p }); if (c(ds) === 13) ds += 1; }
    if (ds > p + 6) this._emitWs((tg, lx, of, dp) => emit(tg, KLASS.WS, lx, of, dp), src, p + 6, ds, depth);
    const dict = o && o.dict ? src.slice(o.dict[0], o.dict[1]) : '';
    const m = LENGTH.exec(dict);
    const length = m ? (m[2] !== undefined ? intObject(Number(m[1])) : Number(m[1])) : null;
    const endAt = (e) => { let k = e; while (k < len && isWs(c(k))) k++; return kwAt(k, 'endstream') ? k : -1; };
    let de;
    if (length !== null && ds + length <= len && endAt(ds + length) >= 0) de = ds + length;
    else {
      const k = src.indexOf('endstream', ds);
      if (k >= 0) {
        de = k;
        if (c(de - 1) === 10 && de - 1 >= ds) de--;
        if (c(de - 1) === 13 && de - 1 >= ds) de--;
        found.push(length === null
          ? { kind: 'stream-length-missing', char: `${o ? o.num : '?'} 0 obj`, offset: p }
          : { kind: 'stream-length-mismatch', char: `/Length ${length}, data ${de - ds}`, offset: p });
      } else {
        const e = src.indexOf('endobj', ds);
        de = e >= 0 ? e : len;
        found.push({ kind: 'stream-cut-off', offset: p });
      }
    }
    if (de > ds) emit(0x54, KLASS.TEXT, src.slice(ds, de), ds, depth);
    if (o) o.stream = [ds, de];
    let q = wsRun(de);
    depth--;
    if (kwAt(q, 'endstream')) { link(sidx, emit(0x7D, KLASS.TAG, 'stream', q, depth)); q += 9; }
    return q;
  };

  // `n g obj` … `endobj`
  const object = (p, m) => {
    const o = open('obj', 0x7B, KLASS.TAG, 'obj', p);
    o.num = Number(m[1]);
    o.gen = Number(m[2]);
    objects.push(o);
    let q = p + m[0].length;
    while (q < len) {
      const ch = c(q);
      if (kwAt(q, 'endobj')) {
        const e = closeTo(stack.lastIndexOf(o));
        link(e.idx, emit(0x7D, KLASS.TAG, 'obj', q, depth));
        o.end = q + 6;
        return q + 6;
      }
      if (kwAt(q, 'stream')) { q = stream(q, o); continue; }
      if ((ch >= 0x30 && ch <= 0x39 && objAt(q)) || kwAt(q, 'xref') || kwAt(q, 'trailer') || kwAt(q, 'startxref')) break;
      q = token(q);
    }
    // no endobj: closed where the next thing starts
    found.push({ kind: 'missing-endobj', char: `${o.num} ${o.gen} obj`, offset: p });
    const e = closeTo(stack.lastIndexOf(o));
    link(e.idx, emit(TAG_IMPLIED, KLASS.TAG, 'obj', q, depth));
    o.end = q;
    return q;
  };

  // `xref`, subsections of 20-byte entries
  const xref = (p) => {
    const idx = emit(0x7B, KLASS.TAG, 'xref', p, depth);
    depth++;
    const sec = { at: p, entries: [] };
    let q = p + 4;
    let odd = false;
    for (;;) {
      let r = q;
      while (r < len && isWs(c(r))) r++;
      XREF_HEAD.lastIndex = r;
      const h = XREF_HEAD.exec(src);
      if (!h) break;
      q = wsRun(q);
      emit(T.NUMBER, KLASS.NUMBER, h[1], q, depth);
      q = wsRun(q + h[1].length);
      emit(T.NUMBER, KLASS.NUMBER, h[2], q, depth);
      q = wsRun(q + h[2].length);
      const start = Number(h[1]);
      const count = Number(h[2]);
      for (let i = 0; i < count; i++) {
        XREF_ENTRY.lastIndex = q;
        const e = XREF_ENTRY.exec(src);
        if (!e) { found.push({ kind: 'xref-count-mismatch', char: `${i} of ${count} entries`, offset: q }); break; }
        emit(0x54, KLASS.TEXT, e[0], q, depth);
        if ((e[4] || '').length !== 2) odd = true;
        sec.entries.push({ num: start + i, off: Number(e[1]), gen: Number(e[2]), type: e[3], at: q });
        q += e[0].length;
      }
    }
    if (odd) found.push({ kind: 'bad-xref-entry', char: 'not 20 bytes', offset: p });
    depth--;
    link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'xref', q, depth));
    xrefs.push(sec);
    return q;
  };

  // body mode: the bytes are a run of tokens, not a file — a content
  // stream's operands and operators (`BT /F1 12 Tf (Hello) Tj ET`), or an
  // object stream's data. An inline image's data (`ID` … `EI`) is one TEXT.
  if (body) {
    let q = 0;
    while (q < len) {
      if (kwAt(q, 'ID') && !isRegular(c(q - 1))) {
        emit(0x6B, KLASS.KEYWORD, 'ID', q, depth);
        const ds = Math.min(q + 3, len);                       // ID and one whitespace byte
        if (ds > q + 2) this._emitWs((tg, lx, of, dp) => emit(tg, KLASS.WS, lx, of, dp), src, q + 2, ds, depth);
        const ei = /[\0\t\n\f\r ]EI(?![^\0\t\n\f\r ()<>[\]{}/%])/g;
        ei.lastIndex = ds;
        const e = ei.exec(src);
        const de = e ? e.index : len;
        if (de > ds) emit(0x54, KLASS.TEXT, src.slice(ds, de), ds, depth);
        q = de;
        continue;
      }
      q = token(q);
    }
    const res = tp.finish(this, src, TAG_CLASS_PDF, true);
    const balance = res.repairMap;
    res.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    res.pdf = { version: null, objects, xrefs, trailers, startxrefs, eofs, objOffsets: new Map(), xrefStreams: [], linearized: false };
    return res;
  }

  // the header: bytes before %PDF- are tolerated by readers up to 1024
  let p = 0;
  if (!src.startsWith('%PDF-')) {
    const k = src.indexOf('%PDF-');
    if (k > 0 && k <= 1024) { emit(0x54, KLASS.TEXT, src.slice(0, k), 0, depth); found.push({ kind: 'leading-bytes', char: `${k} bytes`, offset: 0 }); p = k; }
    else found.push({ kind: 'no-header', offset: 0 });
  }
  const header = /^%PDF-\d\.\d+/.exec(src.slice(p, p + 12));
  if (header) { version = header[0].slice(5); emit(0x6B, KLASS.KEYWORD, header[0], p, depth); p += header[0].length; }
  while (p < len) {
    const ch = c(p);
    if (isWs(ch)) { p = wsRun(p); continue; }
    if (ch === 0x25) { p = comment(p); continue; }
    let m;
    if (ch >= 0x30 && ch <= 0x39 && (m = objAt(p))) { p = object(p, m); continue; }
    if (kwAt(p, 'xref')) { p = xref(p); continue; }
    if (kwAt(p, 'trailer')) { emit(0x6B, KLASS.KEYWORD, 'trailer', p, depth); trailers.push({ at: p }); trailerPending = true; p += 7; continue; }
    if (kwAt(p, 'startxref')) {
      emit(0x6B, KLASS.KEYWORD, 'startxref', p, depth);
      let q = wsRun(p + 9);
      const n = /\d+/y;
      n.lastIndex = q;
      const r = n.exec(src);
      if (r && !isRegular(c(q + r[0].length))) { emit(T.NUMBER, KLASS.NUMBER, r[0], q, depth); startxrefs.push({ at: p, value: Number(r[0]) }); q += r[0].length; }
      p = q;
      continue;
    }
    // values at the top level: the trailer's dict, and what a reader would
    // read past; a word that is no keyword of the file's structure is stray
    if (isRegular(ch) && !(ch >= 0x30 && ch <= 0x39) && ch !== 0x2B && ch !== 0x2D && ch !== 0x2E && !['true', 'false', 'null', 'R'].some((w) => kwAt(p, w))) {
      if (kwAt(p, 'endobj')) { emit(0x7D, KLASS.TAG, 'obj', p, depth); p += 6; continue; }   // an orphan endobj
      SYNC.lastIndex = p;
      const s = SYNC.exec(src);
      const q = s ? s.index + 1 : len;
      found.push({ kind: 'stray-bytes', char: `${q - p} bytes`, offset: p });
      emit(0x54, KLASS.TEXT, src.slice(p, q), p, depth);
      p = q;
      continue;
    }
    p = token(p);
  }

  // ── the xref compared with the objects ──
  const capped = (kind, items, label) => {
    for (const it of items.slice(0, CAP)) found.push({ kind, char: label(it), offset: it.at });
    if (items.length > CAP) found.push({ kind, char: `and ${items.length - CAP} more`, offset: items[CAP].at });
  };
  const xrefStreams = objects.filter((o) => o.dict && TYPE_XREF.test(src.slice(o.dict[0], o.dict[1])));
  // startxref and /Prev point at an xref table or an xref stream object
  const xrefStreamAt = new Set(xrefStreams.map((o) => o.at));
  const landsOn = (v) => kwAt(v, 'xref') || xrefStreamAt.has(v);
  // a linearized file's first-page trailer says `startxref 0`, which
  // readers ignore (ISO 32000 Annex F)
  const linearized = objects.length > 0 && !!objects[0].dict && /\/Linearized(?![^\0\t\n\f\r ()<>[\]{}/%])/.test(src.slice(objects[0].dict[0], objects[0].dict[1]));
  for (const s of startxrefs) if (!(linearized && s.value === 0) && !landsOn(s.value)) found.push({ kind: 'startxref-mismatch', char: `${s.value}`, offset: s.at });
  for (const t of trailers) {
    if (!t.dict) continue;
    const m = KEY_INT('Prev').exec(src.slice(t.dict[0], t.dict[1]));
    if (m && !landsOn(Number(m[1]))) found.push({ kind: 'prev-mismatch', char: m[1], offset: t.dict[0] + m.index });
  }
  const bad = [];
  const inXref = new Set();
  for (const sec of xrefs) {
    for (const e of sec.entries) {
      if (e.type !== 'n') continue;
      inXref.add(e.num);
      const m = objAt(e.off);
      if (!m || Number(m[1]) !== e.num) bad.push(e);
    }
  }
  // all off by one amount: offsets shifted (bytes inserted before them)
  const deltas = new Set(bad.map((e) => (objOffsets.has(e.num) ? objOffsets.get(e.num) - e.off : NaN)));
  if (bad.length > 1 && deltas.size === 1 && !deltas.has(NaN)) found.push({ kind: 'offsets-shifted', char: `${[...deltas][0]} bytes, ${bad.length} objects`, offset: bad[0].at });
  else capped('xref-offset-mismatch', bad, (e) => `object ${e.num} at ${e.off}`);
  if (xrefs.length && !xrefStreams.length) capped('object-not-in-xref', objects.filter((o) => !inXref.has(o.num)), (o) => `${o.num} ${o.gen} obj`);

  // the end: %%EOF last, nothing but whitespace after it
  const lastEof = eofs.length ? eofs[eofs.length - 1] + 5 : -1;
  if (lastEof < 0) found.push({ kind: 'no-eof-marker', offset: len });
  else {
    const k = src.slice(lastEof).search(/[^\0\t\n\f\r ]/);
    if (k >= 0) {
      for (let i = found.length - 1; i >= 0; i--) if (found[i].kind === 'stray-bytes' && found[i].offset >= lastEof) found.splice(i, 1);
      found.push({ kind: 'trailing-bytes', char: `${len - lastEof - k} bytes`, offset: lastEof + k });
    }
  }

  const res = tp.finish(this, src, TAG_CLASS_PDF, true);
  const balance = res.repairMap;
  res.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  res.pdf = { version, objects, xrefs, trailers, startxrefs, eofs, objOffsets, xrefStreams, linearized };
  return res;
}
