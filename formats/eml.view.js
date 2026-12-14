// formats/eml.view.js — how tdump shows an eml tape: header fields and
// bodies as one outline line each (encoded words and quoted-printable
// decoded), and the --report summary. A view reads the tape, never changes it.

import { KLASS } from '../tape-defs.js';
import { UniLexer } from '../unilexer.js';
import { isLeaf, bodyText, model, textOf, emlHeaders, decodeBytes, qpBytes, short } from './eml.parts.js';
import { decodeEntities } from '../entities.js';

// eml: a header field [t, link) on one line — `Subject: "…"`. Unfolding
// drops the line breaks only (the space after one is part of the value);
// --clike decodes RFC 2047 encoded words (=?UTF-8?Q?…?=), like character
// references.
function decodeWords(s) {
  return s.replace(/(=\?[^?\s]+\?[QqBb]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[QqBb]\?)/g, '$1')
    .replace(/=\?([^?\s]+)\?([QqBb])\?([^?\s]*)\?=/g, (m, cs, enc, txt) =>
      decodeBytes(enc.toUpperCase() === 'B' ? Buffer.from(txt, 'base64') : qpBytes(txt, true), cs.replace(/\*.*$/, '')));
}
function emlHeader(u, t, link, clike) {
  const textAt = link - 1 > t && u.classOf(link - 1) === KLASS.TEXT ? link - 1 : -1;
  let value = textAt === -1 ? '' : u.lexemeOf(textAt).replace(/\r?\n/g, '');
  if (clike) value = decodeWords(value);
  return `${u.lexemeOf(t)}: ${JSON.stringify(value.length > 60 ? value.slice(0, 60) + '…' : value)}`;
}
// eml: a body on one line — `text/plain: "Hi Richard, …"` (QP decoded, in
// its charset) or `text/csv "totals.csv": base64, 31 bytes`
function emlBody(u, t, link, clike) {
  const type = u.lexemeOf(t);
  const at = bodyText(u, t, link);
  const body = at === -1 ? '' : u.lexemeOf(at);
  const hs = emlHeaders(u, t);
  const param = (h, p) => { const m = new RegExp(`;\\s*${p}\\s*=\\s*("([^"]*)"|[^;\\s]*)`, 'i').exec(hs[h] || ''); return m ? (m[2] ?? m[1]) : ''; };
  const name = param('content-disposition', 'filename') || param('content-type', 'name') || short((hs['content-location'] || '').trim(), 60);
  const cte = (hs['content-transfer-encoding'] || '').trim().toLowerCase();
  const head = `${type}${name ? ` ${JSON.stringify(clike ? decodeWords(name) : name)}` : ''}`;
  if (cte === 'base64') return `${head}: base64, ${Buffer.from(body.replace(/\s+/g, ''), 'base64').length} bytes`;
  let txt = body;
  if (clike && cte === 'quoted-printable') txt = decodeBytes(qpBytes(body, false), param('content-type', 'charset'));
  txt = txt.replace(/\s+/g, ' ').trim();
  return `${head}: ${JSON.stringify(txt.length > 60 ? txt.slice(0, 60) + '…' : txt)}`;
}

// the outline: a header field ('Name' ':' value ~) or a body (a content
// type holding only its text) is one line
function line({ u }, t, s) {
  if (s.klass !== KLASS.TAG || u.tagOf(t) !== 0x7B || !s.isOpener || u.tagOf(s.link) !== 0x7E) return null;
  const header = u.classOf(t + 1) === KLASS.PUNCT && u.lexemeOf(t + 1) === ':';
  const leaf = !header && u.lexemeOf(t) !== 'part' && !u.lexemeOf(t).startsWith('multipart/') && isLeaf(u, t, s.link);
  if (!header && !leaf) return null;
  return { text: header ? emlHeader(u, t, s.link, s.clike) : emlBody(u, t, s.link, s.clike), next: s.link + 1 };
}

