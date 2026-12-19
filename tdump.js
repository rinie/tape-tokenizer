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

import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { KLASS, KLASS_NAME, LANGS, tokenizeAs as tokenize } from './unilexer.js';
import { openSource, codecLines } from './codecs/index.js';
import { view as icsView } from './formats/ics.view.js';
import { view as emlView } from './formats/eml.view.js';
import { view as mboxView } from './formats/mbox.view.js';
import { decodeEntities } from './entities.js';
import { view as zipView } from './formats/zip.view.js';
import { view as mdzView } from './formats/mdz.view.js';
import { view as tarView } from './formats/tar.view.js';
import { view as pdfView } from './formats/pdf.view.js';
import { view as imageView } from './formats/image.view.js';

// each document or binary format's view, next to its tokenizer in formats/:
// its outline lines (view.line), and what --report adds (view.report)
const VIEWS = { ics: icsView, eml: emlView, mbox: mboxView, zip: zipView, mdz: mdzView, tar: tarView, pdf: pdfView, jpeg: imageView, tiff: imageView, png: imageView };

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
                   decoded) or text/csv "totals.csv": base64, 26 bytes,
                   named by its Content-Location when it has no file name
                   (image/png "https://…/logo.png": base64, 70 bytes).
                   mbox: message ~ … ~ for each message from its From
                   envelope line, holding what eml shows.
                   zip (read as bytes): each local entry one line
                   (entry "data/totals.csv": deflate, 33 → 520 bytes),
                   directory { file "…": …, @ offset } closed by the
                   end record, other bytes as a string or <N bytes>.
                   tar (read as bytes): tar { … } closed by its two zero
                   blocks, each header one line with the name and size the
                   member really gets (file "a.txt": 6 bytes, 0644, …;
                   symlink "latest" → "data/totals.csv"), pax and GNU
                   extension headers as lines of their own (pax:
                   path="…", mtime="…"; longname: "…"); times in UTC.
                   pdf (read as bytes): each object one line (12 0 obj
                   << /Type /Page /Parent 2 0 R … >>, a stream as stream
                   <N bytes>), xref: N entries, the trailer with its dict,
                   startxref, %PDF-1.7 and each %%EOF; an object
                   stream's objects one level deeper, decoded; a page's
                   content stream with the text it shows (content of
                   page 1: text "…"), read through the page's fonts.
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
                   boundary, a bad header line, lines over 998 octets,
                   base64 or quoted-printable a strict decoder rejects,
                   an unknown or a multipart's own transfer encoding, a
                   duplicate Content-ID; in a multipart/related (MHTML,
                   inline images) a cid: no part has, a resource nothing
                   refers to, a start= or type= that does not match its
                   root, a Content-Location used twice; mbox also text
                   before the first envelope, a From line that is not an
                   envelope (an unescaped body line, or an envelope
                   without a date), a Content-Length that does not match,
                   a duplicate Message-ID;
                   zip, by byte offset: a directory offset that is not a
                   local header, an entry the directory does not list,
                   names or sizes that differ, a wrong entry count,
                   leading, unaccounted or trailing bytes, data or a
                   record cut off, no end record, offsets shifted by a
                   stub, a CRC-32 that does not match the data, and
                   where readers disagree: method or flags differing
                   between the headers, duplicate names, overlapping
                   entries, another end record, a Unicode Path extra
                   naming another path, zip64 placeholders or end
                   records that disagree, a stored entry sized only by
                   its descriptor, names not UTF-8 or leaving the
                   directory;
                   tar, by byte offset: a bad or only-signed checksum,
                   numbers that are not plain octal, an odd magic, the
                   families mixed (ustar, GNU, pax), two extensions for
                   one member, a pax record or size that is wrong or
                   empty, a size on a type with no data, a lone zero
                   block, no end, bytes after it, padding not zero, names
                   not UTF-8 or leaving the directory, sparse files,
                   a header or data cut off; and the tree an extractor
                   writes: a path reused as another kind, a member under
                   a symlink or a file, a hardlink whose target is
                   missing, later, itself, a symlink, a directory,
                   absolute or written again, fifos and devices, names
                   that are a dot, pax mode or ACL records;
                   pdf, by byte offset: an xref offset that misses its
                   object (or all shifted alike), an object no xref
                   lists, a startxref or /Prev that misses, xref entries
                   that are not 20 bytes or fewer than said, a /Length
                   that does not reach endstream or is missing, a stream
                   cut off, a missing endobj, stray, leading or trailing
                   bytes, no header, no %%EOF; compressed xref streams
                   are inflated and checked the same way; object streams
                   are decoded: a header or offsets that do not hold, an
                   xref entry naming another object stream or index than
                   the one holding the object, an object stream inside
                   one; the page tree: a /Count that is not the number
                   of pages below it, a /Parent that does not point back,
                   a kid missing or no page, a loop, no /Pages;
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
                   multipart nesting, transfer encodings, attachments,
                   each multipart/related's root, resources and
                   references (found, missing, external), line ends; for
                   mbox: messages, envelope senders and dates, Date:
                   headers more than a day from their envelope,
                   Message-IDs, >From lines, then the eml summary; for zip:
                   entries by method, sizes, CRCs checked; for mdz
                   (MDZip, a zip of Markdown): the zip report, then the
                   MDZip spec's checks — paths, names, symlinks, limits,
                   the manifest, the entry point, and every Markdown
                   link resolved in the archive; for tar: the
                   format, members by kind, extension headers, pax
                   keywords, the end and its padding; for pdf: version,
                   revisions, objects by /Type, xref tables and streams
                   with their offsets checked, the trailer, encryption,
                   the Info dict (title, producer, dates), and the pages
                   in order (size, rotation, contents, fonts,
                   annotations, inherited as viewers do; each with the
                   text it shows); for jpeg /
                   tiff: images and their sizes, segments, directories,
                   camera, Orientation, dates, GPS; for png: size, chunks,
                   CRCs, image data, text chunks, EXIF.
  -l, --lang <l>   Force language: js | xml | html | rust | sql | py | yaml |
                   json5 | qmd | ics | eml | mbox | zip | mdz | tar | pdf | jpeg | tiff | png. Default: detect from the
                   file extension (.xml/.svg -> xml, .html/.htm -> html,
                   .rs -> rust, .sql/.pks/.pkb -> sql [Oracle], .py -> py,
                   .yaml/.yml -> yaml, .json/.json5/.jsonc -> json5,
                   .qmd -> qmd [Quarto block structure],
                   .ics/.vcf -> ics [iCalendar, vCard],
                   .eml/.mht/.mhtml -> eml [MIME email, MHTML],
                   .mbox/.mbx -> mbox [mailbox; also a file whose first
                   line is a From envelope, like Thunderbird's folders],
                   .zip/.jar/.docx/.xlsx/.pptx/.odt/.ods/.odp/.epub ->
                   zip, .mdz -> mdz, .tar -> tar, .pdf -> pdf, .jpg/.jpeg/.jfif -> jpeg, .tif/.tiff and TIFF-based
                   raw files (.dng/.nef/.cr2/.arw/.rw2/.orf/.pef) -> tiff,
                   .png/.apng -> png, else js). A gzip file (.gz, .tgz,
                   .svgz, or any input starting 1f 8b) is unwrapped first
                   and read as its inner file (x.tar.gz -> tar); a gzip:
                   line comes first, with the wrapper's findings (CRC,
                   size, cut off, several members, trailing bytes, an
                   unsafe stored name) by offset in the compressed file.
                   A zstd file (.zst, .tzst, or any input starting with a
                   zstd frame) likewise, with a zstd: line and findings on
                   its frames (checksum, cut off, several or skippable
                   frames, trailing bytes, a window over 8 MiB, a
                   dictionary it needs).
  -w, --window <MB>  Read an mbox in windows of about this many MiB, each
                   cut before a From line and tokenized as a tape of its
                   own. An mbox past the largest string Node holds (512
                   MiB) is read in 256 MiB windows without asking: the
                   outline and the dump go window by window, under a
                   line naming its bytes and first line; the report adds
                   the windows up, findings on their line in the file.
                   A zip or tar past 512 MiB is read by range instead:
                   headers (and a zip's directory) from the file, each
                   member's data left there as its byte range (a zip's
                   streamed for --report's CRC checks).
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

// --report: is the file whole, and what is wrong with it — the lossless
// check and every finding with its line (for a binary format its byte
// offset: a binary file has no lines), then what the format's view adds:
// its own checks (zip's and PNG's decompression) and a summary. A zip read
// by range (codecs/bytesource.js) streams its entries' data for the CRC
// checks: its view's report is a promise, and so is this one then.
function reportView(src, lang) {
  const u = tokenize(src, lang);
  const view = VIEWS[lang];
  const binary = !!view?.binary;
  const lineOf = (off) => src.slice(0, off).split('\n').length;
  const out = [`report (${lang}): ${u.length} tokens, ${src.length} ${binary ? 'bytes' : 'chars'}, lossless ${u.lossless() ? 'PASS' : 'FAIL'}`];
  const extra = view?.report ? view.report(u, lang, src) : {};
  if (typeof extra.then === 'function') return extra.then((x) => reportLines(out, u, x, binary, lineOf));
  return reportLines(out, u, extra, binary, lineOf);
}
function reportLines(out, u, extra, binary, lineOf) {
  const findings = [...u.repairMap(), ...(extra.findings || [])].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  out.push(findings.length ? `findings (${findings.length}):` : 'findings: none');
  for (const f of findings) {
    const at = f.offset ?? f.startOffset ?? 0;
    const where = binary ? `offset ${String(at).padStart(8)}` : `line ${String(lineOf(at)).padStart(5)}`;
    out.push(`  ${where}  ${f.kind}${f.char !== undefined ? `  ${JSON.stringify(f.char)}` : ''}`);
  }
  out.push(...(extra.lines || []));
  return out.join('\n');
}

// The outline: one line per element down to maxDepth. With range [from,
// to], only the lines of tokens from..to, dedented to the depth of from
// (tfind's zoom into a binary format), and no header line.
function outlineView(src, lang, maxDepth, { clike = false, range = null } = {}) {
  const u = tokenize(src, lang);
  const n = u.length;
  const view = VIEWS[lang];
  const markup = lang === 'xml' || lang === 'html' || lang === 'qmd' || !!view;
  // XML/HTML start tags carry attributes; qmd tags have none, and the token
  // after one (a table's zero-width '[') is content, never skipped
  const attrs = lang === 'xml' || lang === 'html';
  const label = markup && clike ? (t, unmatched = false) => clikeLabel(u, t, unmatched, lang === 'html', lang === 'xml' || lang === 'html', lang === 'qmd') : (t) => outlineLabel(u, t);
  const lines = [];
  const ctx = view ? { u, lang, ...(view.init ? view.init(u, lang) : {}) } : null;
  let t = range ? range[0] : 0;
  const cut = range ? '  '.repeat(u.depthOf(range[0])) : '';
  const push = (line) => { if (!range || (t >= range[0] && t <= range[1])) lines.push(line.split('\n').map((l) => (l.startsWith(cut) ? l.slice(cut.length) : l)).join('\n')); };
  while (t < n && (!range || t <= range[1])) {
    const klass = u.classOf(t);
    if (klass === KLASS.WS || klass === KLASS.COMMENT || klass === KLASS.PUNCT) { t++; continue; }
    const d = u.depthOf(t);
    if (d >= maxDepth) { t++; continue; }
    const indent = '  '.repeat(d);
    const link = u.linkOf(t);
    const isOpener = link !== -1 && link > t;
    // a format's view: one line (or none) for this token, and where to go on
    if (view?.line) {
      const r = view.line(ctx, t, { klass, d, link, isOpener, maxDepth, clike });
      if (r) {
        if (r.text !== undefined) push(indent + r.text);
        t = r.next;
        continue;
      }
    }
    // <b y="2"/>: an element closed by the '/>' after its attributes is one
    // self-contained line, the same '/' as an attribute-less <c/>
    if (markup && isOpener && u.classOf(link) === KLASS.PUNCT) {
      push(clike ? `${indent}${u.lexemeOf(t)};` : `${indent}/ ${u.lexemeOf(t)}`);
      t = link + 1;
      continue;
    }
    if (isOpener && d === maxDepth - 1) {
      // count the element's content, not its (hidden) attributes
      const inner = link - (attrs && klass === KLASS.TAG ? skipAttributes(u, n, t) : t + 1);
      const openLabel = label(t);
      const closeLabel = label(link);
      push(inner <= 0 ? `${indent}${openLabel}${closeLabel}` : `${indent}${openLabel} … ${inner} … ${closeLabel}`);
      t = link + 1;
      continue;
    }
    const unmatched = link === -1 && (klass === KLASS.BRACKET || klass === KLASS.TAG);
    push(indent + label(t, unmatched) + (unmatched ? ' …?' : ''));
    // a start tag (open '{' or void '/'): its attributes are not structure
    const tag = u.tagOf(t);
    t = attrs && klass === KLASS.TAG && (tag === 0x7B || tag === 0x2F) ? skipAttributes(u, n, t) : t + 1;
  }
  if (range) return lines.join('\n');
  return `outline (folded at depth ${maxDepth}; raise to peel a layer):\n${lines.join('\n')}`;
}

// ── the dump itself — a projection over the unchanged tape ───────────────────
// Brief/signal show BARE values: the class column already implies the kind, so
// quotes are noise (a string's own quotes are part of its lexeme and show
// naturally). Full shows the exact source text JSON-escaped — that column
// concatenates back to the original.
function dumpTokens(src, mode = 'brief', lang = 'js') {
  const u = tokenize(src, lang);
  const unit = detectIndentUnit(typeof src === 'string' ? src : '');
  const state = { units: 0, afterNl: true };   // file start counts as a line start
  let left = 0;                                // extents: bytes left in the file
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
    const extent = u.extentOf(t);
    if (extent) left++;
    if (extent) value = `‹${extent[1] - extent[0]} bytes at ${extent[0]}, left in the file›`;
    else if (mode === 'full') value = JSON.stringify(u.rawOf(t));          // exact, revertible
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
  if (mode === 'full') footer.push(`lossless: ${u.lossless() ? `PASS (value column reverts to the original${left ? ', the ‹…› ranges read from the file' : ''})` : 'FAIL'}`);
  if (mode === 'signal') footer.push('trivia omitted (still on the tape — this is a view, not a loss)');
  lines.push(`── ${footer.join('; ')} ──`);
  return lines.join('\n');
}

// --window <MB>: read an mbox in windows of about this many megabytes
// (MiB); 0 or absent: one tape when the file fits in a string
function windowBytes(v) {
  if (v === undefined) return 0;
  const mb = Number(v);
  if (!(mb > 0)) fail(`invalid --window '${v}' (expected megabytes > 0)`);
  return Math.max(1, Math.round(mb * 1024 * 1024));
}

// ── an mbox read in windows (codecs/index.js) ────────────────────────────────
// each window its own tape; outline and dump print window by window, the
// report adds the windows' totals and gives findings their line in the file
const windowLine = (w, source) => `── window ${w.index + 1}: bytes ${w.start}–${w.end} of ${source.size}, from line ${w.line} ──`;
function reportWindows(source) {
  const view = VIEWS[source.lang];
  const acc = view.totals();
  let tokens = 0;
  let count = 0;
  let lossless = true;
  const found = [];
  for (const w of source.windows()) {
    const u = tokenize(w.src, source.lang);
    tokens += u.length;
    count++;
    if (!u.lossless()) lossless = false;
    const fs = [...u.repairMap(), ...view.collect(u, w.src, acc, w.line)].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    // lines, counted on through the window
    let at = 0;
    let line = w.line;
    for (const f of fs) {
      const off = f.offset ?? f.startOffset ?? 0;
      for (let i = w.src.indexOf('\n', at); i !== -1 && i < off; i = w.src.indexOf('\n', i + 1)) line++;
      at = Math.max(at, off);
      found.push({ line, f });
    }
  }
  const out = [`report (${source.lang}): ${tokens} tokens, ${source.size} bytes read in ${count} windows, lossless ${lossless ? 'PASS' : 'FAIL'}`];
  out.push(found.length ? `findings (${found.length}):` : 'findings: none');
  for (const { line, f } of found) out.push(`  line ${String(line).padStart(5)}  ${f.kind}${f.char !== undefined ? `  ${JSON.stringify(f.char)}` : ''}`);
  out.push(...view.lines(acc));
  return out.join('\n');
}

async function main() {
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
        window:  { type: 'string',  short: 'w' },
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
  let outlineDepth = 0;
  if (values.outline !== undefined) {
    outlineDepth = parseInt(values.outline, 10);
    if (!Number.isInteger(outlineDepth) || outlineDepth < 1) fail(`invalid --outline '${values.outline}' (expected a depth >= 1)`);
  }
  if (values.clike && !outlineDepth) fail('--clike only applies to --outline');

  const window = windowBytes(values.window);

  let source;
  try { source = openSource(positionals[0], lang, 'js', { window }); } catch (e) { fail(`cannot read '${positionals[0]}'${e.tooLarge ? `: ${e.message}` : ''}`); }
  const { src, codec } = source;
  lang = source.lang;
  if (window && !source.windows) fail('--window only applies to an mbox');

  // a compressed file: what was unwrapped first, then the format's view of the data
  const head = codecLines(codec).map((l) => l + '\n').join('');
  if (source.windows) {
    process.stdout.write(head);
    try {
      if (values.report) process.stdout.write(reportWindows(source) + '\n');
      else {
        for (const w of source.windows()) {
          let body = outlineDepth ? outlineView(w.src, lang, outlineDepth, { clike: !!values.clike }) : dumpTokens(w.src, mode, lang);
          if (outlineDepth && w.index > 0) body = body.slice(body.indexOf('\n') + 1);   // the outline's header once
          process.stdout.write(windowLine(w, source) + '\n' + body + '\n');
        }
      }
    } catch (e) { if (e.tooLarge) fail(e.message); throw e; }
    return;
  }
  if (values.report) { process.stdout.write(head + await reportView(src, lang) + '\n'); return; }
  process.stdout.write(head + (outlineDepth ? outlineView(src, lang, outlineDepth, { clike: !!values.clike }) : dumpTokens(src, mode, lang)) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

export { dumpTokens, detectIndentUnit, briefWs, outlineView, reportView, VIEWS };
