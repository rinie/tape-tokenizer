// formats/eml.js — the eml mode: UniLexer methods (unilexer.js installs
// them on the prototype), building the tape with this._tape() like every
// other mode.

import { TAG_IMPLIED, KLASS, TAG_CLASS_XML } from '../tape-defs.js';

// ── MIME email mode (RFC 5322, 2045–2049) ─────────────────────────────────
// An entity (the message, or a part) is header fields, a blank line, a
// body. A header field is an element like an ics property — its name a
// tag, ':' punct, the value TEXT (folds — a line break before a space or
// tab — stay inside it), closed '~' at the end of its logical line. The
// body is an element named by its content type (`text/plain`, default
// when there is no Content-Type) holding the body as one TEXT, except:
//   multipart/*   its `boundary=` parameter declares the delimiter lines:
//                 `--b` opens a part (`part ~ … ~`, ended by the next
//                 delimiter), `--b--` closes the multipart (`multipart/
//                 mixed { … }`, a real closer in the source). Preamble and
//                 epilogue are text. Parts nest, and an outer boundary's
//                 delimiter ends an inner multipart left open (unclosed).
//   message/rfc822  (not base64/QP-encoded): a forwarded mail, parsed as
//                 an entity of its own.
// An envelope 'From ' first line (mbox style) is text. Findings beyond
// balance: a multipart without a boundary, one whose boundary never
// appears, a header line that is not 'Name: value' (the body starts
// there), lines over 998 octets (RFC 5322's limit; one finding, counted).
export function tokenizeEml(src) { return mime.call(this, src, false); }

// ── mbox (RFC 4155) ───────────────────────────────────────────────────────
// Messages one after another, each opened by an envelope line that starts
// 'From ' (mboxo, mboxrd and Thunderbird alike: every line starting 'From '
// separates, which is why a body line starting so is written '>From ').
// Each message is an element `message ~` from its envelope line (TEXT) to
// the next one, holding the entity the eml mode reads. Findings beyond the
// eml ones: text before the first envelope; a separator line that does not
// look like an envelope (sender, then an asctime date) — with header fields
// after it an envelope without a date, else a body line that was never
// escaped and splits its message there; a Content-Length header that does
// not match its body.
export function tokenizeMbox(src) { return mime.call(this, src, true); }

// an envelope line's date: 'From sender Www Mmm dd hh:mm:ss [zone] yyyy'
const ENVELOPE = /^From \S*\s+(?:[A-Z][a-z]{2},? +)?([A-Z][a-z]{2}) +(\d{1,2}) +(\d{1,2}:\d\d(?::\d\d)?)(?: +([A-Z]{2,5}|[+-]\d{4}))? +(\d{4})(?: +([A-Z]{2,5}|[+-]\d{4}))?\s*$/;
export function envelopeDate(line) {
  const m = ENVELOPE.exec(line);
  if (!m) return null;
  const zone = m[4] || m[6] || '';
  const d = new Date(`${m[1]} ${m[2]} ${m[5]} ${m[3]} ${/^[+-]/.test(zone) ? zone : zone === 'UTC' || zone === 'GMT' || !zone ? '+0000' : zone}`);
  return Number.isNaN(d.valueOf()) ? null : d;
}

