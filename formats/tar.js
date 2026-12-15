// formats/tar.js — the tar mode: a UniLexer method (unilexer.js installs it
// on the prototype), building the tape with this._tape() like every other
// mode.
//
// Sources: the POSIX pax specification (ustar and pax), the GNU tar manual
// (the GNU format), Astral's "tar-codec" post (William Woodruff, 2026) on
// where tar readers disagree, and tar-minefield (Harmen Stoppels, William
// Woodruff) for the cases.

import { TAG_IMPLIED, KLASS, TAG_CLASS_XML } from '../tape-defs.js';
import { T } from '../token-tags.js';
import { unsafePath, utf8ok, extentEmitter, GAP } from '../bytes.js';

// ── tar mode — a binary format ────────────────────────────────────────────
// The source is the file read as latin1 (one char per byte, offsets are
// byte offsets). A tar is 512-byte blocks: a header, then its data padded
// to a whole block, member after member, ended by two zero blocks. Three
// families share the header: v7 (no magic), ustar ("ustar\0" "00", a
// 155-byte prefix joined to the name) and GNU ("ustar " " \0", no prefix,
// base-256 numbers). Two extension schemes ride on it: pax headers (`x`
// for the next member, `g` for all later ones, records `<len> key=value\n`)
// and GNU long names (`L` the next name, `K` the next link target). On the
// tape:
//   tar { … }             zero-width at 0, closed by the two zero blocks
//                         (their bytes the closer's), record padding after
//                         them punct
//   file ~ … ~            one element per header, named for its type (file,
//                         dir, symlink, hardlink, chardev, blockdev, fifo,
//                         pax, pax-global, longname, longlink, sparse, …),
//                         zero-width: the header's name, link name, owner
//                         and prefix are STRINGs, its other fields punct;
//                         then the data (TEXT; a pax header's records one
//                         TEXT each; a long name a STRING), the padding punct
//   bytes that are no header — a damaged block, up to the next block that
//   is one — are TEXT
// Extension headers are elements of their own before the member they apply
// to, as they lie in the file. Their effect is resolved here once, by the
// spec (pax local over pax global over the header; a pax `size` frames the
// data), and kept on the result as `tar` for the view. Findings are where
// readers disagree or the bytes are damaged: a bad or only-signed checksum,
// numbers that are not plain octal, an odd magic, the families mixed, two
// extensions of one kind for one member, an extension with no member, a
// pax record whose length is wrong, a pax size that differs from the
// header's, an empty pax path/linkpath/size (a tombstone), a size on a type
// that has no data, a lone zero block, no end, bytes after it, padding that
// is not zero, names that are not UTF-8 or that leave the extraction
// directory, a header or data cut off; fifos and devices, names that are a
// dot, an empty name with a prefix, pax mode and ACL records, a base-256
// mode; and, from a dry-run extraction (treeFindings), where two
// extractors would write different trees.
//
// A tar past 512 MiB comes as a ByteSource (codecs/bytesource.js), read by
// range: each member's data stays in the file as an extent, and so do a
// damaged run, record padding or trailing bytes past 1 MiB. The headers are
// read where the sizes say they are.
const TAR_KIND = {
  0: 'file', '\0': 'file', 7: 'file', 1: 'hardlink', 2: 'symlink', 3: 'chardev', 4: 'blockdev', 5: 'dir', 6: 'fifo',
  x: 'pax', g: 'pax-global', L: 'longname', K: 'longlink',
  S: 'sparse', D: 'dumpdir', V: 'volume', M: 'continued', N: 'oldlongname',
};
const NO_DATA = new Set(['1', '2', '3', '4', '5', '6']);

