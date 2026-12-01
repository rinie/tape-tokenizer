// tdump.js — token dump: every token with its (pool index / value) pair, on the
// unified tape.
//
//   node tdump.js [--full | --brief | --signal] <file.js>
//
// Three views over ONE unchanged tape — this is the design answer to "would
// associating whitespace with a real token complicate the tape?": no. The tape
// stays uniform (whitespace IS a token, §13b lossless); association and
// noise-reduction are PROJECTIONS, derivable by adjacency, never stored:
//
//   --full     complete and revertible: exact lexemes (JSON-escaped), every
//              token. Concatenating the value column reproduces the source
//              byte-for-byte (verified in the footer).
//   --brief    the signal with quiet whitespace (default): ws is rendered in a
//              compact indent-aware notation — see below.
//   --signal   no trivia at all: significant tokens only.
//
// Brief whitespace notation. The dump first detects the file's INDENT UNIT
// (tabs, or the most common space-step — 2, 4, …) and reports it once in the
// header. Each ws token then renders as:
//
//   ' '          one inter-token space (the overwhelmingly common case)
//   ' '(n)       n spaces on one line          \t / \t(n)   tabs likewise
//   \n           newline, SAME indent level as the previous line — quiet
//   +\n  -\n     newline, indent one UNIT deeper / shallower. The sign LEADS
//   +2\n -3\n    (diff convention): scanning the column, a change jumps out at
//                the first glyph while quiet \n rows don't.
//   \n(k)        k consecutive newlines (blank lines); with a change: +\n(2)
//   …' '(n)      an OFF-UNIT indent (not a whole number of units) is shown
//                explicitly — that deviation is worth seeing.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { KLASS, KLASS_NAME, LANGS, langOfPath, tokenizeAs as tokenize, sourceEncoding } from './unilexer.js';

import { VERSION } from './version.js';

const HELP = `tape-tokenizer tdump — token dump with pool index/value pairs (v${VERSION})

USAGE
  node tdump.js [options] <file.js>
  node tdump.js [options] -          (read from stdin)

OPTIONS
      --full       Lossless view: every token, exact source text (JSON-escaped).
                   The value column concatenates back to the original source.
      --brief      Default. Bare values (the class column already implies the
                   kind — quotes would be noise); whitespace as compact indent
                   deltas (+\\n, -\\n, +2\\n — sign first), quiet when unchanged.
      --signal     Significant tokens only — no whitespace, no comments.
  -o, --outline <n>  Breadth-first view, folded at depth n (n >= 1): tokens at
                   depth < n print; a matched span starting at depth n-1 folds
                   to one line (\`{ … 12 … }\`) via its link. Trivia and bare
                   punct (: , ;) are always dropped, and so are XML/HTML
                   attributes. Raise n to peel a layer.
      --clike      With --outline, XML/HTML in a C-like layout: the name
                   before the brace and a bare close (book { … }), an empty
                   element as a statement (br;), text as a quoted string.
                   An element whose HTML end tag was omitted opens and
                   closes with ~ (li ~ … ~), so every { has its }. Text
                   drops trailing line-break whitespace and is shown with
                   character references decoded (&amp; -> &), except in
                   HTML <script>/<style>. qmd uses the same layout
                   (h2 ~ … ~ for ## or an --- underline, div.callout-note { … }, div[layout-ncol] { … }
                   for ::: {layout-ncol=2}, cell.r { … },
                   raw.html { … } for a {=html} block, div { … } for an
                   HTML <div> block,
                   ul ~ li ~ … ~ ~, ol ~ … ~ also for a. iv. (1) #. (@),
                   dl ~ dt ~ … ~ dd ~ … ~ ~,
                   blockquote ~ … ~, fn.id ~ … ~,
                   code ~ … ~ for indented code), pipe, grid, simple and
                   multiline tables as
                   [ rows [ cells ] ] and a ': caption' after one as
                   caption ~ … ~, | lines as lineblock ~ … ~,
                   text undecoded. ics: VEVENT { … } for BEGIN/END, each
                   property one line — name and parameters as written,
                   then the value (DTSTART;TZID="…": "20261207T093000"),
                   folded lines joined, \\n \\, \\; escapes decoded.
                   eml: each header field one line (Subject: "…", encoded
                   words =?UTF-8?Q?…?= decoded), multipart/mixed { … }
                   closed by its --boundary-- line, part ~ … ~ for each
                   part, message/rfc822 ~ … ~ for a forwarded mail, and a
                   body as one line: text/plain: "…" (quoted-printable
                   decoded) or text/csv "totals.csv": base64, 26 bytes.
                   zip (read as bytes): each local entry one line
                   (entry "data/totals.csv": deflate, 33 → 520 bytes),
                   directory { file "…": …, @ offset } closed by the
                   end record, other bytes as a string or <N bytes>.
                   jpeg / tiff (read as bytes): image { … } from SOI to
                   EOI, each segment one line (SOF0 (baseline): 4000×3000,
                   3 components, 8-bit), APP1 "Exif" { tiff (big-endian)
                   { IFD0 { … } } }, each EXIF entry one line with its
                   value (Orientation: 6 (rotate 90 CW)), the thumbnail
                   an image again. png: png { … } with each chunk one line
                   (IHDR: 8×8, 8-bit RGB; tEXt "Software": "…"; tIME:
                   …), eXIf { tiff { … } } like EXIF in a JPEG.
  -r, --report     Is the file whole, and what is wrong with it: the
                   lossless check and every finding with its line
                   (unclosed/orphan tags and brackets; ics also LF-only
                   line ends, a fold that splits a character, UTF-8 read
                   as Latin-1 upstream, a line without ':'; eml also a
                   multipart with no close delimiter, no or an unused
                   boundary, a bad header line, lines over 998 octets;
                   zip, by byte offset: a directory offset that is not a
                   local header, an entry the directory does not list,
                   names or sizes that differ, a wrong entry count,
                   leading, unaccounted or trailing bytes, data or a
                   record cut off, no end record, offsets shifted by a
                   stub, and a CRC-32 that does not match the data;
                   jpeg / tiff, by byte offset: leading or trailing bytes,
                   bytes that are no marker, a segment cut off or with a
                   bad length, a bad TIFF header, an offset outside the
                   EXIF block, a directory cut off or reached twice,
                   overlapping data; png also a chunk cut off or of a bad
                   type, IHDR not first, IDAT chunks not consecutive, PLTE
                   after IDAT, an unknown critical chunk, a CRC-32 that
                   does not match, image data that does not inflate or
                   is not the size IHDR says).
                   For ics also a summary: components, properties, folds
                   (continued with a space or a tab), line ends, the
                   longest line; for eml: header fields, bodies by type,
                   multipart nesting, attachments, line ends; for zip:
                   entries by method, sizes, CRCs checked; for jpeg /
                   tiff: images and their sizes, segments, directories,
                   camera, Orientation, dates, GPS; for png: size, chunks,
                   CRCs, image data, text chunks, EXIF.
  -l, --lang <l>   Force language: js | xml | html | rust | sql | py | yaml |
                   json5 | qmd | ics | eml | zip | jpeg | tiff | png. Default: detect from the
                   file extension (.xml/.svg -> xml, .html/.htm -> html,
                   .rs -> rust, .sql/.pks/.pkb -> sql [Oracle], .py -> py,
                   .yaml/.yml -> yaml, .json/.json5/.jsonc -> json5,
                   .qmd -> qmd [Quarto block structure],
                   .ics/.vcf -> ics [iCalendar, vCard],
                   .eml/.mht/.mhtml -> eml [MIME email],
                   .zip/.jar/.docx/.xlsx/.pptx/.odt/.ods/.odp/.epub ->
                   zip, .jpg/.jpeg/.jfif -> jpeg, .tif/.tiff and TIFF-based
                   raw files (.dng/.nef/.cr2/.arw/.rw2/.orf/.pef) -> tiff,
                   .png/.apng -> png, else js).
  -h, --help       Show this help and exit.
  -V, --version    Print version and exit.

COLUMNS
  [tape index] tag-char class#poolIndex value

  The tag char is the mnemonic for the STRUCTURAL role, not the surface syntax:
  keywords whisper lowercase, literals shout uppercase, brackets are literal —
  and in XML mode an open tag is { and a close tag is }, with the tag NAME as
  the value (interned: <book> and </book> share the same pool slot). A
  complete tag (<br/>, an HTML void <br>) is /. In HTML mode an omitted
  optional end tag (</p>, </li>, </td>, </body>) shows as a zero-width ~.
  Interned classes (ws, ident, keyword, op, punct, bracket, tag) reuse pool
  slots; literal classes (string, number, comment, text, …) get one slot per
  occurrence.
`;

