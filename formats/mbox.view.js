// formats/mbox.view.js — how tdump shows an mbox tape: each message as the
// eml view shows one (its header fields and bodies one line each), and a
// --report on the mailbox as a whole — envelopes, their dates against the
// Date: headers, Message-IDs, mboxrd escaping — then the eml summary over
// every message. A view reads the tape, never changes it.

import { KLASS } from '../tape-defs.js';
import { envelopeDate } from './eml.js';
import { line, report as emlReport, inner as emlInner, decodeWords } from './eml.view.js';
import { short } from './eml.parts.js';

const DAY = 86400000;

// every message: its opener, closer, envelope line and top header fields
const cache = new WeakMap();
function messages(u) {
  if (cache.has(u)) return cache.get(u);
  const out = [];
  for (let t = 0; t < u.length; t++) {
    if (u.depthOf(t) !== 0 || u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B || u.lexemeOf(t) !== 'message') continue;
    const l = u.linkOf(t);
    const end = l === -1 ? u.length : l;
    const envelope = u.classOf(t + 1) === KLASS.TEXT ? u.lexemeOf(t + 1) : '';
    const headers = {};
    for (let i = t + 1; i < end; i++) {
      if (u.depthOf(i) !== 1 || u.classOf(i) !== KLASS.TAG || u.tagOf(i) !== 0x7B) continue;
      if (u.classOf(i + 1) !== KLASS.PUNCT || u.lexemeOf(i + 1) !== ':') continue;
      const hl = u.linkOf(i);
      const name = u.lexemeOf(i).toLowerCase();
      if (!(name in headers)) headers[name] = hl > i && u.classOf(hl - 1) === KLASS.TEXT ? u.lexemeOf(hl - 1).replace(/\r?\n/g, '') : '';
    }
    out.push({ t, end, at: u.offsetOf(t), envelope, date: envelopeDate(envelope), headers });
    t = end;
  }
  cache.set(u, out);
  return out;
}

const iso = (d) => d.toISOString().slice(0, 10);

// --report: the mailbox, then the eml summary over all its messages
function report(u, lang, src) {
  const ms = messages(u);
  const findings = [];
  const senders = new Map();
  let dated = 0;
  let first = null;
  let last = null;
  let withDate = 0;
  let drift = 0;
  let maxDrift = 0;
  let backwards = 0;
  let prev = null;
  const ids = new Map();
  const dups = [];
  for (const m of ms) {
    const sender = /^From (\S*)/.exec(m.envelope)?.[1] ?? '';
    senders.set(sender, (senders.get(sender) || 0) + 1);
    if (m.date) {
      dated++;
      if (!first || m.date < first) first = m.date;
      if (!last || m.date > last) last = m.date;
      if (prev && m.date < prev) backwards++;
      prev = m.date;
    }
    const hd = m.headers.date !== undefined ? new Date(m.headers.date.trim()) : null;
    if (hd && !Number.isNaN(hd.valueOf())) {
      withDate++;
      if (m.date) {
        const days = Math.abs(hd - m.date) / DAY;
        if (days > 1) { drift++; maxDrift = Math.max(maxDrift, days); }
      }
    }
    const id = (m.headers['message-id'] || '').trim();
    if (id) {
      if (ids.has(id)) dups.push({ id, m, firstAt: ids.get(id).at });
      else ids.set(id, m);
    }
  }
  for (const d of dups.slice(0, 20)) findings.push({ kind: 'mbox-message-id-duplicate', char: `${short(d.id, 80)}, first at ${d.firstAt}`, offset: d.m.at });
  if (dups.length > 20) findings.push({ kind: 'mbox-message-id-duplicate', char: `and ${dups.length - 20} more`, offset: dups[20].m.at });
  const escaped = (src.match(/^>+From /gm) || []).length;
  let blank = 0;
  for (const m of ms.slice(1)) if (/\r?\n\r?\n$/.test(src.slice(Math.max(0, m.at - 4), m.at))) blank++;
  const top = [...senders].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${JSON.stringify(k)} ${v}`).join(', ');
  const eml = emlReport(u, 'eml', src);
  return {
    findings: [...findings, ...eml.findings],
    lines: [
      'mbox:',
      `  messages: ${ms.length}`,
      `  envelope senders: ${senders.size} distinct${top ? ` (${top}${senders.size > 3 ? ', …' : ''})` : ''}`,
      `  envelope dates: ${dated} readable${first ? `, ${iso(first)} … ${iso(last)}` : ''}${backwards ? `; ${backwards} earlier than the message before` : ''}`,
      `  Date: headers: ${withDate} readable; ${drift} more than a day from their envelope${drift ? ` (at most ${Math.round(maxDrift)} days)` : ''}`,
      `  Message-IDs: ${ids.size + dups.length}, ${dups.length} duplicate${dups.length === 1 ? '' : 's'}`,
      `  '>From ' lines (mboxrd escaping): ${escaped}`,
      `  blank line before an envelope: ${blank} of ${Math.max(0, ms.length - 1)}`,
      ...eml.lines,
    ],
  };
}

// For tfind: the eml view's decoded text, each crumb ending in the message
// it belongs to (its Subject, decoded, and its envelope date)
function inner(u, src) {
  const ms = messages(u);
  const label = (m, i) => `message ${i + 1}${m.headers.subject ? ` ${JSON.stringify(short(decodeWords(m.headers.subject.trim()), 60))}` : ''}${m.date ? ` (${iso(m.date)})` : ''}`;
  const outer = (e) => {
    let lo = 0;
    let hi = ms.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ms[mid].t <= e.t) lo = mid; else hi = mid - 1; }
    return ms.length && ms[lo].t <= e.t ? [label(ms[lo], lo)] : [];
  };
  return emlInner(u, src, outer);
}

const view = { line, report, inner };
export { view, messages };
