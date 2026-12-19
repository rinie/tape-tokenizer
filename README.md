# tape-tokenizer

A **tolerant, positional, structural tape scanner** for source code — and the
flat-tape tokenizer it grew out of. It walks source as a byte stream and records
the `(){}[]` structure (plus XML/HTML tags, C preprocessor conditionals and
Quarto Markdown blocks) onto a single flat tape, **never faulting**: imbalance is reported as a *value* (a
repair map with both boundaries), not thrown as an error.

Inspired by the [simdjson](https://github.com/simdjson/simdjson) tape: no
heap-allocated tree, cache-friendly sequential layout, and **classification, not
parsing** — every lexical span is *delimited* by character classification, never
grammared into an AST.

## What it does

- **Structural balance + seams.** Scans `(){}[]` on bytes, ignoring brackets
  inside strings/comments/regex. Unbalanced input never throws — it surfaces as
  findings (unmatched, orphan, crossing, unterminated), each with its source
  offset(s).
- **HTML as written, not as validated.** End tags the spec lets authors omit
  (`<p>`, `<li>`, `<td>`, `<head>`, …) are closed implicitly by zero-width `~`
  tokens, void elements need no close, and `<script>`/`<style>` hold text.
  Only an end tag that was really required is reported.
- **Quarto Markdown's block structure (prototype).** In `.qmd` files,
  sections (`#`…`######` or a `===`/`---` underline, ended by the next
  heading as `~`), fenced divs
  (`:::`), code cells, code blocks and raw `{=html}` blocks (raw bodies;
  `raw.html`), HTML blocks (`<div>` … `</div>` as `div { … }`, Markdown
  inside), shortcodes
  (`{{< … >}}`), lists (`ul`/`ol`/`li`, ended by `~`; Pandoc's `a.`,
  `iv.`, `(1)`, `#.` and `(@)` markers too), definition lists
  (`dl`/`dt`/`dd`), block quotes
  (`blockquote ~`), footnotes (`fn.id ~`), indented code (`code ~`), pipe,
  grid, simple and multiline tables (a `[]` layout: `[` rows `[` cells `]` `]`, then
  `caption ~` for a `: caption` line), line blocks (`| ` lines as
  `lineblock ~`) and front
  matter go on the same tape; a stray or unclosed
  `:::` or fence is a finding, never a refusal. Inline Markdown stays text.
- **iCalendar and vCard (`.ics`, `.vcf`).** `BEGIN`/`END` components are
  linked tags (`VEVENT { … }`), each property one element — name,
  parameters as attributes, value — and a folded line (CRLF plus a space
  or a tab) stays byte for byte on the tape while the outline shows it
  joined. `tdump --report` says what an importer will meet: unclosed or
  orphan components, LF-only line ends, a fold that splits a character,
  UTF-8 read as Latin-1 upstream, and how the lines were folded.
- **MIME email and MHTML (`.eml`, `.mht`, `.mhtml`).** Header fields are elements like ics
  properties; a multipart's `boundary=` declares its delimiter lines, so
  `multipart/mixed { … }` closes at `--boundary--` and each part is
  `part ~ … ~`, nested as deep as the mail goes; a forwarded
  `message/rfc822` is parsed as a mail of its own. The outline decodes
  encoded-word headers and quoted-printable bodies and shows an
  attachment as its type, name (or the Content-Location it was saved
  from) and size; `--report` adds a multipart with no close delimiter,
  a missing or unused boundary, a bad header line and over-long lines.
  Bodies are decoded the way a reader does (`formats/eml.parts.js`):
  base64 and quoted-printable a strict decoder would reject, an unknown
  or a multipart's own transfer encoding, and duplicate Content-IDs are
  findings. A `multipart/related` — a saved web page (Chrome's `.mhtml`),
  or a mail's inline images — is resolved as RFC 2557 says: its root
  (`start=`, else the first part), its resources, and every reference
  the HTML and CSS make (`src`, `srcset`, a `<link>`'s `href`, `url()`,
  `@import`), by `cid:` or by Content-Location against the part's,
  `Content-Base` or `<base href>`. A `cid:` no part has, a resource
  nothing refers to, a `start=` or `type=` that does not match, and a
  location used twice are findings; references that leave the file are
  counted. tfind searches the decoded text of encoded HTML and plain
  bodies (not script or style), where the source has `Belgi=C3=AB`.
- **Mailboxes (`.mbox`, and Thunderbird's folders, which have no
  extension: an envelope first line says mbox).** Every line starting
  `From ` separates, as mboxo, mboxrd and Thunderbird read it; each
  message is `message ~ … ~` from its envelope line, holding what the
  eml mode reads, so an unclosed multipart ends with its message.
  `--report` adds text before the first envelope, a separator that is
  not an envelope (a body line never escaped as `>From`, which splits
  its message there; or, with header fields after it, an envelope
  without a date), a Content-Length that does not match its body and
  duplicate Message-IDs, and sums up the envelopes: senders, the range
  of their dates, how many Date: headers are more than a day from their
  envelope (the arrival time and the sending time disagree — sort by
  the wrong one and a mail lands days down the list), `>From` lines and
  blank lines before envelopes, then the eml summary over all messages.
  tfind's decoded text names the message it is in (`message 2
  "Subject" (date)`). A tape is one string, and Node's stop at 512 MiB:
  a larger mbox is read in windows of 256 MiB (`--window <MB>` for
  another size), each cut before a `From ` line and lossless on its
  own; the report adds them up, with findings on their line in the
  file. A zip or a tar cannot be cut like that, but they are read by
  range instead (below); a pdf past 512 MiB is refused with the reason.
- **Zip archives (`.zip`, and `.docx`, `.xlsx`, `.epub`, `.jar`, … built
  on it) — the first binary format.** The file is read as latin1, one
  character per byte, so the tape's offsets are byte offsets and the
  same tape holds it losslessly. A zip says what it holds twice: a local
  header before each entry's data, and the central directory at the end.
  Both go on the tape — `entry ~ … ~` per local entry (header, name,
  extra, data as one opaque token, descriptor), `directory { file … }`
  closed by the end record — and `--report` compares them: offsets that
  miss, entries the directory forgot, names or sizes that differ, stray
  or trailing bytes, an archive cut off, and every entry's CRC-32 checked
  by decompressing it. Since a streaming reader follows the local headers
  and an extractor the directory, it also reports where they would
  disagree: duplicate names, overlapping entries, another end record, a
  Unicode Path extra naming another path, zip64 records that disagree,
  names that leave the extraction directory. A zip past 512 MiB (a
  Google Takeout archive, a backup) is read by range: its end record,
  directory and local headers are read from the file where they say
  they are, and each entry's data stays in the file as an extent — a
  token that is its byte range (`‹N bytes at P, left in the file›` in
  the dump). The tape and its findings are the same as when it is read
  whole; lossless means every token matches the file at its offset and
  together they cover it. `--report` streams each entry's data from the
  file for its CRC-32; the outline and tfind never read it. Zip64
  archives past 4 GiB work the same way. An entry is never inflated
  past the size its headers declare (`size-mismatch`): a forged size
  is how a zip bomb hides.
- **MDZip (`.mdz`, [mdzip.org](https://mdzip.org), spec 1.2.2).** A zip
  of Markdown documents and their assets, with an optional
  `manifest.json`. It is the zip mode's tape, and `--report` adds what
  the spec asks of a reader: entry paths (no `..`, `.`, empty segments,
  reserved or control characters), names equal after NFC, a file that is
  also a directory, names that differ only in case, names not UTF-8,
  symbolic links and special files, methods other than stored and
  deflate, encryption, the resource limits (an entry past 1 GiB or
  1000:1, past 4 GiB in all); the manifest (unreadable, a critical field
  wrong — `spec.version`, `mode`, `entryPoint` — a descriptive one
  ignored, a member twice, a cover that is not there); the entry point
  by the spec's rules, never a silent fallback; and every link in every
  Markdown document (inline, images, references, HTML `src`/`href`,
  not in code) resolved inside the archive — found, a URL, leaving the
  archive, or unresolved. tfind searches the documents' text, line by
  line. Run against the spec's own conformance fixtures (copied to
  `conformance/mdzip/`, CC BY 4.0): all 136 rule cases and 12 archives.
- **JPEG and TIFF, with their EXIF (`.jpg`; `.tif`, and the raw formats
  built on TIFF — `.dng`, `.nef`, `.cr2`, `.arw`, `.rw2`, …).** Read as
  bytes like zip. A JPEG is `image { … }` from SOI to EOI, a segment per
  marker (the scan data inside `SOS`); the EXIF block in `APP1` is a TIFF
  structure, and its directories point at each other and at their values
  by offset — so they are collected first and laid down in byte order:
  `tiff { IFD0 { Make; Orientation; … } ExifIFD { … } GPS { … } IFD1 { … }
  image { … } }`, the thumbnail an image again. The outline shows each
  entry's value (`Orientation: 6 (rotate 90 CW)`, `ExposureTime: 1/250`);
  `--report` adds stray or trailing bytes, segments cut off, offsets
  outside the block, directories cut off or reached twice, overlapping
  data, and a summary: sizes, segments, directories, camera, Orientation,
  dates, GPS.
- **PNG (`.png`, `.apng`).** `png { … }` from the signature to IEND, a
  chunk per element (length and type, data, CRC); text chunks' keywords
  split off, `eXIf` read as the same TIFF block as a JPEG's EXIF. The
  outline decodes IHDR, text (zTXt inflated, iTXt as UTF-8), tIME, pHYs;
  `--report` adds chunk-order findings (IHDR not first, IDAT split,
  PLTE after IDAT, unknown critical chunks), checks every CRC-32, and
  inflates the image data against the size IHDR gives.
- **Tar archives (`.tar`).** `tar { … }` closed by its two zero blocks, an
  element per header named for its type (`file`, `dir`, `symlink`, `pax`,
  `longname`, …), pax and GNU extension headers where they lie, and their
  effect resolved once by the spec: the outline shows the name and size each
  member really gets. Findings are damage (checksums, cut-off data, no end)
  and the places tar readers disagree — ustar, GNU and pax mixed, a pax size
  that reframes the data, a lone zero block, names that leave the
  directory. The members are also extracted in a dry run, in order, to
  find where two extractors would write different trees: a symlink then a
  file of the same name (replace the link, or write through it?), a member
  under a symlink or a file, a hardlink to something missing, later, a
  symlink, a directory, or written again after the link. Checked against
  every case of tar-minefield, the tree cases included. A tar past 512
  MiB is read by range, like a zip: each header is read where the sizes
  before it say it is, and each member's data stays in the file as an
  extent (as do a damaged run, record padding or trailing bytes past
  1 MiB) — same tape, findings and report as when it is read whole. A
  pax or GNU long-name header past 1 MiB is then not read either
  (`extension-not-read`). A compressed tar is unwrapped in memory first,
  so a `.tar.gz` past 512 MiB needs the memory for its unwrapped bytes.
- **Compressed files (`.tar.gz`, `.tgz`, any `.gz`).** Unwrapped before
  tokenizing by `codecs/`, outside the tokenizers: the inner file's own mode
  reads the decompressed bytes (`x.tar.gz` → tar, `x.svgz` → xml; on stdin,
  a tar is recognised by its magic). The tools print a `gzip:` line first
  (members, sizes, the stored name) and the wrapper's own findings by offset
  in the compressed file: CRC or size mismatch, cut-off data or trailer,
  several members, trailing bytes, a stored name that `gunzip -N` would
  write outside the directory. **zstd** (`.tar.zst`, `.tzst`, any `.zst`)
  the same way: its frames walked by hand, a `zstd:` line (frames, window,
  checksum), and findings for damage (checksum, cut-off blocks, reserved
  bits) and where zstd readers disagree (several frames, skippable frames,
  trailing bytes, a window over the 8 MiB every decoder must support, a
  dictionary the file does not carry).
- **PDF (`.pdf`).** The object syntax goes on the tape as the token
  language it is — names, numbers, strings, `<< >>` dicts and `[ ]` arrays
  inside `obj { … }` elements, streams as `stream { data }`, the xref table's
  entries, the trailer — every byte kept. The outline is one line per object
  (`3 0 obj << /Type /Page /Parent 2 0 R … >>`). Findings compare the xref
  with where the objects really are, the way readers quietly repair it:
  offsets that miss (or are all shifted), objects no xref lists, a
  `/Length` that does not reach `endstream`, a missing `endobj`, stray or
  trailing bytes. `--report` inflates compressed xref streams (PDF 1.5) to
  check them too, and sums up revisions, objects by `/Type` and the Info
  dict. Object streams (PDF 1.5, where most objects of a modern PDF live)
  are decoded: the outline shows their objects one level under them, and
  the report checks them against the xref — the index the xref gives
  against the object the stream holds there. The report walks the page
  tree as a viewer does — one line per page with its size, rotation,
  contents and fonts, inherited from the tree — and reports where a reader
  trusting another field would differ: a `/Count` that is not the number of
  pages, a `/Parent` that does not point back, a missing kid, a loop.
  Page content streams are decoded and read as the token language they are
  (`BT /F1 12 Tf (Hello) Tj ET`), on tapes of their own: the text each page
  shows comes through its fonts (ToUnicode maps, simple encodings, glyph
  widths for where words break) into the outline, the report and tfind,
  which also searches inside object streams.
- **Per-language lexical tables.** JS, C, Python, XML, HTML. The scanner is
  language-agnostic; the swappable table is the only thing that changes. Tables
  can be **harvested** from real TextMate grammars (`harvest.js`).
- **Two structure systems on one tape.** Free-form braces *and* the line-based C
  preprocessor (`#if … #endif`) coexist; where they interleave instead of nest,
  the crossing is reported (a *seam*), never enforced.
- **Provenance policy.** A seam is a **warning for library code**, an **error for
  your own** — the two halves of Postel's Law (be liberal in what you accept, be
  conservative in what you send). See the design spine.
- **Breadth-first projections.** `outline()` for the depth-0 skeleton;
  `defuse.js` for a def/use view (top-level adjacency + use-before-def) *without
  materialising the dependency DAG*.

## Quick start

```cmd
node scan.js src\               :: walk a tree (auto-detect language)
node scan.js --own src\         :: your code: seams are errors
node scan.js -l c kernel\*.c    :: force the C table
node scan.js --defuse app.js    :: balance + def/use projection (JS)
node scan.js --tape app.js      :: print the structural tape as indented ASCII
node scan.js --outline 1 app.js :: folded breadth-first view (raise to peel)
node sfdiff.js old.js new.js    :: subforest diff — whole units, not line deltas
node tdump.js app.js            :: token dump (pool index/value; quiet whitespace)
node tdump.js --signal app.js   :: significant tokens only; --full = revertible
node tdump.js --outline 2 spec.json :: folded breadth-first view, any of the 7 modes
node tdump.js --outline 2 "openapi-exploration\transsmart\Transsmart APIv2.postman_collection.json"
                                :: a real 3.4MB/46k-token Postman collection, still
                                :: readable: top level folds to info/item/auth/event
node tdump.js --outline 3 samples\sample.html
                                :: HTML element tree; ~ marks an omitted end tag,
                                :: attributes are hidden
node tdump.js --outline 3 --clike samples\sample.xml
                                :: the same tree C-like: catalog { … }, br;, "text"
                                :: (omitted end tags as li ~ … ~, &amp; shown as &)
node tdump.js --outline 99 --clike samples\sample.qmd
                                :: Quarto: h1 ~ … ~ sections, div.callout-note { … },
                                :: div[layout-ncol] { … } for ::: {layout-ncol=2},
                                :: cell.r { … }, raw.html { … }, sc.include { … },
                                :: details { summary { … } … } HTML blocks,
                                :: sc.pagebreak;
                                :: ul ~ li ~ … ~ ~ lists, blockquote ~ … ~,
                                :: dl ~ dt ~ … ~ dd ~ … ~ ~ definition lists,
                                :: [ [ "Id" "Amount" ] … ] pipe, grid and
                                :: simple (dash-column) tables,
                                :: caption ~ … ~ after one;
                                :: a stray ':::' shows as } ::: …?
node tdump.js --outline 99 --clike samples\sample.ics
                                :: iCalendar: VEVENT { DTSTART;TZID=…: "…" … },
                                :: folded lines joined in the view
node tdump.js --report samples\sample.ics
                                :: findings with lines, plus components, folds
                                :: (space or tab), line ends, longest line
node tdump.js --outline 99 --clike samples\sample.eml
                                :: email: Subject: "…" decoded, multipart/mixed { part ~
                                :: … ~ }, text/csv "totals.csv": base64, 26 bytes
node tdump.js --report samples\sample.eml
                                :: findings, bodies by type, nesting, attachments
node tdump.js --report samples\sample.mhtml
                                :: a saved page: root, resources, references found,
                                :: missing (cid:) or external
node tfind.js België samples\sample.mhtml
                                :: found in the quoted-printable HTML, decoded
node tdump.js --report samples\sample.mbox
                                :: messages, envelope dates against Date:,
                                :: Message-IDs, >From lines, then the eml summary
node tfind.js café samples\sample.mbox
                                :: decoded bodies, each named by its message
node tdump.js --report --window 0.0003 samples\sample.mbox
                                :: the same report, read in 3 windows (any mbox
                                :: past 512 MiB is, in 256 MiB windows)
node tdump.js --outline 99 --clike samples\sample.zip
                                :: zip: entry "data/totals.csv": deflate, 33 → 520 bytes,
                                :: directory { file "…": … @ 127 }, the archive comment
node tdump.js --report samples\sample.zip
                                :: findings by byte offset, entries by method, CRCs
node tdump.js --report samples\sample.mdz
                                :: the zip report, then mdzip: manifest, entry
                                :: point, links resolved (one left unresolved)
node tfind.js folded samples\sample.mdz
                                :: found in index.md, line 7 (inflated)
node tdump.js --outline 99 --clike samples\sample.tar
                                :: tar: pax: path="…" then file "…": 55 bytes, 0644, …
node tdump.js --report samples\sample.tar
                                :: findings by byte offset, format, members, the end
node tdump.js --report samples\sample.tar.gz
                                :: gzip: 1 member, 570 -> 10240 bytes, …; then the tar report
node tdump.js --report samples\sample.tar.zst
                                :: zstd: 1 frame, 530 -> 10240 bytes, window 10 KiB, …
node tdump.js --outline 99 samples\sample.pdf
                                :: pdf: 3 0 obj << /Type /Page … >>, xref, trailer, %%EOF
node tdump.js --report samples\sample.pdf
                                :: findings by byte offset, revisions, xref checked, Info
node tdump.js --outline 99 samples\sample.jpg
                                :: jpeg: image { APP1 "Exif" { tiff (big-endian) {
                                :: IFD0 { Orientation: 6 (rotate 90 CW) … } … } } }
node tdump.js --report samples\sample.jpg
                                :: findings by byte offset, size, segments, EXIF facts
node tdump.js --report samples\sample.png
                                :: png: chunks, CRCs, image data inflated, text, EXIF
node tfreq.js src\              :: token/operator-role frequencies over a tree
node tfind.js -u 2 "PRINT?rawJob=true" "openapi-exploration\transsmart\Transsmart APIv2.postman_collection.json"
                                :: zoom by CONTENT instead of depth — breadcrumb of
                                :: enclosing containers, then the request the match
                                :: belongs to in full (--up widens past a narrow
                                :: nearest ancestor; drop it to see the breadcrumb first)
node tfind.js 25.50 samples\sample.html
                                :: in HTML the breadcrumb is the enclosing elements
node tfind.js totals samples\sample.tar.gz
                                :: binary formats zoom to their outline line:
                                :: file "data/totals.csv": 55 bytes, 0644, …
node tfind.js 1250 samples\sample.pdf
                                :: also the text a PDF page shows, decoded:
                                :: text "North 1250, South 2500" and its BT … ET
                                :: (td <- tr <- tbody <- table#orders <- body <- html)
node scan.js --help             :: full usage
```

`scan.js` exits `0` clean, `1` if findings, `2` on a usage error (grep/linter
convention).

## Repository layout

```
scan.js              CLI front end (extension detection, recursive walk, policy)
validate.js          batch validator + built-in self-test suite
test.js              regression assertions (unilexer languages + tools)
lexical-scanner.js   the structural scanner + the lexical tables
                     (JS/C/PY/XML/HTML; unilexer imports HTML_TABLE)
bracket-scanner.js   milestone-1 reference: bracket-only scanner
harvest.js           derive a lexical table from a *.tmLanguage.json grammar
defuse.js            breadth-first def/use projection (rides unilexer.js)
tdump.js             token dump: pool index/value pairs; full | brief | signal
                     | outline (folded breadth-first view, any of the 7 modes)
tfreq.js             token frequencies (class / op-role / keyword) for tuning
                     the byte allocation — the data the 13e rule consumes
tfind.js             zoom into a tape by CONTENT, not depth: breadcrumb of
                     enclosing containers + the nearest named/keyed
                     ancestor (or, in XML/HTML, element) in full — for
                     finding one thing in a spec too big to peel
                     --outline layer by layer
unilexer.js          ONE lexer, ONE tape: value pools + structural links in a
                     single pass; tag byte IS the mnemonic
                     (JS, XML, HTML, Rust, Oracle SQL/PLSQL, Python, YAML,
                     JSON5 [also accepts plain JSON], Quarto qmd [block
                     structure], iCalendar/vCard, MIME email, zip, tar, PDF,
                     JPEG and TIFF with EXIF, PNG [binary, read as latin1] —
                     Python/YAML via the indentation bracket family :{ }: );
                     the code languages live here, the document and binary
                     formats in formats/
tape-defs.js         the tape's shared vocabulary: classes, structural tag
                     bytes, tag byte → class tables (unilexer + formats/)
formats/             one module per document or binary format — qmd, ics,
                     eml, zip, tar, pdf, image (jpeg/tiff/png): the tokenizer (a
                     UniLexer method), and beside it <name>.view.js, how
                     tdump shows it (outline lines, --report checks and
                     summary)
bytes.js             reading binary data held as latin1: byte readers,
                     CRC-32, a bytes label for outlines
valuetape.js         §13b spike (historical; superseded by unilexer.js)
mergegate.js         §13c spike: scanner as a structure-aware merge gate
sfdiff.js            subforest diff — compare versions as whole top-level units
tokenizer.js         the original flat value-token tape (historical; demo-only)
token-tags.js        the mnemonic tag-byte scheme (shared by unilexer + tokenizer)
version.js           the one version string (read from package.json)
conformance/         qmd mode against the 652 CommonMark spec examples
                     (node conformance/commonmark.js; test.js pins it)
demos/               runnable demos for each piece (node demos/demo-*.js)
samples/             real files used for validation (incl. a C TextMate grammar)
openapi-exploration/ real-world OpenAPI/API specs (AGV services, a Transsmart
                     Postman collection) for exercising --outline beyond
                     samples/-sized fixtures
*-keywords*.csv      runtime-loaded keyword vocabulary, one word per line —
                     rust-keywords.csv, python-keywords.csv,
                     sql-keywords-oracle.csv (see unilexer.js's
                     loadKeywordCsv(); the source of truth for each
                     language's "no free letter" keyword tier)
docs/                design docs (see below)
CHANGELOG.md         progress and setbacks across the PRs
eslint.config.mjs    ESLint 10 flat config (npm run lint)
.github/workflows/   CI: lint + test on Node 22, 24, 26
```

## The two layers

1. **Value-token tape** (`tokenizer.js` + `token-tags.js`) — the original work: a
   64-bit-per-token flat tape with an intern pool and mnemonic tag bytes, where
   every token is `(tag, flags, payload)`. Documented in
   [`docs/DESIGN.md`](docs/DESIGN.md).
2. **Structural scanner** (`lexical-scanner.js` and friends) — the tolerant,
   positional structure-and-seam layer this project is mostly about. Documented
   in [`docs/tape-parser-design-decisions.md`](docs/tape-parser-design-decisions.md).

`defuse.js` rides on layer 1 (it needs interned names); `scan.js` / `validate.js`
ride on layer 2.

## Docs

- [`docs/tape-parser-design-decisions.md`](docs/tape-parser-design-decisions.md)
  — the living design spine: philosophy (Postel's Law + Chesterton's Fence), the
  recognition taxonomy (§2a), and future directions (§13: def/use, value/index,
  structure-aware merge; §13g: formats on the list, and follow-ups
  to the ics, eml, zip, jpeg and png modes; EXIF, PNG, tar and PDF since built).
- [`docs/lexical-tables-findings.md`](docs/lexical-tables-findings.md) — what
  validating tables against real files revealed (harvested-table holes, the
  `<…>` include hazard, the resolved JS regex hole).
- [`docs/DESIGN.md`](docs/DESIGN.md) — the original value-token tape design.
- [`CHANGELOG.md`](CHANGELOG.md) — the progress-and-setbacks history.

## Status

Version **0.22.0** (`node tdump.js --version`; every tool reports the
`package.json` version). Working prototype, JavaScript, no runtime
dependencies (Node 22+; `package.json` marks the `.js` files as ESM).
`npm test` runs
`validate.js` (tables vs real files) and `test.js` (regression assertions);
`npm run lint` runs ESLint 10 (`eslint.config.mjs`: recommended rules,
always semicolons, `eqeqeq`, `prefer-const`, `no-var`; `samples/` and
`openapi-exploration/` are scanner input, not linted — the only dev
dependencies). qmd mode reconstructs all 652 CommonMark spec examples
and matches the block structure of 640 (`node conformance/commonmark.js`
lists the rest and why). CI runs both on Node 22, 24 and 26 for every push and PR.
Tables are linter-grade and tolerant, not a compiler. See the CHANGELOG for
what's landed and what's still sketched.

## License

MIT — see [LICENSE](LICENSE). The CommonMark spec examples in
`conformance/commonmark/` keep their own license (CC BY-SA 4.0); see the
README there.