// ── the tree an extractor would write ──
// Members in order, as an extractor creates them: where two readers would
// write different trees — a path reused as another kind (a symlink, then a
// file: replace the link, or write through it?), a member under a symlink
// or a file, a hardlink whose target is missing, later, itself, a symlink,
// a directory, absolute, or written again after the link. A file written
// twice and a directory listed twice or after its contents are ordinary.
const TREE_KIND = { file: 'file', sparse: 'file', dir: 'dir', symlink: 'symlink', hardlink: 'hardlink', chardev: 'special', blockdev: 'special', fifo: 'special' };
const norm = (n) => n.split('/').filter((c) => c && c !== '.').join('/');
function treeFindings(members, found) {
  const tree = new Map();                                       // path → { kind, mode, implied, links }
  const left = new Map();                                       // path → members still to come there
  for (const h of members) { const q = norm(h.name); left.set(q, (left.get(q) || 0) + 1); }
  const find = (kind, char, h) => found.push({ kind, char, offset: h.at });
  for (const h of members) {
    const q = norm(h.name);
    left.set(q, left.get(q) - 1);
    if (!q) continue;
    const kind = TREE_KIND[h.kind];
    // the directories on the way: implied when new, a problem when a link or a file
    const parts = q.split('/');
    for (let i = 1; i < parts.length; i++) {
      const a = parts.slice(0, i).join('/');
      const e = tree.get(a);
      if (!e) tree.set(a, { kind: 'dir', implied: true });
      else if (e.kind === 'symlink') { find('through-symlink', `${q} (${a} is a symlink)`, h); break; }
      else if (e.kind !== 'dir') { find('under-file', `${q} (${a} is a ${e.kind})`, h); break; }
    }
    const prev = tree.get(q);
    if (kind === 'hardlink') {
      const raw = h.linkname;
      const t = norm(raw);
      const tgt = tree.get(t);
      if (!raw) { /* empty-link-target, reported with the header */ }
      else if (raw.startsWith('/')) find('hardlink-absolute', raw, h);
      else if (raw.endsWith('/')) find('hardlink-target-trailing-slash', raw, h);
      else if (t === q) find('hardlink-to-itself', q, h);
      else if (!tgt) find(left.get(t) > 0 ? 'hardlink-to-later-member' : 'hardlink-missing-target', `${q} → ${raw}`, h);
      else if (tgt.kind === 'symlink' || tgt.kind === 'dir') find(`hardlink-to-${tgt.kind}`, `${q} → ${raw}`, h);
      else {
        if (h.mode !== undefined && tgt.mode !== undefined && (h.mode & 0o7777) !== (tgt.mode & 0o7777)) find('hardlink-mode-differs', `${q} ${(h.mode & 0o7777).toString(8)}, ${raw} ${(tgt.mode & 0o7777).toString(8)}`, h);
        (tgt.links ||= []).push(q);
      }
    }
    if (prev) {
      const was = prev.implied ? 'implied dir' : prev.kind;
      if (!(prev.kind === 'dir' && kind === 'dir') && !(was === 'file' && kind === 'file')) find('duplicate-path', `${was} then ${kind}: ${q}`, h);
      else if (was === 'file' && prev.links?.length) find('hardlink-target-overwritten', `${q} (linked from ${prev.links.join(', ')})`, h);
    }
    tree.set(q, { kind, mode: h.mode });
  }
}

// the first byte at or after q that is not NUL (the length when none),
// read a block of the source at a time
function firstNonZero(src, q) {
  for (let p = q; p < src.length; p += 65536) {
    const i = src.slice(p, Math.min(src.length, p + 65536)).search(/[^\0]/);
    if (i >= 0) return p + i;
  }
  return src.length;
}

