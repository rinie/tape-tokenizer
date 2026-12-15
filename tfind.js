// tfind.js — zoom into a large tape by content instead of by depth. Where
// tdump --outline answers "what's the shape at depth N", tfind answers
// "where does THIS text live, and what's the natural unit around it" —
// useful once a file (an OpenAPI spec, a Postman collection) is too big to
// peel outline-layer by outline-layer to find one thing.
//
//   node tfind.js [options] <needle> <file.json>
//
// For every token whose lexeme contains <needle>, prints:
//   - a breadcrumb: the chain of enclosing containers, innermost first,
//     each labelled by its OWN key (if it's a keyed value — the JSON/OpenAPI
//     convention: {"purchaseOrder": {...}}) or by a "name"/"title" sibling
//     (the Postman-collection convention: [{"name": "...", "request": {...}}]).
//   - the nearest enclosing "natural unit": the innermost ancestor with
//     either kind of label — printed in full, exact source text (lossless,
//     the same span-slice §13b already uses elsewhere).
// Neither convention is guessed at semantically; both are read straight off
// the tape's own key/value and sibling structure. In XML/HTML the containers
// are elements, labelled by tag name (plus #id), so the zoom is the
// innermost element around the match. A binary format zooms to its outline
// lines; a PDF is also searched inside, where its view decodes: the objects
// in object streams and the text its pages show; so is an email, MHTML or
// mbox file: the text of its quoted-printable or base64 HTML and plain
// bodies (in an mbox, named by the message they are in).

import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { KLASS, LANGS, tokenizeAs as tokenize, sourceEncoding } from './unilexer.js';
import { openSource, codecLines } from './codecs/index.js';
import { outlineView, VIEWS } from './tdump.js';
import { bytesLabel } from './bytes.js';

import { VERSION } from './version.js';

const HELP = `tape-tokenizer tfind — zoom into a tape by content, not by depth (v${VERSION})

USAGE
  node tfind.js [options] <needle> <file.json>

OPTIONS
  -i, --ignore-case   Case-insensitive substring match.
  -l, --lang <l>      Force language: ${LANGS.join(' | ')}.
                      Default: detect from the file extension (see tdump.js --help).
  -c, --context       Breadcrumb-only view: print each match's breadcrumb
                      and skip the zoomed text.
  -u, --up <n>        Zoom to the (n+1)-th labelled ancestor instead of the
                      nearest one (n >= 0, default 0) — raise it when the
                      nearest label is too narrow (e.g. zoom out from one
                      field to the example/request it belongs to).
  -w, --window <MB>   Search an mbox in windows of about this many MiB
                      (one past 512 MiB always is: 256 MiB), the hits of
                      each under a line naming its bytes and first line.
                      (A zip or tar past 512 MiB needs no window: it is
                      read by range, its members' data never read — names
                      and headers are searched.)
  -h, --help          Show this help and exit.
  -V, --version       Print version and exit.

EXIT STATUS
  0 ok (at least one match), 1 no matches, 2 usage error.
`;

function fail(msg) {
  process.stderr.write(`tfind: ${msg}\nTry 'node tfind.js --help' for usage.\n`);
  process.exit(2);
}


