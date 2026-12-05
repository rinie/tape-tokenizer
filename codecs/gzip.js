// codecs/gzip.js — a gzip file (RFC 1952) unwrapped into the bytes it holds,
// with findings on the wrapper itself. Kept out of the tokenizers: a format
// mode reads the decompressed bytes and never knows they were compressed.
//
// A gzip file is one or more members, each a header (magic 1f 8b, method 8,
// flags, mtime, optional extra / name / comment / header CRC), a raw deflate
// stream, and a trailer (CRC-32 and size mod 2^32 of the member's data).
// Readers disagree where the spec leaves room: a second member is part of
// the data to gunzip but ignored by some libraries; bytes after the last
// member are a warning to gunzip, an error elsewhere; `gunzip -N` restores
// the name stored in the header. Each such place is a finding, by its byte
// offset in the compressed file.

import { inflateRawSync, constants } from 'node:zlib';
import { crc32, unsafePath } from '../bytes.js';

const OS = ['FAT', 'Amiga', 'VMS', 'Unix', 'VM/CMS', 'Atari', 'HPFS', 'Macintosh', 'Z-System', 'CP/M', 'TOPS-20', 'NTFS', 'QDOS', 'Acorn'];
const FHCRC = 2, FEXTRA = 4, FNAME = 8, FCOMMENT = 16;

const isGzip = (b) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;

// a NUL-terminated latin1 string at p: [text, offset past the NUL] or null
function zstr(b, p) {
  const end = b.indexOf(0, p);
  return end === -1 ? null : [b.toString('latin1', p, end), end + 1];
}

// One member's header at p: the parsed header and where the deflate data
// starts, or null (with a finding) when the header is cut off or not gzip.
function header(b, p, findings) {
  const cut = () => { findings.push({ offset: p, kind: 'gzip-header-cut-off' }); return null; };
  if (b.length - p < 10) return cut();
  const h = { offset: p, method: b[p + 2], flags: b[p + 3], mtime: b.readUInt32LE(p + 4), xfl: b[p + 8], os: b[p + 9] };
  if (h.method !== 8) { findings.push({ offset: p + 2, kind: 'gzip-bad-method' }); return null; }
  if (h.flags & 0xE0) findings.push({ offset: p + 3, kind: 'gzip-reserved-flags' });
  let q = p + 10;
  if (h.flags & FEXTRA) {
    if (b.length - q < 2) return cut();
    const xlen = b.readUInt16LE(q);
    if (b.length - q - 2 < xlen) return cut();
    h.extra = b.subarray(q + 2, q + 2 + xlen);
    q += 2 + xlen;
  }
  for (const [flag, key] of [[FNAME, 'name'], [FCOMMENT, 'comment']]) {
    if (!(h.flags & flag)) continue;
    const s = zstr(b, q);
    if (!s) return cut();
    [h[key], q] = s;
  }
  if (h.flags & FHCRC) {
    if (b.length - q < 2) return cut();
    if (b.readUInt16LE(q) !== (crc32(b.subarray(p, q)) & 0xFFFF)) findings.push({ offset: q, kind: 'gzip-header-crc' });
    q += 2;
  }
  if (h.name !== undefined && (h.name === '' || unsafePath(h.name) || h.name.includes('/'))) findings.push({ offset: p + 10 + (h.extra ? 2 + h.extra.length : 0), kind: 'gzip-unsafe-name' });
  h.dataStart = q;
  return h;
}

// Unwrap every member. Returns { bytes, members, findings }: bytes is the
// concatenated data (what gunzip writes), each member records its header
// fields, compressed span and sizes; damage keeps what could be inflated.
function gunzip(b) {
  const findings = [];
  const members = [];
  const parts = [];
  let p = 0;
  while (p < b.length) {
    if (members.length) {
      // after a member: another one, zero padding, or anything else
      if (!(b[p] === 0x1f && b[p + 1] === 0x8b)) {
        const rest = b.subarray(p);
        findings.push({ offset: p, kind: rest.every((x) => x === 0) ? 'gzip-trailing-zeros' : 'gzip-trailing-bytes' });
        break;
      }
    }
    const h = header(b, p, findings);
    if (!h) break;
    let out, used, complete = true;
    try {
      const r = inflateRawSync(b.subarray(h.dataStart), { info: true });
      out = r.buffer; used = r.engine.bytesWritten;
    } catch (e) {
      complete = false;
      findings.push({ offset: h.dataStart, kind: e.code === 'Z_BUF_ERROR' ? 'gzip-data-cut-off' : 'gzip-bad-data' });
      try {
        const r = inflateRawSync(b.subarray(h.dataStart), { info: true, finishFlush: constants.Z_SYNC_FLUSH });
        out = r.buffer; used = r.engine.bytesWritten;
      } catch { out = Buffer.alloc(0); used = 0; }
    }
    parts.push(out);
    const m = { ...h, dataEnd: h.dataStart + used, size: out.length, complete };
    members.push(m);
    if (!complete) { m.end = b.length; break; }
    const t = m.dataEnd;
    if (b.length - t < 8) {
      findings.push({ offset: t, kind: 'gzip-trailer-cut-off' });
      m.end = b.length;
      break;
    }
    if (b.readUInt32LE(t) !== crc32(out)) findings.push({ offset: t, kind: 'gzip-crc-mismatch' });
    if (b.readUInt32LE(t + 4) !== out.length % 0x100000000) findings.push({ offset: t + 4, kind: 'gzip-size-mismatch' });
    m.end = p = t + 8;
  }
  if (members.length > 1) findings.push({ offset: members[1].offset, kind: 'gzip-multiple-members' });
  findings.sort((a, c) => a.offset - c.offset);
  return { codec: 'gzip', bytes: Buffer.concat(parts), members, findings, compressed: b.length };
}

// one summary line: what was unwrapped, and from what
function gzipSummary(g) {
  const m = g.members[0];
  const bits = [`${g.members.length} member${g.members.length === 1 ? '' : 's'}`, `${g.compressed} -> ${g.bytes.length} bytes`];
  if (m?.name !== undefined) bits.push(`name ${JSON.stringify(m.name)}`);
  if (m?.mtime) bits.push(`mtime ${new Date(m.mtime * 1000).toISOString().slice(0, 16).replace('T', ' ')}`);
  if (m && m.os !== 255) bits.push(`os ${OS[m.os] ?? m.os}`);
  if (m?.comment !== undefined) bits.push(`comment ${JSON.stringify(m.comment.length > 40 ? m.comment.slice(0, 40) + '…' : m.comment)}`);
  return `gzip: ${bits.join(', ')}`;
}

export { isGzip, gunzip, gzipSummary };
