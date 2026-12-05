// codecs/pdf-filters.js — a PDF stream's data with its filters undone
// (ISO 32000-2 §7.4), for the pdf view: FlateDecode with its PNG
// predictors, ASCIIHexDecode, ASCII85Decode. Like the file codecs, kept out
// of the tokenizer: the tape holds a stream's bytes as they are in the file.

import { inflateSync } from 'node:zlib';

// undo a PNG predictor (Predictor >= 10): each row a filter byte then the row
function unpredict(data, { Predictor = 1, Columns = 1, Colors = 1, BitsPerComponent = 8 }) {
  if (Predictor === 1) return data;
  if (Predictor < 10) throw new Error(`predictor ${Predictor}`);
  const cols = Math.ceil(Columns * Colors * BitsPerComponent / 8);
  const bpp = Math.max(1, Math.ceil(Colors * BitsPerComponent / 8));
  const out = Buffer.alloc(Math.floor(data.length / (cols + 1)) * cols);
  let prev = Buffer.alloc(cols);
  for (let i = 0, r = 0; i + cols + 1 <= data.length; i += cols + 1, r += cols) {
    const f = data[i];
    for (let k = 0; k < cols; k++) {
      const a = k >= bpp ? out[r + k - bpp] : 0;
      const b = prev[k];
      const c = k >= bpp ? prev[k - bpp] : 0;
      const x = data[i + 1 + k];
      let v = x;
      if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      out[r + k] = v & 0xFF;
    }
    prev = out.subarray(r, r + cols);
  }
  return out;
}

function asciiHex(data) {
  const s = data.toString('latin1');
  const end = s.indexOf('>');
  const h = (end < 0 ? s : s.slice(0, end)).replace(/[^0-9A-Fa-f]/g, '');
  return Buffer.from(h.length % 2 ? h + '0' : h, 'hex');
}

function ascii85(data) {
  const s = data.toString('latin1').replace(/^\s*<~/, '');
  const end = s.indexOf('~>');
  const body = (end < 0 ? s : s.slice(0, end)).replace(/[\0\t\n\f\r ]/g, '');
  const out = [];
  let group = [];
  const flush = (n) => {
    let v = 0;
    for (let k = 0; k < 5; k++) v = v * 85 + (k < group.length ? group[k] : 84);
    for (let k = 0; k < n; k++) out.push((v >>> (24 - 8 * k)) & 0xFF);
    group = [];
  };
  for (const ch of body) {
    if (ch === 'z' && !group.length) { out.push(0, 0, 0, 0); continue; }
    const c = ch.charCodeAt(0) - 33;
    if (c < 0 || c > 84) throw new Error('bad ASCII85 data');
    group.push(c);
    if (group.length === 5) flush(4);
  }
  if (group.length) flush(group.length - 1);
  return Buffer.from(out);
}

// data (a Buffer of the stream's bytes) through filters (names, first
// applied first) with parms (one plain object per filter, or nothing);
// an unknown filter or damaged data throws, with the filter in the message
function decodeStream(data, filters = [], parms = []) {
  filters.forEach((f, i) => {
    const p = parms[i] || {};
    if (f === 'FlateDecode' || f === 'Fl') data = unpredict(inflateSync(data), p);
    else if (f === 'ASCIIHexDecode' || f === 'AHx') data = asciiHex(data);
    else if (f === 'ASCII85Decode' || f === 'A85') data = ascii85(data);
    else throw new Error(`filter ${f}`);
  });
  return data;
}

export { decodeStream };
