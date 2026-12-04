// formats/pdf.view.js — how tdump shows a pdf tape: each object as one
// outline line (`12 0 obj << /Type /Page … >>`), the xref as one, the
// trailer with its dict; and for --report the checks that need inflating
// (a compressed xref stream's offsets, PDF 1.5) and a summary. A view reads
// the tape, never changes it.

import { inflateSync } from 'node:zlib';
import { KLASS } from '../tape-defs.js';
import { bytesLabel } from '../bytes.js';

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
    return { text: `${head ? `${head[1]} ${head[2]}` : '?'} obj ${render(u, t + 1, s.link)}${u.tagOf(s.link) === 0x7E ? ' (no endobj)' : ''}`, next: s.link + 1 };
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

// ── --report ──
// a compressed xref stream's entries (PDF 1.5): inflated, the PNG
// predictor undone, rows of /W widths
function xrefStreamEntries(src, o) {
  const d = dictOf(src, o);
  const w = d.get('W');
  if (!Array.isArray(w) || w.length !== 3 || w.some((x) => typeof x !== 'number')) throw new Error('no /W');
  let data = Buffer.from(src.slice(o.stream[0], o.stream[1]), 'latin1');
  const filter = nameOf(d.get('Filter')) ?? (Array.isArray(d.get('Filter')) ? nameOf(d.get('Filter')[0]) : null);
  if (filter === 'FlateDecode') data = inflateSync(data);
  else if (filter) throw new Error(`filter ${filter}`);
  const parms = d.get('DecodeParms') instanceof Map ? d.get('DecodeParms') : new Map();
  const pred = parms.get('Predictor') ?? 1;
  if (pred >= 10) {
    const cols = (parms.get('Columns') ?? 1) * (parms.get('Colors') ?? 1) * (parms.get('BitsPerComponent') ?? 8) / 8;
    const bpp = Math.max(1, (parms.get('Colors') ?? 1) * (parms.get('BitsPerComponent') ?? 8) / 8);
    const out = Buffer.alloc(Math.floor(data.length / (cols + 1)) * cols);
    let prev = Buffer.alloc(cols);
    for (let i = 0, r = 0; i + cols + 1 <= data.length; i += cols + 1, r += cols) {
      const f = data[i];
      for (let k = 0; k < cols; k++) {
        const a = k >= bpp ? out[r + k - bpp] : 0;
        const b = prev[k];
        const c = k >= bpp ? prev[k - bpp] : 0;
        const x = data[i + 1 + k];
        let v = x;
        if (f === 1) v = x + a;
        else if (f === 2) v = x + b;
        else if (f === 3) v = x + ((a + b) >> 1);
        else if (f === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
        out[r + k] = v & 0xFF;
      }
      prev = out.subarray(r, r + cols);
    }
    data = out;
  } else if (pred !== 1) throw new Error(`predictor ${pred}`);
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
  let inObjStm = 0;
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
      } else if (e.type === 2) { inUse++; inObjStm++; listed.add(e.num); }
    }
  }
  for (const e of badList.slice(0, 20)) findings.push({ kind: 'xref-offset-mismatch', char: `object ${e.num} at ${e.off} (xref stream)`, offset: e.at });
  if (badList.length > 20) findings.push({ kind: 'xref-offset-mismatch', char: `and ${badList.length - 20} more (xref stream)`, offset: badList[20].at });
  if (pdf.xrefStreams.length) {
    const missing = pdf.objects.filter((o) => !listed.has(o.num));
    for (const o of missing.slice(0, 20)) findings.push({ kind: 'object-not-in-xref', char: `${o.num} ${o.gen} obj`, offset: o.at });
  }

  // objects by /Type, streams, object streams
  const types = new Map();
  let streams = 0;
  let packed = 0;
  for (const o of pdf.objects) {
    if (o.stream) streams++;
    const d = dictOf(src, o);
    const ty = nameOf(d.get('Type'));
    if (ty) types.set(ty, (types.get(ty) || 0) + 1);
    if (ty === 'ObjStm' && typeof d.get('N') === 'number') packed += d.get('N');
  }
  // the trailer: the last classic one, or the last xref stream's dict
  const lastTrailer = [...pdf.trailers].reverse().find((t) => t.dict);
  const td = lastTrailer ? cos(src, lastTrailer.dict[0])[0] : pdf.xrefStreams.length ? dictOf(src, pdf.xrefStreams[pdf.xrefStreams.length - 1]) : new Map();
  const ref = (v) => (v && typeof v === 'object' && 'ref' in v ? `${v.ref} 0 R` : null);
  const trailerBits = ['Root', 'Info', 'Size'].map((k) => (td.has(k) ? `/${k} ${ref(td.get(k)) ?? td.get(k)}` : null)).filter(Boolean);
  // the Info dict, when it is a plain object
  const info = [];
  const infoRef = td.get('Info');
  if (infoRef && typeof infoRef === 'object' && 'ref' in infoRef) {
    const at = pdf.objOffsets.get(infoRef.ref);
    const o = pdf.objects.find((x) => x.at === at);
    if (o && o.dict) {
      const d = dictOf(src, o);
      for (const k of ['Title', 'Author', 'Subject', 'Creator', 'Producer', 'CreationDate', 'ModDate']) {
        const v = d.get(k);
        if (v && typeof v === 'object' && 'str' in v) {
          const s = textOf(v.str);
          info.push(`${k} ${/Date$/.test(k) ? pdfDate(s) : JSON.stringify(short(s, 60))}`);
        }
      }
    } else if (inObjStm) info.push('in an object stream (compressed)');
  }
  const revisions = pdf.eofs.length;
  const updates = Math.max(0, revisions - 1 - (pdf.linearized ? 1 : 0));
  const list = (m) => [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ');
  return {
    findings,
    lines: [
      'pdf:',
      `  version: ${pdf.version ?? 'none'}${pdf.linearized ? ', linearized' : ''}; %%EOF markers: ${revisions}${updates ? ` (incremental updates: ${updates})` : ''}`,
      `  objects: ${pdf.objects.length} (streams ${streams}${types.size ? `; by /Type: ${list(types)}` : ''})${packed ? `; in object streams: ${packed}` : ''}`,
      `  xref: ${pdf.xrefs.length} table${pdf.xrefs.length === 1 ? '' : 's'}, ${pdf.xrefStreams.length} stream${pdf.xrefStreams.length === 1 ? '' : 's'}; ${entries} entries, ${inUse} in use; offsets: ${ok} ok, ${bad} bad`,
      `  trailer: ${trailerBits.join(', ') || 'none'}; encrypted: ${td.has('Encrypt') ? 'yes' : 'no'}`,
      ...(info.length ? [`  info: ${info.join(', ')}`] : []),
    ],
  };
}

const view = { binary: true, init, line, report };
export { view };
