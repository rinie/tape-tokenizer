// formats/ics.js — the ics mode: UniLexer methods (unilexer.js installs
// them on the prototype), building the tape with this._tape() like every
// other mode.

import { TAG_IMPLIED, KLASS, TAG_CLASS_XML } from '../tape-defs.js';
import { T } from '../token-tags.js';

// ── iCalendar / vCard mode (RFC 5545 / 6350) ──────────────────────────────
// Content lines: NAME *(;PARAM=value[,value]) : value, ended by CRLF. A
// line longer than 75 octets is FOLDED: CRLF plus one space or tab
// continues it, anywhere — mid-word, mid-name. BEGIN:X / END:X are a
// component's open/close tags (`VEVENT {` … `}`, named and linked; an END
// that matches nothing is an orphan, components left open are unclosed —
// the same findings as XML). A property is an element too: its name a
// tag spanning the name, its parameters attributes (IDENT = STRING, ';'
// ',' punct), ':' punct, the value TEXT, closed '~' at the end of its
// logical line. A fold stays inside the token it falls in, so the tape is
// lossless; views unfold. Findings beyond balance: LF-only line ends, a
// fold that splits a character (U+FFFD at the fold: the folder cut a
// UTF-8 sequence), UTF-8 that was read as Latin-1 upstream ('Ã«' for
// 'ë'), a line without ':'.
export function tokenizeIcs(src) {
  const tp = this._tape();
  const { emit, link } = tp;
  const len = src.length;
  const found = [];
  const stack = [];       // open components: { idx, name }
  let depth = 0;
  const ws = (a, b) => { if (b > a) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, a, b, depth); };
  const unfold = (s) => s.replace(/\r?\n[ \t]/g, '');
  // a fold at k (CRLF or LF, then one space or tab): its length, else 0
  const foldAt = (k) => {
    if (src[k] === '\r' && src[k + 1] === '\n' && (src[k + 2] === ' ' || src[k + 2] === '\t')) return 3;
    if (src[k] === '\n' && (src[k + 1] === ' ' || src[k + 1] === '\t')) return 2;
    return 0;
  };
  // [k, le) up to the first of stops, stepping over folds
  const scanTo = (k, le, stops) => {
    while (k < le && !stops.includes(src[k])) k += foldAt(k) || 1;
    return k;
  };
  const bad = (at, s) => found.push({ kind: 'bad-content-line', char: unfold(s).slice(0, 30), offset: at });

  const contentLine = (ls, le) => {
    let k = scanTo(ls, le, ';:');
    if (k >= le) {                                             // no ':' — not a content line
      emit(0x54, KLASS.TEXT, src.slice(ls, le), ls, depth);
      bad(ls, src.slice(ls, le));
      return;
    }
    const name = unfold(src.slice(ls, k));
    const up = name.toUpperCase();
    if ((up === 'BEGIN' || up === 'END') && src[k] === ':') {
      const comp = unfold(src.slice(k + 1, le)).trim();
      if (up === 'BEGIN') {                                    // spans the whole line
        const idx = emit(0x7B, KLASS.TAG, comp, ls, depth);
        stack.push({ idx, name: comp.toUpperCase() });
        depth++;
        return;
      }
      let s = stack.length - 1;
      while (s >= 0 && stack[s].name !== comp.toUpperCase()) s--;
      if (s < 0) { emit(0x7D, KLASS.TAG, comp, ls, depth); return; }   // orphan END
      const open = stack[s];
      stack.length = s;                                        // what it skips stays unclosed
      depth = s;
      link(open.idx, emit(0x7D, KLASS.TAG, comp, ls, depth));
      return;
    }
    const idx = emit(0x7B, KLASS.TAG, name, ls, depth);        // the property: name
    depth++;
    while (src[k] === ';') {                                   // ;PARAM=v1,"v 2"
      emit(0x3B, KLASS.PUNCT, ';', k, depth);
      let a = ++k;
      k = scanTo(k, le, '=;:');
      if (k > a) emit(T.IDENT, KLASS.IDENT, src.slice(a, k), a, depth);
      if (src[k] !== '=') continue;
      emit(T.OP, KLASS.OP, '=', k, depth);
      k++;
      for (;;) {
        a = k;
        if (src[k] === '"') { k = src.indexOf('"', k + 1); k = k === -1 || k >= le ? le : k + 1; }
        else k = scanTo(k, le, ',;:');
        if (k > a) emit(T.STRING, KLASS.STRING, src.slice(a, k), a, depth);
        if (src[k] !== ',') break;
        emit(0x2C, KLASS.PUNCT, ',', k, depth);
        k++;
      }
    }
    if (src[k] === ':') { emit(0x3A, KLASS.PUNCT, ':', k, depth); k++; }
    else bad(ls, src.slice(ls, le));
    if (k < le) emit(0x54, KLASS.TEXT, src.slice(k, le), k, depth);
    depth--;
    link(idx, emit(TAG_IMPLIED, KLASS.TAG, name, le, depth));
  };

  let i = 0;
  while (i < len) {
    // the logical line [i, le): physical lines joined at their folds
    let le = i;
    for (;;) {
      while (le < len && src[le] !== '\r' && src[le] !== '\n') le++;
      const f = foldAt(le);
      if (!f) break;
      le += f;
    }
    if (le > i) contentLine(i, le);
    let j = le;
    while (j < len && (src[j] === '\r' || src[j] === '\n')) j++;
    ws(le, j);
    if (j === le) j++;                                         // never stall
    i = j;
  }

  // RFC 5545 line ends are CRLF: LF-only ones are one finding, counted
  let lf = 0;
  let lfAt = -1;
  for (let k = src.indexOf('\n'); k !== -1; k = src.indexOf('\n', k + 1)) {
    if (src[k - 1] !== '\r') { lf++; if (lfAt < 0) lfAt = k; }
  }
  if (lf) found.push({ kind: 'lf-line-ends', char: `${lf}`, offset: lfAt });
  // a fold through a multi-byte character decodes as U+FFFD beside it
  for (const m of src.matchAll(/�+\r?\n[ \t]|\r?\n[ \t]�/g)) found.push({ kind: 'fold-splits-char', offset: m.index });
  // UTF-8 read as Latin-1/Windows-1252 somewhere upstream: 'ë' became 'Ã«'
  for (const m of src.matchAll(/[ÂÃ][\u0080-¿]/g)) found.push({ kind: 'utf8-as-latin1', char: m[0], offset: m.index });

  const r = tp.finish(this, src, TAG_CLASS_XML, true);
  const balance = r.repairMap;
  r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  return r;
}
