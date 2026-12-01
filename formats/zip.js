// formats/zip.js — the zip mode: UniLexer methods (unilexer.js installs
// them on the prototype), building the tape with this._tape() like every
// other mode.

import { TAG_IMPLIED, KLASS, TAG_CLASS_XML } from '../tape-defs.js';
import { T } from '../token-tags.js';
import { reader } from '../bytes.js';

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
// prepended stub. Data is never decompressed here (tdump --report
// checks CRCs).
export function tokenizeZip(src) {
  const tp = this._tape();
  const { emit, link } = tp;
  const len = src.length;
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
  // zip64 extended information (extra id 0x0001): the 64-bit values of
  // the fields that are 0xFFFFFFFF, in this order
  const zip64Extra = (x, end, rec) => {
    while (x + 4 <= end) {
      const id = u16(x);
      const sz = u16(x + 2);
      if (id === 1) {
        let k = x + 4;
        for (const f of ['usize', 'csize', 'localOff']) if (f in rec && rec[f] === MAX32 && k + 8 <= x + 4 + sz) { rec[f] = u64(k); k += 8; }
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
      if (at(z, Z64END)) { z64 = z; count = u64(z + 32); cdSize = u64(z + 40); cdOff = u64(z + 48); }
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
    emit(0x54, KLASS.TEXT, src.slice(p, q), p, depth);
    if (kind) found.push({ kind, char: `${q - p} bytes`, offset: p });
  };
  // the next place something starts after p: a local header the
  // directory lists, the directory, or (with no directory) a signature
  const nextStart = (p) => {
    let n = dirStart > p ? dirStart : len;
    for (const r of cen) if (r.localOff > p && r.localOff < n) n = r.localOff;
    if (!cen.length) for (const sg of [LOC, CEN]) { const s = src.indexOf(sg, p + 1); if (s !== -1 && s < n) n = s; }
    return n;
  };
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
      const s = src.indexOf(DESC, d);                         // directory, else up to the descriptor
      size = cd ? cd.csize : (s !== -1 && s < nextStart(p) ? s : nextStart(p)) - d;   // or what follows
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
    if (e > d) emit(0x54, KLASS.TEXT, src.slice(d, e), d, depth);
    if (de > e) emit(0x2B, KLASS.PUNCT, src.slice(e, de), e, depth);
    depth--;
    link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'entry', de, depth));
    visited.add(p);
    locals.push({ at: p, name: src.substr(p + 30, nlen), flags, crc: u32(p + 14), csize: rec.csize, usize: rec.usize, cd });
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
      emit(0x2B, KLASS.PUNCT, src.slice(z64, z64end), z64, depth);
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
    if (l.name !== l.cd.name) found.push({ kind: 'name-mismatch', char: `${l.name} / ${l.cd.name}`, offset: l.at });
    else if (!(l.flags & 8) && (l.csize !== l.cd.csize || l.usize !== l.cd.usize || l.crc !== l.cd.crc)) found.push({ kind: 'header-mismatch', char: l.name, offset: l.at });
  }

  const r = tp.finish(this, src, TAG_CLASS_XML, true);
  const balance = r.repairMap;
  r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  return r;
}
