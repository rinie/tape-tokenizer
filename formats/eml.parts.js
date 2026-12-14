// formats/eml.parts.js — the MIME entities an eml tape holds, read the way a
// mail reader or a browser opening an .mhtml file does: each body decoded
// (base64, quoted-printable, its charset), and every multipart/related
// resolved — its root, its resources, and which resource each reference in
// the root's HTML or CSS lands on (RFC 2557; RFC 2392 for cid: URLs). A
// view reads the tape, never changes it: this is what eml.view.js shows
// and what --report finds.

import { KLASS } from '../tape-defs.js';
import { decodeEntities } from '../entities.js';

const decodeBytes = (bytes, charset) => {
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
};
// quoted-printable to bytes: '=XX' a byte, everything else as written
// (UTF-8), in an encoded word '_' a space. Runs between escapes are
// written whole: a mailbox holds megabytes of it.
const HEX = /^[0-9A-Fa-f]{2}$/;
const qpBytes = (s, underscoreSpace) => {
  const t = s.replace(/=\r?\n/g, '');                            // soft line breaks
  const out = Buffer.allocUnsafe(Buffer.byteLength(t));         // decoding only shrinks
  let n = 0;
  let run = 0;
  const flush = (end) => { if (end > run) n += out.write(underscoreSpace ? t.slice(run, end).replace(/_/g, ' ') : t.slice(run, end), n); };
  for (let i = t.indexOf('='); i !== -1; i = t.indexOf('=', i)) {
    const h = t.slice(i + 1, i + 3);
    if (!HEX.test(h)) { i++; continue; }
    flush(i);
    out[n++] = parseInt(h, 16);
    i += 3;
    run = i;
  }
  flush(t.length);
  return out.subarray(0, n);
};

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
// `; name=value` parameters of a structured header value (quotes removed)
function params(value) {
  const ps = {};
  for (const m of (value || '').matchAll(/;\s*([^=\s;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;\s]*)/g)) ps[m[1].toLowerCase()] = m[2].replace(/^"([\s\S]*)"$/, '$1');
  return ps;
}
const angle = (s) => (s || '').trim().replace(/^<([\s\S]*)>$/, '$1').trim();

const CTE = new Set(['7bit', '8bit', 'binary', 'base64', 'quoted-printable']);

// base64 as RFC 2045 writes it: the 65-character alphabet, line breaks
// anywhere, '=' padding only at the end, a multiple of four. Returns what
// a strict decoder would object to ('' if nothing).
function base64Problem(body) {
  const s = body.replace(/[\r\n \t]+/g, '');
  const bad = /[^A-Za-z0-9+/=]/.exec(s);
  if (bad) return `${JSON.stringify(bad[0])} at ${bad.index} is not in the alphabet`;
  const pad = s.indexOf('=');
  if (pad !== -1 && !/^=={0,1}$/.test(s.slice(pad))) return `'=' at ${pad} before the end`;
  if (s.length % 4) return `${s.length} characters, not a multiple of four${pad === -1 ? ' (no padding)' : ''}`;
  return '';
}
// quoted-printable: '=' starts a hex pair or a soft line break, nothing else
function qpProblem(body) {
  const m = /=(?![0-9A-Fa-f]{2}|[ \t]*\r?\n|[ \t]*$)/.exec(body);
  return m ? `'=' at ${m.index} followed by ${JSON.stringify(body.slice(m.index + 1, m.index + 3))}` : '';
}