function fail(msg) {
  process.stderr.write(`tdump: ${msg}\nTry 'node tdump.js --help' for usage.\n`);
  process.exit(2);
}

// ── indent unit detection ─────────────────────────────────────────────────────
// Look at the leading whitespace of non-blank lines. Tabs win if present;
// otherwise the most common positive step between consecutive indent widths.
function detectIndentUnit(src) {
  const lines = src.split('\n');
  let sawTab = false;
  const widths = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = line.match(/^[ \t]*/)[0];
    if (m.includes('\t')) sawTab = true;
    widths.push(m.replace(/\t/g, '    ').length);   // tab≈4 just for stepping
  }
  if (sawTab) return { kind: 'tab', width: 1, label: '\\t (tabs)' };
  const steps = new Map();
  for (let i = 1; i < widths.length; i++) {
    const d = Math.abs(widths[i] - widths[i - 1]);
    if (d > 0) steps.set(d, (steps.get(d) || 0) + 1);
  }
  let best = 0; let bestCount = 0;
  for (const [d, c] of steps) if (c > bestCount || (c === bestCount && d < best)) { best = d; bestCount = c; }
  const width = best || 2;
  return { kind: 'space', width, label: `${width} spaces` };
}

// Newlines inside a token's value display as the 2-char escape — only the
// newline TOKEN (0x10) and the ghost ever produce real line breaks.
function escapeNl(s) {
  return s.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

// Sign-first delta string ('' when unchanged)
function deltaSign(delta) {
  if (delta === 0) return '';
  if (delta === 1) return '+';
  if (delta === -1) return '-';
  return `${delta > 0 ? '+' : ''}${delta}`;
}

// Indent width of an intra-line ws lexeme, in units; offUnit if not whole.
function measureIndent(lexeme, unit) {
  if (unit.kind === 'tab') {
    return { units: (lexeme.match(/\t/g) || []).length, offUnit: /[^\t]/.test(lexeme) };
  }
  const cols = lexeme.replace(/\t/g, ' '.repeat(4)).length;
  return { units: Math.floor(cols / unit.width), offUnit: cols % unit.width !== 0 || /\t/.test(lexeme) };
}

// Render one ws token in the brief notation. Newlines are their OWN tokens
// (TAG_NL, byte 0x10) since the newline-token change; the indent that follows
// is a separate ws token, and the level delta renders on whichever token ends
// the line transition:
//   \n / \n(k)    the newline(s); carries the delta itself ONLY when the new
//                 line has zero indent (no indent token follows)
//   + / - / +2    the following indent token: level change, sign first
//   =             the following indent token: level unchanged — quiet
//   ' ' ' '(n)    mid-line spacing, as before
// `state` carries {units, afterNl} across calls; `next` is the next token's
// {isIntraWs} for the zero-indent case.
function briefWs(lexeme, unit, state, isNl, nextIsIntraWs) {
  if (isNl) {
    const k = (lexeme.match(/\n/g) || []).length || lexeme.length;
    let out = k === 1 ? '\\n' : `\\n(${k})`;
    state.afterNl = true;
    if (!nextIsIntraWs) {                       // zero-indent line: delta lands here
      const sign = deltaSign(0 - state.units);
      out = sign + out;
      state.units = 0;
      state.afterNl = false;
    }
    return out;
  }
  if (state.afterNl) {                          // this token IS the line's indent
    state.afterNl = false;
    const { units, offUnit } = measureIndent(lexeme, unit);
    const sign = deltaSign(units - state.units);
    state.units = units;
    if (offUnit) return `${sign || '='} ${JSON.stringify(lexeme)}`;   // deviation: show it
    return sign || '=';
  }
  // mid-line spacing
  if (/^ +$/.test(lexeme)) return lexeme.length === 1 ? "' '" : `' '(${lexeme.length})`;
  if (/^\t+$/.test(lexeme)) return lexeme.length === 1 ? '\\t' : `\\t(${lexeme.length})`;
  return JSON.stringify(lexeme);                // mixed — explicit
}


// The breadth-first viewer (mirrors scan.js's toOutline for the older tape,
// generalised across unilexer's THREE bracket families — char-matched,
// name-matched, indentation — via one uniform test: a token is an OPENER iff
// it links FORWARD (link > its own index). No per-family byte lists needed.
// Tokens at depth >= maxDepth are folded: a matched opener sitting exactly at
// the fold boundary collapses its whole span to one line (`{ … 12 … }`) via
// its link, O(1) per fold — unmatched openers are never folded (never guess
// a missing close; they print open with a trailing `…?`, same as repairMap).
// Trivia (ws/comment) and bare structural punct (: , ;) are always dropped —
// pure separator noise once indentation already shows the nesting. So are
// XML/HTML attributes: an outline is the element tree, and `name = "value"`
// rows under every tag drown it (they stay on the tape; the dump modes show
// them).
function outlineLabel(u, t) {
  const klass = u.classOf(t);
  if (klass === KLASS.BRACKET) return u.mnemonicOf(t);
  const mnem = u.mnemonicOf(t);
  let lex = escapeNl(u.lexemeOf(t));
  if (lex.length > 60) lex = lex.slice(0, 60) + '…';
  return (!lex || lex === mnem) ? mnem : `${mnem} ${lex}`;
}

// After a start tag token, the index past its attributes: an element whose
// tag has attributes is the name token, then attribute tokens (names, '=',
// quoted values, whitespace), then a '>' or '/>' PUNCT — a tag without
// attributes carries its '>' itself, and the next token is already content.
function skipAttributes(u, n, t) {
  let j = t + 1;
  while (j < n) {
    const k = u.classOf(j);
    if (k === KLASS.TAG || k === KLASS.TEXT || k === KLASS.COMMENT || k === KLASS.DECL) return j;
    if (k === KLASS.PUNCT && (u.lexemeOf(j) === '>' || u.lexemeOf(j) === '/>')) return j + 1;
    j++;
  }
  return j;
}

// --clike: XML/HTML in a C-like layout — the name BEFORE the brace and a bare
// closing brace (`book {` … `}`), an element with no content as a statement
// (`br;`), text as a string literal. An element whose HTML end tag was
// omitted opens AND closes with `~` (`li ~` … `~`): braces always match, and
// the view never claims a close that is not in the source. Everything else
// (declarations, other languages) is unchanged.
// the lines of s less their common indent (blank lines don't count): a
// code body fenced inside a list item shows from its fence's column. col
// is the column s starts at — an indented code body's text starts after
// its first line's indent, which still counts
function dedent(s, col = 0) {
  const lines = s.split('\n');
  lines[0] = ' '.repeat(col) + lines[0];
  const inds = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)[0].length);
  const n = inds.length ? Math.min(...inds) : 0;
  return lines.map((l) => l.slice(Math.min(n, /^[ \t]*/.exec(l)[0].length))).join('\n');
}

