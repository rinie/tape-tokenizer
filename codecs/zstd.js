// codecs/zstd.js — a Zstandard file (RFC 8878) unwrapped into the bytes it
// holds, with findings on the frames themselves; the same layer as
// codecs/gzip.js, kept out of the tokenizers.
//
// A zstd file is a run of frames. A data frame is a magic number (28 b5 2f
// fd), a frame header (flags, window size, dictionary ID, content size),
// blocks (each a 3-byte header: last flag, type raw / RLE / compressed,
// size) and an optional checksum. A skippable frame (magic 50..5f 2a 4d 18)
// is a size and bytes every decoder passes over. The frames are walked by
// hand, so their boundaries and fields are known without decompressing;
// node:zlib decompresses each data frame. Readers disagree where the spec
// leaves room: a second frame, skippable frames (data no decoder shows),
// bytes after the last frame (ignored by some libraries), a window larger
// than the 8 MiB a decoder must support.

import * as zlib from 'node:zlib';

const MAGIC = 0xFD2FB528;
const isSkippable = (m) => (m & 0xFFFFFFF0) === 0x184D2A50;
const isZstd = (b) => b.length >= 4 && (b.readUInt32LE(0) === MAGIC || isSkippable(b.readUInt32LE(0)));
const WINDOW_MAX = 8 << 20;     // the window every decoder must support
const BLOCK_MAX = 128 << 10;

// One data frame at p. Returns the frame's fields and its end, or null
// (with a finding) when it is cut off before its end.
function frame(b, p, findings) {
  const f = { offset: p, kind: 'data' };
  let q = p + 4;
  if (b.length - q < 1) { findings.push({ offset: q, kind: 'zstd-header-cut-off' }); return null; }
  const fhd = b[q++];
  const fcsFlag = fhd >> 6, single = (fhd >> 5) & 1, checksum = (fhd >> 2) & 1, dictFlag = fhd & 3;
  if (fhd & 8) findings.push({ offset: p + 4, kind: 'zstd-reserved-bit' });
  const dictLen = [0, 1, 2, 4][dictFlag];
  const fcsLen = [single, 2, 4, 8][fcsFlag];
  if (b.length - q < (single ? 0 : 1) + dictLen + fcsLen) { findings.push({ offset: q, kind: 'zstd-header-cut-off' }); return null; }
  if (!single) {
    const wd = b[q++];
    const base = 2 ** (10 + (wd >> 3));
    f.window = base + (base / 8) * (wd & 7);
  }
  if (dictLen) { f.dict = b.readUIntLE(q, dictLen); q += dictLen; }
  if (fcsLen) {
    f.contentSize = fcsLen === 8 ? Number(b.readBigUInt64LE(q)) : b.readUIntLE(q, fcsLen) + (fcsLen === 2 ? 256 : 0);
    q += fcsLen;
  }
  if (single) f.window = f.contentSize;
  f.checksum = !!checksum;
  if (f.window > WINDOW_MAX) findings.push({ offset: p + 5, kind: 'zstd-large-window' });
  const blockMax = Math.min(f.window ?? BLOCK_MAX, BLOCK_MAX);
  f.blocks = 0;
  for (;;) {
    if (b.length - q < 3) { findings.push({ offset: q, kind: 'zstd-block-cut-off' }); return null; }
    const h = b.readUIntLE(q, 3);
    const last = h & 1, type = (h >> 1) & 3, size = h >> 3;
    if (type === 3) { findings.push({ offset: q, kind: 'zstd-reserved-block-type' }); return null; }
    if (size > blockMax && type !== 1) findings.push({ offset: q, kind: 'zstd-block-too-large' });
    const len = type === 1 ? 1 : size;
    q += 3;
    if (b.length - q < len) { findings.push({ offset: q, kind: 'zstd-block-cut-off' }); return null; }
    q += len;
    f.blocks++;
    if (last) break;
  }
  if (checksum) {
    if (b.length - q < 4) { findings.push({ offset: q, kind: 'zstd-checksum-cut-off' }); return null; }
    f.checksumAt = q;
    q += 4;
  }
  f.end = q;
  return f;
}

