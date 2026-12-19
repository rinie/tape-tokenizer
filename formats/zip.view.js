// formats/zip.view.js — how tdump shows a zip tape: each entry and
// directory record as one outline line, and the --report checks that need
// decompression (every stored or deflated entry's CRC-32). A view reads the
// tape, never changes it. A zip read by range (codecs/bytesource.js) has
// its entries' data as extents: their CRCs are checked streaming the data
// from the file, so the report is then a promise.

import * as zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { KLASS } from '../tape-defs.js';
import { reader, crc32, crc32Seeded, bytesLabel } from '../bytes.js';
import { zip64Of } from './zip.js';

// zip: what each local entry on the tape holds — its name (UTF-8 when flag
// bit 11 says so, else CP437, read as Latin-1), method, sizes, and whether
// its data decompresses to the CRC-32 the headers give (the directory's
// record wins over the local header, which may defer to a descriptor).
const ZIP_METHODS = { 0: 'stored', 8: 'deflate', 9: 'deflate64', 12: 'bzip2', 14: 'lzma', 93: 'zstd', 95: 'xz', 99: 'aes' };
const zipName = (bytes, flags) => Buffer.from(bytes, 'latin1').toString(flags & 0x800 ? 'utf8' : 'latin1');
// a directory record at q, its zip64 values in place of the placeholders
function cdRecord(s, q) {
  const rd = reader(s, true);
  const { u16, u32 } = rd;
  const nlen = u16(q + 28);
  const rec = { flags: u16(q + 8), method: u16(q + 10), crc: u32(q + 16), csize: u32(q + 20), usize: u32(q + 24), localOff: u32(q + 42), raw: s.substr(q + 46, nlen) };
  zip64Of(rd, q + 46 + nlen, q + 46 + nlen + u16(q + 30), rec);
  return rec;
}
function zipEntries(u, check = true) {
  const s = u.src;
  const { u16, u32 } = reader(s, true);
  // the directory's records by the local header they point at
  const cd = new Map();
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B || u.lexemeOf(t) !== 'file') continue;
    const r = cdRecord(s, u.offsetOf(t));
    cd.set(r.localOff, r);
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
    let extent = null;
    let desc = '';
    for (let i = t + 1; i < link; i++) {
      if (u.classOf(i) === KLASS.STRING) name = zipName(u.lexemeOf(i), flags);
      else if (u.classOf(i) === KLASS.TEXT) { extent = u.extentOf(i); data = extent ? '' : u.lexemeOf(i); }
      else if (u.classOf(i) === KLASS.PUNCT && u.offsetOf(i) > p + 30 && (i === link - 1)) desc = flags & 8 ? u.lexemeOf(i) : '';
    }
    const dOff = desc.startsWith('PK\x07\x08') ? 4 : 0;
    const d32 = (k) => desc.charCodeAt(dOff + k) | (desc.charCodeAt(dOff + k + 1) << 8) | (desc.charCodeAt(dOff + k + 2) << 16) | (desc.charCodeAt(dOff + k + 3) << 24) >>> 0;
    const rec = cd.get(p);
    let crc = rec ? rec.crc : flags & 8 && desc ? d32(0) >>> 0 : u32(p + 14);
    let usize = rec ? rec.usize : flags & 8 && desc ? d32(8) >>> 0 : u32(p + 22);
    crc >>>= 0;
    const e = { at: p, name, flags, method: ZIP_METHODS[m] ?? `method ${m}`, csize: extent ? extent[1] - extent[0] : data.length, usize, check: 'skip' };
    if (check && !(flags & 1) && (m === 0 || m === 8) && extent) Object.assign(e, { check: 'pending', extent, crc, deflated: m === 8 });
    else if (check && !(flags & 1) && (m === 0 || m === 8)) {
      // never inflated past the size the headers declare (a forged size
      // hides a bomb): one byte more says it does not stop there
      const known = usize > 0 && usize !== 0xFFFFFFFF;
      try {
        const raw = m === 8 ? zlib.inflateRawSync(Buffer.from(data, 'latin1'), known ? { maxOutputLength: usize + 1 } : {}) : Buffer.from(data, 'latin1');
        if (crc32(raw) === crc) e.check = 'ok';
        else { e.check = 'bad'; e.problem = 'crc-mismatch'; }
        if (known && raw.length !== usize && e.check === 'ok') e.sizeProblem = `${raw.length} bytes, declared ${usize}`;
        if (!known) usize = raw.length;
        e.usize = usize;
      } catch (x) {
        e.check = 'bad';
        if (x.code === 'ERR_BUFFER_TOO_LARGE') { e.problem = 'size-mismatch'; e.name += `: inflates past its declared ${usize} bytes`; }
        else e.problem = 'data-does-not-inflate';
      }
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
  const p = u.offsetOf(t);
  if (u.lexemeOf(t) === 'entry') {
    const e = byOffset.get(p);
    const extra = [(e.flags & 8) && 'descriptor', (e.flags & 1) && 'encrypted'].filter(Boolean);
    return `entry ${JSON.stringify(e.name)}: ${e.method}, ${e.csize} → ${e.usize} bytes${extra.length ? `, ${extra.join(', ')}` : ''}`;
  }
  const r = cdRecord(s, p);
  return `file ${JSON.stringify(zipName(r.raw, r.flags))}: ${ZIP_METHODS[r.method] ?? `method ${r.method}`}, ${r.csize} → ${r.usize} bytes @ ${r.localOff}`;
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
  if (s.klass === KLASS.TEXT) { const x = u.extentOf(t); return { text: x ? `<${x[1] - x[0]} bytes>` : bytesLabel(lex), next: t + 1 }; }
  return null;
}