function clikeLabel(u, t, unmatched, html = false, decode = true, unindent = false) {
  const tag = u.tagOf(t);
  const lex = u.lexemeOf(t);
  if (u.classOf(t) === KLASS.TAG) {
    if (tag === 0x7B) {
      // braces match: an element whose end tag was omitted opens with the
      // same '~' it closes with (li ~ … ~), never a '{' with no '}'
      const link = u.linkOf(t);
      return link !== -1 && u.tagOf(link) === 0x7E ? `${lex} ~` : `${lex} {`;
    }
    if (tag === 0x2F) return `${lex};`;
    if (tag === 0x7E) return '~';
    if (tag === 0x7D) return unmatched ? `} ${lex}` : '}';   // an orphan close keeps its name
  }
  if (u.classOf(t) === KLASS.TEXT) {
    // trailing source indentation (a line break plus the next line's indent,
    // kept by text before an omitted end tag) is layout, not content: drop
    // it. A trailing space on the same line ("Intro with ") stays.
    let txt = lex.replace(/\s*[\r\n]\s*$/, '');
    if (unindent && txt.includes('\n')) {
      // the first line's indent counts when only whitespace precedes it
      // (not a quote's '>' marks, which its other lines carry themselves)
      const off = u.offsetOf(t);
      const lead = u.src.slice(u.src.lastIndexOf('\n', off - 1) + 1, off);
      txt = dedent(txt, /^[ \t]*$/.test(lead) ? lead.length : 0);
    }
    // qmd: no decoding — a code cell's body is code
    if (decode && !(html && inRawText(u, t))) txt = decodeEntities(txt, html);
    return JSON.stringify(txt.length > 60 ? txt.slice(0, 60) + '…' : txt);
  }
  return outlineLabel(u, t);
}

// Character references in --clike text are decoded (the view shows what the
// text says, `"XML & the art"`, not how it was escaped). XML's five
// predefined entities plus numeric references (&#38; &#x26;) everywhere;
// in HTML also a handful of common named ones. An unknown or malformed
// reference is left as written, never guessed at.
const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const HTML_ENTITIES = {
  ...XML_ENTITIES, nbsp: ' ', copy: '©', reg: '®', trade: '™',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“',
  rdquo: '”', laquo: '«', raquo: '»', middot: '·', times: '×', deg: '°',
  euro: '€', shy: '­',
};
function decodeEntities(s, html) {
  const named = html ? HTML_ENTITIES : XML_ENTITIES;
  return s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g, (m, dec, hex, name) => {
    if (name !== undefined) return Object.hasOwn(named, name) ? named[name] : m;
    const cp = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10FFFF && !(cp >= 0xD800 && cp <= 0xDFFF) ? String.fromCodePoint(cp) : m;
  });
}

