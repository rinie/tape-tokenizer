// formats/zip.view.js — how tdump shows a zip tape: each entry and
// directory record as one outline line, and the --report checks that need
// decompression (every stored or deflated entry's CRC-32). A view reads the
// tape, never changes it.

import { inflateRawSync } from 'node:zlib';
import { KLASS } from '../tape-defs.js';
import { reader, crc32, bytesLabel } from '../bytes.js';

// zip: what each local entry on the tape holds — its name (UTF-8 when flag
// bit 11 says so, else CP437, read as Latin-1), method, sizes, and whether
// its data decompresses to the CRC-32 the headers give (the directory's
// record wins over the local header, which may defer to a descriptor).
const ZIP_METHODS = { 0: 'stored', 8: 'deflate', 9: 'deflate64', 12: 'bzip2', 14: 'lzma', 93: 'zstd', 95: 'xz', 99: 'aes' };
const zipName = (bytes, flags) => Buffer.from(bytes, 'latin1').toString(flags & 0x800 ? 'utf8' : 'latin1');
function zipEntries(u, check = true) {
  const s = u.src;
  const { u16, u32 } = reader(s, true);
  // the directory's records by the local header they point at
  const cd = new Map();
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B || u.lexemeOf(t) !== 'file') continue;
    const q = u.offsetOf(t);
    cd.set(u32(q + 42), { crc: u32(q + 16), usize: u32(q + 24) });
  }
  const out = [];
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B || u.lexemeOf(t) !== 'entry') continue;
    const p = u.offsetOf(t);
    const link = u.linkOf(t);
    const flags = u16(p + 6);
    const m = u16(p + 8);
    let name = '';
    let data = '';
    let desc = '';
    for (let i = t + 1; i < link; i++) {
      if (u.classOf(i) === KLASS.STRING) name = zipName(u.lexemeOf(i), flags);
      else if (u.classOf(i) === KLASS.TEXT) data = u.lexemeOf(i);
      else if (u.classOf(i) === KLASS.PUNCT && u.offsetOf(i) > p + 30 && (i === link - 1)) desc = flags & 8 ? u.lexemeOf(i) : '';
    }
    const dOff = desc.startsWith('PK\x07\x08') ? 4 : 0;
    const d32 = (k) => desc.charCodeAt(dOff + k) | (desc.charCodeAt(dOff + k + 1) << 8) | (desc.charCodeAt(dOff + k + 2) << 16) | (desc.charCodeAt(dOff + k + 3) << 24) >>> 0;
    const rec = cd.get(p);
    let crc = rec ? rec.crc : flags & 8 && desc ? d32(0) >>> 0 : u32(p + 14);
    let usize = rec ? rec.usize : flags & 8 && desc ? d32(8) >>> 0 : u32(p + 22);
    crc >>>= 0;
    const e = { at: p, name, flags, method: ZIP_METHODS[m] ?? `method ${m}`, csize: data.length, usize, check: 'skip' };
    if (check && !(flags & 1) && (m === 0 || m === 8)) {
      try {
        const raw = m === 8 ? inflateRawSync(Buffer.from(data, 'latin1')) : Buffer.from(data, 'latin1');
        if (crc32(raw) === crc) e.check = 'ok';
        else { e.check = 'bad'; e.problem = 'crc-mismatch'; }
        if (usize === 0xFFFFFFFF || !usize) usize = raw.length;
        e.usize = usize;
      } catch { e.check = 'bad'; e.problem = 'data-does-not-inflate'; }
    }
    out.push(e);
  }
  return out;
}
// zip labels: `entry "data/totals.csv": deflate, 33 → 520 bytes`, a
// directory record `file "…": deflate, 33 → 520 bytes @ 127`, other bytes
// (a stub, garbage, the archive comment) as a string when they read as
// text, else by their length
function zipLabel(u, t, byOffset) {
  const s = u.src;
  const { u16, u32 } = reader(s, true);
  const p = u.offsetOf(t);
  if (u.lexemeOf(t) === 'entry') {
    const e = byOffset.get(p);
    const extra = [(e.flags & 8) && 'descriptor', (e.flags & 1) && 'encrypted'].filter(Boolean);
    return `entry ${JSON.stringify(e.name)}: ${e.method}, ${e.csize} → ${e.usize} bytes${extra.length ? `, ${extra.join(', ')}` : ''}`;
  }
  const flags = u16(p + 8);
  const name = zipName(s.substr(p + 46, u16(p + 28)), flags);
  return `file ${JSON.stringify(name)}: ${ZIP_METHODS[u16(p + 10)] ?? `method ${u16(p + 10)}`}, ${u32(p + 20)} → ${u32(p + 24)} bytes @ ${u32(p + 42)}`;
}
// the outline: an entry or a directory record is one line; other bytes are
// a string when they read as text, else their length
function init(u) { return { info: new Map(zipEntries(u, false).map((e) => [e.at, e])) }; }
function line(ctx, t, s) {
  const { u } = ctx;
  const lex = u.lexemeOf(t);
  if (s.klass === KLASS.TAG && u.tagOf(t) === 0x7B && (lex === 'entry' || lex === 'file') && s.isOpener) {
    return { text: zipLabel(u, t, ctx.info), next: s.link + 1 };
  }
  if (s.klass === KLASS.TEXT) return { text: bytesLabel(lex), next: t + 1 };
  return null;
}

// --report: entries decompressed and their CRC-32 checked (a bad one is a
// finding), entries by method, sizes, directory records
function report(u) {
  const entries = zipEntries(u);
  const findings = entries.filter((e) => e.check === 'bad').map((e) => ({ kind: e.problem, char: e.name, offset: e.at }));
  const methods = new Map();
  let csize = 0;
  let usize = 0;
  for (const e of entries) { methods.set(e.method, (methods.get(e.method) || 0) + 1); csize += e.csize; usize += Number(e.usize) || 0; }
  let records = 0;
  for (let t = 0; t < u.length; t++) if (u.classOf(t) === KLASS.TAG && u.tagOf(t) === 0x7B && u.lexemeOf(t) === 'file') records++;
  const ok = entries.filter((e) => e.check === 'ok').length;
  const unchecked = entries.filter((e) => e.check === 'skip').length;
  return {
    findings,
    lines: [
      'zip:',
      `  entries: ${entries.length} (${[...methods].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}); directory records: ${records}`,
      `  data: ${csize} bytes compressed, ${usize} uncompressed`,
      `  CRC-32: ${ok} ok, ${entries.length - ok - unchecked} bad, ${unchecked} not checked (method or encryption)`,
    ],
  };
}

const view = { binary: true, init, line, report };
export { view, zipEntries };
