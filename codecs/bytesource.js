// codecs/bytesource.js — a binary file too large for one string, read as it
// is asked for. A tape holds its source as one string, and Node's strings
// stop at 2^29 - 24 characters (512 MiB of latin1). A zip says where
// everything is: its end record, its directory and each entry's local header
// are a few bytes at known offsets, and the entries' data — nearly all of
// the file — is never needed to read the structure. A ByteSource answers the
// string methods a binary tokenizer uses (length, charCodeAt, startsWith,
// slice, substr, indexOf) from the file, a page at a time, so the tokenizer
// runs unchanged; what it should not read (the data) it leaves on the tape
// as a byte range, an extent (unilexer.js _result: extentOf).

import { openSync, readSync, closeSync, fstatSync, createReadStream } from 'node:fs';

const PAGE = 64 * 1024;
const PAGES = 256;                                   // 16 MiB of pages kept
const SCAN = 4 * 1024 * 1024;                        // indexOf reads this much at a time

class ByteSource {
  // read(pos, len) -> a Buffer of the bytes at pos (shorter at the end);
  // stream(start, end) -> an async iterable of Buffers for [start, end)
  constructor(read, length, stream, name = 'bytes') {
    this.read = read;
    this.length = length;
    this.streamOf = stream;
    this.name = name;
    this.pages = new Map();
    this.lastNo = -1;
    this.last = null;
  }
  page(no) {
    if (no === this.lastNo) return this.last;
    let b = this.pages.get(no);
    if (b) { this.pages.delete(no); this.pages.set(no, b); }          // most recent last
    else {
      b = this.read(no * PAGE, Math.min(PAGE, this.length - no * PAGE));
      this.pages.set(no, b);
      if (this.pages.size > PAGES) this.pages.delete(this.pages.keys().next().value);
    }
    this.lastNo = no;
    this.last = b;
    return b;
  }
  charCodeAt(p) {
    if (!(p >= 0 && p < this.length)) return NaN;
    return this.page(Math.floor(p / PAGE))[p % PAGE];
  }
  charAt(p) { const c = this.charCodeAt(p); return c === c ? String.fromCharCode(c) : ''; }
  // [a, b) as a latin1 string, the way String.prototype.slice clamps
  slice(a = 0, b = this.length) {
    const len = this.length;
    a = a < 0 ? Math.max(0, len + a) : Math.min(a, len);
    b = b < 0 ? Math.max(0, len + b) : Math.min(b, len);
    if (b <= a) return '';
    const first = Math.floor(a / PAGE);
    if (first === Math.floor((b - 1) / PAGE)) return this.page(first).toString('latin1', a % PAGE, a % PAGE + b - a);
    return this.read(a, b - a).toString('latin1');
  }
  substr(a, n = this.length) { return this.slice(a, a + Math.max(0, n)); }
  startsWith(s, p = 0) {
    if (p < 0 || p + s.length > this.length) return false;
    for (let i = 0; i < s.length; i++) if (this.charCodeAt(p + i) !== s.charCodeAt(i)) return false;
    return true;
  }
  // the first s at or after from that ends by `to` (a string's indexOf has
  // no `to`: a caller that passes one only says how far it cares to look)
  indexOf(s, from = 0, to = this.length) {
    from = Math.max(0, from);
    to = Math.min(to, this.length);
    for (let p = from; p + s.length <= to; p += SCAN) {
      const b = this.read(p, Math.min(SCAN + s.length - 1, to - p));
      const i = b.indexOf(s, 0, 'latin1');
      if (i !== -1) return p + i;
    }
    return -1;
  }
  // the bytes [start, end), streamed
  stream(start, end) { return this.streamOf(start, end); }
  toString() { throw new Error(`${this.name}: ${this.length} bytes, read by range — not one string`); }
}

// a file, read by range through one descriptor (close() when done)
function fileSource(path) {
  const fd = openSync(path, 'r');
  const size = fstatSync(fd).size;
  const read = (pos, len) => {
    const b = Buffer.allocUnsafe(Math.max(0, len));
    let got = 0;
    while (got < len) {
      const k = readSync(fd, b, got, len - got, pos + got);
      if (!k) break;
      got += k;
    }
    return b.subarray(0, got);
  };
  const stream = (start, end) => (end > start ? createReadStream(path, { start, end: end - 1, highWaterMark: 1024 * 1024 }) : []);
  const src = new ByteSource(read, size, stream, path);
  src.close = () => closeSync(fd);
  return src;
}

// bytes already in memory (an unwrapped .zip.gz, the tests)
function bufferSource(buf) {
  const read = (pos, len) => buf.subarray(pos, pos + len);
  const stream = async function* (start, end) { for (let p = start; p < end; p += 1024 * 1024) yield buf.subarray(p, Math.min(end, p + 1024 * 1024)); };
  return new ByteSource(read, buf.length, stream);
}

const isByteSource = (s) => s instanceof ByteSource;

export { ByteSource, fileSource, bufferSource, isByteSource };
