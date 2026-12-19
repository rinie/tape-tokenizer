// codecs/index.js — reading a file for the command-line tools: a compressed
// file (gzip: .gz, .tgz, .svgz, or any input starting 1f 8b; zstd: .zst,
// .tzst, or any input starting with a zstd frame) is unwrapped first, and
// its format is the inner file's (x.tar.gz -> tar). The tokenizers in
// unilexer.js and formats/ only ever see the decompressed bytes; offsets in
// their findings are offsets into those.

import { readFileSync, openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { langOfPath, sourceEncoding, envelopeDate } from '../unilexer.js';
import { isGzip, gunzip, gzipSummary } from './gzip.js';
import { isZstd, unzstd, zstdSummary } from './zstd.js';
import { fileSource, bufferSource } from './bytesource.js';

// each codec: recognised by its magic bytes, never by the name alone
const CODECS = [
  { name: 'gzip', is: isGzip, decode: gunzip, summary: gzipSummary },
  { name: 'zstd', is: isZstd, decode: unzstd, summary: zstdSummary },
];

// the inner file's name: x.tar.gz -> x.tar, x.tgz / x.tzst -> x.tar,
// x.svgz -> x.svg, x.json.zst -> x.json
function innerPath(path) {
  return String(path).replace(/\.(gz|zst)$/i, '').replace(/\.(tgz|tzst)$/i, '.tar').replace(/\.svgz$/i, '.svg');
}

// A format for a path, seeing through a compression suffix.
function langOfFile(path) {
  return langOfPath(path) ?? langOfPath(innerPath(path));
}

// decompressed bytes that are a tar archive (ustar or GNU magic)
const looksTar = (b) => b.length >= 512 && b.toString('latin1', 257, 262) === 'ustar';
// an mbox (Thunderbird's folders have no extension): an envelope first line
const looksMbox = (b) => { const s = b.toString('latin1', 0, 200); return s.startsWith('From ') && !!envelopeDate(s.split(/\r?\n/)[0]); };

// Unwrap raw bytes if a codec recognises them: what its decoder returned
// (with .codec its name), or null for plain bytes.
function decode(raw) {
  const c = CODECS.find((k) => k.is(raw));
  return c ? c.decode(raw) : null;
}

// Read a file (or '-' for stdin) for tokenizing. Returns { src, lang, codec }:
// src as the format reads it (latin1 for binary formats, else UTF-8), lang
// from `lang` if given, else the (inner) file name, else sniffed (tar,
// mbox), else
// `fallback`; codec is null for a plain file, else what its decoder returned.
const MAX_STRING = 0x1fffffe8;
function readSource(path, lang = null, fallback = 'js') {
  const raw = readFileSync(path === '-' ? 0 : path);
  const codec = decode(raw);
  const bytes = codec ? codec.bytes : raw;
  if (!lang) lang = (path === '-' ? null : langOfFile(path)) ?? (codec && looksTar(bytes) ? 'tar' : looksMbox(bytes) ? 'mbox' : fallback);
  // the tape holds the whole source as one string: Node's limit is 2^29 - 24
  if (bytes.length > MAX_STRING) throw Object.assign(new Error(`${bytes.length} bytes: past the largest string Node holds (${MAX_STRING} characters)`), { tooLarge: true });
  return { src: bytes.toString(sourceEncoding(lang)), lang, codec };
}

// the codec's lines for a report: its summary and its own findings, which
// are offsets into the compressed file
function codecLines(codec) {
  if (!codec) return [];
  const { summary } = CODECS.find((k) => k.name === codec.codec);
  const out = [`${summary(codec)}; offsets below the ${codec.codec} lines are in the decompressed data`];
  if (codec.findings.length) {
    out.push(`${codec.codec} findings (${codec.findings.length}):`);
    for (const f of codec.findings) out.push(`  offset ${String(f.offset).padStart(8)}  ${f.kind}`);
  }
  return out;
}

// ── windows: an mbox too large for one string ──────────────────────────────
// A tape holds its whole source as one string, and Node's strings stop at
// 2^29 - 24 characters. An mbox is a run of independent messages, so a
// larger one is read in windows that start at an envelope line: each its
// own tape, lossless on its own. (A zip or a pdf points back and forth by
// offset and cannot be cut like that — but it says where everything is, so
// a larger one is read by range instead: codecs/bytesource.js. So is a tar,
// whose headers say how far it is to the next one.)
const WINDOW = 256 * 1024 * 1024;

// How to read a file: { src, lang, codec } as readSource gives it, or, for
// an mbox past the string limit (or any mbox when `window` bytes are
// asked for), { windows, lang, codec, size } where windows() yields
// { src, index, start, end, line } — bytes [start, end) of the (inner)
// file, line the 1-based line it starts on. A zip or tar past the string
// limit (or any when `byRange` is asked for) is { src, lang, codec } with
// src a ByteSource: read by range, its members' data left in the file. (A
// compressed one is unwrapped in memory first, then read by range.)
const BY_RANGE = new Set(['zip', 'mdz', 'tar']);
function openSource(path, lang = null, fallback = 'js', { window = 0, byRange = false } = {}) {
  if (path === '-') return readSource(path, lang, fallback);
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const peek = Buffer.alloc(Math.min(size, 512));
    readSync(fd, peek, 0, peek.length, 0);
    if (CODECS.some((k) => k.is(peek))) {
      // compressed: unwrapped in memory (a Buffer has no string limit)
      const raw = readFileSync(path);
      const codec = decode(raw);
      const l = lang ?? langOfFile(path) ?? (looksTar(codec.bytes) ? 'tar' : looksMbox(codec.bytes) ? 'mbox' : fallback);
      if (l === 'mbox' && (window || codec.bytes.length > MAX_STRING)) {
        const b = codec.bytes;
        return { lang: l, codec, size: b.length, windows: () => windowsOf((pos, len) => b.subarray(pos, pos + len), b.length, window || WINDOW) };
      }
      if (BY_RANGE.has(l) && (byRange || codec.bytes.length > MAX_STRING)) return { src: bufferSource(codec.bytes), lang: l, codec };
      return readSource(path, lang, fallback);
    }
    const l = lang ?? langOfFile(path) ?? (looksMbox(peek) ? 'mbox' : null);
    if (BY_RANGE.has(l) && (byRange || size > MAX_STRING)) return { src: fileSource(path), lang: l, codec: null };
    if (l === 'mbox' && (window || size > MAX_STRING)) {
      return {
        lang: l, codec: null, size,
        windows: () => fileWindows(path, size, window || WINDOW),
      };
    }
  } finally { closeSync(fd); }
  return readSource(path, lang, fallback);
}
// a file's windows, read as they are asked for
function* fileWindows(path, total, size) {
  const fd = openSync(path, 'r');
  try {
    yield* windowsOf((pos, len) => { const b = Buffer.alloc(len); return b.subarray(0, readSync(fd, b, 0, len, pos)); }, total, size);
  } finally { closeSync(fd); }
}