// The references an HTML or CSS resource makes to others: what a browser
// fetches to show it (src, srcset, poster, background, object data, a
// <link>'s or an SVG <image>/<use>'s href, url() and @import in CSS and
// style attributes). Plain <a href> links are navigation, not resources.
function cssRefs(css) {
  const out = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi)) out.push(m[1] ?? m[2] ?? m[3]);
  for (const m of css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) out.push(m[1] ?? m[2]);
  return out;
}
function htmlRefs(html) {
  const out = [];
  for (const tag of html.matchAll(/<([A-Za-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const name = tag[1].toLowerCase();
    for (const a of tag[2].matchAll(/([A-Za-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      const attr = a[1].toLowerCase();
      const v = decodeEntities(a[2] ?? a[3] ?? a[4], true);
      if (attr === 'src' || attr === 'poster' || attr === 'background' || (attr === 'data' && name === 'object')) out.push(v);
      else if (attr === 'srcset') out.push(...v.split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean));
      else if ((attr === 'href' || attr === 'xlink:href') && (name === 'link' || name === 'image' || name === 'use')) out.push(v);
      else if (attr === 'style') out.push(...cssRefs(v));
    }
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) out.push(...cssRefs(m[1]));
  return out.map((r) => r.trim()).filter((r) => r && !/^(?:data|javascript|about|blob|mailto):/i.test(r) && !r.startsWith('#'));
}
// a URL resolved against a base ('' when it cannot be)
const resolve = (ref, base) => { try { return new URL(ref, base || undefined).href; } catch { return ''; } };
const noFragment = (url) => url.replace(/#.*$/, '');

// A body that is not a multipart or a parsed message: between its opener t
// and closer l only layout (leading blank lines) and at most one TEXT.
function isLeaf(u, t, l) {
  if (l === -1 || l < t) return false;
  let texts = 0;
  for (let i = t + 1; i < l; i++) {
    const k = u.classOf(i);
    if (k === KLASS.TEXT) texts++;
    else if (k !== KLASS.WS) return false;
  }
  return texts <= 1;
}
const bodyText = (u, t, l) => { for (let i = t + 1; i < l; i++) if (u.classOf(i) === KLASS.TEXT) return i; return -1; };

// ── the model ──
// entities: every body on the tape (a leaf, a multipart, a message/rfc822),
// with its header fields, type and parameters, transfer encoding, its
// parent multipart, and for a leaf its raw body and where it starts.
const cache = new WeakMap();
function model(u) {
  if (cache.has(u)) return cache.get(u);
  const entities = [];
  const stack = [];
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B) continue;
    if (u.classOf(t + 1) === KLASS.PUNCT && u.lexemeOf(t + 1) === ':') continue;   // a header field
    const name = u.lexemeOf(t);
    if (name === 'part' || name === 'message') continue;      // a multipart's part, an mbox message
    while (stack.length && stack[stack.length - 1].end < t) stack.pop();
    const l = u.linkOf(t);
    const hs = emlHeaders(u, t);
    const leaf = isLeaf(u, t, l);
    const textAt = leaf ? bodyText(u, t, l) : -1;
    const e = {
      t, type: name, headers: hs, params: params(hs['content-type']),
      cte: (hs['content-transfer-encoding'] || '').trim().toLowerCase(),
      cid: angle(hs['content-id']), loc: (hs['content-location'] || '').trim(),
      parent: stack.length ? stack[stack.length - 1].e : null,
      kind: name.startsWith('multipart/') ? 'multipart' : leaf ? 'leaf' : 'message',
      body: textAt !== -1 ? u.lexemeOf(textAt) : '',
      at: textAt !== -1 ? u.offsetOf(textAt) : u.offsetOf(t),
      children: [],
    };
    if (e.parent) e.parent.children.push(e);
    entities.push(e);
    if (e.kind !== 'leaf') stack.push({ e, end: l === -1 ? u.length : l });
  }
  const m = { entities, findings: [], related: [] };
  check(m);
  cache.set(u, m);
  return m;
}

// a leaf's decoded bytes, and its text in its charset (text/* only)
function bytesOf(e) {
  if (e.cte === 'base64') return Buffer.from(e.body.replace(/\s+/g, ''), 'base64');
  if (e.cte === 'quoted-printable') return Buffer.from(qpBytes(e.body, false));
  return Buffer.from(e.body, 'utf8');
}
function textOf(e) {
  if (e.cte !== 'base64' && e.cte !== 'quoted-printable') return e.body;
  return decodeBytes(bytesOf(e), e.params.charset);
}

// Content-IDs are unique within a message (an mbox holds many: the same
// newsletter logo's cid: in each), so they are kept per top-level entity
function check(m) {
  const find = (kind, char, offset) => m.findings.push({ kind, char, offset });
  const byRoot = new Map();
  const rootOf = (e) => { let x = e; while (x.parent) x = x.parent; return x; };
  const cidsOf = (e) => { const r = rootOf(e); if (!byRoot.has(r)) byRoot.set(r, new Map()); return byRoot.get(r); };
  for (const e of m.entities) {
    const cids = cidsOf(e);
    if (e.cte && !CTE.has(e.cte) && !e.cte.startsWith('x-')) find('unknown-transfer-encoding', e.cte, e.at);
    if (e.kind === 'multipart' && e.cte && !['7bit', '8bit', 'binary'].includes(e.cte)) find('encoded-multipart', `${e.type} declared ${e.cte}`, e.at);
    if (e.kind === 'leaf' && e.cte === 'base64') { const p = base64Problem(e.body); if (p) find('bad-base64', `${e.type}: ${p}`, e.at); }
    if (e.kind === 'leaf' && e.cte === 'quoted-printable') { const p = qpProblem(e.body); if (p) find('bad-quoted-printable', `${e.type}: ${p}`, e.at); }
    if (e.cid) {
      if (cids.has(e.cid)) find('content-id-duplicate', `<${e.cid}>, first at ${cids.get(e.cid).at}`, e.at);
      else cids.set(e.cid, e);
    }
  }
  for (const r of m.entities.filter((e) => e.type === 'multipart/related')) m.related.push(related(r, cidsOf(r), find));
}

// One multipart/related: the root is the part `start=` names by its
// Content-ID, else the first; each part answers to its Content-ID (as
// cid:…) and its Content-Location (absolute, or resolved against the
// multipart's or the root's). Every reference in an HTML or CSS part is
// resolved: to a part (found), to a cid: no part has (missing — RFC 2392
// cid: URLs never leave the message), or elsewhere (external: a viewer
// fetches it, or shows it broken offline).
function related(r, cids, find) {
  const parts = r.children;
  const start = angle(r.params.start);
  let root = start ? parts.find((p) => p.cid === start) : parts[0];
  if (start && !root) { find('related-start-missing', `start=<${start}> names no part`, r.at); root = parts[0]; }
  if (root && r.params.type && r.params.type.toLowerCase() !== root.type) find('related-type-mismatch', `type=${r.params.type}, root is ${root.type}`, root.at);
  const hbase = (e) => (e.headers['content-base'] || e.headers['content-location'] || '').trim();
  const base = hbase(r) || (root && /^[a-z][\w+.-]*:/i.test(hbase(root)) ? hbase(root) : '');
  const locOf = (p) => (p.loc ? noFragment(resolve(p.loc, base) || p.loc) : '');
  const byLoc = new Map();
  for (const p of parts) {
    const l = locOf(p);
    if (!l) continue;
    if (byLoc.has(l)) find('content-location-duplicate', `${JSON.stringify(p.loc)}, first at ${byLoc.get(l).at}`, p.at);
    else byLoc.set(l, p);
  }
  const used = new Set(root ? [root] : []);
  const top = (e) => { let x = e; while (x.parent && x.parent !== r) x = x.parent; return x; };
  const refs = { found: 0, missing: 0, external: 0 };
  // the referring documents: HTML, CSS and SVG anywhere under the related
  // (an HTML body often sits in a multipart/alternative that is the root)
  const under = (e) => e.children.flatMap((c) => [c, ...under(c)]);
  for (const p of under(r)) {
    if (p.kind !== 'leaf' || (p.type !== 'text/html' && p.type !== 'text/css' && p.type !== 'image/svg+xml')) continue;
    const txt = textOf(p);
    let pbase = (p.headers['content-base'] || '').trim() || (locOf(p) && !/^cid:/i.test(p.loc) ? locOf(p) : base);
    const be = p.type === 'text/html' ? /<base\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(txt) : null;
    if (be) pbase = resolve(decodeEntities(be[1] ?? be[2] ?? be[3], true).trim(), pbase) || pbase;   // <base href>
    for (const ref of p.type === 'text/css' ? cssRefs(txt).filter((x) => x && !/^data:/i.test(x)) : htmlRefs(txt)) {
      let target;
      if (/^cid:/i.test(ref)) {
        const id = decodeURIComponent(ref.slice(4).replace(/%(?![0-9A-Fa-f]{2})/g, '%25'));
        target = cids.get(id) || byLoc.get(ref) || null;
        if (!target) { refs.missing++; if (refs.missing <= 20) find('related-cid-missing', `${p.type} refers to ${short(ref, 80)}`, p.at); continue; }
      } else {
        const abs = noFragment(resolve(ref, pbase) || ref);
        target = byLoc.get(abs) || byLoc.get(ref) || null;
        if (!target) { refs.external++; continue; }
      }
      refs.found++;
      used.add(top(target));
    }
  }
  const unused = parts.filter((p) => !used.has(p));
  for (const p of unused.slice(0, 20)) find('related-unreferenced', `${p.type}${p.loc ? ` ${short(p.loc, 80)}` : p.cid ? ` <${p.cid}>` : ''}: nothing refers to it`, p.at);
  if (unused.length > 20) find('related-unreferenced', `and ${unused.length - 20} more`, unused[20].at);
  return { r, root, parts, refs, unused };
}

const short = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

export { isLeaf, bodyText, model, textOf, bytesOf, emlHeaders, params, decodeBytes, qpBytes, htmlRefs, cssRefs, base64Problem, qpProblem, short };