// HTML <script>/<style> hold raw text: '&amp;' there is four characters, not
// an escape (title/textarea do decode references, so they are not listed).
// The text's element is the nearest TAG token before it — attributes in
// between are IDENT/STRING/PUNCT, never TAG.
const RAW_TEXT_NO_REFS = new Set(['script', 'style']);
function inRawText(u, t) {
  for (let i = t - 1; i >= 0; i--) {
    if (u.classOf(i) !== KLASS.TAG) continue;
    return u.tagOf(i) === 0x7B && RAW_TEXT_NO_REFS.has(u.lexemeOf(i).toLowerCase());
  }
  return false;
}

// An ics property [t, link): `DTSTART;TZID="W. Europe Standard Time": "2026…"`.
// Name and parameters as written, the value as a string — folds removed;
// in --clike also its text escapes (\n \, \; \\), like character references.
const unfoldIcs = (s) => s.replace(/\r?\n[ \t]/g, '');
function icsProperty(u, t, link, clike) {
  let colon = link;
  for (let i = t + 1; i < link; i++) if (u.classOf(i) === KLASS.PUNCT && u.lexemeOf(i) === ':') { colon = i; break; }
  const head = unfoldIcs(u.src.slice(u.offsetOf(t), u.offsetOf(colon)));
  let value = colon < link ? unfoldIcs(u.src.slice(u.offsetOf(colon) + 1, u.offsetOf(link))) : '';
  if (clike) value = value.replace(/\\([nN,;\\])/g, (m, c) => (c === 'n' || c === 'N' ? '\n' : c));
  return `${head}: ${JSON.stringify(value.length > 60 ? value.slice(0, 60) + '…' : value)}`;
}

