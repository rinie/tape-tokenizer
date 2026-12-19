// formats/mdz.js — the MDZip rules (mdzip.org, spec 1.2.2): a .mdz is a zip
// of Markdown documents and their assets, with an optional manifest.json.
// The archive itself is the zip mode's tape (unilexer.js tokenizes an mdz as
// a zip); these are the spec's checks on top of it, pure functions over names
// and text, used by formats/mdz.view.js and run against the spec's own
// conformance fixtures (conformance/mdzip/). Error codes are the spec's.

export const SPEC_VERSION = '1.2.2';
const SUPPORTED_MAJOR = 1;

// ASCII-only lower case: the spec compares support-file names and extensions
// ASCII case-insensitively, never by locale rules (Turkish: LICENSE ≠ lıcense)
const lowerAscii = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
const nfc = (s) => s.normalize('NFC');
// a C0 control character or DEL (U+0000–U+001F, U+007F)
const hasControl = (s) => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 0x20 || c === 0x7F) return true; } return false; };
export const isMarkdown = (p) => /\.(md|markdown)$/.test(lowerAscii(p));
const SUPPORT = new Set(['readme', 'agents', 'license', 'changelog', 'contributing']);
const isSupport = (p) => isMarkdown(p) && SUPPORT.has(lowerAscii(p).replace(/\.(md|markdown)$/, ''));