function nextSig(u, n, t) {
  for (let i = t; i < n; i++) if (u.classOf(i) !== KLASS.WS && u.classOf(i) !== KLASS.COMMENT) return i;
  return -1;
}
function prevSig(u, t) {
  for (let i = t; i >= 0; i--) if (u.classOf(i) !== KLASS.WS && u.classOf(i) !== KLASS.COMMENT) return i;
  return -1;
}
function stripQuotes(s) { return s.replace(/^["']|["']$/g, ''); }

// Does this object/array (open..close) have a DIRECT (same-nesting) sibling
// string key equal to one of `names`? Walks key:value pairs one level deep
// only — a nested object's OWN "name" field must never count (a Postman
// header entry has its own unrelated "name", for instance).
function directSiblingLabel(u, n, open, close, names) {
  if (u.lexemeOf(open) !== '{') return null;
  let t = nextSig(u, n, open + 1);
  while (t !== -1 && t < close) {
    if (u.classOf(t) === KLASS.BRACKET && u.lexemeOf(t) === '}') break;
    const keyTok = t;
    const key = stripQuotes(u.lexemeOf(keyTok));
    let valTok = nextSig(u, n, keyTok + 1); // ':'
    if (valTok === -1 || valTok >= close) break;
    valTok = nextSig(u, n, valTok + 1);     // value start
    if (valTok === -1 || valTok >= close) break;
    if (names.includes(key) && u.classOf(valTok) === KLASS.STRING) {
      return stripQuotes(u.lexemeOf(valTok));
    }
    let valEnd = valTok;
    if (u.classOf(valTok) === KLASS.BRACKET) valEnd = u.linkOf(valTok);
    // malformed input (a closer in value position, an unmatched opener): the
    // link is -1 or points BACKWARD — never step back, or the walk loops
    if (valEnd < valTok) break;
    t = nextSig(u, n, valEnd + 1);
    if (t !== -1 && u.lexemeOf(t) === ',') t = nextSig(u, n, t + 1);
  }
  return null;
}

// An element's label (XML/HTML): its tag name, plus '#id' when the open tag
// carries an id attribute — read off the attribute tokens that follow it.
function elementLabel(u, n, open) {
  const name = u.lexemeOf(open);
  for (let p = open + 1; p < n; p++) {
    const k = u.classOf(p);
    if (k === KLASS.TAG || k === KLASS.TEXT) break;                 // next tag / content
    if (k === KLASS.PUNCT && (u.lexemeOf(p) === '>' || u.lexemeOf(p) === '/>')) break;
    if (k === KLASS.IDENT && u.lexemeOf(p).toLowerCase() === 'id') {
      const eq = nextSig(u, n, p + 1);
      const v = eq === -1 ? -1 : nextSig(u, n, eq + 1);
      if (v !== -1 && u.lexemeOf(eq) === '=' && u.classOf(v) === KLASS.STRING) return `${name}#${stripQuotes(u.lexemeOf(v))}`;
    }
  }
  return name;
}

// Every enclosing container around token t, innermost first, each carrying
// its own label. JSON-shaped '{'/'[': the key it's the value of (JSON/OpenAPI
// convention), else a "name"/"title" sibling (Postman-collection convention),
// else null. A name-matched opener ('{' tag byte — an XML/HTML element, a
// PL/SQL block): always labelled, by its name (plus #id for an element).
function enclosers(u, n, t) {
  const chain = [];
  for (let i = t - 1; i >= 0; i--) {
    if (u.classOf(i) === KLASS.TAG) {
      if (u.tagOf(i) !== 0x7B) continue;                            // openers only
      const close = u.linkOf(i);
      if (close === -1 || close < t) continue;
      chain.push({ open: i, close, label: elementLabel(u, n, i) });
      continue;
    }
    if (u.classOf(i) !== KLASS.BRACKET) continue;
    const lex = u.lexemeOf(i);
    if (lex !== '{' && lex !== '[') continue;
    const close = u.linkOf(i);
    if (close === -1 || close < t) continue;
    let keyLabel = null;
    const colon = prevSig(u, i - 1);
    if (colon !== -1 && u.lexemeOf(colon) === ':') {
      const k = prevSig(u, colon - 1);
      if (k !== -1 && u.classOf(k) === KLASS.STRING) keyLabel = stripQuotes(u.lexemeOf(k));
    }
    const nameLabel = keyLabel ? null : directSiblingLabel(u, n, i, close, ['name', 'title']);
    chain.push({ open: i, close, label: keyLabel ?? nameLabel });
  }
  return chain;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        'ignore-case': { type: 'boolean', short: 'i' },
        lang:          { type: 'string',  short: 'l' },
        context:       { type: 'boolean', short: 'c' },
        up:            { type: 'string',  short: 'u' },
        window:        { type: 'string',  short: 'w' },
        help:          { type: 'boolean', short: 'h' },
        version:       { type: 'boolean', short: 'V' },
      },
    });
  } catch (e) { fail(e.message); }
  const { values, positionals } = parsed;
  if (values.help)    { process.stdout.write(HELP); process.exit(0); }
  if (values.version) { process.stdout.write(`${VERSION}\n`); process.exit(0); }
  if (positionals.length !== 2) fail('expected exactly <needle> <file>');
  const [needle, filePath] = positionals;

  let up = 0;
  if (values.up !== undefined) {
    up = parseInt(values.up, 10);
    if (!Number.isInteger(up) || up < 0) fail(`invalid --up '${values.up}' (expected an integer >= 0)`);
  }

  let lang = values.lang;
  if (lang && !LANGS.includes(lang)) fail(`unknown --lang '${lang}' (expected ${LANGS.join(' | ')})`);
  let window = 0;
  if (values.window !== undefined) {
    const mb = Number(values.window);
    if (!(mb > 0)) fail(`invalid --window '${values.window}' (expected megabytes > 0)`);
    window = Math.max(1, Math.round(mb * 1024 * 1024));
  }
  let source;
  try { source = openSource(filePath, lang, 'js', { window }); } catch (e) { fail(`cannot read '${filePath}'${e.tooLarge ? `: ${e.message}` : ''}`); }
  lang = source.lang;
  if (window && !source.windows) fail('--window only applies to an mbox');
  const cmp = values['ignore-case'] ? (s) => s.toLowerCase() : (s) => s;
  const target = cmp(needle);

  // an mbox read in windows: each searched as a tape of its own, its hits
  // under a line that says where the window is in the file
  let count = 0;
  const out = [];
  const ctx = {};                                               // carried from window to window
  try {
    for (const w of source.windows ? source.windows() : [{ src: source.src }]) {
      const r = search(w.src, lang, values, cmp, target, up, ctx);
      if (!r.count) continue;
      count += r.count;
      if (source.windows) out.push('', `── window ${w.index + 1}: bytes ${w.start}–${w.end} of ${source.size}, from line ${w.line} ──`);
      out.push(...r.lines);
    }
  } catch (e) { if (e.tooLarge) fail(e.message); throw e; }
  if (!count) {
    process.stdout.write(`no matches for ${JSON.stringify(needle)}\n`);
    process.exit(1);
  }
  process.stdout.write([...codecLines(source.codec), `${count} match(es) for ${JSON.stringify(needle)}`, ...out].join('\n') + '\n');
}

