// formats/pdf.text.js — the text a PDF page shows, read from a content
// stream's tape: which font each string is in (Tf), what its codes mean
// (the font's ToUnicode CMap, else its simple encoding), and the strings
// the text operators show (Tj, TJ, ', "). For the pdf view's outline and
// report, and for tfind; never on the file's tape.
//
// The result is text to find and to recognise, not layout: runs are joined
// with a space where the operators move the pen or a TJ gap is wide. Codes
// a font gives no meaning (a subset font with no ToUnicode) come out as
// U+FFFD and are counted.

import { KLASS } from '../tape-defs.js';

// ── strings ──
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
const stringBytes = (lex) => (lex.startsWith('(') ? literalBytes(lex) : hexBytes(lex));
const utf16 = (hex) => Buffer.from(hex.length % 4 ? hex.padEnd(hex.length + 4 - (hex.length % 4), '0') : hex, 'hex').swap16().toString('utf16le').replace(/\0+$/, '');

// ── ToUnicode CMaps ──
// codespace ranges (the code widths) and the code → text map
function parseCMap(text) {
  const ranges = [];
  const map = new Map();
  const hexes = (s) => [...s.matchAll(/<([0-9A-Fa-f\s]*)>|\[([^\]]*)\]/g)];
  for (const b of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    const h = [...b[1].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1]);
    for (let i = 0; i + 1 < h.length; i += 2) ranges.push({ n: h[i].length / 2, lo: parseInt(h[i], 16), hi: parseInt(h[i + 1], 16) });
  }
  for (const b of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const h = [...b[1].matchAll(/<([0-9A-Fa-f\s]*)>/g)].map((m) => m[1].replace(/\s/g, ''));
    for (let i = 0; i + 1 < h.length; i += 2) map.set(`${h[i].length / 2}:${parseInt(h[i], 16)}`, utf16(h[i + 1]));
  }
  for (const b of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const t = hexes(b[1]);
    for (let i = 0; i + 2 < t.length; i += 3) {
      if (t[i][1] === undefined || t[i + 1][1] === undefined) continue;
      const n = t[i][1].length / 2;
      const lo = parseInt(t[i][1], 16);
      const hi = Math.min(parseInt(t[i + 1][1], 16), lo + 65535);
      if (t[i + 2][2] !== undefined) {
        const dsts = [...t[i + 2][2].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1]);
        for (let c = lo; c <= hi && c - lo < dsts.length; c++) map.set(`${n}:${c}`, utf16(dsts[c - lo]));
      } else if (t[i + 2][1] !== undefined) {
        const d = t[i + 2][1].replace(/\s/g, '');
        const head = d.slice(0, -4);
        const last = parseInt(d.slice(-4) || '0', 16);
        for (let c = lo; c <= hi; c++) map.set(`${n}:${c}`, utf16(head + (last + c - lo).toString(16).padStart(4, '0')));
      }
    }
  }
  return { ranges, map };
}

// ── simple fonts' encodings ──
// WinAnsiEncoding's 0x80–0x9F (else Latin-1)
const WIN = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8A: 'Š', 0x8B: '‹', 0x8C: 'Œ', 0x8E: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9A: 'š', 0x9B: '›', 0x9C: 'œ', 0x9E: 'ž', 0x9F: 'Ÿ' };
// glyph names a /Differences array commonly uses (beyond single letters and uniXXXX)
const GLYPH = { space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '’', quoteleft: '‘', parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', underscore: '_', braceleft: '{', bar: '|', braceright: '}', bullet: '•', endash: '–', emdash: '—', quotedblleft: '“', quotedblright: '”', ellipsis: '…', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', copyright: '©', registered: '®', trademark: '™', degree: '°', dieresis: '¨', eacute: 'é', egrave: 'è', ecircumflex: 'ê', edieresis: 'ë', agrave: 'à', aacute: 'á', ccedilla: 'ç', odieresis: 'ö', udieresis: 'ü', adieresis: 'ä', germandbls: 'ß', nbspace: ' ', minus: '−' };
const glyphChar = (name) => {
  if (name.length === 1) return name;
  if (name in GLYPH) return GLYPH[name];
  const u = /^uni([0-9A-Fa-f]{4})/.exec(name) || /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  return u ? String.fromCodePoint(parseInt(u[1], 16)) : null;
};