// Unwrap every frame. Returns { codec, bytes, frames, findings, compressed }:
// bytes is the concatenated data of the data frames (what `zstd -d` writes).
// A frame cut off or damaged yields no data: node's zstd gives no partial
// output.
function unzstd(b) {
  const findings = [];
  const frames = [];
  const parts = [];
  let p = 0;
  while (p < b.length) {
    const m = b.length - p >= 4 ? b.readUInt32LE(p) : -1;
    if (m !== MAGIC && !isSkippable(m)) {
      if (!frames.length) { findings.push({ offset: p, kind: 'zstd-bad-magic' }); break; }
      findings.push({ offset: p, kind: b.subarray(p).every((x) => x === 0) ? 'zstd-trailing-zeros' : 'zstd-trailing-bytes' });
      break;
    }
    if (isSkippable(m)) {
      const size = b.length - p >= 8 ? b.readUInt32LE(p + 4) : -1;
      if (size < 0 || b.length - p - 8 < size) { findings.push({ offset: p, kind: 'zstd-skippable-cut-off' }); break; }
      findings.push({ offset: p, kind: 'zstd-skippable-frame' });
      frames.push({ offset: p, kind: 'skippable', size, end: p + 8 + size });
      p += 8 + size;
      continue;
    }
    const f = frame(b, p, findings);
    if (!f) { frames.push({ offset: p, kind: 'data', end: b.length, size: 0 }); break; }
    frames.push(f);
    let out = Buffer.alloc(0);
    if (f.dict) findings.push({ offset: p + 5, kind: 'zstd-needs-dictionary' });
    else if (!zlib.zstdDecompressSync) findings.push({ offset: p, kind: 'zstd-unsupported' });
    else {
      try { out = zlib.zstdDecompressSync(b.subarray(p, f.end)); }
      catch (e) {
        findings.push(e.code === 'ZSTD_error_checksum_wrong' ? { offset: f.checksumAt, kind: 'zstd-checksum-mismatch' } : { offset: p, kind: 'zstd-bad-data' });
      }
    }
    if (f.contentSize !== undefined && out.length && out.length !== f.contentSize) findings.push({ offset: p + 5, kind: 'zstd-size-mismatch' });
    f.size = out.length;
    parts.push(out);
    p = f.end;
  }
  if (frames.filter((f) => f.kind === 'data').length > 1) findings.push({ offset: frames.filter((f) => f.kind === 'data')[1].offset, kind: 'zstd-multiple-frames' });
  findings.sort((a, c) => a.offset - c.offset);
  return { codec: 'zstd', bytes: Buffer.concat(parts), frames, findings, compressed: b.length };
}

const sizeLabel = (n) => (n >= 1 << 20 ? `${n / (1 << 20)} MiB` : n >= 1024 ? `${n / 1024} KiB` : `${n} bytes`);

// one summary line: what was unwrapped, and from what
function zstdSummary(z) {
  const data = z.frames.filter((f) => f.kind === 'data');
  const skip = z.frames.length - data.length;
  const f = data[0];
  const bits = [`${data.length} frame${data.length === 1 ? '' : 's'}${skip ? ` (+${skip} skippable)` : ''}`, `${z.compressed} -> ${z.bytes.length} bytes`];
  if (f?.window !== undefined) bits.push(`window ${sizeLabel(f.window)}`);
  if (f?.blocks) bits.push(`${f.blocks} block${f.blocks === 1 ? '' : 's'}`);
  if (f) bits.push(f.checksum ? 'checksum' : 'no checksum');
  if (f?.dict) bits.push(`dictionary ${f.dict}`);
  return `zstd: ${bits.join(', ')}`;
}

export { isZstd, unzstd, zstdSummary };