// --report: is the file whole, and what is wrong with it — the lossless
// check, every finding with its line, and for ics a summary of what the
// importer will meet (components, folds and how they continue, line ends,
// the longest physical line in octets; RFC 5545 folds at 75).
// For zip, jpeg, tiff and png, a finding's place is its byte offset (a binary file has no
// lines), and the entries' data is checked: stored and deflated entries are
// decompressed and their CRC-32 compared with the headers'.
function reportView(src, lang) {
  const u = tokenize(src, lang);
  const binary = lang === 'zip' || lang === 'jpeg' || lang === 'tiff' || lang === 'png';
  const lineOf = (off) => src.slice(0, off).split('\n').length;
  const out = [`report (${lang}): ${u.length} tokens, ${src.length} ${binary ? 'bytes' : 'chars'}, lossless ${u.reconstruct() === src ? 'PASS' : 'FAIL'}`];
  const findings = u.repairMap();
  const entries = lang === 'zip' ? zipEntries(u) : [];
  for (const e of entries) if (e.check === 'bad') findings.push({ kind: e.problem, char: e.name, offset: e.at });
  const png = lang === 'png' ? pngCheck(u) : null;
  if (png) findings.push(...png.findings);
  findings.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  out.push(findings.length ? `findings (${findings.length}):` : 'findings: none');
  for (const f of findings) {
    const at = f.offset ?? f.startOffset ?? 0;
    const where = binary ? `offset ${String(at).padStart(8)}` : `line ${String(lineOf(at)).padStart(5)}`;
    out.push(`  ${where}  ${f.kind}${f.char !== undefined ? `  ${JSON.stringify(f.char)}` : ''}`);
  }
  if (lang === 'jpeg' || lang === 'tiff') out.push(...imageSummary(u, lang));
  if (png) {
    out.push('png:', ...png.lines);
    const exif = imageSummary(u, 'png');
    if (!/none$/.test(exif[1])) out.push('  EXIF (eXIf):', ...exif.slice(1).map((l) => `  ${l}`));
  }
  if (lang === 'zip') {
    const methods = new Map();
    let csize = 0;
    let usize = 0;
    for (const e of entries) { methods.set(e.method, (methods.get(e.method) || 0) + 1); csize += e.csize; usize += Number(e.usize) || 0; }
    const records = [];
    for (let t = 0; t < u.length; t++) if (u.classOf(t) === KLASS.TAG && u.tagOf(t) === 0x7B && u.lexemeOf(t) === 'file') records.push(t);
    const ok = entries.filter((e) => e.check === 'ok').length;
    const unchecked = entries.filter((e) => e.check === 'skip').length;
    out.push('zip:');
    out.push(`  entries: ${entries.length} (${[...methods].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}); directory records: ${records.length}`);
    out.push(`  data: ${csize} bytes compressed, ${usize} uncompressed`);
    out.push(`  CRC-32: ${ok} ok, ${entries.length - ok - unchecked} bad, ${unchecked} not checked (method or encryption)`);
  }
  if (lang === 'ics') {
    const comps = new Map();
    let props = 0;
    for (let t = 0; t < u.length; t++) {
      if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B) continue;
      const l = u.linkOf(t);
      if (l !== -1 && u.tagOf(l) === 0x7E) props++;
      else comps.set(u.lexemeOf(t), (comps.get(u.lexemeOf(t)) || 0) + 1);
    }
    const folds = [...src.matchAll(/\r?\n([ \t])/g)];
    const tabs = folds.filter((m) => m[1] === '\t').length;
    const crlf = (src.match(/\r\n/g) || []).length;
    const lf = (src.match(/\n/g) || []).length - crlf;
    const phys = src.split(/\r?\n/);
    const longest = phys.reduce((a, l, k) => (Buffer.byteLength(l) > a.n ? { n: Buffer.byteLength(l), k } : a), { n: 0, k: 0 });
    out.push('ics:');
    out.push(`  components: ${[...comps].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
    out.push(`  properties: ${props}`);
    out.push(`  folded line breaks: ${folds.length} (continued with a space: ${folds.length - tabs}, with a tab: ${tabs})`);
    out.push(`  line ends: CRLF ${crlf}, LF ${lf}`);
    out.push(`  longest line: ${longest.n} octets (line ${longest.k + 1}; RFC 5545 folds at 75)`);
  }
  if (lang === 'eml') {
    // every body (a content type holding only its text), and how deep
    // the multiparts nest
    const types = new Map();
    const attachments = [];
    let headers = 0;
    let nest = 0;
    let open = [];                                               // the multiparts around t: their ends
    for (let t = 0; t < u.length; t++) {
      if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B) continue;
      const l = u.linkOf(t);
      const name = u.lexemeOf(t);
      if (u.classOf(t + 1) === KLASS.PUNCT && u.lexemeOf(t + 1) === ':') { headers++; continue; }
      if (name.startsWith('multipart/')) {
        open = open.filter((end) => end > t);
        open.push(l === -1 ? u.length : l);
        nest = Math.max(nest, open.length);
        continue;
      }
      if (name === 'part' || name === 'message/rfc822' || l === -1) continue;
      if (l !== t + 1 && !(l === t + 2 && u.classOf(t + 1) === KLASS.TEXT)) continue;
      types.set(name, (types.get(name) || 0) + 1);
      // an attachment: a body with a file name, or base64-encoded
      const line = emlBody(u, t, l, true);
      if (/^[^\s:]+ "/.test(line) || /: base64, \d+ bytes$/.test(line)) attachments.push(line);
    }
    const crlf = (src.match(/\r\n/g) || []).length;
    const lf = (src.match(/\n/g) || []).length - crlf;
    out.push('eml:');
    out.push(`  header fields: ${headers}`);
    out.push(`  bodies: ${[...types].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
    out.push(`  multipart nesting: ${nest}`);
    out.push(`  attachments:${attachments.length ? '' : ' none'}`);
    for (const a of attachments) out.push(`    ${a}`);
    out.push(`  line ends: CRLF ${crlf}, LF ${lf}`);
  }
  return out.join('\n');
}

// eml: a header field [t, link) on one line — `Subject: "…"`. Unfolding
// drops the line breaks only (the space after one is part of the value);
// --clike decodes RFC 2047 encoded words (=?UTF-8?Q?…?=), like character
// references.
const decodeBytes = (bytes, charset) => {
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
};
const qpBytes = (s, underscoreSpace) => {
  const out = [];
  const t = s.replace(/=\r?\n/g, '');                            // soft line breaks
  for (let i = 0; i < t.length; i++) {
    const h = t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3)) ? t.slice(i + 1, i + 3) : null;
    if (h) { out.push(parseInt(h, 16)); i += 2; } else if (underscoreSpace && t[i] === '_') out.push(0x20);
    else out.push(...Buffer.from(t[i]));
  }
  return Uint8Array.from(out);
};
function decodeWords(s) {
  return s.replace(/(=\?[^?\s]+\?[QqBb]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[QqBb]\?)/g, '$1')
    .replace(/=\?([^?\s]+)\?([QqBb])\?([^?\s]*)\?=/g, (m, cs, enc, txt) =>
      decodeBytes(enc.toUpperCase() === 'B' ? Buffer.from(txt, 'base64') : qpBytes(txt, true), cs.replace(/\*.*$/, '')));
}
function emlHeader(u, t, link, clike) {
  const textAt = link - 1 > t && u.classOf(link - 1) === KLASS.TEXT ? link - 1 : -1;
  let value = textAt === -1 ? '' : u.lexemeOf(textAt).replace(/\r?\n/g, '');
  if (clike) value = decodeWords(value);
  return `${u.lexemeOf(t)}: ${JSON.stringify(value.length > 60 ? value.slice(0, 60) + '…' : value)}`;
}
// the header fields of the entity a body [t] belongs to: its siblings
// before it at the same depth, back to the part or message that holds them
function emlHeaders(u, t) {
  const d = u.depthOf(t);
  const hs = {};
  for (let i = t - 1; i >= 0 && u.depthOf(i) >= d; i--) {
    if (u.depthOf(i) !== d || u.classOf(i) !== KLASS.TAG || u.tagOf(i) !== 0x7B) continue;
    const l = u.linkOf(i);
    if (l > i && u.classOf(l - 1) === KLASS.TEXT) hs[u.lexemeOf(i).toLowerCase()] = u.lexemeOf(l - 1).replace(/\r?\n/g, '');
  }
  return hs;
}
// eml: a body on one line — `text/plain: "Hi Richard, …"` (QP decoded, in
// its charset) or `text/csv "totals.csv": base64, 31 bytes`
function emlBody(u, t, link, clike) {
  const type = u.lexemeOf(t);
  const body = link - 1 > t && u.classOf(link - 1) === KLASS.TEXT ? u.lexemeOf(link - 1) : '';
  const hs = emlHeaders(u, t);
  const param = (h, p) => { const m = new RegExp(`;\\s*${p}\\s*=\\s*("([^"]*)"|[^;\\s]*)`, 'i').exec(hs[h] || ''); return m ? (m[2] ?? m[1]) : ''; };
  const name = param('content-disposition', 'filename') || param('content-type', 'name');
  const cte = (hs['content-transfer-encoding'] || '').trim().toLowerCase();
  const head = `${type}${name ? ` ${JSON.stringify(clike ? decodeWords(name) : name)}` : ''}`;
  if (cte === 'base64') return `${head}: base64, ${Buffer.from(body.replace(/\s+/g, ''), 'base64').length} bytes`;
  let txt = body;
  if (clike && cte === 'quoted-printable') txt = decodeBytes(qpBytes(body, false), param('content-type', 'charset'));
  txt = txt.replace(/\s+/g, ' ').trim();
  return `${head}: ${JSON.stringify(txt.length > 60 ? txt.slice(0, 60) + '…' : txt)}`;
}

