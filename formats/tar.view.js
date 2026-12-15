// formats/tar.view.js — how tdump shows a tar tape: each header as one
// outline line, with the name and size the member really gets (the
// tokenizer resolved pax and GNU extensions once, on the result's `tar`),
// and a --report summary. A view reads the tape, never changes it.

import { KLASS } from '../tape-defs.js';
import { bytesLabel } from '../bytes.js';

const text = (s) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(s, 'latin1')); } catch { return s; } };
const q = (s, max = 80) => { const t = text(s); return JSON.stringify(t.length > max ? t.slice(0, max) + '…' : t); };
const octal = (m) => (m === undefined ? '' : m.toString(8).padStart(4, '0'));
const when = (t) => (t === undefined || !Number.isFinite(t) || Math.abs(t) > 8.64e12 ? '' : new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' '));

// `file "data/totals.csv": 520 bytes, 0644, 2026-12-01 10:00`,
// `symlink "latest" → "data/totals.csv"`, `pax: path="…", mtime="…"`
function tarLabel(h) {
  switch (h.kind) {
    case 'pax': case 'pax-global':
      return `${h.kind}: ${(h.records || []).map((r) => `${text(r.key)}=${q(r.value, 60)}`).join(', ')}`;
    case 'longname': case 'longlink': case 'oldlongname':
      return `${h.kind}: ${q(h.value ?? '')}`;
    case 'symlink': case 'hardlink':
      return `${h.kind} ${q(h.name)} → ${q(h.linkname)}`;
    case 'chardev': case 'blockdev':
      return `${h.kind} ${q(h.name)}: ${h.devmajor ?? 0},${h.devminor ?? 0}`;
    case 'dir': case 'fifo':
      return `${h.kind} ${q(h.name)}${h.mode !== undefined ? `: ${octal(h.mode)}` : ''}`;
    default:
      return `${h.kind} ${q(h.name)}: ${[`${h.size} byte${h.size === 1 ? "" : "s"}`, octal(h.mode), when(h.mtime)].filter(Boolean).join(', ')}`;
  }
}

function init(u) { return { headers: u.tar ? u.tar.headers : new Map() }; }
function line(ctx, t, s) {
  const { u } = ctx;
  if (s.klass === KLASS.TAG && u.tagOf(t) === 0x7B && s.isOpener && u.lexemeOf(t) !== 'tar') {
    const h = ctx.headers.get(u.offsetOf(t));
    if (h) return { text: tarLabel(h), next: s.link + 1 };
  }
  if (s.klass === KLASS.TEXT) { const x = u.extentOf(t); return { text: x ? `<${x[1] - x[0]} bytes>` : bytesLabel(u.lexemeOf(t)), next: t + 1 }; }
  return null;
}

// --report: the format, members by kind, extension headers, data, the end
function report(u) {
  const { headers, families, end, padding } = u.tar;
  const kinds = new Map();
  const exts = new Map();
  const keys = new Map();
  let files = 0;
  let bytes = 0;
  const EXT = new Set(['pax', 'pax-global', 'longname', 'longlink']);
  for (const h of headers.values()) {
    const m = EXT.has(h.kind) ? exts : kinds;
    m.set(h.kind, (m.get(h.kind) || 0) + 1);
    if (h.kind === 'file') { files++; bytes += h.size; }
    for (const r of h.records || []) keys.set(r.key, (keys.get(r.key) || 0) + 1);
  }
  const list = (m) => [...m].map(([k, v]) => `${k} ${v}`).join(', ');
  const members = [...kinds.values()].reduce((a, b) => a + b, 0);
  const fam = families.size ? [...families].join(' + ') : 'v7';
  const pax = exts.has('pax') || exts.has('pax-global');
  return {
    lines: [
      'tar:',
      `  format: ${fam}${pax ? ' (pax)' : ''}${families.size > 1 ? ' — mixed' : ''}`,
      `  members: ${members}${members ? ` (${list(kinds)})` : ''}; extension headers: ${exts.size ? list(exts) : 'none'}`,
      `  data: ${bytes} bytes in ${files} file${files === 1 ? '' : 's'}`,
      ...(keys.size ? [`  pax keywords: ${[...keys].map(([k, v]) => `${text(k)} ${v}`).join(', ')}`] : []),
      `  end: ${end >= 0 ? `two zero blocks at ${end}${padding ? `, then ${padding} bytes of record padding` : ''}` : 'none'}`,
    ],
  };
}

const view = { binary: true, init, line, report };
export { view };