// A font's decoder: decode(bytes) → { text, unknown }. font is the font
// dict (a Map), deref resolves references, streamText(ref) gives a stream's
// decoded data as a string (for the ToUnicode CMap), nameOf a name's text.
function fontDecoder(font, deref, streamText, nameOf) {
  const type0 = nameOf(font.get('Subtype')) === 'Type0';
  let cmap = null;
  try { const t = font.get('ToUnicode') && streamText(font.get('ToUnicode')); if (t) cmap = parseCMap(t); } catch { cmap = null; }
  // a simple font's own encoding: a base and its /Differences
  const diffs = new Map();
  const enc = deref(font.get('Encoding'));
  const base = nameOf(enc) ?? (enc instanceof Map ? nameOf(enc.get('BaseEncoding')) : null);
  if (enc instanceof Map && Array.isArray(deref(enc.get('Differences')))) {
    let code = 0;
    for (const v of deref(enc.get('Differences'))) { if (typeof v === 'number') code = v; else { const n = nameOf(v); if (n !== null) diffs.set(code++, n); } }
  }
  // a simple font's codes are one byte, whatever its ToUnicode's codespace
  // says (writers often give it 2-byte entries: <0041> <0041>)
  if (cmap && !type0) {
    for (const [k, v] of [...cmap.map]) { const [n, code] = k.split(':').map(Number); if (n === 2 && code < 256 && !cmap.map.has(`1:${code}`)) cmap.map.set(`1:${code}`, v); }
    cmap.ranges = [];
  }
  const widths = cmap && cmap.ranges.length ? [...new Set(cmap.ranges.map((r) => r.n))].sort() : [type0 ? 2 : 1];
  const simple = (code) => {
    if (diffs.has(code)) return glyphChar(diffs.get(code));
    if (base === 'WinAnsiEncoding' && WIN[code]) return WIN[code];
    if (type0) return null;
    return code >= 0x20 && code !== 0x7F ? String.fromCharCode(code) : code === 0x0A || code === 0x0D || code === 0x09 ? ' ' : null;
  };
  // glyph widths (thousandths of an em), for where the pen ends
  const wmap = new Map();
  let dw = type0 ? 1000 : 500;     // a CIDFont's /DW default; a guess for a simple font
  if (type0) {
    const desc = deref(deref(font.get('DescendantFonts'))?.[0]);
    if (desc instanceof Map) {
      dw = typeof deref(desc.get('DW')) === 'number' ? deref(desc.get('DW')) : 1000;
      const w = deref(desc.get('W'));
      for (let i = 0; Array.isArray(w) && i < w.length;) {
        const c = deref(w[i]);
        const nx = deref(w[i + 1]);
        if (Array.isArray(nx)) { nx.forEach((x, k) => wmap.set(c + k, deref(x))); i += 2; } else { for (let k = c; k <= nx && k - c < 65536; k++) wmap.set(k, deref(w[i + 2])); i += 3; }
      }
    }
  } else {
    const first = deref(font.get('FirstChar'));
    const ws = deref(font.get('Widths'));
    if (typeof first === 'number' && Array.isArray(ws)) ws.forEach((x, k) => wmap.set(first + k, deref(x)));
    const fd = deref(font.get('FontDescriptor'));
    if (fd instanceof Map && typeof deref(fd.get('MissingWidth')) === 'number' && deref(fd.get('MissingWidth')) > 0) dw = deref(fd.get('MissingWidth'));
  }
  const widthOf = (code) => { const x = wmap.get(code); return typeof x === 'number' ? x : dw; };
  return {
    decode(bytes) {
      let text = '';
      let unknown = 0;
      let advance = 0;
      for (let i = 0; i < bytes.length;) {
        let done = false;
        for (const n of widths) {
          if (i + n > bytes.length) continue;
          let code = 0;
          for (let k = 0; k < n; k++) code = code * 256 + bytes.charCodeAt(i + k);
          if (cmap && cmap.ranges.length && !cmap.ranges.some((r) => r.n === n && code >= r.lo && code <= r.hi)) continue;
          const t = cmap?.map.get(`${n}:${code}`) ?? (n === 1 ? simple(code) : null);
          if (t === null || t === undefined) { text += '�'; unknown++; } else text += t;
          advance += widthOf(code) / 1000;
          i += n;
          done = true;
          break;
        }
        if (!done) { text += '�'; unknown++; i += widths[0]; advance += dw / 1000; }
      }
      return { text, unknown, advance };
    },
  };
}