// zip: what each local entry on the tape holds — its name (UTF-8 when flag
// bit 11 says so, else CP437, read as Latin-1), method, sizes, and whether
// its data decompresses to the CRC-32 the headers give (the directory's
// record wins over the local header, which may defer to a descriptor).
const ZIP_METHODS = { 0: 'stored', 8: 'deflate', 9: 'deflate64', 12: 'bzip2', 14: 'lzma', 93: 'zstd', 95: 'xz', 99: 'aes' };
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
};
const zipName = (bytes, flags) => Buffer.from(bytes, 'latin1').toString(flags & 0x800 ? 'utf8' : 'latin1');
function zipEntries(u, check = true) {
  const s = u.src;
  const u16 = (p) => s.charCodeAt(p) | (s.charCodeAt(p + 1) << 8);
  const u32 = (p) => u16(p) + u16(p + 2) * 0x10000;
  // the directory's records by the local header they point at
  const cd = new Map();
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B || u.lexemeOf(t) !== 'file') continue;
    const q = u.offsetOf(t);
    cd.set(u32(q + 42), { crc: u32(q + 16), usize: u32(q + 24) });
  }
  const out = [];
  for (let t = 0; t < u.length; t++) {
    if (u.classOf(t) !== KLASS.TAG || u.tagOf(t) !== 0x7B || u.lexemeOf(t) !== 'entry') continue;
    const p = u.offsetOf(t);
    const link = u.linkOf(t);
    const flags = u16(p + 6);
    const m = u16(p + 8);
    let name = '';
    let data = '';
    let desc = '';
    for (let i = t + 1; i < link; i++) {
      if (u.classOf(i) === KLASS.STRING) name = zipName(u.lexemeOf(i), flags);
      else if (u.classOf(i) === KLASS.TEXT) data = u.lexemeOf(i);
      else if (u.classOf(i) === KLASS.PUNCT && u.offsetOf(i) > p + 30 && (i === link - 1)) desc = flags & 8 ? u.lexemeOf(i) : '';
    }
    const dOff = desc.startsWith('PK\x07\x08') ? 4 : 0;
    const d32 = (k) => desc.charCodeAt(dOff + k) | (desc.charCodeAt(dOff + k + 1) << 8) | (desc.charCodeAt(dOff + k + 2) << 16) | (desc.charCodeAt(dOff + k + 3) << 24) >>> 0;
    const rec = cd.get(p);
    let crc = rec ? rec.crc : flags & 8 && desc ? d32(0) >>> 0 : u32(p + 14);
    let usize = rec ? rec.usize : flags & 8 && desc ? d32(8) >>> 0 : u32(p + 22);
    crc >>>= 0;
    const e = { at: p, name, flags, method: ZIP_METHODS[m] ?? `method ${m}`, csize: data.length, usize, check: 'skip' };
    if (check && !(flags & 1) && (m === 0 || m === 8)) {
      try {
        const raw = m === 8 ? inflateRawSync(Buffer.from(data, 'latin1')) : Buffer.from(data, 'latin1');
        if (crc32(raw) === crc) e.check = 'ok';
        else { e.check = 'bad'; e.problem = 'crc-mismatch'; }
        if (usize === 0xFFFFFFFF || !usize) usize = raw.length;
        e.usize = usize;
      } catch { e.check = 'bad'; e.problem = 'data-does-not-inflate'; }
    }
    out.push(e);
  }
  return out;
}
// zip labels: `entry "data/totals.csv": deflate, 33 → 520 bytes`, a
// directory record `file "…": deflate, 33 → 520 bytes @ 127`, other bytes
// (a stub, garbage, the archive comment) as a string when they read as
// text, else by their length
function zipLabel(u, t, byOffset) {
  const s = u.src;
  const u16 = (p) => s.charCodeAt(p) | (s.charCodeAt(p + 1) << 8);
  const u32 = (p) => u16(p) + u16(p + 2) * 0x10000;
  const p = u.offsetOf(t);
  if (u.lexemeOf(t) === 'entry') {
    const e = byOffset.get(p);
    const extra = [(e.flags & 8) && 'descriptor', (e.flags & 1) && 'encrypted'].filter(Boolean);
    return `entry ${JSON.stringify(e.name)}: ${e.method}, ${e.csize} → ${e.usize} bytes${extra.length ? `, ${extra.join(', ')}` : ''}`;
  }
  const flags = u16(p + 8);
  const name = zipName(s.substr(p + 46, u16(p + 28)), flags);
  return `file ${JSON.stringify(name)}: ${ZIP_METHODS[u16(p + 10)] ?? `method ${u16(p + 10)}`}, ${u32(p + 20)} → ${u32(p + 24)} bytes @ ${u32(p + 42)}`;
}
// jpeg / tiff: an EXIF entry's value, read through the TIFF block it lies in
// (its byte order, its offsets) — `Orientation: 6 (rotate 90 CW)`,
// `ExposureTime: 1/250`, `Make: "Tape"`; a JPEG segment on one line —
// `SOF0 (baseline): 8×8, 1 component, 8-bit`, `DHT: 1 table`.
const TIFF_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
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
  const c = (p) => s.charCodeAt(p);
  const u16 = (p) => (le ? c(p) | (c(p + 1) << 8) : (c(p) << 8) | c(p + 1));
  const u32 = (p) => (le ? u16(p) + u16(p + 2) * 0x10000 : u16(p) * 0x10000 + u16(p + 2));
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
      if (IMAGE_FACTS.includes(lex) && !facts.has(lex) && ifds.length && !ifds[0].done) facts.set(lex, exifValue(u, t, bases[t]));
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
  for (const [k, v] of facts) out.push(`  ${k}: ${v}`);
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
      if (crc32(Buffer.from(s.substr(p + 4, 4 + d.length), 'latin1')) === want) ok++;
      else findings.push({ kind: 'crc-mismatch', char: type, offset: p });
    }
    if (type === 'IHDR' && d.length >= 13 && !ihdr) { ihdr = d; size = pngChunk(u, t).slice(6); }
    if (type === 'IDAT') { if (!idat.length) idatAt = p; idat.push(d); }
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') { const [k, v] = pngText(type, d); texts.push(`${k}: ${JSON.stringify(v.length > 60 ? v.slice(0, 60) + '…' : v)}`); }
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const lines = [`  image: ${size || 'no IHDR'}`, `  chunks: ${[...counts].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`,
    `  CRC-32: ${ok} ok, ${findings.length} bad, ${total - ok - findings.length} cut off`];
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

