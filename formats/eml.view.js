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
// references that resolve to nothing, resources nothing refers to)
function report(u, lang, src) {
  const m = model(u);
  const types = new Map();
  const ctes = new Map();
  const attachments = [];
  let headers = 0;
  for (let t = 0; t < u.length; t++) if (u.classOf(t) === KLASS.TAG && u.tagOf(t) === 0x7B && u.classOf(t + 1) === KLASS.PUNCT && u.lexemeOf(t + 1) === ':') headers++;
  const inRelated = (e) => { for (let p = e.parent; p; p = p.parent) if (p.type === 'multipart/related') return true; return false; };
  let nest = 0;
  for (const e of m.entities) {
    let d = 0;
    for (let p = e; p; p = p.parent) if (p.kind === 'multipart') d++;
    nest = Math.max(nest, d);
    if (e.kind !== 'leaf') continue;
    types.set(e.type, (types.get(e.type) || 0) + 1);
    if (e.cte) ctes.set(e.cte, (ctes.get(e.cte) || 0) + 1);
    if (inRelated(e)) continue;
    const body = emlBody(u, e.t, u.linkOf(e.t), true);
    if (/^[^\s:]+ "/.test(body) || /: base64, \d+ bytes$/.test(body)) attachments.push(body);
  }
  const relatedLines = m.related.flatMap(({ root, parts, refs, unused }) => {
    const res = new Map();
    for (const p of parts) if (p !== root) res.set(p.type, (res.get(p.type) || 0) + 1);
    const start = root ? `${root.type}${root.loc ? ` ${JSON.stringify(short(root.loc, 60))}` : ''}` : 'none';
    return [
      `    root: ${start}`,
      `    resources: ${parts.length - (root ? 1 : 0)}${res.size ? ` (${[...res].map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`,
      `    references: ${refs.found} found, ${refs.missing} missing, ${refs.external} external; unreferenced: ${unused.length}`,
    ];
  });
  const crlf = (src.match(/\r\n/g) || []).length;
  const lf = (src.match(/\n/g) || []).length - crlf;
  return {
    findings: m.findings,
    lines: [
      'eml:',
      `  header fields: ${headers}`,
      `  bodies: ${[...types].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
      `  multipart nesting: ${nest}`,
      `  transfer encodings: ${[...ctes].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
      `  attachments:${attachments.length ? '' : ' none'}`,
      ...attachments.map((a) => `    ${a}`),
      ...(m.related.length ? [`  multipart/related: ${m.related.length}`, ...relatedLines] : []),
      `  line ends: CRLF ${crlf}, LF ${lf}`,
    ],
  };
}

// For tfind: the text a reader sees where the source has it encoded — a
// quoted-printable or base64 text body, decoded in its charset; HTML read
// on a tape of its own for its text (not inside script or style), plain
// text by paragraph. An unencoded body is searched on the tape itself.
function inner(u, src, outer = () => []) {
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
export { view, decodeWords, line, report, inner, emlHeader };
