// formats/image.view.js — how tdump shows a jpeg, tiff or png tape: EXIF
// entries with their values decoded in the block's byte order, JPEG
// segments and PNG chunks as one outline line each, and the --report
// summary and the checks that need decompression (PNG's image data). A view
// reads the tape, never changes it.

import { inflateSync } from 'node:zlib';
import { KLASS } from '../tape-defs.js';
import { reader, crc32, bytesLabel } from '../bytes.js';
import { TIFF_TYPE_SIZE as TIFF_SIZE } from './image.js';

// jpeg / tiff: an EXIF entry's value, read through the TIFF block it lies in
// (its byte order, its offsets) — `Orientation: 6 (rotate 90 CW)`,
// `ExposureTime: 1/250`, `Make: "Tape"`; a JPEG segment on one line —
// `SOF0 (baseline): 8×8, 1 component, 8-bit`, `DHT: 1 table`.
const ORIENTATION = ['', 'normal', 'mirror horizontal', 'rotate 180', 'mirror vertical',
  'mirror horizontal and rotate 270 CW', 'rotate 90 CW', 'mirror horizontal and rotate 90 CW', 'rotate 270 CW'];
const JPEG_SEGMENT = /^(SOF\d+|DHT|DQT|DRI|SOS|COM|APP\d+|JPG\d*|DAC|DNL|DHP|EXP|0xFF[0-9A-F]{2})$/;
const SOF_KIND = ['baseline', 'extended', 'progressive', 'lossless'];
// the TIFF block (its offset) each token lies in, -1 outside any
function tiffBases(u) {
  const base = new Int32Array(u.length).fill(-1);
  const stack = [];
  for (let t = 0; t < u.length; t++) {
    while (stack.length && stack[stack.length - 1].end < t) stack.pop();
    if (u.classOf(t) === KLASS.TAG && u.tagOf(t) === 0x7B && u.lexemeOf(t) === 'tiff') {
      stack.push({ at: u.offsetOf(t), end: u.linkOf(t) === -1 ? u.length : u.linkOf(t) });
    }
    if (stack.length) base[t] = stack[stack.length - 1].at;
  }
  return base;
}
function exifValue(u, t, b) {
  const s = u.src;
  const le = s.startsWith('II', b);
  const { u16, u32 } = reader(s, le);
  const p = u.offsetOf(t);
  const type = u16(p + 2);
  const count = u32(p + 4);
  if (!TIFF_SIZE[type]) return `type ${type}, ${count} values`;
  const size = TIFF_SIZE[type] * count;
  const at = size > 4 ? b + u32(p + 8) : p + 8;
  if (at + size > s.length) return '<out of range>';
  if (type === 2 || type === 1 || type === 7) {
    const raw = s.substr(at, Math.min(count, 200));
    const txt = raw.replace(/\0+$/, '');
    if (type === 2 || (txt && /^[\x20-\x7e]*$/.test(txt.replace(/\0/g, '')))) {
      const v = Buffer.from(type === 2 ? txt.split('\0')[0] : txt.replace(/\0/g, ' ').trim(), 'latin1').toString('utf8');
      return JSON.stringify(v.length > 60 ? v.slice(0, 60) + '…' : v);
    }
    if (type !== 7 || count <= 8) {
      const bs = [...raw.slice(0, 8)].map((ch) => (type === 7 ? ch.charCodeAt(0).toString(16).padStart(2, '0') : ch.charCodeAt(0)));
      return bs.join(' ') + (count > 8 ? ` … (${count} values)` : '');
    }
    return `<${count} bytes>`;
  }
  const buf = Buffer.from(s.substr(at, Math.min(count, 8) * TIFF_SIZE[type]), 'latin1');
  const vals = [];
  for (let k = 0; k < Math.min(count, 8); k++) {
    const o = k * TIFF_SIZE[type];
    const rd = (fn, off = o) => buf[`read${fn}${le ? 'LE' : 'BE'}`](off);
    if (type === 3) vals.push(rd('UInt16'));
    else if (type === 4 || type === 13) vals.push(rd('UInt32'));
    else if (type === 6) vals.push(buf.readInt8(o));
    else if (type === 8) vals.push(rd('Int16'));
    else if (type === 9) vals.push(rd('Int32'));
    else if (type === 11) vals.push(+rd('Float').toPrecision(6));
    else if (type === 12) vals.push(+rd('Double').toPrecision(10));
    else {
      const n = rd(type === 5 ? 'UInt32' : 'Int32');
      const d = rd(type === 5 ? 'UInt32' : 'Int32', o + 4);
      vals.push(d && Number.isInteger(n / d) ? n / d : n === 1 || !d ? `${n}/${d}` : +(n / d).toFixed(4));
    }
  }
  let out = vals.join(' ') + (count > 8 ? ` … (${count} values)` : '');
  if (u.lexemeOf(t) === 'Orientation' && ORIENTATION[vals[0]]) out += ` (${ORIENTATION[vals[0]]})`;
  return out;
}
function jpegSegment(u, t) {
  const s = u.src;
  const p = u.offsetOf(t);
  const name = u.lexemeOf(t);
  const c = (k) => (k < s.length ? s.charCodeAt(k) : 0);
  const q = p + 4;
  const e = Math.min(s.length, p + 2 + ((c(p + 2) << 8) | c(p + 3)));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const sof = /^SOF(\d+)$/.exec(name);
  if (sof) {
    const kind = SOF_KIND[+sof[1] % 4];
    return `${name} (${+sof[1] > 8 ? 'arithmetic, ' : ''}${kind}): ${(c(q + 3) << 8) | c(q + 4)}×${(c(q + 1) << 8) | c(q + 2)}, ${plural(c(q + 5), 'component')}, ${c(q)}-bit`;
  }
  if (name === 'DQT' || name === 'DHT') {
    let n = 0;
    for (let k = q; k < e; n++) {
      if (name === 'DQT') k += 1 + 64 * (c(k) >> 4 ? 2 : 1);
      else { let sum = 0; for (let i = 1; i <= 16; i++) sum += c(k + i); k += 17 + sum; }
    }
    return `${name}: ${plural(n, 'table')}`;
  }
  if (name === 'SOS') return `SOS: ${plural(c(q), 'component')}, ${plural(Math.max(0, u.offsetOf(u.linkOf(t)) - e), 'byte')} of scan data`;
  if (name === 'DRI') return `DRI: every ${plural((c(q) << 8) | c(q + 1), 'MCU')}`;
  if (name === 'COM') {
    const v = Buffer.from(s.slice(q, e), 'latin1').toString('utf8');
    return `COM: ${JSON.stringify(v.length > 60 ? v.slice(0, 60) + '…' : v)}`;
  }
  const id = u.classOf(t + 1) === KLASS.STRING ? ` ${JSON.stringify(u.lexemeOf(t + 1).replace(/\0+$/, ''))}` : '';
  return `${name}${id}: ${plural(Math.max(0, e - q), 'byte')}`;
}
// --report for jpeg / tiff: the images (the top-level ones, and those inside
// a TIFF block: thumbnails, raw previews), the first image's segments, the
// directories and their entry counts, and the entries of the first TIFF
// block a photo is usually asked about: camera, Orientation (what a viewer
// rotates by), when, how big, where
const MAIN_DIRS = new Set(['IFD0', 'ExifIFD', 'GPS', 'Interop']);
const IMAGE_FACTS = ['Make', 'Model', 'Orientation', 'DateTimeOriginal', 'DateTime', 'ImageWidth', 'ImageLength',
  'PixelXDimension', 'PixelYDimension', 'GPSLatitudeRef', 'GPSLatitude', 'GPSLongitudeRef', 'GPSLongitude'];
