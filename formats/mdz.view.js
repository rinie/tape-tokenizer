// formats/mdz.view.js — how tdump shows an MDZip archive (.mdz): the zip
// view's outline and report, and on top of them what the MDZip spec asks of
// a consumer (formats/mdz.js): entry paths and names, symbolic links,
// methods and encryption, resource limits, the manifest, the entry point and
// every link in every Markdown document, resolved inside the archive. tfind
// searches the documents' text, line by line. A view reads the tape, never
// changes it.

import { inflateRawSync } from 'node:zlib';
import { KLASS } from '../tape-defs.js';
import { reader } from '../bytes.js';
import { view as zipView, cdRecord, ZIP_METHODS } from './zip.view.js';
import { SPEC_VERSION, pathProblem, entrySetProblems, checkManifest, findEntryPoint, resolveLink, markdownLinks, isMarkdown, manifestPath } from './mdz.js';

// Section 13.1's reference limits (fixtures/resource-limit-cases.json): a
// consumer's defaults may be stricter, never looser
const LIMITS = { entry: 2 ** 30, total: 2 ** 32, ratio: 1000, ratioAbove: 2 ** 20, entries: 100000 };
const READ_MAX = 16 * 1024 * 1024;                          // a document or manifest larger is not read
const utf8 = new TextDecoder('utf-8', { fatal: true });
const kindOf = (code) => `mdz-${code.replace(/^ERR_/, '').toLowerCase().replace(/_/g, '-')}`;
const n = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const short = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

// the directory's records, each with its name read as UTF-8 (5.4: whatever
// the flag says), what kind of file its Unix mode makes it, and its data's
// token on the tape (through the local header it points at)
function members(u) {
  const s = u.src;
  const { b8, u32 } = reader(s, true);
  const data = new Map();
  const out = [];
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B) continue;
    const lex = u.lexemeOf(t);
    if (lex === 'entry') {
      for (let i = t + 1; i < u.linkOf(t); i++) if (u.classOf(i) === KLASS.TEXT) { data.set(u.offsetOf(t), i); break; }
    } else if (lex === 'file') {
      const q = u.offsetOf(t);
      const r = cdRecord(s, q);
      r.at = q;
      try { r.name = utf8.decode(Buffer.from(r.raw, 'latin1')); r.nameOk = true; } catch { r.name = r.raw; r.nameOk = false; }
      r.dir = r.name.endsWith('/');
      const type = (u32(q + 38) >>> 16) & 0o170000;
      const unix = b8(q + 5) === 3;
      r.symlink = unix && type === 0o120000;
      r.special = unix && type !== 0 && type !== 0o100000 && type !== 0o040000 && !r.symlink;
      out.push(r);
    }
  }
  for (const r of out) r.tok = data.get(r.localOff);
  return out;
}

// an entry's bytes, inflated (never past its declared size or READ_MAX), or null
function bytesOf(u, r) {
  if (r.tok === undefined || r.flags & 1 || (r.method !== 0 && r.method !== 8) || r.csize > READ_MAX) return null;
  const raw = Buffer.from(u.extentOf(r.tok) ? u.rawOf(r.tok) : u.lexemeOf(r.tok), 'latin1');
  if (r.method === 0) return raw.length <= READ_MAX ? raw : null;
  const cap = Math.min(READ_MAX, r.usize > 0 && r.usize !== 0xFFFFFFFF ? r.usize : READ_MAX);
  try { return inflateRawSync(raw, { maxOutputLength: cap + 1 }).subarray(0, cap); } catch { return null; }
}
const textOf = (buf) => { try { return utf8.decode(buf).replace(/^\uFEFF/, ''); } catch { return null; } };