// the hits on one tape: { count, lines }
function search(src, lang, values, cmp, target, up, ctx) {
  const u = tokenize(src, lang);
  const binary = sourceEncoding(lang) === 'latin1';
  const view = VIEWS[lang];
  const viewCtx = view?.line ? { u, lang, view, ...(view.init ? view.init(u, lang) : {}) } : null;
  const n = u.length;

  const matches = [];
  for (let t = 0; t < n; t++) if (cmp(u.lexemeOf(t)).includes(target)) matches.push(t);
  // tapes of their own inside the file (a pdf's object streams, the text its
  // pages show): their units, matched by text
  const innerHits = [];
  for (const inner of view?.inner ? view.inner(u, src, ctx) : []) for (const unit of inner.units) if (cmp(unit.text).includes(target)) innerHits.push({ inner, unit });

  const out = [];
  for (const { inner, unit } of innerHits) {
    out.push('', `── ${inner.label}: ${unit.label} ──`);
    out.push(`breadcrumb (innermost first): ${unit.crumb}`);
    if (!values.context) out.push(`zoomed to ${unit.what}:`, '', ...unit.zoom);
  }
  for (const m of matches) {
    // newlines escaped (an HTML text token keeps its trailing '\n', and a
    // raw newline would split the header line), as tdump shows them
    // (binary data: as a string when it reads as text, else its length)
    const lex = binary ? bytesLabel(u.lexemeOf(m)) : u.lexemeOf(m).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    const shownLex = lex.length > 80 ? lex.slice(0, 80) + '…' : lex;  // a matched
    // token can be an entire raw request body (Postman stores it as ONE
    // string) — truncate the header line, the zoomed text below is unaffected
    out.push('', `── token ${m}: ${shownLex} ──`);
    const chain = enclosers(u, n, m);
    out.push('breadcrumb (innermost first): ' + (chain.map((c) => c.label ?? `#${c.open}`).join(' <- ') || '(top level)'));

    if (values.context) continue;

    let labelled = chain.filter((c) => c.label !== null);
    // a binary format: the units its view draws a line for (a pdf obj, a
    // tar member, a zip entry), not the dict or stream inside one
    if (binary && viewCtx) {
      const drawn = labelled.filter((c) => viewCtx.view.line(viewCtx, c.open, { klass: u.classOf(c.open), d: u.depthOf(c.open), link: u.linkOf(c.open), isOpener: true, maxDepth: 99, clike: true })?.text !== undefined);
      if (drawn.length) labelled = drawn;
    }
    const unit = labelled[up];
    if (!unit) {
      out.push(labelled.length
        ? `(only ${labelled.length} labelled ancestor(s) — --up ${up} goes past the root)`
        : '(no labelled ancestor found — top-level match)');
      continue;
    }
    const rank = up === 0 ? 'nearest' : `labelled ancestor #${up + 1} (0 = nearest)`;
    out.push(`zoomed to ${up === 0 ? 'the nearest labelled ancestor' : rank} ("${unit.label}", tokens ${unit.open}..${unit.close}):`, '');
    const startOff = u.offsetOf(unit.open);
    const endTok = unit.close + 1;
    let endOff = endTok < n ? u.offsetOf(endTok) : src.length;
    // an XML/HTML close tag with trailing whitespace ('</p >') is several
    // tokens: run the slice through its '>' (an implied '~' close is
    // zero-width, so the slice simply ends where the element was ended)
    const closeOff = u.offsetOf(unit.close);
    if (u.tagOf(unit.close) === 0x7D && src[closeOff] === '<' && src[endOff - 1] !== '>') {
      const gt = src.indexOf('>', closeOff);
      if (gt !== -1) endOff = gt + 1;
    }
    // a binary format: its outline lines for the unit, not raw bytes
    out.push(binary ? outlineView(src, lang, 99, { clike: true, range: [unit.open, unit.close] }) : src.slice(startOff, endOff));
  }
  return { count: matches.length + innerHits.length, lines: out };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { enclosers, directSiblingLabel };