// 5.4: what is wrong with an entry's stored path (a directory entry ends in
// '/'), as the spec's code, or null
export function pathProblem(path) {
  if (path.startsWith('/')) return 'ERR_PATH_LEADING_SLASH';
  const p = path.endsWith('/') ? path.slice(0, -1) : path;
  const segs = p.split('/');
  if (segs.includes('..')) return 'ERR_PATH_TRAVERSAL';
  if (hasControl(p)) return 'ERR_PATH_CONTROL_CHAR';
  if (/[\\:*?"<>|]/.test(p)) return 'ERR_PATH_RESERVED_CHAR';
  if (segs.some((s) => s === '' || s === '.')) return 'ERR_PATH_INVALID';
  return null;
}

// 5.4, 13.1: the names together — two equal after NFC (a reader must not
// pick one), a file that is also a directory, and (SHOULD NOT) names that
// differ only in case. [{ code, name, other }]
export function entrySetProblems(names) {
  const out = [];
  const seen = new Map();
  const lower = new Map();
  const dirs = new Set();
  for (const name of names) {
    const n = nfc(name);
    if (seen.has(n)) out.push({ code: 'ERR_DUPLICATE_PATH', name, other: seen.get(n) });
    else seen.set(n, name);
    const l = n.toLowerCase();
    if (lower.has(l) && nfc(lower.get(l)) !== n) out.push({ code: 'case-collision', name, other: lower.get(l) });
    else if (!lower.has(l)) lower.set(l, name);
    const p = n.endsWith('/') ? n.slice(0, -1) : n;
    if (n.endsWith('/')) dirs.add(p);
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  for (const name of names) {
    const n = nfc(name);
    if (!n.endsWith('/') && dirs.has(n)) out.push({ code: 'ERR_PATH_CONFLICT', name, other: `${n}/` });
  }
  return out;
}

// JSON pointers of the members an object has twice (JSON.parse keeps the
// last; the spec wants them reported). text has parsed already.
function duplicateMembers(text) {
  const out = [];
  let i = 0;
  const esc = (k) => k.replace(/~/g, '~0').replace(/\//g, '~1');
  const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i++; };
  const str = () => { const s = i++; while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1; i++; return JSON.parse(text.slice(s, i)); };
  const value = (path) => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      const seen = new Set();
      ws();
      if (text[i] === '}') { i++; return; }
      for (;;) {
        ws();
        const k = str();
        if (seen.has(k)) out.push(`${path}/${esc(k)}`);
        seen.add(k);
        ws(); i++;                                             // ':'
        value(`${path}/${esc(k)}`);
        ws();
        if (text[i++] === '}') return;
      }
    }
    if (c === '[') {
      i++; ws();
      if (text[i] === ']') { i++; return; }
      for (let n = 0; ; n++) { value(`${path}/${n}`); ws(); if (text[i++] === ']') return; }
    }
    if (c === '"') { str(); return; }
    while (i < text.length && !',}] \t\r\n'.includes(text[i])) i++;
  };
  value('');
  return out;
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const strFields = (v, keys) => isObj(v) && keys.every((k) => !(k in v) || isStr(v[k]));
const stamp = (v) => (isStr(v) ? RFC3339.test(v) : isObj(v) && isStr(v.when) && RFC3339.test(v.when) && (!('by' in v) || strFields(v.by, ['name', 'email', 'url'])));
// a relative archive path in a manifest field: one leading ./ allowed
export const manifestPath = (v) => {
  if (!isStr(v) || !v) return null;
  const p = v.startsWith('./') ? v.slice(2) : v;
  return p && !p.endsWith('/') && !pathProblem(p) ? p : null;
};
// descriptive fields: a wrong one is ignored (a warning), never an error
const DESCRIPTIVE = {
  title: (v) => isStr(v) && v !== '',
  author: (v) => strFields(v, ['name', 'email', 'url']),
  producer: (v) => isObj(v) && ['application', 'core'].every((k) => !(k in v) || strFields(v[k], ['name', 'version', 'url'])),
  language: isStr, description: isStr, version: isStr, license: isStr,
  created: stamp, modified: stamp,
  keywords: (v) => Array.isArray(v) && v.every(isStr),
  cover: (v) => manifestPath(v) !== null,
};

// 6.4: manifest.json's text → { manifest (null when unreadable), errors
// [{ code, detail }], warnings [{ code, detail }], ignored [field],
// duplicates [pointer] }
export function checkManifest(text) {
  const r = { manifest: null, errors: [], warnings: [], ignored: [], duplicates: [] };
  const err = (code, detail) => r.errors.push({ code, detail });
  let m;
  try { m = JSON.parse(text); } catch (e) { err('ERR_MANIFEST_INVALID', `not JSON: ${e.message}`); return r; }
  if (!isObj(m)) { err('ERR_MANIFEST_INVALID', 'not an object'); return r; }
  r.manifest = m;
  r.duplicates = duplicateMembers(text);
  if ('spec' in m) {
    if (!isObj(m.spec)) err('ERR_MANIFEST_INVALID', 'spec: not an object');
    else if ('version' in m.spec) {
      const v = m.spec.version;
      const sv = isStr(v) ? SEMVER.exec(v) : null;
      if (!sv) err('ERR_MANIFEST_INVALID', `spec.version: ${JSON.stringify(v)} is not SemVer`);
      else if (Number(sv[1]) > SUPPORTED_MAJOR) err('ERR_VERSION_UNSUPPORTED', `spec.version ${v}: major ${sv[1]} is past ${SUPPORTED_MAJOR}`);
      else if (Number(sv[1]) < SUPPORTED_MAJOR) r.warnings.push({ code: 'version-older', detail: `spec.version ${v}` });
    }
  }
  if ('mode' in m) {
    if (!isStr(m.mode)) err('ERR_MANIFEST_INVALID', 'mode: not a string');
    else if (m.mode !== 'document' && m.mode !== 'project') err('ERR_MODE_UNSUPPORTED', `mode ${JSON.stringify(m.mode)}`);
  }
  if ('entryPoint' in m && !isStr(m.entryPoint)) err('ERR_ENTRYPOINT_INVALID', 'entryPoint: not a string');
  for (const [k, ok] of Object.entries(DESCRIPTIVE)) if (k in m && !ok(m[k])) r.ignored.push(k);
  return r;
}

// 5.5: the entry point among the archive's files (not directories), given
// the manifest (or null) → { entry (the stored name) | null, rule, code }
export function findEntryPoint(files, manifest) {
  const byNfc = new Map(files.map((f) => [nfc(f), f]));
  if (manifest && 'entryPoint' in manifest) {
    const v = manifest.entryPoint;
    const p = manifestPath(v);
    if (p === null || !isMarkdown(p)) return { entry: null, rule: 'manifest', code: 'ERR_ENTRYPOINT_INVALID' };
    const hit = byNfc.get(nfc(p));
    return hit !== undefined ? { entry: hit, rule: 'manifest' } : { entry: null, rule: 'manifest', code: 'ERR_ENTRYPOINT_MISSING' };
  }
  if (byNfc.has('index.md')) return { entry: byNfc.get('index.md'), rule: 'index.md' };
  const root = files.filter((f) => !f.includes('/') && isMarkdown(f));
  const content = root.filter((f) => !isSupport(f));
  if (content.length === 1) return { entry: content[0], rule: 'the only root Markdown file' };
  const support = root.filter(isSupport);
  if (!content.length && support.length === 1) return { entry: support[0], rule: 'the only root support file' };
  return { entry: null, rule: root.length ? `${root.length} root Markdown files, none chosen` : 'no root Markdown file', code: 'ERR_ENTRYPOINT_UNRESOLVED' };
}

// 9.3: a link destination in the document at `from`, resolved inside the
// archive. has(path) says whether an NFC-normalized path is a file. →
//   { kind: 'internal', entry, fragment? }   an entry of this archive
//   { kind: 'url' }                          it has a scheme: not a path
//   { kind: 'outside', path }               it climbs above the archive
//     root: a host file or another archive (9.4, 9.5), never clamped
//   { kind: 'unresolved', reason: 'invalid' | 'not-found' }
export function resolveLink(from, link, has) {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(link)) return { kind: 'url' };
  let p = link;
  let fragment;
  const h = p.indexOf('#');
  if (h >= 0) { fragment = p.slice(h + 1); p = p.slice(0, h); }
  const q = p.indexOf('?');
  if (q >= 0) p = p.slice(0, q);
  const withFrag = (r) => (fragment !== undefined ? { ...r, fragment } : r);
  if (p === '') return withFrag({ kind: 'internal', entry: from });
  if (p.startsWith('/') || p.includes('\\')) return { kind: 'unresolved', reason: 'invalid' };
  const stack = from.split('/').slice(0, -1);
  const segs = p.split('/');
  for (let i = 0; i < segs.length; i++) {
    let s;
    try { s = decodeURIComponent(segs[i]); } catch { return { kind: 'unresolved', reason: 'invalid' }; }
    if (/[/\\]/.test(s) || hasControl(s)) return { kind: 'unresolved', reason: 'invalid' };
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (!stack.length) return { kind: 'outside', path: segs.slice(i).join('/') };
      stack.pop();
    } else stack.push(s);
  }
  const path = nfc(stack.join('/'));
  if (!path || p.endsWith('/') || !has(path)) return { kind: 'unresolved', reason: 'not-found' };
  return withFrag({ kind: 'internal', entry: path });
}