function imageSummary(u, lang) {
  const bases = tiffBases(u);
  const images = [];
  const ifds = [];
  const facts = new Map();
  const segs = new Map();
  const openAt = [];                                             // the image opened at each depth
  let ifd = null;
  let trailing = 0;
  let tops = 0;
  for (let t = 0; t < u.length; t++) {
    const klass = u.classOf(t);
    const tag = u.tagOf(t);
    const lex = u.lexemeOf(t);
    const d = u.depthOf(t);
    if (klass === KLASS.TEXT && d === 0 && t > 0) trailing += lex.length;
    if (klass !== KLASS.TAG) continue;
    if (tag === 0x7B && lex === 'image') {
      openAt[d] = { inside: bases[t] >= 0, size: '' };
      images.push(openAt[d]);
      if (d === 0) tops++;
      continue;
    }
    if (tag === 0x7B && JPEG_SEGMENT.test(lex)) {
      const img = openAt[d - 1];
      if (img && !img.size && /^SOF/.test(lex)) img.size = jpegSegment(u, t).replace(/^SOF\d+ \((.*)\): (.*)$/, '$2, $1');
      if (tops === 1 && d === 1) segs.set(lex, (segs.get(lex) || 0) + 1);
      continue;
    }
    if (tag === 0x7B && lex !== 'tiff' && bases[t] >= 0) { ifd = { name: lex, n: 0, end: u.linkOf(t) }; ifds.push(ifd); continue; }
    if (tag === 0x2F && ifd && t < ifd.end) {
      ifd.n++;
      // the main image's facts come from its own directories; IFD1 (the
      // thumbnail) or a SubIFD may carry an Orientation of its own, which
      // says nothing about the main image — shown apart, named for its directory
      const main = MAIN_DIRS.has(ifd.name);
      const key = main ? lex : `${ifd.name} ${lex}`;
      if (IMAGE_FACTS.includes(lex) && (main || lex === 'Orientation') && !facts.has(key) && !ifds[0].done) {
        facts.set(key, exifValue(u, t, bases[t]) + (main ? '' : ` (${ifd.name === 'IFD1' ? 'the thumbnail' : ifd.name}'s, not the main image's)`));
      }
    }
    if (tag === 0x7E && lex === 'tiff' && ifds.length) ifds[0].done = true;    // the first block's facts only
  }
  const out = [`${lang}:`];
  if (lang === 'jpeg') {
    const top = images.filter((i) => !i.inside);
    out.push(`  images: ${top.length} (${top.map((i) => i.size || 'no frame header').join('; ') || 'none'})`);
    if (images.length > top.length) out.push(`  inside the EXIF block: ${images.length - top.length} (thumbnail or preview)`);
    out.push(`  segments: ${[...segs].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
  } else if (images.length) out.push(`  images inside: ${images.length} (thumbnail or preview)`);
  out.push(`  directories: ${ifds.map((i) => `${i.name} ${i.n}`).join(', ') || 'none'}`);
  // a thumbnail's Orientation is worth a line only when it disagrees with
  // the main image's (or the main image has none)
  const mainOrientation = (facts.get('Orientation') || '').split(' (')[0];
  for (const [k, v] of facts) {
    if (k.endsWith(' Orientation') && v.split(' (')[0] === mainOrientation) continue;
    out.push(`  ${k}: ${v}`);
  }
  if (lang === 'jpeg') out.push(`  bytes outside any image: ${trailing}`);
  return out;
}

// png: a chunk on one line — `IHDR: 8×8, 8-bit RGB`, `tEXt "Software":
// "…"` (zTXt inflated, iTXt in UTF-8), `tIME: 2026-12-01 10:30:00`
const PNG_COLOR = { 0: ['greyscale', 1], 2: ['RGB', 3], 3: ['palette', 1], 4: ['greyscale + alpha', 2], 6: ['RGBA', 4] };
function pngData(u, t) {
  const p = u.offsetOf(t);
  const s = u.src;
  const n = ((s.charCodeAt(p) << 24) >>> 0) + (s.charCodeAt(p + 1) << 16) + (s.charCodeAt(p + 2) << 8) + s.charCodeAt(p + 3);
  return Buffer.from(s.substr(p + 8, n), 'latin1');
}
function pngText(type, d) {
  const z = d.indexOf(0);
  const key = d.subarray(0, z).toString('latin1');
  let v;
  try {
    if (type === 'tEXt') v = d.subarray(z + 1).toString('latin1');
    else if (type === 'zTXt') v = inflateSync(d.subarray(z + 2)).toString('latin1');
    else {
      const l = d.indexOf(0, z + 3);
      const k = d.indexOf(0, l + 1);
      const body = d.subarray(k + 1);
      v = (d[z + 1] ? inflateSync(body) : body).toString('utf8');
    }
  } catch { v = '<does not inflate>'; }
  return [key, v];
}
function pngChunk(u, t) {
  const type = u.lexemeOf(t);
  const d = pngData(u, t);
  const q = (v) => JSON.stringify(v.length > 60 ? v.slice(0, 60) + '…' : v);
  if (type === 'IHDR' && d.length >= 13) {
    const [kind] = PNG_COLOR[d[9]] ?? [`color type ${d[9]}`];
    return `IHDR: ${d.readUInt32BE(0)}×${d.readUInt32BE(4)}, ${d[8]}-bit ${kind}${d[12] ? ', interlaced' : ''}`;
  }
  if (type === 'PLTE') return `PLTE: ${Math.floor(d.length / 3)} colors`;
  if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') { const [k, v] = pngText(type, d); return `${type} ${JSON.stringify(k)}: ${q(v)}`; }
  if (type === 'tIME' && d.length >= 7) {
    const z2 = (n) => String(n).padStart(2, '0');
    return `tIME: ${d.readUInt16BE(0)}-${z2(d[2])}-${z2(d[3])} ${z2(d[4])}:${z2(d[5])}:${z2(d[6])}`;
  }
  if (type === 'pHYs' && d.length >= 9) return `pHYs: ${d.readUInt32BE(0)}×${d.readUInt32BE(4)} per ${d[8] === 1 ? 'metre' : 'unit'}`;
  if (type === 'gAMA' && d.length >= 4) return `gAMA: ${d.readUInt32BE(0) / 100000}`;
  if (type === 'IEND') return 'IEND';
  return `${type}: ${d.length} byte${d.length === 1 ? '' : 's'}`;
}
// --report for png: every chunk's CRC-32 (over its type and data), the
// IDAT stream inflated and, when not interlaced, its size against what IHDR
// says it holds (a filter byte per row, then the row's bytes)
function pngCheck(u) {
  const s = u.src;
  const findings = [];
  const counts = new Map();
  const texts = [];
  let ok = 0;
  let bad = 0;
  let size = '';
  let ihdr = null;
  const idat = [];
  let idatAt = 0;
  for (let t = 0; t < u.length; t++) {
    if (u.depthOf(t) !== 1 || u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B) continue;
    const type = u.lexemeOf(t);
    const p = u.offsetOf(t);
    const d = pngData(u, t);
    counts.set(type, (counts.get(type) || 0) + 1);
    if (p + 12 + d.length <= s.length) {
      const want = ((s.charCodeAt(p + 8 + d.length) << 24) >>> 0) + (s.charCodeAt(p + 9 + d.length) << 16) + (s.charCodeAt(p + 10 + d.length) << 8) + s.charCodeAt(p + 11 + d.length);
      if (crc32(s.substr(p + 4, 4 + d.length)) === want) ok++;     // a bad one is the tokenizer's finding
      else bad++;
    }
    if (type === 'IHDR' && d.length >= 13 && !ihdr) { ihdr = d; size = pngChunk(u, t).slice(6); }
    if (type === 'IDAT') { if (!idat.length) idatAt = p; idat.push(d); }
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') { const [k, v] = pngText(type, d); texts.push(`${k}: ${JSON.stringify(v.length > 60 ? v.slice(0, 60) + '…' : v)}`); }
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const lines = [`  image: ${size || 'no IHDR'}`, `  chunks: ${[...counts].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
    `  CRC-32: ${ok} ok, ${bad} bad, ${total - ok - bad} cut off`];
  if (idat.length) {
    const z = Buffer.concat(idat);
    let line = `  image data: ${idat.length} IDAT, ${z.length} bytes`;
    try {
      const raw = inflateSync(z);
      line += `, inflates to ${raw.length}`;
      if (ihdr && !ihdr[12] && PNG_COLOR[ihdr[9]]) {
        const want = ihdr.readUInt32BE(4) * (1 + Math.ceil(ihdr.readUInt32BE(0) * PNG_COLOR[ihdr[9]][1] * ihdr[8] / 8));
        line += ` (IHDR says ${want})`;
        if (raw.length !== want) findings.push({ kind: 'image-data-size', char: `${raw.length} / ${want}`, offset: idatAt });
      }
    } catch { findings.push({ kind: 'data-does-not-inflate', char: 'IDAT', offset: idatAt }); line += ', does not inflate'; }
    lines.push(line);
  }
  if (texts.length) lines.push('  text:', ...texts.map((x) => `    ${x}`));
  return { findings, lines };
}

// an image's container label: `image {`, `tiff (big-endian) {`, `IFD0 {`,
// `APP1 "Exif" {`
function imageOpener(u, t) {
  const lex = u.lexemeOf(t);
  if (lex === 'tiff') {
    const b = u.offsetOf(t);
    const order = u.src.startsWith('II', b) ? 'little-endian' : u.src.startsWith('MM', b) ? 'big-endian' : 'no byte order';
    return `tiff (${order})`;
  }
  if (lex === 'APP1') return 'APP1 "Exif"';
  return lex;
}

// the outline: an EXIF entry, a JPEG segment or a PNG chunk is one line;
// images, TIFF blocks, directories and the APP1 or eXIf holding EXIF are
// containers
function init(u) { return { bases: tiffBases(u) }; }
function line(ctx, t, s) {
  const { u, lang, bases } = ctx;
  const { klass, d, link, isOpener } = s;
  const tag = u.tagOf(t);
  const lex = u.lexemeOf(t);
  if (klass === KLASS.TAG && tag === 0x2F) {
    return { text: /^(SOI|RST\d|TEM)$/.test(lex) || bases[t] < 0 ? `${lex};` : `${lex}: ${exifValue(u, t, bases[t])}`, next: t + 1 };
  }
  if (klass === KLASS.TAG && (tag === 0x7D || tag === 0x7E)) return { text: '}', next: t + 1 };
  if (klass === KLASS.TEXT) return { text: bytesLabel(lex), next: t + 1 };
  if (klass === KLASS.STRING) return { next: t + 1 };
  if (klass !== KLASS.TAG || tag !== 0x7B) return null;
  const exifApp = lex === 'APP1' && u.classOf(t + 1) === KLASS.STRING && u.lexemeOf(t + 2) === 'tiff';
  const next = isOpener ? link + 1 : u.length;
  if (lang === 'png' && d === 1 && !(lex === 'eXIf' && u.lexemeOf(t + 1) === 'tiff')) return { text: pngChunk(u, t), next };
  if (JPEG_SEGMENT.test(lex) && !exifApp) return { text: jpegSegment(u, t), next };
  const lbl = imageOpener(u, t);
  if (isOpener && d === s.maxDepth - 1) return { text: `${lbl} { … ${link - t - 1} … }`, next: link + 1 };
  return { text: `${lbl} {${isOpener ? '' : ' …?'}`, next: t + 1 };
}

// --report: for jpeg and tiff the summary; for png also the image data
// inflated against the size IHDR gives, and the EXIF summary when there is
// an eXIf chunk
function report(u, lang) {
  if (lang !== 'png') return { lines: imageSummary(u, lang) };
  const png = pngCheck(u);
  const exif = imageSummary(u, 'png');
  const lines = ['png:', ...png.lines];
  if (!/none$/.test(exif[1])) lines.push('  EXIF (eXIf):', ...exif.slice(1).map((l) => `  ${l}`));
  return { findings: png.findings, lines };
}

const view = { binary: true, init, line, report };
export { view };