// everything the spec checks, once per tape
const ANALYSIS = new WeakMap();
function analyze(u) {
  if (ANALYSIS.has(u)) return ANALYSIS.get(u);
  const found = [];
  const f = (kind, char, offset) => found.push({ kind, char, offset });
  const recs = members(u);
  const byName = new Map(recs.map((r) => [r.name.normalize('NFC'), r]));

  // the entries one by one (4, 5.4, 13.1)
  let total = 0;
  for (const r of recs) {
    if (r.flags & 1) f('mdz-zip-encrypted', r.name, r.at);
    if (r.method !== 0 && r.method !== 8) f('mdz-zip-invalid', `${r.name}: method ${r.method}${ZIP_METHODS[r.method] ? ` (${ZIP_METHODS[r.method]})` : ''}`, r.at);
    if (!r.nameOk) f('mdz-name-not-utf8', r.raw, r.at);
    else if (/[\u0080-\uffff]/.test(r.name) && !(r.flags & 0x800)) f('mdz-utf8-flag-missing', r.name, r.at);
    const p = pathProblem(r.name);
    if (p) f('mdz-path-invalid', `${p}: ${r.name}`, r.at);
    if (r.symlink) { const b = bytesOf(u, r); f('mdz-symlink', `${r.name} → ${b ? b.toString('utf8') : '?'}`, r.at); }
    if (r.special) f('mdz-special-file', r.name, r.at);
    if (r.usize !== 0xFFFFFFFF) {
      total += r.usize;
      if (r.usize > LIMITS.entry) f('mdz-limit-exceeded', `${r.name}: ${r.usize} bytes, past ${LIMITS.entry}`, r.at);
      else if (r.usize > LIMITS.ratioAbove && r.usize > LIMITS.ratio * Math.max(1, r.csize)) f('mdz-limit-exceeded', `${r.name}: compressed ${Math.round(r.usize / Math.max(1, r.csize))}:1, past ${LIMITS.ratio}:1`, r.at);
    }
  }
  if (recs.length > LIMITS.entries) f('mdz-limit-exceeded', `${recs.length} entries, past ${LIMITS.entries}`, recs[0].at);
  if (total > LIMITS.total) f('mdz-limit-exceeded', `${total} bytes declared in all, past ${LIMITS.total}`, recs[0].at);
  for (const e of entrySetProblems(recs.map((r) => r.name))) {
    const at = recs.find((r) => r.name === e.name)?.at ?? 0;
    f(e.code.startsWith('ERR_') ? kindOf(e.code) : `mdz-${e.code}`, `${e.name} / ${e.other}`, at);
  }

  // the files a reader resolves names and links against: not directories,
  // and never a symbolic link (13.1)
  const files = recs.filter((r) => !r.dir && !r.symlink && !r.special && r.nameOk && !pathProblem(r.name));
  const isFile = new Set(files.map((r) => r.name.normalize('NFC')));

  // the manifest (6)
  let manifest = null;
  const codes = new Set();
  const mr = byName.get('manifest.json');
  const info = { manifest: !!mr, files: files.length, dirs: recs.filter((r) => r.dir).length };
  if (mr) {
    const text = textOf(bytesOf(u, mr) ?? Buffer.from([0xFF]));
    if (text === null) f('mdz-manifest-invalid', 'not read as UTF-8', mr.at);
    else {
      const m = checkManifest(text);
      manifest = m.manifest;
      for (const e of m.errors) { f(kindOf(e.code), e.detail, mr.at); codes.add(e.code); }
      for (const w of m.warnings) f(`mdz-${w.code}`, w.detail, mr.at);
      for (const k of m.ignored) f('mdz-manifest-field-ignored', k, mr.at);
      for (const p of m.duplicates) f('mdz-manifest-duplicate-member', p, mr.at);
      const cover = manifest && manifestPath(manifest.cover);
      if (cover && !isFile.has(cover.normalize('NFC'))) f('mdz-cover-missing', cover, mr.at);
    }
  }
  if (manifest) {
    info.version = typeof manifest.spec?.version === 'string' ? manifest.spec.version : null;
    info.title = typeof manifest.title === 'string' ? manifest.title : null;
  }
  info.mode = manifest && typeof manifest.mode === 'string' ? manifest.mode : 'document';

  // the entry point (5.5)
  const ep = findEntryPoint(files.map((r) => r.name), manifest);
  if (ep.code && !codes.has(ep.code)) f(kindOf(ep.code), ep.rule === 'manifest' ? `entryPoint ${JSON.stringify(manifest.entryPoint)}` : ep.rule, mr ? mr.at : recs[0]?.at ?? 0);
  info.entry = ep;

  // the documents and their links (7, 9)
  const docs = [];
  const links = { internal: 0, url: 0, outside: 0, unresolved: 0, embedOutside: 0 };
  for (const r of files) {
    if (!isMarkdown(r.name)) continue;
    const buf = bytesOf(u, r);
    if (!buf) continue;
    const text = textOf(buf);
    if (text === null) { f('mdz-markdown-not-utf8', r.name, r.localOff); continue; }
    docs.push({ r, text });
    for (const l of markdownLinks(text)) {
      const res = resolveLink(r.name.normalize('NFC'), l.href, (p) => isFile.has(p));
      links[res.kind]++;
      if (res.kind === 'unresolved') f('mdz-link-unresolved', `${r.name}: ${l.href} (${res.reason})`, r.localOff);
      if (res.kind === 'outside' && l.embed) links.embedOutside++;
    }
  }
  info.docs = docs.length;
  info.links = links;
  const a = { found, info, docs };
  ANALYSIS.set(u, a);
  return a;
}

function lines(info) {
  const ep = info.entry;
  const l = info.links;
  return [
    `mdzip (spec ${SPEC_VERSION}):`,
    `  manifest: ${info.manifest ? `manifest.json${info.version ? `, spec ${info.version}` : ', no spec.version'}${info.title ? `, title ${JSON.stringify(short(info.title, 60))}` : ''}` : 'none'}; mode: ${info.mode}`,
    `  entry point: ${ep.entry ? `${JSON.stringify(ep.entry)} (${ep.rule === 'manifest' ? 'manifest entryPoint' : ep.rule})` : `none (${ep.code})`}`,
    `  entries: ${n(info.files, 'file')} (${n(info.docs, 'Markdown document')} read), ${n(info.dirs, 'directory', 'directories')}`,
    `  links: ${l.internal} inside the archive, ${n(l.url, 'URL')}, ${l.outside} outside the archive${l.embedOutside ? ` (${l.embedOutside} embedded)` : ''}, ${l.unresolved} unresolved`,
  ];
}

// --report: the zip report, then the spec's checks
function report(u, lang, src) {
  const z = zipView.report(u, lang, src);
  const a = analyze(u);
  const merge = (x) => ({ findings: [...(x.findings || []), ...a.found], lines: [...(x.lines || []), ...lines(a.info)] });
  return typeof z.then === 'function' ? z.then(merge) : merge(z);
}

// tfind: each document's lines, searched as text
function inner(u) {
  return analyze(u).docs.map(({ r, text }) => ({
    label: `${r.name} (Markdown${r.method === 8 ? ', inflated' : ''})`,
    units: text.split(/\r?\n/).map((line, i) => ({ line, i })).filter(({ line }) => line.trim()).map(({ line, i }) => ({
      text: line,
      label: `line ${i + 1}`,
      crumb: `line ${i + 1} <- ${r.name} <- mdz`,
      what: 'the line',
      zoom: [JSON.stringify(short(line, 300))],
    })),
  })).filter((d) => d.units.length);
}

const view = { binary: true, init: zipView.init, line: zipView.line, report, inner };
export { view, analyze };