const zipBytes = (s) => (/^[\x20-\x7e\t\r\n]*$/.test(s) ? JSON.stringify(s.length > 60 ? s.slice(0, 60) + '…' : s) : `<${s.length} byte${s.length === 1 ? '' : 's'}>`);

function outlineView(src, lang, maxDepth, { clike = false } = {}) {
  const u = tokenize(src, lang);
  const n = u.length;
  const markup = lang === 'xml' || lang === 'html' || lang === 'qmd' || lang === 'ics' || lang === 'eml' || lang === 'zip' || lang === 'jpeg' || lang === 'tiff' || lang === 'png';
  // XML/HTML start tags carry attributes; qmd tags have none, and the token
  // after one (a table's zero-width '[') is content, never skipped
  const attrs = lang === 'xml' || lang === 'html';
  const label = markup && clike ? (t, unmatched = false) => clikeLabel(u, t, unmatched, lang === 'html', lang === 'xml' || lang === 'html', lang === 'qmd') : (t) => outlineLabel(u, t);
  const lines = [];
  const zipInfo = lang === 'zip' ? new Map(zipEntries(u, false).map((e) => [e.at, e])) : null;
  const image = lang === 'jpeg' || lang === 'tiff' || lang === 'png';
  const bases = image ? tiffBases(u) : null;
  let t = 0;
  while (t < n) {
    const klass = u.classOf(t);
    if (klass === KLASS.WS || klass === KLASS.COMMENT || klass === KLASS.PUNCT) { t++; continue; }
    const d = u.depthOf(t);
    if (d >= maxDepth) { t++; continue; }
    const indent = '  '.repeat(d);
    const link = u.linkOf(t);
    const isOpener = link !== -1 && link > t;
    // zip: an entry or a directory record is one line; other bytes are a
    // string when they read as text, else their length
    if (lang === 'zip') {
      if (klass === KLASS.TAG && u.tagOf(t) === 0x7B && (u.lexemeOf(t) === 'entry' || u.lexemeOf(t) === 'file') && isOpener) {
        lines.push(indent + zipLabel(u, t, zipInfo));
        t = link + 1;
        continue;
      }
      if (klass === KLASS.TEXT) { lines.push(indent + zipBytes(u.lexemeOf(t))); t++; continue; }
    }
    // jpeg / tiff / png: an EXIF entry, a JPEG segment or a PNG chunk is one
    // line; images, TIFF blocks, directories and the APP1 or eXIf holding
    // EXIF are containers
    if (image) {
      const tag = u.tagOf(t);
      const lex = u.lexemeOf(t);
      if (klass === KLASS.TAG && tag === 0x2F) {
        lines.push(indent + (/^(SOI|RST\d|TEM)$/.test(lex) || bases[t] < 0 ? `${lex};` : `${lex}: ${exifValue(u, t, bases[t])}`));
        t++;
        continue;
      }
      if (klass === KLASS.TAG && (tag === 0x7D || tag === 0x7E)) { lines.push(`${indent}}`); t++; continue; }
      if (klass === KLASS.TEXT) { lines.push(indent + zipBytes(u.lexemeOf(t))); t++; continue; }
      if (klass === KLASS.STRING) { t++; continue; }
      if (klass === KLASS.TAG && tag === 0x7B) {
        const exifApp = lex === 'APP1' && u.classOf(t + 1) === KLASS.STRING && u.lexemeOf(t + 2) === 'tiff';
        if (lang === 'png' && d === 1 && !(lex === 'eXIf' && u.lexemeOf(t + 1) === 'tiff')) {
          lines.push(indent + pngChunk(u, t));
          t = isOpener ? link + 1 : u.length;
          continue;
        }
        if (JPEG_SEGMENT.test(lex) && !exifApp) {
          lines.push(indent + jpegSegment(u, t));
          t = isOpener ? link + 1 : u.length;
          continue;
        }
        const lbl = imageOpener(u, t);
        if (isOpener && d === maxDepth - 1) { lines.push(`${indent}${lbl} { … ${link - t - 1} … }`); t = link + 1; continue; }
        lines.push(`${indent}${lbl} {${isOpener ? '' : ' …?'}`);
        t++;
        continue;
      }
    }
    // ics: a property (closed '~' at its line's end) is one line — its name
    // and parameters as written, then its value; folds unfolded
    if (lang === 'ics' && klass === KLASS.TAG && u.tagOf(t) === 0x7B && isOpener && u.tagOf(link) === 0x7E) {
      lines.push(indent + icsProperty(u, t, link, clike));
      t = link + 1;
      continue;
    }
    // eml: a header field ('Name' ':' value ~) or a body (a content type
    // holding only its text) is one line
    if (lang === 'eml' && klass === KLASS.TAG && u.tagOf(t) === 0x7B && isOpener && u.tagOf(link) === 0x7E) {
      const header = u.classOf(t + 1) === KLASS.PUNCT && u.lexemeOf(t + 1) === ':';
      const leaf = !header && (link === t + 1 || (link === t + 2 && u.classOf(t + 1) === KLASS.TEXT));
      if (header || leaf) {
        lines.push(indent + (header ? emlHeader(u, t, link, clike) : emlBody(u, t, link, clike)));
        t = link + 1;
        continue;
      }
    }
    // <b y="2"/>: an element closed by the '/>' after its attributes is one
    // self-contained line, the same '/' as an attribute-less <c/>
    if (markup && isOpener && u.classOf(link) === KLASS.PUNCT) {
      lines.push(clike ? `${indent}${u.lexemeOf(t)};` : `${indent}/ ${u.lexemeOf(t)}`);
      t = link + 1;
      continue;
    }
    if (isOpener && d === maxDepth - 1) {
      // count the element's content, not its (hidden) attributes
      const inner = link - (attrs && klass === KLASS.TAG ? skipAttributes(u, n, t) : t + 1);
      const openLabel = label(t);
      const closeLabel = label(link);
      lines.push(inner <= 0 ? `${indent}${openLabel}${closeLabel}` : `${indent}${openLabel} … ${inner} … ${closeLabel}`);
      t = link + 1;
      continue;
    }
    const unmatched = link === -1 && (klass === KLASS.BRACKET || klass === KLASS.TAG);
    lines.push(indent + label(t, unmatched) + (unmatched ? ' …?' : ''));
    // a start tag (open '{' or void '/'): its attributes are not structure
    const tag = u.tagOf(t);
    t = attrs && klass === KLASS.TAG && (tag === 0x7B || tag === 0x2F) ? skipAttributes(u, n, t) : t + 1;
  }
  return `outline (folded at depth ${maxDepth}; raise to peel a layer):\n${lines.join('\n')}`;
}

