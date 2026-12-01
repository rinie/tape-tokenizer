// formats/eml.view.js — how tdump shows an eml tape: header fields and
// bodies as one outline line each (encoded words and quoted-printable
// decoded), and the --report summary. A view reads the tape, never changes it.

import { KLASS } from '../tape-defs.js';

// eml: a header field [t, link) on one line — `Subject: "…"`. Unfolding
// drops the line breaks only (the space after one is part of the value);
// --clike decodes RFC 2047 encoded words (=?UTF-8?Q?…?=), like character
// references.
const decodeBytes = (bytes, charset) => {
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
};
const qpBytes = (s, underscoreSpace) => {
  const out = [];
  const t = s.replace(/=\r?\n/g, '');                            // soft line breaks
  for (let i = 0; i < t.length; i++) {
    const h = t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3)) ? t.slice(i + 1, i + 3) : null;
    if (h) { out.push(parseInt(h, 16)); i += 2; } else if (underscoreSpace && t[i] === '_') out.push(0x20);
    else out.push(...Buffer.from(t[i]));
  }
  return Uint8Array.from(out);
};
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
// the header fields of the entity a body [t] belongs to: its siblings
// before it at the same depth, back to the part or message that holds them
function emlHeaders(u, t) {
  const d = u.depthOf(t);
  const hs = {};
  for (let i = t - 1; i >= 0 && u.depthOf(i) >= d; i--) {
    if (u.depthOf(i) !== d || u.classOf(i) !== KLASS.TAG || u.tagOf(i) !== 0x7B) continue;
    const l = u.linkOf(i);
    if (l > i && u.classOf(l - 1) === KLASS.TEXT) hs[u.lexemeOf(i).toLowerCase()] = u.lexemeOf(l - 1).replace(/\r?\n/g, '');
  }
  return hs;
}
// eml: a body on one line — `text/plain: "Hi Richard, …"` (QP decoded, in
// its charset) or `text/csv "totals.csv": base64, 31 bytes`
function emlBody(u, t, link, clike) {
  const type = u.lexemeOf(t);
  const body = link - 1 > t && u.classOf(link - 1) === KLASS.TEXT ? u.lexemeOf(link - 1) : '';
  const hs = emlHeaders(u, t);
  const param = (h, p) => { const m = new RegExp(`;\\s*${p}\\s*=\\s*("([^"]*)"|[^;\\s]*)`, 'i').exec(hs[h] || ''); return m ? (m[2] ?? m[1]) : ''; };
  const name = param('content-disposition', 'filename') || param('content-type', 'name');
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
  const leaf = !header && (s.link === t + 1 || (s.link === t + 2 && u.classOf(t + 1) === KLASS.TEXT));
  if (!header && !leaf) return null;
  return { text: header ? emlHeader(u, t, s.link, s.clike) : emlBody(u, t, s.link, s.clike), next: s.link + 1 };
}

// --report: header fields, every body by type, how deep the multiparts
// nest, the attachments, line ends
function report(u, lang, src) {
  const types = new Map();
  const attachments = [];
  let headers = 0;
  let nest = 0;
  let open = [];                                               // the multiparts around t: their ends
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B) continue;
    const l = u.linkOf(t);
    const name = u.lexemeOf(t);
    if (u.classOf(t + 1) === KLASS.PUNCT && u.lexemeOf(t + 1) === ':') { headers++; continue; }
    if (name.startsWith('multipart/')) {
      open = open.filter((end) => end > t);
      open.push(l === -1 ? u.length : l);
      nest = Math.max(nest, open.length);
      continue;
    }
    if (name === 'part' || name === 'message/rfc822' || l === -1) continue;
    if (l !== t + 1 && !(l === t + 2 && u.classOf(t + 1) === KLASS.TEXT)) continue;
    types.set(name, (types.get(name) || 0) + 1);
    // an attachment: a body with a file name, or base64-encoded
    const body = emlBody(u, t, l, true);
    if (/^[^\s:]+ "/.test(body) || /: base64, \d+ bytes$/.test(body)) attachments.push(body);
  }
  const crlf = (src.match(/\r\n/g) || []).length;
  const lf = (src.match(/\n/g) || []).length - crlf;
  return {
    lines: [
      'eml:',
      `  header fields: ${headers}`,
      `  bodies: ${[...types].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
      `  multipart nesting: ${nest}`,
      `  attachments:${attachments.length ? '' : ' none'}`,
      ...attachments.map((a) => `    ${a}`),
      `  line ends: CRLF ${crlf}, LF ${lf}`,
    ],
  };
}

const view = { line, report };
export { view, decodeWords };
