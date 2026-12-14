// formats/mbox.view.js — how tdump shows an mbox tape: each message as the
// eml view shows one (its header fields and bodies one line each), and a
// --report on the mailbox as a whole — envelopes, their dates against the
// Date: headers, Message-IDs, mboxrd escaping — then the eml summary over
// every message. A view reads the tape, never changes it.

import { KLASS } from '../tape-defs.js';
import { envelopeDate } from './eml.js';
import { line, innerWith, decodeWords, emlTotals, collect as emlCollect, lines as emlLines } from './eml.view.js';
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

// --report: the mailbox, then the eml summary over all its messages.
// collect() adds one tape — the whole file, or one window of a large one,
// starting on line `line` — to the totals and returns its findings;
// lines() writes the totals.
const SHOW_DUPS = 20;
function mboxTotals() {
  return {
    messages: 0, senders: new Map(), dated: 0, first: null, last: null, backwards: 0, prev: null,
    withDate: 0, drift: 0, maxDrift: 0, ids: new Map(), dups: 0, escaped: 0, blank: 0, tail: '', eml: emlTotals(),
  };
}
function collect(u, src, acc, line = 1) {
  const ms = messages(u);
  const findings = [];
  // each message's line, counted on from the one before
  let at = 0;
  let ln = line;
  const lineOf = (off) => { for (let i = src.indexOf('\n', at); i !== -1 && i < off; i = src.indexOf('\n', i + 1)) ln++; at = Math.max(at, off); return ln; };
  for (const m of ms) {
    const mline = lineOf(m.at);
    const sender = /^From (\S*)/.exec(m.envelope)?.[1] ?? '';
    acc.senders.set(sender, (acc.senders.get(sender) || 0) + 1);
    if (m.date) {
      acc.dated++;
      if (!acc.first || m.date < acc.first) acc.first = m.date;
      if (!acc.last || m.date > acc.last) acc.last = m.date;
      if (acc.prev && m.date < acc.prev) acc.backwards++;
      acc.prev = m.date;
    }
    const hd = m.headers.date !== undefined ? new Date(m.headers.date.trim()) : null;
    if (hd && !Number.isNaN(hd.valueOf())) {
      acc.withDate++;
      if (m.date) {
        const days = Math.abs(hd - m.date) / DAY;
        if (days > 1) { acc.drift++; acc.maxDrift = Math.max(acc.maxDrift, days); }
      }
    }
    const id = (m.headers['message-id'] || '').trim();
    if (id) {
      if (!acc.ids.has(id)) acc.ids.set(id, mline);
      else {
        acc.dups++;
        if (acc.dups <= SHOW_DUPS) findings.push({ kind: 'mbox-message-id-duplicate', char: `${short(id, 80)}, first on line ${acc.ids.get(id)}`, offset: m.at });
        else if (acc.dups === SHOW_DUPS + 1) findings.push({ kind: 'mbox-message-id-duplicate', char: 'and more (counted below)', offset: m.at });
      }
    }
    // a blank line before the envelope (the first of a window: the window before's end)
    const before = m.at >= 4 ? src.slice(m.at - 4, m.at) : acc.tail + src.slice(0, m.at);
    if (acc.messages > 0 && /\r?\n\r?\n$/.test(before)) acc.blank++;
    acc.messages++;
  }
  acc.tail = src.slice(-4);
  acc.escaped += (src.match(/^>+From /gm) || []).length;
  return [...findings, ...emlCollect(u, src, acc.eml)];
}
function lines(acc) {
  const top = [...acc.senders].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${JSON.stringify(k)} ${v}`).join(', ');
  return [
    'mbox:',
    `  messages: ${acc.messages}`,
    `  envelope senders: ${acc.senders.size} distinct${top ? ` (${top}${acc.senders.size > 3 ? ', …' : ''})` : ''}`,
    `  envelope dates: ${acc.dated} readable${acc.first ? `, ${iso(acc.first)} … ${iso(acc.last)}` : ''}${acc.backwards ? `; ${acc.backwards} earlier than the message before` : ''}`,
    `  Date: headers: ${acc.withDate} readable; ${acc.drift} more than a day from their envelope${acc.drift ? ` (at most ${Math.round(acc.maxDrift)} days)` : ''}`,
    `  Message-IDs: ${acc.ids.size + acc.dups}, ${acc.dups} duplicate${acc.dups === 1 ? '' : 's'}`,
    `  '>From ' lines (mboxrd escaping): ${acc.escaped}`,
    `  blank line before an envelope: ${acc.blank} of ${Math.max(0, acc.messages - 1)}`,
    ...emlLines(acc.eml),
  ];
}
function report(u, lang, src) {
  const acc = mboxTotals();
  const findings = collect(u, src, acc);
  return { findings, lines: lines(acc) };
}

// For tfind: the eml view's decoded text, each crumb ending in the message
// it belongs to (its Subject, decoded, and its envelope date). A window of
// a large mbox numbers its messages on from ctx.messages, and leaves its
// own count there for the next.
function inner(u, src, ctx = {}) {
  const ms = messages(u);
  const base = ctx.messages ?? 0;
  ctx.messages = base + ms.length;
  const label = (m, i) => `message ${base + i + 1}${m.headers.subject ? ` ${JSON.stringify(short(decodeWords(m.headers.subject.trim()), 60))}` : ''}${m.date ? ` (${iso(m.date)})` : ''}`;
  const outer = (e) => {
    let lo = 0;
    let hi = ms.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ms[mid].t <= e.t) lo = mid; else hi = mid - 1; }
    return ms.length && ms[lo].t <= e.t ? [label(ms[lo], lo)] : [];
  };
  return innerWith(u, outer);
}

const view = { line, report, inner, totals: mboxTotals, collect, lines };
export { view, messages };