// --report: header fields, every body by type, how deep the multiparts
// nest, the transfer encodings, the attachments (a body with a file name,
// or base64 — not a resource of a multipart/related), each
// multipart/related's root, resources and references, line ends; findings
// from eml.parts.js (bad base64 or quoted-printable, duplicate Content-IDs,
// references that resolve to nothing, resources nothing refers to).
// collect() adds one tape to the totals (an mbox read in windows is many
// tapes) and returns that tape's findings; lines() writes the totals.
const SHOW_RELATED = 5;
const SHOW_ATTACHMENTS = 50;
const emlTotals = () => ({ headers: 0, types: new Map(), ctes: new Map(), attachments: [], moreAttachments: 0, nest: 0, related: 0, relatedLines: [], refs: { found: 0, missing: 0, external: 0 }, unused: 0, crlf: 0, lf: 0 });
const add = (map, k) => map.set(k, (map.get(k) || 0) + 1);
function collect(u, src, acc) {
  const m = model(u);
  for (let t = 0; t < u.length; t++) if (u.classOf(t) === KLASS.TAG && u.tagOf(t) === 0x7B && u.classOf(t + 1) === KLASS.PUNCT && u.lexemeOf(t + 1) === ':') acc.headers++;
  const inRelated = (e) => { for (let p = e.parent; p; p = p.parent) if (p.type === 'multipart/related') return true; return false; };
  for (const e of m.entities) {
    let d = 0;
    for (let p = e; p; p = p.parent) if (p.kind === 'multipart') d++;
    acc.nest = Math.max(acc.nest, d);
    if (e.kind !== 'leaf') continue;
    add(acc.types, e.type);
    if (e.cte) add(acc.ctes, e.cte);
    if (inRelated(e)) continue;
    const body = emlBody(u, e.t, u.linkOf(e.t), true);
    if (/^[^\s:]+ "/.test(body) || /: base64, \d+ bytes$/.test(body)) {
      if (acc.attachments.length < SHOW_ATTACHMENTS) acc.attachments.push(body);
      else acc.moreAttachments++;
    }
  }
  for (const { root, parts, refs, unused } of m.related) {
    acc.related++;
    for (const k of Object.keys(acc.refs)) acc.refs[k] += refs[k];
    acc.unused += unused.length;
    if (acc.related > SHOW_RELATED) continue;
    const res = new Map();
    for (const p of parts) if (p !== root) add(res, p.type);
    const start = root ? `${root.type}${root.loc ? ` ${JSON.stringify(short(root.loc, 60))}` : ''}` : 'none';
    acc.relatedLines.push(
      `    root: ${start}`,
      `    resources: ${parts.length - (root ? 1 : 0)}${res.size ? ` (${[...res].map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`,
      `    references: ${refs.found} found, ${refs.missing} missing, ${refs.external} external; unreferenced: ${unused.length}`,
    );
  }
  const crlf = (src.match(/\r\n/g) || []).length;
  acc.crlf += crlf;
  acc.lf += (src.match(/\n/g) || []).length - crlf;
  return m.findings;
}
function lines(acc) {
  const list = (map) => [...map].map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  // a few multipart/related one by one; a mailbox's many as totals
  const related = !acc.related ? [] : acc.related <= SHOW_RELATED ? [`  multipart/related: ${acc.related}`, ...acc.relatedLines]
    : [`  multipart/related: ${acc.related}; references: ${acc.refs.found} found, ${acc.refs.missing} missing, ${acc.refs.external} external; unreferenced: ${acc.unused}`];
  return [
    'eml:',
    `  header fields: ${acc.headers}`,
    `  bodies: ${list(acc.types)}`,
    `  multipart nesting: ${acc.nest}`,
    `  transfer encodings: ${list(acc.ctes)}`,
    `  attachments:${acc.attachments.length ? '' : ' none'}`,
    ...acc.attachments.map((a) => `    ${a}`),
    ...(acc.moreAttachments ? [`    … and ${acc.moreAttachments} more`] : []),
    ...related,
    `  line ends: CRLF ${acc.crlf}, LF ${acc.lf}`,
  ];
}
function report(u, lang, src) {
  const acc = emlTotals();
  const findings = collect(u, src, acc);
  return { findings, lines: lines(acc) };
}

// For tfind: the text a reader sees where the source has it encoded — a
// quoted-printable or base64 text body, decoded in its charset; HTML read
// on a tape of its own for its text (not inside script or style), plain
// text by paragraph. An unencoded body is searched on the tape itself.
// (innerWith: the same, each crumb ending in what outer(entity) adds — an
// mbox names the message)
function inner(u) { return innerWith(u, () => []); }
function innerWith(u, outer) {
  const out = [];
  const m = model(u);
  m.entities.forEach((e) => {
    if (e.kind !== 'leaf' || (e.cte !== 'base64' && e.cte !== 'quoted-printable')) return;
    if (e.type !== 'text/html' && e.type !== 'text/plain') return;
    const txt = textOf(e);
    const where = [e.type + (e.loc ? ` ${JSON.stringify(short(e.loc, 60))}` : ''), ...ancestry(e), ...outer(e)].join(' <- ');
    const label = `${e.type} at ${e.at} (${e.cte}, decoded)`;
    const units = [];
    if (e.type === 'text/plain') {
      for (const para of txt.split(/\r?\n[ \t]*\r?\n/)) {
        const s = para.replace(/\s+/g, ' ').trim();
        if (s) units.push({ text: s, label: JSON.stringify(short(s, 60)), crumb: `paragraph <- ${where}`, what: 'the paragraph (decoded)', zoom: [JSON.stringify(short(s, 300))] });
      }
    } else {
      const h = new UniLexer().tokenizeHtml(txt);
      let raw = '';
      for (let t = 0; t < h.length; t++) {
        const k = h.classOf(t);
        // a tag's name from its pool (a damaged page can leave tag-class
        // tokens with no name: those are not script or style)
        const name = k === KLASS.TAG && h.tagOf(t) !== 0x7E ? h.pools[KLASS.TAG]?.[h.poolArr[t]]?.lexeme ?? '' : null;
        if (name !== null) raw = /^(?:script|style)$/i.test(name) && h.linkOf(t) > t ? name.toLowerCase() : '';
        if (k !== KLASS.TEXT || raw) continue;
        const s = decodeEntities(h.lexemeOf(t), true).replace(/\s+/g, ' ').trim();
        if (s) units.push({ text: s, label: JSON.stringify(short(s, 60)), crumb: `text <- ${where}`, what: 'the text (decoded)', zoom: [JSON.stringify(short(s, 300))] });
      }
    }
    if (units.length) out.push({ label, units });
  });
  return out;
}
const ancestry = (e) => { const a = []; for (let p = e.parent; p; p = p.parent) a.push(p.type); return a; };

const view = { line, report, inner };
export { view, decodeWords, line, report, inner, innerWith, emlHeader, emlTotals, collect, lines };