// ── the dump itself — a projection over the unchanged tape ───────────────────
// Brief/signal show BARE values: the class column already implies the kind, so
// quotes are noise (a string's own quotes are part of its lexeme and show
// naturally). Full shows the exact source text JSON-escaped — that column
// concatenates back to the original.
function dumpTokens(src, mode = 'brief', lang = 'js') {
  const u = tokenize(src, lang);
  const unit = detectIndentUnit(src);
  const state = { units: 0, afterNl: true };   // file start counts as a line start
  const lines = [];

  if (mode === 'brief') lines.push(`indent unit: ${unit.label}; on the indent token: +1/-1 = level change (sign first), = unchanged; \\n is its own token`);

  for (let t = 0; t < u.length; t++) {
    const klass = u.classOf(t);
    const trivia = klass === KLASS.WS || klass === KLASS.COMMENT;
    if (mode === 'signal' && trivia) continue;
    // xml: a bare '>' after attributes is a tag-closing separator, not signal.
    // ('/>' stays — it says the element closed.) Attribute-less tags absorb
    // their '>' into the tag token, so this row only occurs after attributes.
    if (mode === 'signal' && (lang === 'xml' || lang === 'html') && klass === KLASS.PUNCT && u.lexemeOf(t) === '>') continue;

    const lexeme = u.lexemeOf(t);
    let value;
    if (klass !== KLASS.WS) state.afterNl = false;   // any non-ws token ends the line-start window
    if (mode === 'full') value = JSON.stringify(u.rawOf(t));               // exact, revertible
    else if (klass === KLASS.WS) {
      const isNl = u.tagOf(t) === 0x10;
      const nextIsIntraWs = t + 1 < u.length && u.classOf(t + 1) === KLASS.WS && u.tagOf(t + 1) !== 0x10;
      value = briefWs(lexeme, unit, state, isNl, nextIsIntraWs);
    } else if (klass === KLASS.COMMENT || klass === KLASS.TEXT || klass === KLASS.DECL) {
      value = escapeNl(lexeme.length > 40 ? lexeme.slice(0, 40) + '…' : lexeme);
    } else value = escapeNl(lexeme);   // bare — class implies kind; a multi-line
                                       // lexeme (template) DISPLAYS its newlines
                                       // as \n escapes, never as real breaks

    lines.push(`[${String(t).padStart(4)}] ${u.mnemonicOf(t).padEnd(4)} ${(KLASS_NAME[klass] + '#' + u.poolArr[t]).padEnd(12)} ${value}`);
  }

  const footer = [`${u.length} tokens`];
  if (mode === 'full') footer.push(`lossless: ${u.reconstruct() === src ? 'PASS (value column reverts to the original)' : 'FAIL'}`);
  if (mode === 'signal') footer.push('trivia omitted (still on the tape — this is a view, not a loss)');
  lines.push(`── ${footer.join('; ')} ──`);
  return lines.join('\n');
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        full:    { type: 'boolean' },
        brief:   { type: 'boolean' },
        signal:  { type: 'boolean' },
        outline: { type: 'string',  short: 'o' },
        clike:   { type: 'boolean' },
        report:  { type: 'boolean', short: 'r' },
        lang:    { type: 'string',  short: 'l' },
        help:    { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'V' },
      },
    });
  } catch (e) { fail(e.message); }
  const { values, positionals } = parsed;
  if (values.help)    { process.stdout.write(HELP); process.exit(0); }
  if (values.version) { process.stdout.write(`${VERSION}\n`); process.exit(0); }
  if (positionals.length !== 1) fail('expected exactly one file (or - for stdin)');

  const mode = values.full ? 'full' : values.signal ? 'signal' : 'brief';
  let lang = values.lang;
  if (lang && !LANGS.includes(lang)) fail(`unknown --lang '${lang}' (expected ${LANGS.join(' | ')})`);
  if (!lang) lang = (positionals[0] === '-' ? null : langOfPath(positionals[0])) ?? 'js';
  let outlineDepth = 0;
  if (values.outline !== undefined) {
    outlineDepth = parseInt(values.outline, 10);
    if (!Number.isInteger(outlineDepth) || outlineDepth < 1) fail(`invalid --outline '${values.outline}' (expected a depth >= 1)`);
  }
  if (values.clike && !outlineDepth) fail('--clike only applies to --outline');

  let src;
  try {
    src = positionals[0] === '-' ? readFileSync(0, sourceEncoding(lang)) : readFileSync(positionals[0], sourceEncoding(lang));
  } catch { fail(`cannot read '${positionals[0]}'`); }

  if (values.report) { process.stdout.write(reportView(src, lang) + '\n'); return; }
  process.stdout.write((outlineDepth ? outlineView(src, lang, outlineDepth, { clike: !!values.clike }) : dumpTokens(src, mode, lang)) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { dumpTokens, detectIndentUnit, briefWs, outlineView, reportView };