export function tokenizeTar(src) {
  const len = src.length;
  const tp = this._tape(len > 0xFFFFFFFF);
  const { emit, link } = tp;
  const { sparse, extents, bytes } = extentEmitter(src, emit);
  const found = [];
  const b8 = (p) => (p < len ? src.charCodeAt(p) : 0);
  const nulAt = (p, w) => { const i = src.slice(p, p + w).indexOf('\0'); return i < 0 ? w : i; };
  const zeroBlock = (p) => p + 512 <= len && /^\0*$/.test(src.slice(p, p + 512));

  // a numeric field: octal digits after optional spaces, ended by a space
  // or NUL (all NUL: missing), or base-256 when the high bit is set
  const num = (p, w, field, at) => {
    const c0 = b8(p);
    if (c0 & 0x80) {
      let v = c0 & 0x7F;
      for (let k = 1; k < w; k++) v = v * 256 + b8(p + k);
      if (c0 === 0xFF || v > Number.MAX_SAFE_INTEGER) { found.push({ kind: 'bad-number', char: `${field}: base-256 ${c0 === 0xFF ? 'negative' : 'too large'}`, offset: at }); return 0; }
      return v;
    }
    const s = src.slice(p, p + w);
    if (/^\0*$/.test(s)) return undefined;
    const m = /^ *([0-7]+)[ \0]+$/.exec(s);
    if (m) return parseInt(m[1], 8);
    found.push({ kind: 'bad-number', char: `${field}: ${JSON.stringify(s)}`, offset: at });
    const lead = /^ *([0-7]*)/.exec(s)[1];
    return lead ? parseInt(lead, 8) : 0;
  };
  const checksum = (p) => {
    let unsigned = 0;
    let signed = 0;
    for (let k = 0; k < 512; k++) {
      const c = k >= 148 && k < 156 ? 0x20 : src.charCodeAt(p + k);
      unsigned += c;
      signed += c > 127 ? c - 256 : c;
    }
    const s = src.slice(p + 148, p + 156);
    const m = /^ *([0-7]+)/.exec(s);
    const stored = m ? parseInt(m[1], 8) : -1;
    if (stored === unsigned) return /^ *[0-7]+[ \0]+$/.test(s) ? 'ok' : 'odd';
    if (stored === signed) return 'signed';
    return 'bad';
  };
  const family = (p) => {
    const magic = src.slice(p + 257, p + 263);
    const ver = src.slice(p + 263, p + 265);
    if (magic === 'ustar\0' && ver === '00') return 'ustar';
    if (magic === 'ustar ' && ver === ' \0') return 'gnu';
    if (/^\0*$/.test(magic + ver)) return 'v7';
    found.push({ kind: 'odd-magic', char: magic + ver, offset: p + 257 });
    return magic === 'ustar ' ? 'gnu' : magic === 'ustar\0' ? 'ustar' : 'v7';
  };

  let depth = 0;
  const headers = new Map();                                   // offset → what the header says
  const families = new Set();
  let end = -1;
  const top = emit(0x7B, KLASS.TAG, 'tar', 0, depth);
  depth++;

  // the pax and GNU state carried to the next member
  const globals = new Map();
  let local = null;                                            // Map from the pending `x`
  let longName = null;
  let longLink = null;
  let pending = [];                                            // pending extension headers' offsets
  let archFamily = null;
  let firstFamily = null;
  const mixed = (why, at) => found.push({ kind: 'mixed-formats', char: why, offset: at });

  // a header's fields: names and owners as STRINGs, the rest punct
  const fields = (p, fam) => {
    let c = p;
    const str = (a, w) => {
      const n = nulAt(a, w);
      if (!n) return;
      if (a > c) emit(0x2B, KLASS.PUNCT, src.slice(c, a), c, depth);
      emit(T.STRING, KLASS.STRING, src.slice(a, a + n), a, depth);
      c = a + n;
    };
    str(p, 100);
    str(p + 157, 100);
    if (fam !== 'v7') { str(p + 265, 32); str(p + 297, 32); }
    if (fam === 'ustar') str(p + 345, 155);
    emit(0x2B, KLASS.PUNCT, src.slice(c, p + 512), c, depth);
  };
  // a pax header's records, one TEXT each
  const paxRecords = (d, e) => {
    const recs = [];
    const keys = new Set();
    for (let r = d; r < e;) {
      const m = /^([1-9][0-9]{0,15}) /.exec(src.slice(r, Math.min(e, r + 18)));
      const n = m ? Number(m[1]) : 0;
      if (!m || r + n > e || n <= m[0].length || src.charAt(r + n - 1) !== '\n') {
        found.push({ kind: 'bad-pax-record', char: JSON.stringify(src.slice(r, Math.min(e, r + 24))), offset: r });
        emit(0x54, KLASS.TEXT, src.slice(r, e), r, depth);
        break;
      }
      emit(0x54, KLASS.TEXT, src.slice(r, r + n), r, depth);
      const body = src.slice(r + m[0].length, r + n - 1);
      const eq = body.indexOf('=');
      if (eq <= 0 || body.slice(0, eq).includes('\0')) found.push({ kind: 'bad-pax-record', char: JSON.stringify(body.slice(0, 24)), offset: r });
      else {
        const key = body.slice(0, eq);
        const value = body.slice(eq + 1);
        if (keys.has(key)) found.push({ kind: 'pax-repeated-key', char: key, offset: r });
        keys.add(key);
        if (['path', 'linkpath', 'uname', 'gname'].includes(key) && !utf8ok(value)) found.push({ kind: 'not-utf8', char: `pax ${key}`, offset: r });
        recs.push({ key, value, at: r });
      }
      r += n;
    }
    return recs;
  };

  const member = (p) => {
    const type = src.charAt(p + 156);
    const kind = TAR_KIND[type] ?? 'member';
    const fam = family(p);
    const ext = type === 'x' || type === 'g' || type === 'L' || type === 'K';
    if (kind === 'member') found.push({ kind: 'unknown-type', char: type, offset: p + 156 });
    else if ('VNMD'.includes(type)) found.push({ kind: 'gnu-special-type', char: kind, offset: p + 156 });
    if (type === 'S') found.push({ kind: 'sparse-file', char: 'type S', offset: p + 156 });
    if (fam === 'ustar' && src.slice(p + 508, p + 512) === 'tar\0') found.push({ kind: 'star-format', offset: p + 508 });
    if (fam === 'gnu' && type !== 'S' && !/^\0*$/.test(src.slice(p + 345, p + 500))) found.push({ kind: 'prefix-in-gnu-header', offset: p + 345 });
    // the families: the first ustar/GNU header sets the archive's
    if (!firstFamily) firstFamily = fam;
    else if (firstFamily === 'v7' && fam !== 'v7') mixed(`${fam} header after a v7 header`, p);
    if (fam !== 'v7') { families.add(fam); if (!archFamily) archFamily = fam; else if (fam !== archFamily) mixed(`${fam} header in a ${archFamily} archive`, p); }
    if ((type === 'x' || type === 'g') && fam !== 'ustar') mixed(`pax header with ${fam} magic`, p);
    if ((type === 'L' || type === 'K') && fam === 'ustar') mixed('GNU long name with ustar magic', p);
    if ((type === 'x' && (longName !== null || longLink !== null)) || ((type === 'L' || type === 'K') && local)) mixed('pax and GNU extensions for one member', p);
    if ((type === 'x' && local) || (type === 'L' && longName !== null) || (type === 'K' && longLink !== null)) found.push({ kind: 'repeated-extension', char: kind, offset: p });
    if (type === 'g' && pending.length) found.push({ kind: 'global-among-extensions', offset: p });

    const h = { at: p, kind, type, family: fam };
    h.name = src.slice(p, p + nulAt(p, 100));
    h.linkname = src.slice(p + 157, p + 157 + nulAt(p + 157, 100));
    if (fam === 'ustar') {
      const pre = src.slice(p + 345, p + 345 + nulAt(p + 345, 155));
      // an empty name with a prefix: `dir/` to some readers, no name to others (fine for a directory)
      if (pre && !h.name && type !== '5' && !(type in { x: 1, g: 1, L: 1, K: 1 })) found.push({ kind: 'prefix-without-name', char: `${kind} ${pre}/`, offset: p + 345 });
      if (pre) h.name = h.name ? `${pre}/${h.name}` : pre;
    }
    for (const [f, a, w] of [['name', p, 100], ['linkname', p + 157, 100]]) {
      const n = nulAt(a, w);
      if (n < w && !/^\0*$/.test(src.slice(a + n, a + w))) found.push({ kind: 'bytes-after-nul', char: f, offset: a + n });
    }
    h.mode = num(p + 100, 8, 'mode', p + 100);
    if (b8(p + 100) & 0x80) found.push({ kind: 'mode-base256', offset: p + 100 });   // GNU allows it for sizes and times, readers differ for a mode
    h.uid = num(p + 108, 8, 'uid', p + 108);
    h.gid = num(p + 116, 8, 'gid', p + 116);
    const hsize = num(p + 124, 12, 'size', p + 124) ?? 0;
    h.mtime = num(p + 136, 12, 'mtime', p + 136);
    if (fam !== 'v7') { h.uname = src.slice(p + 265, p + 265 + nulAt(p + 265, 32)); h.gname = src.slice(p + 297, p + 297 + nulAt(p + 297, 32)); }
    if (type === '3' || type === '4') { h.devmajor = num(p + 329, 8, 'devmajor', p + 329); h.devminor = num(p + 337, 8, 'devminor', p + 337); }

    // what the data's size is: for a member, a pax size wins
    let size = hsize;
    if (!ext) {
      const pick = (key) => (local && local.has(key) ? { v: local.get(key), g: false } : globals.has(key) ? { v: globals.get(key), g: true } : null);
      const ps = pick('size');
      if (ps) {
        if (ps.v === '') found.push({ kind: 'pax-tombstone', char: 'size', offset: p });
        else if (!/^(0|[1-9][0-9]{0,15})$/.test(ps.v)) found.push({ kind: 'bad-number', char: `pax size: ${JSON.stringify(ps.v)}`, offset: p });
        else {
          if (Number(ps.v) !== hsize) found.push({ kind: 'pax-size-override', char: `${ps.v} for ${hsize}${ps.g ? ' (global)' : ''}`, offset: p + 124 });
          size = Number(ps.v);
        }
      }
      for (const key of ['path', 'linkpath']) {
        const pv = pick(key);
        if (!pv) continue;
        if (pv.v === '') { found.push({ kind: 'pax-tombstone', char: key, offset: p }); continue; }
        if (pv.g) found.push({ kind: 'pax-global-override', char: key, offset: p });
        h[key === 'path' ? 'name' : 'linkname'] = pv.v;
      }
      if (longName !== null && !(local && local.has('path'))) h.name = longName;
      if (longLink !== null && !(local && local.has('linkpath'))) h.linkname = longLink;
      const pm = pick('mtime');
      if (pm && /^\d+(\.\d+)?$/.test(pm.v)) h.mtime = Number(pm.v);
      h.pax = new Map([...globals, ...(local || [])]);
      h.extensions = pending;
      if (NO_DATA.has(type) && size > 0) { found.push({ kind: 'size-ignored', char: `${size} on ${kind}`, offset: p + 124 }); size = 0; }
      for (const [key, v] of [['path', h.name], ['linkpath', h.linkname]]) if (/[\0\n]/.test(v)) found.push({ kind: 'bad-path', char: `${key}: ${JSON.stringify(v)}`, offset: p });
      if ((type === '1' || type === '2') && !h.linkname) found.push({ kind: 'empty-link-target', offset: p });
      if (type !== '5' && kind !== 'dumpdir' && h.name.endsWith('/')) found.push({ kind: 'trailing-slash', char: `${kind} ${h.name}`, offset: p });
      if ([...h.pax.keys()].some((k) => k.startsWith('GNU.sparse.') || k === 'SCHILY.realsize')) found.push({ kind: 'sparse-file', char: 'pax', offset: p });
      // pax records some readers apply to the mode and others ignore: `mode` (no POSIX keyword), ACLs
      if (h.pax.has('mode')) found.push({ kind: 'pax-mode', char: h.pax.get('mode'), offset: p });
      const acl = [...h.pax.keys()].find((k) => k.startsWith('SCHILY.acl.') || /^(LIBARCHIVE|SCHILY)\.xattr\.system\.posix_acl/.test(k));
      if (acl) found.push({ kind: 'pax-acl', char: acl, offset: p });
      // fifos and devices: created, written as an empty file, or skipped
      if (type === '3' || type === '4' || type === '6') found.push({ kind: 'special-file', char: `${kind} ${h.name}`, offset: p });
      // a name that is `.` or ends in `/.` on what is no directory: the directory itself, or a file in it?
      if (type !== '5' && kind !== 'dumpdir' && /(^|\/)\.\/?$/.test(h.name)) found.push({ kind: 'dot-name', char: `${kind} ${h.name}`, offset: p });
      if (!h.name) found.push({ kind: 'empty-name', offset: p });
      else if (unsafePath(h.name)) found.push({ kind: 'unsafe-path', char: h.name, offset: p });
      if (!utf8ok(h.name)) found.push({ kind: 'not-utf8', char: 'name', offset: p });
      else if (h.linkname && !utf8ok(h.linkname)) found.push({ kind: 'not-utf8', char: 'linkname', offset: p });
    }
    if (ext && h.name && unsafePath(h.name)) found.push({ kind: 'unsafe-path', char: `${kind} header: ${h.name}`, offset: p });
    h.size = size;

    const idx = emit(0x7B, KLASS.TAG, kind, p, depth);
    depth++;
    fields(p, fam);
    // an old GNU sparse header's extension blocks
    let d = p + 512;
    if (type === 'S' && fam === 'gnu') for (let x = b8(p + 482); x && d + 512 <= len; d += 512) { x = b8(d + 504); emit(0x2B, KLASS.PUNCT, src.slice(d, d + 512), d, depth); }
    let e = d + size;
    let pe = d + Math.ceil(size / 512) * 512;
    if (e > len) { found.push({ kind: 'data-cut-off', char: h.name, offset: p }); e = len; pe = len; }
    else if (pe > len) { found.push({ kind: 'padding-cut-off', offset: e }); pe = len; }
    if (sparse && e - d > GAP) {                               // read by range: data, not read —
      bytes(0x54, KLASS.TEXT, d, e, depth, true);              // an extension header that size
      if (ext) { h.records = []; found.push({ kind: 'extension-not-read', char: `${kind}: ${e - d} bytes`, offset: p }); }   // is left unapplied
    } else if (type === 'x' || type === 'g') h.records = paxRecords(d, e);
    else if ((type === 'L' || type === 'K' || type === 'N') && e > d) {
      const n = nulAt(d, e - d);
      if (n) emit(T.STRING, KLASS.STRING, src.slice(d, d + n), d, depth);
      if (e > d + n) emit(0x2B, KLASS.PUNCT, src.slice(d + n, e), d + n, depth);
      h.value = src.slice(d, d + n);
    } else if (e > d) bytes(0x54, KLASS.TEXT, d, e, depth, true);
    if (pe > e) {
      emit(0x2B, KLASS.PUNCT, src.slice(e, pe), e, depth);
      if (!/^\0*$/.test(src.slice(e, pe))) found.push({ kind: 'padding-not-zero', offset: e });
    }
    depth--;
    link(idx, emit(TAG_IMPLIED, KLASS.TAG, kind, pe, depth));
    headers.set(p, h);

    // the state for the next member
    if (type === 'x') { local = new Map(h.records.map((r) => [r.key, r.value])); pending.push(p); }
    else if (type === 'g') { for (const r of h.records) { if (r.value === '') { globals.delete(r.key); if (['path', 'linkpath', 'size'].includes(r.key)) found.push({ kind: 'pax-tombstone', char: `global ${r.key}`, offset: r.at }); } else globals.set(r.key, r.value); } }
    else if (type === 'L') { longName = h.value ?? ''; pending.push(p); if (!longName) found.push({ kind: 'empty-name', char: 'longname', offset: p }); }
    else if (type === 'K') { longLink = h.value ?? ''; pending.push(p); }
    else { local = null; longName = null; longLink = null; pending = []; }
    return pe;
  };

  let p = 0;
  while (p < len) {
    if (p + 512 > len) {
      found.push({ kind: 'header-cut-off', offset: p });
      emit(0x54, KLASS.TEXT, src.slice(p, len), p, depth);
      break;
    }
    if (zeroBlock(p)) {
      if (zeroBlock(p + 512)) { end = p; break; }
      found.push({ kind: 'lone-zero-block', offset: p });
      emit(0x2B, KLASS.PUNCT, src.slice(p, p + 512), p, depth);
      p += 512;
      continue;
    }
    const sum = checksum(p);
    if (sum === 'bad') {
      // no header: skip to the next block that is one (or a zero block)
      let q = p + 512;
      while (q + 512 <= len && !zeroBlock(q) && checksum(q) === 'bad') q += 512;
      if (q + 512 > len) q = len;
      found.push({ kind: 'bad-checksum', char: `${q - p} bytes skipped`, offset: p });
      bytes(0x54, KLASS.TEXT, p, q, depth);
      p = q;
      continue;
    }
    if (sum === 'signed') found.push({ kind: 'checksum-signed', offset: p + 148 });
    else if (sum === 'odd') found.push({ kind: 'bad-number', char: `chksum: ${JSON.stringify(src.slice(p + 148, p + 156))}`, offset: p + 148 });
    p = member(p);
  }
  if (pending.length) found.push({ kind: 'extension-without-member', offset: pending[0] });
  treeFindings([...headers.values()].filter((h) => TREE_KIND[h.kind]), found);
  depth--;
  let padding = 0;
  if (end >= 0) {
    link(top, emit(0x7D, KLASS.TAG, 'tar', end, depth));       // the two zero blocks
    const q = end + 1024;
    const r = firstNonZero(src, q);
    if (r > q) bytes(0x2B, KLASS.PUNCT, q, r, depth);            // record padding
    padding = r - q;
    if (r < len) { found.push({ kind: 'trailing-bytes', char: `${len - r} bytes`, offset: r }); bytes(0x54, KLASS.TEXT, r, len, depth); }
  } else found.push({ kind: 'no-end-marker', offset: len });

  const res = tp.finish(this, src, TAG_CLASS_XML, true);
  if (sparse) res.setExtents(extents);
  const balance = res.repairMap;
  res.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  res.tar = { headers, families, end, padding };
  return res;
}
