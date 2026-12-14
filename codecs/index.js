// codecs/index.js — reading a file for the command-line tools: a compressed
// file (gzip: .gz, .tgz, .svgz, or any input starting 1f 8b; zstd: .zst,
// .tzst, or any input starting with a zstd frame) is unwrapped first, and
// its format is the inner file's (x.tar.gz -> tar). The tokenizers in
// unilexer.js and formats/ only ever see the decompressed bytes; offsets in
// their findings are offsets into those.

import { readFileSync } from 'node:fs';
import { langOfPath, sourceEncoding, envelopeDate } from '../unilexer.js';
import { isGzip, gunzip, gzipSummary } from './gzip.js';
import { isZstd, unzstd, zstdSummary } from './zstd.js';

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

export { readSource, langOfFile, innerPath, codecLines, decode };