const LATIN1 = { decode: (bytes) => ({ text: [...bytes].map((ch) => (ch.charCodeAt(0) < 0x20 || ch === '\x7f' ? ' ' : ch)).join(''), unknown: 0, advance: bytes.length * 0.5 }) };

// ── text objects ──
// The text objects (BT … ET) of a content stream's tape, each as
// { from, to, text, unknown }: from/to its BT and ET token indexes, text
// what it shows. fontOf(name) gives a decoder (or null) for a /Font
// resource; state carries the font and size across a page's streams.
//
// Spaces: the pen is followed roughly (no rotation or skew): where a run
// starts away from where the last one ended, by a quarter em or more, or
// on another line, the text gets a space — so per-glyph positioning does
// not spread a word out, and words placed apart do not run together.
function textObjects(u, fontOf, state = {}) {
  const out = [];
  let cur = null;
  let ops = [];
  state.size ??= 1;
  let scale = 1;                     // the text matrix's scale (Tm a, d)
  let line = [0, 0];                 // the line's start (Td moves it)
  let pen = null;                    // where the last run ended, or null
  const em = () => Math.abs(state.size * scale) || 1;
  const put = (s) => { if (cur) cur.text += s; };
  const gap = () => { if (cur && cur.text && !cur.text.endsWith(' ')) cur.text += ' '; };
  const moveTo = (x, y) => {
    if (pen && (Math.abs(y - pen[1]) > 0.5 * em() || x - pen[0] > 0.25 * em() || pen[0] - x > 2 * em())) gap();
    pen = [x, y];
  };
  const show = (lex) => {
    // no font set, or none by that name: the bytes as Latin-1, as a
    // reader's substitute font would show them
    const dec = (state.font && fontOf(state.font)) || LATIN1;
    const r = dec.decode(stringBytes(lex));
    if (!pen) pen = [...line];
    put(r.text);
    pen[0] += r.advance * em();
    if (cur) cur.unknown += r.unknown;
  };
  const nums = () => ops.filter((i) => u.classOf(i) === KLASS.NUMBER).map((i) => Number(u.lexemeOf(i)));
  for (let t = 0; t < u.length; t++) {
    const k = u.classOf(t);
    if (k === KLASS.WS || k === KLASS.COMMENT) continue;
    if (k !== KLASS.KEYWORD) { ops.push(t); continue; }
    const op = u.lexemeOf(t);
    const n = nums();
    if (op === 'BT') { cur = { from: t, to: t, text: '', unknown: 0 }; scale = 1; line = [0, 0]; moveTo(0, 0); }
    else if (op === 'ET') { if (cur) { cur.to = t; cur.text = cur.text.replace(/\s+/g, ' ').trim(); if (cur.text) out.push(cur); } cur = null; }
    else if (op === 'Tf') {
      const name = ops.map((i) => u.lexemeOf(i)).reverse().find((l) => l.startsWith('/'));
      if (name) state.font = name.slice(1);
      if (n.length) state.size = n[n.length - 1];
    } else if (op === 'Tm' && n.length >= 6) { scale = Math.hypot(n[0], n[1]) || 1; line = [n[4], n[5]]; moveTo(n[4], n[5]); }
    else if ((op === 'Td' || op === 'TD') && n.length >= 2) { line = [line[0] + n[0] * scale, line[1] + n[1] * scale]; moveTo(...line); }
    else if (op === 'T*' || op === "'" || op === '"') {
      line = [line[0], line[1] - em() * 1.2];
      moveTo(...line);
      if (op !== 'T*') { const s = ops.filter((i) => u.classOf(i) === KLASS.STRING).pop(); if (s !== undefined) show(u.lexemeOf(s)); }
    } else if (op === 'TJ') {
      for (const i of ops) {
        if (u.classOf(i) === KLASS.STRING) show(u.lexemeOf(i));
        else if (u.classOf(i) === KLASS.NUMBER && pen) moveTo(pen[0] - (Number(u.lexemeOf(i)) / 1000) * em(), pen[1]);
      }
    } else if (op === 'Tj') {
      const s = ops.filter((i) => u.classOf(i) === KLASS.STRING).pop();
      if (s !== undefined) show(u.lexemeOf(s));
    }
    ops = [];
  }
  if (cur) { cur.to = u.length - 1; cur.text = cur.text.replace(/\s+/g, ' ').trim(); if (cur.text) out.push(cur); }
  return out;
}

export { parseCMap, fontDecoder, textObjects };
