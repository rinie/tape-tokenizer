// codecs/index.js — reading a file for the command-line tools: a compressed
// file (gzip: .gz, .tgz, .svgz, or any input starting 1f 8b) is unwrapped
// first, and its format is the inner file's (x.tar.gz -> tar). The
// tokenizers in unilexer.js and formats/ only ever see the decompressed
// bytes; offsets in their findings are offsets into those.

import { readFileSync } from 'node:fs';
import { langOfPath, sourceEncoding } from '../unilexer.js';
import { isGzip, gunzip, gzipSummary } from './gzip.js';

// the inner file's name: x.tar.gz -> x.tar, x.tgz -> x.tar, x.svgz -> x.svg
function innerPath(path) {
  return String(path).replace(/\.gz$/i, '').replace(/\.tgz$/i, '.tar').replace(/\.svgz$/i, '.svg');
}

// A format for a path, seeing through a compression suffix.
function langOfFile(path) {
  return langOfPath(path) ?? langOfPath(innerPath(path));
}

// decompressed bytes that are a tar archive (ustar or GNU magic)
const looksTar = (b) => b.length >= 512 && b.toString('latin1', 257, 262) === 'ustar';

// Read a file (or '-' for stdin) for tokenizing. Returns { src, lang, codec }:
// src as the format reads it (latin1 for binary formats, else UTF-8), lang
// from `lang` if given, else the (inner) file name, else sniffed, else
// `fallback`; codec is null for a plain file, else what gunzip() returned.
function readSource(path, lang = null, fallback = 'js') {
  const raw = readFileSync(path === '-' ? 0 : path);
  const codec = isGzip(raw) ? gunzip(raw) : null;
  const bytes = codec ? codec.bytes : raw;
  if (!lang) lang = (path === '-' ? null : langOfFile(path)) ?? (codec && looksTar(bytes) ? 'tar' : fallback);
  return { src: bytes.toString(sourceEncoding(lang)), lang, codec };
}

// the codec's lines for a report: its summary and its own findings, which
// are offsets into the compressed file
function codecLines(codec) {
  if (!codec) return [];
  const out = [`${gzipSummary(codec)}; offsets below the ${codec.codec} lines are in the decompressed data`];
  if (codec.findings.length) {
    out.push(`${codec.codec} findings (${codec.findings.length}):`);
    for (const f of codec.findings) out.push(`  offset ${String(f.offset).padStart(8)}  ${f.kind}`);
  }
  return out;
}

export { readSource, langOfFile, innerPath, codecLines, gunzip, isGzip };