// The link destinations in a Markdown text (any common dialect): inline
// links and images, reference definitions, HTML src and href. Code spans
// and fenced code are not looked in. [{ href, embed, at }] — at, the
// destination's offset in text; embed, a resource loaded automatically.
export function markdownLinks(text) {
  // code blanked to spaces, so offsets stay
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  let t = text.replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2[`~]*[ \t]*$|(?![\s\S]))/gm, blank);
  t = t.replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, blank);
  const out = [];
  const unescape = (d) => d.replace(/\\([!-/:-@[-`{-~])/g, '$1');
  const dest = (d, at, embed) => {
    if (d.startsWith('<')) { d = d.slice(1, -1); at++; }
    if (d) out.push({ href: unescape(d), embed, at });
  };
  const TEXT = String.raw`\[(?:[^[\]\\]|\\.|\[(?:[^[\]\\]|\\.)*\])*\]`;
  const DEST = String.raw`(<[^<>\n]*>|(?:[^\s()<>\\]|\\.|\((?:[^\s()\\]|\\.)*\))+)`;
  const inline = new RegExp(String.raw`(!?)(${TEXT})\(\s*${DEST}(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)`, 'g');
  // the destination's offset: past the '(' and any space after it
  const at = (open) => open + /^\s*/.exec(t.slice(open, open + 64))[0].length;
  for (const m of t.matchAll(inline)) {
    dest(m[3], at(m.index + m[1].length + m[2].length + 1), m[1] === '!');
    // an image inside a link's text: [![alt](a.png)](b.md)
    for (const n of m[2].matchAll(new RegExp(inline.source, 'g'))) {
      dest(n[3], at(m.index + m[1].length + n.index + n[1].length + n[2].length + 1), n[1] === '!');
    }
  }
  for (const m of t.matchAll(/^ {0,3}\[(?:[^\]\\]|\\.)+\]:[ \t]*\n?[ \t]*(<[^<>\n]*>|\S+)/gm)) dest(m[1], m.index + m[0].length - m[1].length, false);
  for (const m of t.matchAll(/<(\w+)\b[^>]*?\s(src|href|poster|data)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    const v = m[4] ?? m[5] ?? m[6];
    const off = m.index + m[0].length - m[3].length + (m[6] === undefined ? 1 : 0);
    if (v) out.push({ href: v, embed: m[2].toLowerCase() !== 'href' || m[1].toLowerCase() === 'link', at: off });
  }
  return out.sort((a, b) => a.at - b.at);
}