// an entry left in the file: its data streamed through inflate (when
// deflated) and the CRC-32 — zlib's own where Node has it
const crcOf = zlib.crc32 ?? ((b, c) => crc32Seeded(b, c));
async function checkExtent(src, e) {
  let crc = 0;
  let size = 0;
  // as the bytes read whole are: stopped one byte past a declared size
  const known = e.deflated && e.usize > 0 && e.usize !== 0xFFFFFFFF;
  // stopping the stream may end the pipeline with the stream's own error
  // (a premature close) rather than this one: the flag says what happened
  let over = false;
  const count = async (chunks) => {
    for await (const b of chunks) {
      if (known && size + b.length > e.usize) { over = true; throw new Error('past its declared size'); }
      crc = crcOf(b, crc); size += b.length;
    }
  };
  try {
    const data = Readable.from(src.stream(e.extent[0], e.extent[1]));
    if (e.deflated) await pipeline(data, zlib.createInflateRaw(), count);
    else await pipeline(data, count);
    e.check = crc >>> 0 === e.crc ? 'ok' : 'bad';
    if (e.check === 'bad') e.problem = 'crc-mismatch';
    if (e.usize === 0xFFFFFFFF || !e.usize) e.usize = size;
    else if (size !== e.usize && e.check === 'ok') e.sizeProblem = `${size} bytes, declared ${e.usize}`;
  } catch {
    e.check = 'bad';
    if (over) { e.problem = 'size-mismatch'; e.name += `: inflates past its declared ${e.usize} bytes`; }
    else e.problem = 'data-does-not-inflate';
  }
}

// --report: entries decompressed and their CRC-32 checked (a bad one is a
// finding), entries by method, sizes, directory records
function report(u) {
  const entries = zipEntries(u);
  const pending = entries.filter((e) => e.check === 'pending');
  if (!pending.length) return summary(u, entries);
  return (async () => { for (const e of pending) await checkExtent(u.src, e); return summary(u, entries); })();
}
function summary(u, entries) {
  const findings = entries.filter((e) => e.check === 'bad').map((e) => ({ kind: e.problem, char: e.name, offset: e.at }));
  for (const e of entries) if (e.sizeProblem) findings.push({ kind: 'size-mismatch', char: `${e.name}: ${e.sizeProblem}`, offset: e.at });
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
export { view, zipEntries, cdRecord, zipName, ZIP_METHODS };
