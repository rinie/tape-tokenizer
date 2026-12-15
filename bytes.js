// bytes.js — reading a binary file held as a latin1 string (one char per
// byte, so string offsets are byte offsets), shared by the binary formats'
// tokenizers (formats/zip.js, formats/image.js), their views and the tests.

// Little- or big-endian readers over src. A value that would run past the
// end reads as 0 — a cut-off field is the caller's finding, never a throw.
function reader(src, le) {
  const len = src.length;
  const b8 = (p) => (p >= 0 && p < len ? src.charCodeAt(p) : 0);
  const u16 = le
    ? (p) => (p >= 0 && p + 2 <= len ? src.charCodeAt(p) | (src.charCodeAt(p + 1) << 8) : 0)
    : (p) => (p >= 0 && p + 2 <= len ? (src.charCodeAt(p) << 8) | src.charCodeAt(p + 1) : 0);
  const u32 = le
    ? (p) => (p >= 0 && p + 4 <= len ? u16(p) + u16(p + 2) * 0x10000 : 0)
    : (p) => (p >= 0 && p + 4 <= len ? u16(p) * 0x10000 + u16(p + 2) : 0);
  const u64 = le
    ? (p) => (p >= 0 && p + 8 <= len ? u32(p) + u32(p + 4) * 0x100000000 : 0)
    : (p) => (p >= 0 && p + 8 <= len ? u32(p) * 0x100000000 + u32(p + 4) : 0);
  return { b8, u16, u32, u64 };
}

// CRC-32 (ISO-HDLC: zip, PNG, gzip) of a latin1 string or a byte array
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  if (typeof bytes === 'string') for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes.charCodeAt(i)) & 0xFF] ^ (c >>> 8);
  else for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// a run of bytes in an outline: a string when it reads as text, else its length
function bytesLabel(s) {
  if (/^[\x20-\x7e\t\r\n]*$/.test(s)) return JSON.stringify(s.length > 60 ? s.slice(0, 60) + '…' : s);
  return `<${s.length} byte${s.length === 1 ? '' : 's'}>`;
}

// an archive member's name that leaves the directory it is extracted to:
// absolute, a drive letter, a backslash (a separator on Windows), a ..
// component (tar, zip)
const unsafePath = (n) => n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.includes('\\') || /(^|\/)\.\.(\/|$)/.test(n);
// whether a latin1-held byte string is valid UTF-8
const utf8ok = (s) => { try { new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(s, 'latin1')); return true; } catch { return false; } };

// CRC-32 carried on from an earlier one over the bytes before (as zlib.crc32)
function crc32Seeded(bytes, prev = 0) {
  let c = (prev ^ 0xFFFFFFFF) >>> 0;
  for (const x of bytes) c = CRC_TABLE[(c ^ x) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export { reader, crc32, crc32Seeded, bytesLabel, unsafePath, utf8ok };
