// formats/zip.js — the zip mode: UniLexer methods (unilexer.js installs
// them on the prototype), building the tape with this._tape() like every
// other mode.

import { TAG_IMPLIED, KLASS, TAG_CLASS_XML } from '../tape-defs.js';
import { T } from '../token-tags.js';
import { reader, crc32, unsafePath, utf8ok } from '../bytes.js';

// ── zip mode (PKWARE APPNOTE) — a binary format ──────────────────────────
// The source is the file read as latin1: one char per byte, so offsets
// are byte offsets and reconstruct() turned back into latin1 bytes is
// the file. A zip says what it holds twice: each entry's LOCAL header
// before its data, and the CENTRAL DIRECTORY at the end (one record per
// entry, with the offset of its local header), found from the
// end-of-central-directory record (EOCD) at the very end. On the tape:
//   entry ~ … ~      the local header (tag), the name (STRING), extra
//                    fields (punct), the data (one TEXT — compressed
//                    bytes, opaque), a data descriptor (punct)
//   directory { … }  its records as `file ~ … ~` (fixed part, name,
//                    extra, comment), zip64 records as punct, closed by
//                    the EOCD — a real closer, so an archive cut off
//                    before it leaves the directory unclosed
//   bytes no record accounts for — a self-extractor stub before the
//   first entry, garbage between — are TEXT; the archive comment too.
// Findings, from comparing the two views: a directory offset that is not
// a local header, an entry the directory does not list, a name or size
// that differs between the headers, an entry count that differs from the
// EOCD's, leading or unaccounted bytes, bytes past the archive comment's
// declared length, data cut off by the end of the file, no EOCD (a
// truncated archive: entries and directory records are then found by
// their signatures, the directory left unclosed), offsets short by a
// prepended stub. And where zip readers disagree — a streaming reader
// follows the local headers, an extractor the directory, a search from the
// end may find another end record: the method, encryption or UTF-8 flag
// differing between the two headers, two directory entries of one name,
// entries sharing or overlapping their bytes (the non-recursive zip bomb),
// another end record outside the entries' data, a Unicode Path extra that
// names another path (or is stale), a zip64 placeholder with no zip64
// extra or a zip64 end record that disagrees with the classic one, a
// stored entry whose size only its descriptor gives, a name flagged UTF-8
// that is not, a name that leaves the extraction directory. Data is never
// decompressed here (tdump --report checks CRCs).
//
// A zip past 512 MiB comes as a ByteSource (codecs/bytesource.js): the same
// string methods, answered from the file. Then the entries' data is never
// read — each is an extent on the tape, its byte range — nor is a run of
// unaccounted bytes past GAP; the scans for signatures look only outside
// the entries' data. What is read is the headers, the directory and the end.
const GAP = 1024 * 1024;
// zip64 extended information (extra id 0x0001) in the extra fields [x,
// end): the 64-bit values of rec's fields that are 0xFFFFFFFF, in this
// order (the view reads directory records with it too)
export function zip64Of({ u16, u64 }, x, end, rec) {
  while (x + 4 <= end) {
    const id = u16(x);
    const sz = u16(x + 2);
    if (id === 1) {
      let k = x + 4;
      for (const f of ['usize', 'csize', 'localOff']) if (f in rec && rec[f] === 0xFFFFFFFF && k + 8 <= x + 4 + sz) { rec[f] = u64(k); k += 8; }
      return;
    }
    x += 4 + sz;
  }
}
export function tokenizeZip(src) {
  const len = src.length;
  const sparse = typeof src !== 'string';
  const tp = this._tape(len > 0xFFFFFFFF);
  const { emit, link } = tp;
  const extents = new Map();
  // bytes [p, q) as one token: an extent when the source is read by range
  // and they are data (or more than GAP), else their text
  const bytes = (tag, klass, p, q, depth, data = false) => {
    if (sparse && (data || q - p > GAP)) { const i = emit(tag, klass, '', p, depth); extents.set(i, q); return i; }
    return emit(tag, klass, src.slice(p, q), p, depth);
  };
  const found = [];
  const { u16, u32, u64 } = reader(src, true);
  const LOC = 'PK\x03\x04';
  const CEN = 'PK\x01\x02';
  const END = 'PK\x05\x06';
  const Z64END = 'PK\x06\x06';
  const Z64LOC = 'PK\x06\x07';
  const DESC = 'PK\x07\x08';
  const at = (p, s) => src.startsWith(s, p);
  const MAX32 = 0xFFFFFFFF;
  const zip64Extra = (x, end, rec) => zip64Of({ u16, u64 }, x, end, rec);
  // the Info-ZIP Unicode Path extra (0x7075): a UTF-8 name for readers that
  // honour it, valid only while its CRC-32 matches the header's name. A
  // reader that ignores it reads the header's name instead — so they must
  // be one path: the same apart from the non-ASCII characters it spells out
  const unicodePath = (x, end, raw, flags, at0) => {
    while (x + 4 <= end) {
      const id = u16(x);
      const sz = u16(x + 2);
      if (id === 0x7075 && sz >= 5 && x + 4 + sz <= end) {
        const named = Buffer.from(src.slice(x + 9, x + 4 + sz), 'latin1').toString('utf8');
        const header = flags & 0x800 ? Buffer.from(raw, 'latin1').toString('utf8') : raw;
        const ascii = (s) => s.replace(/[\u0080-￿]+/g, '?');
        if (u32(x + 5) !== crc32(raw)) found.push({ kind: 'unicode-path-mismatch', char: `${raw}: stale CRC`, offset: at0 });
        else if (ascii(named) !== ascii(header)) found.push({ kind: 'unicode-path-mismatch', char: `${header} / ${named}`, offset: at0 });
        return;
      }
      x += 4 + sz;
    }
  };

  // the EOCD: the last one whose comment ends the file (else the last one)
  let eocd = -1;
  for (let p = len - 22; p >= Math.max(0, len - 22 - 0xFFFF); p--) {
    if (!at(p, END)) continue;
    if (eocd < 0) eocd = p;
    if (p + 22 + u16(p + 20) === len) { eocd = p; break; }
  }
  let cdOff;                                                   // from the end record, or found
  let count = 0;
  let z64 = -1;
  let z64loc = -1;
  let shift = 0;                                               // a prepended stub's length
  if (eocd >= 0) {
    count = u16(eocd + 10);
    let cdSize = u32(eocd + 12);
    cdOff = u32(eocd + 16);
    if (eocd >= 20 && at(eocd - 20, Z64LOC)) {
      z64loc = eocd - 20;
      const z = u64(z64loc + 8);
      if (at(z, Z64END)) {
        z64 = z;
        // the classic record's values, where they are not 0xFFFF(FFFF)
        // placeholders, must agree: a reader that knows no zip64 uses them
        const classic = [['entry count', count, 0xFFFF, u64(z + 32)], ['directory size', cdSize, MAX32, u64(z + 40)], ['directory offset', cdOff, MAX32, u64(z + 48)]];
        for (const [what, v, sentinel, v64] of classic) if (v !== sentinel && v !== v64) found.push({ kind: 'zip64-end-mismatch', char: `${what}: ${v} / ${v64}`, offset: eocd });
        count = u64(z + 32); cdSize = u64(z + 40); cdOff = u64(z + 48);
      }
    }
    // a stub prepended without fixing the offsets (self-extractors):
    // they are then short by the stub's length
    const dirEnd = z64 >= 0 ? z64 : eocd;
    if (!at(cdOff, CEN) && cdSize > 0 && at(dirEnd - cdSize, CEN)) {
      shift = dirEnd - cdSize - cdOff;
      found.push({ kind: 'offsets-shifted', char: `${shift}`, offset: dirEnd - cdSize });
      cdOff = dirEnd - cdSize;
    }
  } else {
    // cut off before its end record: the directory is found by its first
    // record's signature and read as far as it goes (left unclosed)
    found.push({ kind: 'no-end-record', offset: len });
    cdOff = src.indexOf(CEN);
  }

  // the central directory's records
  const cen = [];
  const cenByOff = new Map();
  if (cdOff >= 0) {
    for (let q = cdOff; at(q, CEN) && q + 46 <= len;) {
      const nlen = u16(q + 28);
      const xlen = u16(q + 30);
      const clen = u16(q + 32);
      const rec = { at: q, end: Math.min(len, q + 46 + nlen + xlen + clen), nlen, xlen, clen, flags: u16(q + 8),
        method: u16(q + 10), crc: u32(q + 16), csize: u32(q + 20), usize: u32(q + 24), localOff: u32(q + 42),
        name: src.substr(q + 46, nlen) };
      zip64Extra(q + 46 + nlen, q + 46 + nlen + xlen, rec);
      if (rec.csize === MAX32 || rec.usize === MAX32 || rec.localOff === MAX32) found.push({ kind: 'zip64-without-extra', char: rec.name, offset: q });
      unicodePath(q + 46 + nlen, q + 46 + nlen + xlen, rec.name, rec.flags, q);
      if (shift > 0 && !at(rec.localOff, LOC) && at(rec.localOff + shift, LOC)) rec.localOff += shift;
      cen.push(rec);
      cenByOff.set(rec.localOff, rec);
      q = rec.end;
    }
    if (eocd >= 0 && cen.length !== count) found.push({ kind: 'entry-count-mismatch', char: `${cen.length} records, end record says ${count}`, offset: cdOff });
  }
  const dirStart = cdOff >= 0 && cdOff <= len ? cdOff : (eocd >= 0 ? eocd : len);

  // the bytes, front to back
  let depth = 0;
  const visited = new Set();
  const locals = [];
  const gap = (p, q, kind) => {
    if (q <= p) return;
    bytes(0x54, KLASS.TEXT, p, q, depth);
    if (kind) found.push({ kind, char: `${q - p} bytes`, offset: p });
  };
  // the next place something starts after p: a local header the
  // directory lists, the directory, or (with no directory) a signature
  const nextStart = (p) => {
    let n = dirStart > p ? dirStart : len;
    for (const r of cen) if (r.localOff > p && r.localOff < n) n = r.localOff;
    if (!cen.length) for (const sg of [LOC, CEN]) { const s = src.indexOf(sg, p + 1, n + 4); if (s !== -1 && s < n) n = s; }
    return n;
  };
  const dataRanges = [];
  const entry = (p) => {
    const nlen = u16(p + 26);
    const xlen = u16(p + 28);
    const flags = u16(p + 6);
    const rec = { flags, csize: u32(p + 18), usize: u32(p + 22) };
    zip64Extra(p + 30 + nlen, p + 30 + nlen + xlen, rec);
    const d = Math.min(len, p + 30 + nlen + xlen);
    const cd = cenByOff.get(p);
    let size = rec.csize;
    if ((flags & 8) || size === MAX32) {                      // sizes in the descriptor: from the
      if (cd) size = cd.csize;                                // directory, else up to the descriptor
      else {                                                  // or what follows
        const n = nextStart(p);
        const s = src.indexOf(DESC, d, n + 4);
        size = (s !== -1 && s < n ? s : n) - d;
      }
    }
    let e = d + Math.max(0, size);                             // never before its own header
    if (e > len) { found.push({ kind: 'data-cut-off', char: src.substr(p + 30, nlen), offset: p }); e = len; }
    let de = e;
    if (flags & 8 && e < len) {                              // the data descriptor
      const big = cd && (cd.csize >= MAX32 || cd.usize >= MAX32);
      de = Math.min(len, e + (at(e, DESC) ? 4 : 0) + (big ? 20 : 12));
    }
    const idx = emit(0x7B, KLASS.TAG, 'entry', p, depth);       // spans the 30-byte header
    depth++;
    if (nlen) emit(T.STRING, KLASS.STRING, src.slice(p + 30, Math.min(len, p + 30 + nlen)), p + 30, depth);
    if (xlen && p + 30 + nlen < len) emit(0x2B, KLASS.PUNCT, src.slice(p + 30 + nlen, d), p + 30 + nlen, depth);
    if (e > d) bytes(0x54, KLASS.TEXT, d, e, depth, true);
    if (de > e) emit(0x2B, KLASS.PUNCT, src.slice(e, de), e, depth);
    depth--;
    link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'entry', de, depth));
    visited.add(p);
    dataRanges.push([d, e]);
    const name = src.substr(p + 30, nlen);
    const method = u16(p + 8);
    unicodePath(p + 30 + nlen, d, name, flags, p);
    // a stored entry whose size only the descriptor gives: a reader that
    // streams the local headers cannot tell where its data ends
    if (method === 0 && flags & 8 && e > d) found.push({ kind: 'stored-with-descriptor', char: name, offset: p });
    locals.push({ at: p, name, flags, method, crc: u32(p + 14), csize: rec.csize, usize: rec.usize, cd });
    return de;
  };
  const directory = (p) => {
    const idx = emit(0x7B, KLASS.TAG, 'directory', p, depth);   // zero-width: its records follow
    depth++;
    for (const r of cen) {
      if (r.at < p) continue;
      if (r.at > p) { gap(p, r.at, 'unaccounted-bytes'); }
      const f = emit(0x7B, KLASS.TAG, 'file', r.at, depth);    // spans the 46-byte fixed part
      depth++;
      const n0 = r.at + 46;
      if (r.nlen) emit(T.STRING, KLASS.STRING, src.slice(n0, Math.min(r.end, n0 + r.nlen)), n0, depth);
      if (r.xlen && n0 + r.nlen < r.end) emit(0x2B, KLASS.PUNCT, src.slice(n0 + r.nlen, Math.min(r.end, n0 + r.nlen + r.xlen)), n0 + r.nlen, depth);
      if (r.clen && n0 + r.nlen + r.xlen < r.end) emit(0x54, KLASS.TEXT, src.slice(n0 + r.nlen + r.xlen, r.end), n0 + r.nlen + r.xlen, depth);
      depth--;
      link(f, emit(TAG_IMPLIED, KLASS.TAG, 'file', r.end, depth));
      p = r.end;
    }
    if (z64 >= p) {                                            // zip64 end record and locator
      gap(p, z64, 'unaccounted-bytes');
      const z64end = Math.min(len, z64 + 12 + u64(z64 + 4));
      bytes(0x2B, KLASS.PUNCT, z64, z64end, depth);
      p = z64end;
    }
    if (z64loc >= p) { gap(p, z64loc, 'unaccounted-bytes'); emit(0x2B, KLASS.PUNCT, src.slice(z64loc, z64loc + 20), z64loc, depth); p = z64loc + 20; }
    if (eocd < 0 || eocd < p) {                                // cut off: no end record, unclosed —
      gap(p, len, eocd < 0 ? 'record-cut-off' : 'unaccounted-bytes');   // the rest is a record cut
      depth--;                                                 // short (or the end record lies
      return { p: len, idx };                                  // inside a record before it)
    }
    depth--;
    if (eocd > p) { depth++; gap(p, eocd, 'unaccounted-bytes'); depth--; }
    link(idx, emit(0x7D, KLASS.TAG, 'directory', eocd, depth)); // the EOCD closes it
    const ce = Math.min(len, eocd + 22);
    const cEnd = Math.min(len, ce + u16(eocd + 20));
    if (cEnd > ce) emit(0x54, KLASS.TEXT, src.slice(ce, cEnd), ce, depth);   // the archive comment
    gap(cEnd, len, 'trailing-bytes');                          // past the comment's declared length
    return { p: len, idx };
  };

  let p = 0;
  let dirDone = false;
  while (p < len) {
    // the directory starts where it says or, when an entry's data ran
    // into it, where that entry ends (records before then are skipped)
    if (!dirDone && p >= dirStart) { p = directory(p).p; dirDone = true; continue; }
    if (at(p, LOC) && p + 30 <= len && (cenByOff.has(p) || !cen.length || p < dirStart)) { p = entry(p); continue; }
    const n = Math.max(p + 1, Math.min(nextStart(p), dirDone ? len : dirStart));
    gap(p, n, p === 0 ? 'leading-bytes' : 'unaccounted-bytes');
    p = n;
  }
  if (!dirDone && cen.length + (eocd >= 0 ? 1 : 0) > 0 && dirStart >= len) directory(len);

  // the two views compared
  for (const r of cen) if (!visited.has(r.localOff)) found.push({ kind: 'directory-offset-mismatch', char: r.name, offset: r.at });
  for (const l of locals) {
    if (!l.cd) { if (eocd >= 0) found.push({ kind: 'entry-not-in-directory', char: l.name, offset: l.at }); continue; }
    if (l.name !== l.cd.name) { found.push({ kind: 'name-mismatch', char: `${l.name} / ${l.cd.name}`, offset: l.at }); continue; }
    // what a streaming reader (local headers) and a directory reader see differently
    const diffs = [];
    if (l.method !== l.cd.method) diffs.push(`method ${l.method} / ${l.cd.method}`);
    if ((l.flags ^ l.cd.flags) & 0x801) diffs.push(`flags ${l.flags & 0x801} / ${l.cd.flags & 0x801}`);
    if (!(l.flags & 8) && (l.csize !== l.cd.csize || l.usize !== l.cd.usize || l.crc !== l.cd.crc)) diffs.push('sizes or CRC');
    if (diffs.length) found.push({ kind: 'header-mismatch', char: `${l.name}: ${diffs.join(', ')}`, offset: l.at });
  }

  // where zip readers disagree, beyond the two headers
  // another end record outside every entry's data (a zip stored inside one
  // is data): a reader that searches from the end may take the other
  const otherEnd = (q) => { if (q !== eocd && !dataRanges.some(([a, b]) => q >= a && q < b)) found.push({ kind: 'multiple-end-records', char: `the one used is at ${eocd}`, offset: q }); };
  if (!sparse) for (let q = src.indexOf(END); q >= 0; q = src.indexOf(END, q + 1)) otherEnd(q);
  else {
    // read by range: only the bytes outside every entry's data are searched
    let from = 0;
    const merged = [...dataRanges].sort((x, y) => x[0] - y[0]);
    for (const [a, b] of [...merged, [len, len]]) {
      for (let q = src.indexOf(END, from, a + 3); q !== -1 && q < a; q = src.indexOf(END, q + 1, a + 3)) otherEnd(q);
      from = Math.max(from, b);
    }
  }
  // the directory's names: twice (which one is extracted?), not UTF-8 when
  // flagged so, leaving the extraction directory; entries a streaming reader
  // finds that no directory lists are checked by their local name
  const seen = new Set();
  const checkName = (raw, flags, at0) => {
    if (flags & 0x800 && !utf8ok(raw)) found.push({ kind: 'not-utf8', char: raw, offset: at0 });
    const name = flags & 0x800 ? Buffer.from(raw, 'latin1').toString('utf8') : raw;
    if (unsafePath(name)) found.push({ kind: 'unsafe-path', char: name, offset: at0 });
  };
  for (const r of cen) {
    if (seen.has(r.name)) found.push({ kind: 'duplicate-name', char: r.name, offset: r.at });
    seen.add(r.name);
    checkName(r.name, r.flags, r.at);
  }
  for (const l of locals) if (!l.cd) checkName(l.name, l.flags, l.at);
  // directory records whose entries share or overlap their bytes (the
  // non-recursive zip bomb's construction): one entry's data read twice
  const spans = cen.filter((r) => at(r.localOff, LOC))
    .map((r) => ({ r, a: r.localOff, b: r.localOff + 30 + u16(r.localOff + 26) + u16(r.localOff + 28) + r.csize }))
    .sort((x, y) => x.a - y.a);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].a < spans[i - 1].b) found.push({ kind: 'overlapping-entries', char: `${spans[i].r.name} / ${spans[i - 1].r.name}`, offset: spans[i].r.at });
  }

  const r = tp.finish(this, src, TAG_CLASS_XML, true);
  r.setExtents(extents);
  const balance = r.repairMap;
  r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  return r;
}