function mime(src, mbox) {
  const tp = this._tape();
  const { emit, link } = tp;
  const len = src.length;
  const found = [];
  let depth = 0;
  const ws = (a, b) => { if (b > a) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, a, b, depth); };
  const text = (a, b) => {                                     // leading blank lines are layout
    if (b <= a) return;
    const s = a + /^\s*/.exec(src.slice(a, b))[0].length;
    ws(a, s);
    if (s < b) emit(0x54, KLASS.TEXT, src.slice(s, b), s, depth);
  };
  // the physical line at p: ce = end of its content, next = after its break
  const lineAt = (p) => {
    const nl = src.indexOf('\n', p);
    if (nl === -1) return { ce: len, next: len };
    return { ce: nl > p && src[nl - 1] === '\r' ? nl - 1 : nl, next: nl + 1 };
  };
  // a delimiter line of an open boundary at p (innermost first)
  const delimAt = (p, open) => {
    if (src[p] !== '-' || src[p + 1] !== '-') return null;
    const { ce, next } = lineAt(p);
    const line = src.slice(p + 2, ce);
    for (let k = open.length - 1; k >= 0; k--) {
      if (!line.startsWith(open[k])) continue;
      const rest = line.slice(open[k].length);
      if (/^[ \t]*$/.test(rest)) return { k, close: false, at: p, ce, next };
      if (/^--[ \t]*$/.test(rest)) return { k, close: true, at: p, ce, next };
    }
    return null;
  };
  const nextDelim = (p, open, limit) => {                   // before limit only: an entity never reaches past its end
    if (!open.length) return null;
    for (let q = p; q < limit;) {
      const d = delimAt(q, open);
      if (d) return d;
      const nl = src.indexOf('\n', q);
      if (nl === -1) break;
      q = nl + 1;
    }
    return null;
  };

  // header fields from p up to the blank line (or limit): what the entity is
  const headers = (p, limit) => {
    const info = { type: '', params: {}, cte: '', length: '', bodyAt: limit };
    while (p < limit) {
      let { ce, next } = lineAt(p);
      if (ce === p) { info.bodyAt = Math.min(next, limit); ws(p, info.bodyAt); return info; }   // the blank line
      while (next < limit && (src[next] === ' ' || src[next] === '\t')) ({ ce, next } = lineAt(next));
      const colon = src.indexOf(':', p);
      if (colon === -1 || colon > ce || !/^[!-9;-~]+$/.test(src.slice(p, colon))) {
        if (p === 0 && src.startsWith('From ', 0)) { text(0, ce); ws(ce, next); p = next; continue; }   // mbox envelope
        found.push({ kind: 'bad-header-line', char: src.slice(p, Math.min(ce, p + 30)), offset: p });
        info.bodyAt = p;                                       // no blank line: the body starts here
        return info;
      }
      const name = src.slice(p, colon);
      const idx = emit(0x7B, KLASS.TAG, name, p, depth);
      depth++;
      emit(0x3A, KLASS.PUNCT, ':', colon, depth);
      const vs = colon + 1 + /^[ \t]*/.exec(src.slice(colon + 1, ce))[0].length;
      ws(colon + 1, vs);
      if (ce > vs) emit(0x54, KLASS.TEXT, src.slice(vs, ce), vs, depth);
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, name, ce, depth));
      ws(ce, Math.min(next, limit));
      const value = src.slice(vs, ce).replace(/\r?\n/g, '');
      const lname = name.toLowerCase();
      if (lname === 'content-type') {
        const m = /^\s*([^;\s]+)\s*([\s\S]*)$/.exec(value);
        if (m) {
          info.type = m[1].toLowerCase();
          for (const pm of m[2].matchAll(/;\s*([^=\s;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;\s]*)/g)) {
            info.params[pm[1].toLowerCase()] = pm[2].replace(/^"([\s\S]*)"$/, '$1');
          }
        }
      } else if (lname === 'content-transfer-encoding') info.cte = value.trim().toLowerCase();
      else if (lname === 'content-length') info.length = value.trim();
      p = next;
    }
    return info;                                               // headers run to the entity's end
  };

  // an entity [p, limit): returns its header fields
  const entity = (p, open, limit) => {
    const h = headers(p, limit);
    const type = h.type || 'text/plain';
    const b = h.bodyAt;
    if (type.startsWith('multipart/')) {
      if (h.params.boundary) { multipart(b, type, h.params.boundary, open, limit); return h; }
      found.push({ kind: 'boundary-missing', char: type, offset: p });
    }
    const idx = emit(0x7B, KLASS.TAG, type, b, depth);         // zero-width: the body follows
    depth++;
    if (type === 'message/rfc822' && h.cte !== 'base64' && h.cte !== 'quoted-printable') entity(b, open, limit);
    else text(b, limit);
    depth--;
    link(idx, emit(TAG_IMPLIED, KLASS.TAG, type, limit, depth));
    return h;
  };

  const multipart = (b, type, bd, open, limit) => {
    const inner = [...open, bd];
    const ours = inner.length - 1;
    const idx = emit(0x7B, KLASS.TAG, type, b, depth);         // zero-width: preamble/parts follow
    depth++;
    let d = nextDelim(b, inner, limit);
    if (!d || d.k !== ours) found.push({ kind: 'boundary-unused', char: bd, offset: b });
    text(b, d ? d.at : limit);                                 // the preamble
    while (d && d.k === ours && !d.close) {
      const pIdx = emit(0x7B, KLASS.TAG, 'part', d.at, depth);  // spans its delimiter line
      ws(d.ce, d.next);
      depth++;
      const nd = nextDelim(d.next, inner, limit);
      const end = nd ? nd.at : limit;
      entity(d.next, inner, end);
      depth--;
      link(pIdx, emit(TAG_IMPLIED, KLASS.TAG, 'part', end, depth));
      d = nd;
    }
    depth--;
    if (d && d.k === ours && d.close) {                          // --b--: the multipart ends
      link(idx, emit(0x7D, KLASS.TAG, type, d.at, depth));
      ws(d.ce, d.next);
      const od = nextDelim(d.next, open, limit);
      const end = od ? od.at : limit;
      text(d.next, end);                                       // the epilogue
      return end;
    }
    return d ? d.at : limit;                                   // no close delimiter: unclosed
  };

  if (!mbox) entity(0, [], len);
  else {
    // separators: 'From ' at the start of the file or of a line
    const seps = [];
    if (src.startsWith('From ')) seps.push(0);
    for (let i = src.indexOf('\nFrom '); i !== -1; i = src.indexOf('\nFrom ', i + 1)) seps.push(i + 1);
    const first = seps.length ? seps[0] : len;
    if (/\S/.test(src.slice(0, first))) found.push({ kind: 'mbox-text-before-envelope', char: src.slice(0, 30).replace(/\r?\n[\s\S]*/, ''), offset: 0 });
    text(0, first);
    seps.forEach((at, i) => {
      const end = i + 1 < seps.length ? seps[i + 1] : len;
      const { ce, next } = lineAt(at);
      if (!envelopeDate(src.slice(at, ce))) {
        // header fields follow: an envelope with no date (Thunderbird can
        // write a bare 'From '); else a body line that was never escaped
        const { ce: hce } = lineAt(next);
        const kind = /^[!-9;-~]+:/.test(src.slice(next, hce)) ? 'mbox-envelope-without-date' : 'mbox-separator-not-an-envelope';
        found.push({ kind, char: src.slice(at, Math.min(ce, at + 40)), offset: at });
      }
      const idx = emit(0x7B, KLASS.TAG, 'message', at, depth);  // zero-width: the envelope line follows
      depth++;
      emit(0x54, KLASS.TEXT, src.slice(at, ce), at, depth);
      ws(ce, Math.min(next, end));
      const h = next < end ? entity(next, [], end) : null;
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'message', end, depth));
      if (h && h.length !== '') {
        const n = Buffer.byteLength(src.slice(h.bodyAt, end));
        const cl = /^\d+$/.test(h.length) ? Number(h.length) : NaN;
        // the line break before the next envelope (or the end) may be the mbox's
        const tail = src.endsWith('\r\n', end) ? 2 : src.endsWith('\n', end) ? 1 : 0;
        if (!(cl === n || cl === n - tail || cl === n - 2 * tail)) found.push({ kind: 'mbox-content-length-mismatch', char: `Content-Length ${h.length}, body ${n} octets`, offset: h.bodyAt });
      }
    });
  }

  let long = 0;
  let longAt = -1;
  for (let p = 0; p < len;) {
    const { ce, next } = lineAt(p);
    if (Buffer.byteLength(src.slice(p, ce)) > 998) { long++; if (longAt < 0) longAt = p; }
    p = next;
  }
  if (long) found.push({ kind: 'line-over-998-octets', char: `${long}`, offset: longAt });

  const r = tp.finish(this, src, TAG_CLASS_XML, true);
  const balance = r.repairMap;
  r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  return r;
}