// windows of about `size` bytes, each ending just before a line that
// starts 'From ' (a message is never cut, however long; one past the
// string limit is an error)
function* windowsOf(read, total, size) {
  let start = 0;
  let line = 1;
  for (let index = 0; start < total; index++) {
    let end = Math.min(total, start + size);
    let buf = read(start, end - start);
    if (end < total) {
      let cut = buf.lastIndexOf('\nFrom ', buf.length, 'latin1');
      // no envelope inside: one message longer than the window, read on to the next
      while (cut <= 0 && end < total) {
        const more = read(end, Math.min(size, total - end));
        const seam = Math.max(1, buf.length - 6);                   // '\nFrom ' may straddle the reads
        buf = Buffer.concat([buf, more]);
        end += more.length;
        cut = buf.indexOf('\nFrom ', seam, 'latin1');
        if (buf.length > MAX_STRING) throw Object.assign(new Error(`a message at byte ${start} runs past the largest string Node holds (${MAX_STRING} characters)`), { tooLarge: true });
      }
      if (cut > 0) { buf = buf.subarray(0, cut + 1); end = start + cut + 1; }
    }
    const src = buf.toString('utf8');
    yield { src, index, start, end, line };
    let nl = 0;
    for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) nl++;
    line += nl;
    start = end;
  }
}

export { readSource, openSource, MAX_STRING, windowsOf, langOfFile, innerPath, codecLines, decode, WINDOW };
