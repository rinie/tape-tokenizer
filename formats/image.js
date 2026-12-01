// formats/image.js — the image mode: UniLexer methods (unilexer.js installs
// them on the prototype), building the tape with this._tape() like every
// other mode.

import { TAG_IMPLIED, KLASS, TAG_CLASS_XML } from '../tape-defs.js';
import { T } from '../token-tags.js';
import { reader, crc32 } from '../bytes.js';

// ── jpeg / tiff names ───────────────────────────────────────────────────────
// JPEG markers by code; TIFF field types' sizes; TIFF/EXIF tags by number
// (GPS and Interop directories number their own tags from 0).
const JPEG_MARKERS = { 0x01: 'TEM', 0xC4: 'DHT', 0xC8: 'JPG', 0xCC: 'DAC', 0xD8: 'SOI', 0xD9: 'EOI', 0xDA: 'SOS',
  0xDB: 'DQT', 0xDC: 'DNL', 0xDD: 'DRI', 0xDE: 'DHP', 0xDF: 'EXP', 0xFE: 'COM' };
const hex4 = (n) => `0x${n.toString(16).toUpperCase().padStart(4, '0')}`;
function jpegMarkerName(c) {
  if (JPEG_MARKERS[c]) return JPEG_MARKERS[c];
  if (c >= 0xC0 && c <= 0xCF) return `SOF${c - 0xC0}`;
  if (c >= 0xD0 && c <= 0xD7) return `RST${c - 0xD0}`;
  if (c >= 0xE0 && c <= 0xEF) return `APP${c - 0xE0}`;
  if (c >= 0xF0 && c <= 0xFD) return `JPG${c - 0xF0}`;
  return `0xFF${c.toString(16).toUpperCase().padStart(2, '0')}`;
}
const PNG_SIGNATURE = '\x89PNG\r\n\x1A\n';
const PNG_CRITICAL = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);
// BYTE ASCII SHORT LONG RATIONAL SBYTE UNDEFINED SSHORT SLONG SRATIONAL FLOAT DOUBLE IFD
const TIFF_TYPE_SIZE = [undefined, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const EXIF_TAGS = {
  0x00FE: 'NewSubfileType', 0x0100: 'ImageWidth', 0x0101: 'ImageLength', 0x0102: 'BitsPerSample', 0x0103: 'Compression',
  0x0106: 'PhotometricInterpretation', 0x010E: 'ImageDescription', 0x010F: 'Make', 0x0110: 'Model', 0x0111: 'StripOffsets',
  0x0112: 'Orientation', 0x0115: 'SamplesPerPixel', 0x0116: 'RowsPerStrip', 0x0117: 'StripByteCounts', 0x011A: 'XResolution',
  0x011B: 'YResolution', 0x011C: 'PlanarConfiguration', 0x0128: 'ResolutionUnit', 0x0131: 'Software', 0x0132: 'DateTime',
  0x013B: 'Artist', 0x013E: 'WhitePoint', 0x013F: 'PrimaryChromaticities', 0x0142: 'TileWidth', 0x0143: 'TileLength',
  0x0144: 'TileOffsets', 0x0145: 'TileByteCounts', 0x014A: 'SubIFDs', 0x0201: 'JPEGInterchangeFormat',
  0x0202: 'JPEGInterchangeFormatLength', 0x0211: 'YCbCrCoefficients', 0x0212: 'YCbCrSubSampling', 0x0213: 'YCbCrPositioning',
  0x0214: 'ReferenceBlackWhite', 0x02BC: 'XMP', 0x8298: 'Copyright', 0x829A: 'ExposureTime', 0x829D: 'FNumber', 0x83BB: 'IPTC',
  0x8769: 'ExifIFD', 0x8773: 'ICCProfile', 0x8822: 'ExposureProgram', 0x8825: 'GPSInfo', 0x8827: 'ISOSpeedRatings',
  0x8830: 'SensitivityType', 0x9000: 'ExifVersion', 0x9003: 'DateTimeOriginal', 0x9004: 'DateTimeDigitized',
  0x9010: 'OffsetTime', 0x9011: 'OffsetTimeOriginal', 0x9012: 'OffsetTimeDigitized', 0x9101: 'ComponentsConfiguration',
  0x9102: 'CompressedBitsPerPixel', 0x9201: 'ShutterSpeedValue', 0x9202: 'ApertureValue', 0x9203: 'BrightnessValue',
  0x9204: 'ExposureBiasValue', 0x9205: 'MaxApertureValue', 0x9206: 'SubjectDistance', 0x9207: 'MeteringMode',
  0x9208: 'LightSource', 0x9209: 'Flash', 0x920A: 'FocalLength', 0x9214: 'SubjectArea', 0x927C: 'MakerNote',
  0x9286: 'UserComment', 0x9290: 'SubSecTime', 0x9291: 'SubSecTimeOriginal', 0x9292: 'SubSecTimeDigitized',
  0xA000: 'FlashpixVersion', 0xA001: 'ColorSpace', 0xA002: 'PixelXDimension', 0xA003: 'PixelYDimension',
  0xA004: 'RelatedSoundFile', 0xA005: 'InteropIFD', 0xA20E: 'FocalPlaneXResolution', 0xA20F: 'FocalPlaneYResolution',
  0xA210: 'FocalPlaneResolutionUnit', 0xA217: 'SensingMethod', 0xA300: 'FileSource', 0xA301: 'SceneType',
  0xA401: 'CustomRendered', 0xA402: 'ExposureMode', 0xA403: 'WhiteBalance', 0xA404: 'DigitalZoomRatio',
  0xA405: 'FocalLengthIn35mmFilm', 0xA406: 'SceneCaptureType', 0xA407: 'GainControl', 0xA408: 'Contrast',
  0xA409: 'Saturation', 0xA40A: 'Sharpness', 0xA420: 'ImageUniqueID', 0xA430: 'CameraOwnerName',
  0xA431: 'BodySerialNumber', 0xA432: 'LensSpecification', 0xA433: 'LensMake', 0xA434: 'LensModel',
  0xC4A5: 'PrintIM', 0xC612: 'DNGVersion', 0xC614: 'UniqueCameraModel',
};
const GPS_TAGS = ['GPSVersionID', 'GPSLatitudeRef', 'GPSLatitude', 'GPSLongitudeRef', 'GPSLongitude', 'GPSAltitudeRef',
  'GPSAltitude', 'GPSTimeStamp', 'GPSSatellites', 'GPSStatus', 'GPSMeasureMode', 'GPSDOP', 'GPSSpeedRef', 'GPSSpeed',
  'GPSTrackRef', 'GPSTrack', 'GPSImgDirectionRef', 'GPSImgDirection', 'GPSMapDatum', 'GPSDestLatitudeRef',
  'GPSDestLatitude', 'GPSDestLongitudeRef', 'GPSDestLongitude', 'GPSDestBearingRef', 'GPSDestBearing',
  'GPSDestDistanceRef', 'GPSDestDistance', 'GPSProcessingMethod', 'GPSAreaInformation', 'GPSDateStamp', 'GPSDifferential',
  'GPSHPositioningError'];
const INTEROP_TAGS = { 1: 'InteroperabilityIndex', 2: 'InteroperabilityVersion' };
function exifTagName(tag, ifd) {
  const name = ifd === 'GPS' ? GPS_TAGS[tag] : ifd === 'Interop' ? INTEROP_TAGS[tag] : EXIF_TAGS[tag];
  return name ?? hex4(tag);
}

// ── jpeg / tiff — images and their EXIF, read as bytes (latin1) ───────────
// A JPEG is a chain of marker segments: 0xFF, a code, and (all but the
// standalone markers) a 16-bit big-endian length counting itself, then
// the payload.
//   image { … }      SOI opens it, EOI closes it (an image cut off before
//                    its EOI is left unclosed)
//   DQT ~ … ~        a segment, named for its marker (SOF0, DHT, APP1,
//                    COM, …): the tag spans the marker and the length,
//                    then the payload as TEXT — an APPn's identifier
//                    ("Exif", "JFIF", "ICC_PROFILE", XMP's namespace) a
//                    STRING before it; SOS also holds the entropy-coded
//                    scan after its header, up to the next marker
//   RST0; SOI;       standalone markers outside a scan: void
//   fill 0xFF bytes before a marker are PUNCT
// The EXIF block (APP1 "Exif\0\0") is a TIFF structure, and so is a TIFF
// file and the camera raw formats built on it (DNG, NEF, CR2, ARW, RW2…):
//   tiff ~ … ~       the 8-byte header (byte order II or MM, magic, the
//                    first directory's offset); everything up to the
//                    block's end lies inside, in byte order
//   IFD0 ~ … ~       a directory: the tag spans its entry count, each
//                    12-byte entry is a void tag named for its tag
//                    (Orientation, Make, 0xC5D8 when unknown), then the
//                    next directory's offset (PUNCT). ExifIFD, GPS,
//                    Interop and SubIFDn are reached through pointer
//                    tags, IFD1, IFD2… through the chain
//   a value longer than 4 bytes sits at an offset: PUNCT where it lies
//   (an image again when it holds one, as a raw file's preview does); the
//   thumbnail (JPEGInterchangeFormat) is an image; strips and tiles are
//   TEXT; bytes nothing points at (padding, maker-note innards) TEXT
// Offsets point anywhere, so a block's regions are collected first and
// laid down front to back. Findings: bytes before the first SOI or after
// the last EOI (an image straight after one, as in multi-picture files,
// is read as an image), bytes between segments that are no marker, a
// segment longer than its image, a bad length; in a TIFF block a bad
// header, an offset outside the block, a directory cut off, a directory
// chain that loops, regions that overlap.
//
// A PNG is its 8-byte signature, then chunks — a 4-byte big-endian
// length, a 4-letter type, the data, a CRC-32:
//   png { … }        the signature opens it, the IEND chunk's end closes
//                    it (no IEND: unclosed)
//   IHDR ~ … ~       a chunk, named for its type: the tag spans length
//                    and type, the data TEXT, the CRC PUNCT; a text
//                    chunk's keyword (tEXt, zTXt, iTXt) a STRING before
//                    its text; eXIf holds a TIFF block, read as above
// Findings: leading or trailing bytes, a chunk cut off, a type that is
// not four letters (the rest is TEXT), IHDR not first, IDAT chunks not
// consecutive, PLTE after IDAT, an unknown critical chunk, a CRC-32 that
// does not match. The image data's zlib stream is checked by its view
// (formats/image.view.js, tdump --report).
export function tokenizeJpeg(src) { return this._image(src, 'jpeg'); }
export function tokenizeTiff(src) { return this._image(src, 'tiff'); }
export function tokenizePng(src) { return this._image(src, 'png'); }
export function _image(src, kind) {
  const tp = this._tape();
  const { emit, link } = tp;
  const len = src.length;
  const found = [];
  const { b8, u16: be16, u32: be32 } = reader(src, false);
  let depth = 0;
  const text = (p, q, kind) => {
    if (q <= p) return;
    emit(0x54, KLASS.TEXT, src.slice(p, q), p, depth);
    if (kind) found.push({ kind, char: `${q - p} bytes`, offset: p });
  };
  const isJpeg = (p, end) => p + 2 < end && src.startsWith('\xFF\xD8\xFF', p);

  const tiff = (b, end) => {
    const le = src.startsWith('II', b);
    const { u16, u32 } = reader(src, le);
    const magic = u16(b + 2);
    const idx = emit(0x7B, KLASS.TAG, 'tiff', b, depth);       // spans the 8-byte header
    depth++;
    const size = end - b;
    const regions = [];
    if (size < 8 || !(le || src.startsWith('MM', b)) || ![42, 0x55, 0x4F52, 0x5352].includes(magic)) {
      found.push({ kind: magic === 43 ? 'bigtiff-not-read' : 'bad-tiff-header', offset: b });
    } else {
      const seen = new Set();
      const queue = [{ off: u32(b + 4), name: 'IFD0', from: b + 4 }];
      const inBlock = (off, n) => off >= 8 && off + n <= size;
      // the numbers an entry holds (SHORT, LONG, IFD), when they lie in the block
      const numbers = (type, count, at) => {
        const w = type === 3 ? 2 : type === 4 || type === 13 ? 4 : 0;
        if (!w || count > 100000 || at + w * count > end) return [];
        const out = [];
        for (let k = 0; k < count; k++) out.push(w === 2 ? u16(at + w * k) : u32(at + w * k));
        return out;
      };
      while (queue.length) {
        const { off, name, from } = queue.shift();
        if (seen.has(off)) { found.push({ kind: 'ifd-loop', char: name, offset: from }); continue; }
        if (!inBlock(off, 2)) { found.push({ kind: 'offset-out-of-range', char: name, offset: from }); continue; }
        seen.add(off);
        const at = b + off;
        let n = u16(at);
        let rEnd = at + 2 + 12 * n + 4;
        const cut = rEnd > end;
        if (cut) { found.push({ kind: 'ifd-cut-off', char: name, offset: at }); n = Math.floor((end - at - 2) / 12); rEnd = end; }
        regions.push({ at, end: rEnd, kind: 'ifd', name, n, cut, names: [] });
        const ifd = regions[regions.length - 1];
        const vals = new Map();
        for (let k = 0; k < n; k++) {
          const ep = at + 2 + 12 * k;
          const tag = u16(ep);
          const type = u16(ep + 2);
          const count = u32(ep + 4);
          const tname = exifTagName(tag, name);
          ifd.names.push(tname);
          const bytes = (TIFF_TYPE_SIZE[type] ?? 0) * count;
          let vAt = ep + 8;
          if (bytes > 4) {
            const vOff = u32(ep + 8);
            if (!inBlock(vOff, bytes)) { found.push({ kind: 'offset-out-of-range', char: `${name} ${tname}`, offset: ep }); continue; }
            vAt = b + vOff;
            regions.push({ at: vAt, end: vAt + bytes, kind: isJpeg(vAt, vAt + bytes) ? 'image' : 'value', name: tname });
          }
          if (name === 'GPS' || name === 'Interop') continue;
          vals.set(tag, numbers(type, count, vAt));
          const sub = tag === 0x8769 ? 'ExifIFD' : tag === 0x8825 ? 'GPS' : tag === 0xA005 ? 'Interop' : tag === 0x014A ? 'SubIFD' : '';
          if (sub) numbers(type, count, vAt).forEach((v, i) => queue.push({ off: v, name: sub === 'SubIFD' ? `SubIFD${i}` : sub, from: ep }));
        }
        // image data: the thumbnail, strips, tiles (offsets with byte counts)
        for (const [o, c, kind] of [[0x0201, 0x0202, 'thumbnail'], [0x0111, 0x0117, 'strip'], [0x0144, 0x0145, 'tile']]) {
          const offs = vals.get(o) || [];
          const lens = vals.get(c) || [];
          for (let k = 0; k < offs.length && k < lens.length; k++) {
            if (!lens[k]) continue;
            if (!inBlock(offs[k], lens[k])) { found.push({ kind: 'offset-out-of-range', char: `${name} ${kind}`, offset: at }); continue; }
            const s = b + offs[k];
            regions.push({ at: s, end: s + lens[k], kind: isJpeg(s, s + lens[k]) ? 'image' : 'data', name: kind });
          }
        }
        if (!cut) {
          const next = u32(at + 2 + 12 * n);
          const m = /^IFD(\d+)$/.exec(name);
          if (next) queue.push({ off: next, name: m ? `IFD${+m[1] + 1}` : `${name}.next`, from: at + 2 + 12 * n });
        }
      }
    }
    regions.sort((x, y) => x.at - y.at || (x.kind === 'ifd' ? -1 : y.kind === 'ifd' ? 1 : 0));
    let p = Math.min(end, b + 8);
    for (const r of regions) {
      if (r.at < p) { found.push({ kind: 'overlapping-data', char: r.name, offset: r.at }); continue; }
      text(p, r.at);
      if (r.kind === 'ifd') {
        const d = emit(0x7B, KLASS.TAG, r.name, r.at, depth);   // spans the entry count
        depth++;
        for (let k = 0; k < r.n; k++) { const v = emit(0x2F, KLASS.TAG, r.names[k], r.at + 2 + 12 * k, depth); link(v, v); }
        const q = r.at + 2 + 12 * r.n;
        if (r.cut) text(q, r.end);
        else emit(0x2B, KLASS.PUNCT, src.slice(q, q + 4), q, depth);
        depth--;
        link(d, emit(TAG_IMPLIED, KLASS.TAG, r.name, r.end, depth));
      } else if (r.kind === 'image') text(jpeg(r.at, r.end), r.end);
      else if (r.kind === 'value') emit(0x2B, KLASS.PUNCT, src.slice(r.at, r.end), r.at, depth);
      else text(r.at, r.end);
      p = r.end;
    }
    text(p, end);
    depth--;
    link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'tiff', end, depth));
  };

  // one image from its SOI at p0, within [p0, end): where it ends
  const jpeg = (p0, end) => {
    const idx = emit(0x7B, KLASS.TAG, 'image', p0, depth);     // SOI
    depth++;
    let p = p0 + 2;
    while (p < end) {
      if (b8(p) !== 0xFF) {                                    // no marker here
        let q = src.indexOf('\xFF', p);
        if (q === -1 || q > end) q = end;
        text(p, q, 'not-a-marker');
        p = q;
        continue;
      }
      let m = p;
      while (m + 1 < end && b8(m + 1) === 0xFF) m++;           // fill bytes
      if (m > p) { emit(0x2B, KLASS.PUNCT, src.slice(p, m), p, depth); p = m; }
      if (p + 1 >= end) { text(p, end, 'segment-cut-off'); break; }
      const c = b8(p + 1);
      if (c === 0x00) { text(p, p + 2, 'not-a-marker'); p += 2; continue; }
      const name = jpegMarkerName(c);
      if (c === 0xD9) {                                        // EOI closes the image
        depth--;
        link(idx, emit(0x7D, KLASS.TAG, 'image', p, depth));
        return p + 2;
      }
      if (c === 0xD8 || (c >= 0xD0 && c <= 0xD7) || c === 0x01) { const v = emit(0x2F, KLASS.TAG, name, p, depth); link(v, v); p += 2; continue; }
      const s = emit(0x7B, KLASS.TAG, name, p, depth);         // marker and length
      depth++;
      const L = be16(p + 2);
      let e = p + 2 + L;
      if (p + 4 > end) { found.push({ kind: 'segment-cut-off', char: name, offset: p }); e = end; }
      else if (L < 2) { found.push({ kind: 'bad-segment-length', char: name, offset: p }); e = p + 4; }
      else if (e > end) { found.push({ kind: 'segment-cut-off', char: name, offset: p }); e = end; }
      let q = Math.min(e, p + 4);
      if (c >= 0xE0 && c <= 0xEF) {                            // APPn: its identifier
        const z = src.indexOf('\0', q);
        if (z !== -1 && z < Math.min(e, q + 40) && /^[\x20-\x7e]+$/.test(src.slice(q, z))) {
          const exif = c === 0xE1 && z === q + 4 && src.startsWith('Exif', q);
          const ze = exif ? Math.min(e, q + 6) : z + 1;        // Exif\0 and a pad byte
          emit(T.STRING, KLASS.STRING, src.slice(q, ze), q, depth);
          q = ze;
          if (exif) { tiff(q, e); q = e; }
        }
      }
      text(q, e);
      if (c === 0xDA) {                                        // the scan: up to the next marker
        let k = e;
        for (;;) {
          k = src.indexOf('\xFF', k);
          if (k === -1 || k + 1 >= end) { k = end; break; }
          const c2 = b8(k + 1);
          if (c2 === 0x00 || (c2 >= 0xD0 && c2 <= 0xD7)) { k += 2; continue; }
          break;
        }
        text(e, k);
        e = k;
      }
      depth--;
      link(s, emit(TAG_IMPLIED, KLASS.TAG, name, e, depth));
      p = e;
    }
    depth--;                                                   // no EOI: unclosed
    return end;
  };

  // a PNG from its signature at p0: where it ends
  const png = (p0) => {
    const idx = emit(0x7B, KLASS.TAG, 'png', p0, depth);       // the signature
    depth++;
    let p = p0 + 8;
    let first = true;
    let idat = 0;                                              // 0 none yet, 1 in the run, 2 after it
    while (p < len) {
      if (p + 8 > len) { text(p, len, 'chunk-cut-off'); p = len; break; }
      const type = src.substr(p + 4, 4);
      if (!/^[A-Za-z]{4}$/.test(type)) { text(p, len, 'bad-chunk-type'); p = len; break; }
      const d = p + 8;
      const ce = d + be32(p) + 4;                                // data, then the CRC
      if (ce > len) found.push({ kind: 'chunk-cut-off', char: type, offset: p });
      else if (crc32(src.slice(p + 4, ce - 4)) !== be32(ce - 4)) found.push({ kind: 'crc-mismatch', char: type, offset: p });
      if (first && type !== 'IHDR') found.push({ kind: 'ihdr-not-first', char: type, offset: p });
      first = false;
      if (type === 'IDAT') { if (idat === 2) found.push({ kind: 'idat-not-consecutive', offset: p }); idat = 1; }
      else if (idat === 1) idat = 2;
      if (type === 'PLTE' && idat) found.push({ kind: 'plte-after-idat', offset: p });
      if (type < 'a' && !PNG_CRITICAL.has(type)) found.push({ kind: 'unknown-critical-chunk', char: type, offset: p });
      const s = emit(0x7B, KLASS.TAG, type, p, depth);         // length and type
      depth++;
      const de = Math.min(ce - 4, len);
      let q = d;
      if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {   // the keyword
        const z = src.indexOf('\0', q);
        if (z > q && z < de && z - q <= 79) { emit(T.STRING, KLASS.STRING, src.slice(q, z + 1), q, depth); q = z + 1; }
      }
      if (type === 'eXIf' && q < de) { tiff(q, de); q = de; }
      text(q, de);
      const end = Math.min(ce, len);
      if (end > de) emit(0x2B, KLASS.PUNCT, src.slice(de, end), de, depth);
      depth--;
      link(s, emit(TAG_IMPLIED, KLASS.TAG, type, end, depth));
      p = end;
      if (type === 'IEND') { depth--; link(idx, emit(0x7D, KLASS.TAG, 'png', p, depth)); return p; }
    }
    depth--;                                                   // no IEND: unclosed
    return p;
  };

  if (kind === 'tiff') tiff(0, len);
  else if (kind === 'png') {
    let p = 0;
    if (!src.startsWith(PNG_SIGNATURE)) {
      const s = src.indexOf(PNG_SIGNATURE);
      p = s === -1 ? len : s;
      text(0, p, 'leading-bytes');
    }
    if (p < len) p = png(p);
    text(p, len, 'trailing-bytes');
  } else {
    let p = 0;
    if (!isJpeg(0, len)) {
      const s = src.indexOf('\xFF\xD8\xFF');
      p = s === -1 ? len : s;
      text(0, p, 'leading-bytes');
    }
    while (p < len) {
      if (isJpeg(p, len)) { p = jpeg(p, len); continue; }
      text(p, len, 'trailing-bytes');
      p = len;
    }
  }

  const r = tp.finish(this, src, TAG_CLASS_XML, true);
  const balance = r.repairMap;
  r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  return r;
}

export { JPEG_MARKERS, TIFF_TYPE_SIZE, EXIF_TAGS, GPS_TAGS, INTEROP_TAGS, exifTagName, jpegMarkerName, PNG_SIGNATURE, PNG_CRITICAL };
