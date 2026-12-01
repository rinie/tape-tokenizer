// formats/ics.view.js — how tdump shows an ics tape: the outline's one-line
// properties and the --report summary. A view reads the tape, never changes
// it; tdump calls view.line for each outline token and view.report once.

import { KLASS } from '../tape-defs.js';

// An ics property [t, link): `DTSTART;TZID="W. Europe Standard Time": "2026…"`.
// Name and parameters as written, the value as a string — folds removed;
// in --clike also its text escapes (\n \, \; \\), like character references.
const unfoldIcs = (s) => s.replace(/\r?\n[ \t]/g, '');
function icsProperty(u, t, link, clike) {
  let colon = link;
  for (let i = t + 1; i < link; i++) if (u.classOf(i) === KLASS.PUNCT && u.lexemeOf(i) === ':') { colon = i; break; }
  const head = unfoldIcs(u.src.slice(u.offsetOf(t), u.offsetOf(colon)));
  let value = colon < link ? unfoldIcs(u.src.slice(u.offsetOf(colon) + 1, u.offsetOf(link))) : '';
  if (clike) value = value.replace(/\\([nN,;\\])/g, (m, c) => (c === 'n' || c === 'N' ? '\n' : c));
  return `${head}: ${JSON.stringify(value.length > 60 ? value.slice(0, 60) + '…' : value)}`;
}

// the outline: a property (closed '~' at its line's end) is one line — its
// name and parameters as written, then its value; folds unfolded
function line({ u }, t, s) {
  if (s.klass === KLASS.TAG && u.tagOf(t) === 0x7B && s.isOpener && u.tagOf(s.link) === 0x7E) {
    return { text: icsProperty(u, t, s.link, s.clike), next: s.link + 1 };
  }
  return null;
}

// --report: what an importer will meet — components, properties, folds and
// how they continue, line ends, the longest physical line in octets (RFC
// 5545 folds at 75)
function report(u, lang, src) {
  const comps = new Map();
  let props = 0;
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B) continue;
    const l = u.linkOf(t);
    if (l !== -1 && u.tagOf(l) === 0x7E) props++;
    else comps.set(u.lexemeOf(t), (comps.get(u.lexemeOf(t)) || 0) + 1);
  }
  const folds = [...src.matchAll(/\r?\n([ \t])/g)];
  const tabs = folds.filter((m) => m[1] === '\t').length;
  const crlf = (src.match(/\r\n/g) || []).length;
  const lf = (src.match(/\n/g) || []).length - crlf;
  const phys = src.split(/\r?\n/);
  const longest = phys.reduce((a, l, k) => (Buffer.byteLength(l) > a.n ? { n: Buffer.byteLength(l), k } : a), { n: 0, k: 0 });
  return {
    lines: [
      'ics:',
      `  components: ${[...comps].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
      `  properties: ${props}`,
      `  folded line breaks: ${folds.length} (continued with a space: ${folds.length - tabs}, with a tab: ${tabs})`,
      `  line ends: CRLF ${crlf}, LF ${lf}`,
      `  longest line: ${longest.n} octets (line ${longest.k + 1}; RFC 5545 folds at 75)`,
    ],
  };
}

const view = { line, report };
export { view, icsProperty };
