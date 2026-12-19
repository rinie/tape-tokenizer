# Changelog

Progress **and setbacks** across the project, by merged pull request. Dates are
merge dates; version lines (`## v0.8.0`) mark where a numbered version was
cut. This is a prototype log, not a SemVer release history — it records
what was learned, including the wrong turns, in the spirit of the design's own
"observe and report, nothing swallowed in silence."

The arc: a flat **value-token tape** (PR #1, pre-project) grew into a tolerant,
positional **structural scanner** (#2–#10), with the design philosophy
(Postel's Law + Chesterton's Fence) crystallising along the way; then the
housekeeping wave (#11–#14: layout, line endings, surface conventions), the
**breadth-first projections** built on it (#15–#18: tape views, the §13 spikes,
the subforest diff), and the **consolidation + encoding wave** (#20–#25: one
lexer/one tape, the RATFOR projection principle, and the byte-encoding rule —
direct bytes for closed vocabularies, indirection only for real variation).
Then content search (#45–#47: `tfind.js`), a review pass with the first
regression suite (#50), and the **HTML wave** (#51–#57: optional end tags,
HTML mode in unilexer, content-based ends, attribute-free outlines, and a
sample page that exercises all of it), a docs sync (#58), and the **C-like
outline** (#59–#62: `tdump --clike`, matching `~` for omitted end tags, text
without layout whitespace and with character references decoded; #63–#64:
docs and an entity-bearing HTML sample). Then a first **Markdown** step
(#65: Quarto qmd block structure — sections, fenced divs, code cells,
shortcodes — tolerantly, where Quarto 2's own parser is strict; #66–#67:
docs, complete argument-less shortcodes), cut as **v0.8.0**. After it, qmd
lists (`ul`/`ol`/`li ~`) and pipe tables in a `[]` layout (#69), a list
item's line as a block of its own (#71), grid tables in the same layout
(#72), an outline fix for a table right after a tag (#73), a sibling
list item after a nested one (#75), escaped cells with their language
(#77), and block quotes (#78), cut as **v0.9.0**. After it, indented code
and footnotes (#80), definition lists (#82), raw blocks named by their
format (#84), and table captions (#86), cut as **v0.10.0**. After it,
raw HTML blocks (#89), ESLint 10 with CI (#91), attribute-only divs
named by their first key (#93), setext headings (#95), and simple and
multiline tables (#96), cut as **v0.11.0**. After it, Pandoc's fancy
list markers (#98), fence bodies in list items shown dedented (#99),
a thematic break after a list item ending the list (#101), and line
blocks (#102), cut as **v0.12.0**. After it, ATX closing hashes hidden
(#104), indented code labels dedented (#105), a CommonMark spec
conformance harness (#106), a heading in a list item ending with the
item (#107), spaced nested and indented quote markers (#108), a list
needing a blank line after a paragraph (#109), indented code in quotes
and after headings (#110), fewer > marks continuing a quoted paragraph
(#111), and an HTML block in a list item ending with it (#112), cut as
**v0.13.0**. After it, an iCalendar/vCard mode with `tdump --report`
(#114), and a MIME email mode (#115), cut as **v0.14.0**. After it,
the first binary format: zip (#117), the format ideas written down
(#118), JPEG/TIFF with their EXIF (#119), PNG (#120), and the formats
split into modules of their own (#121), cut as **v0.15.0**. After it,
tar, where readers disagree (#123), PDF (#124), and zip's own
disagreements (#125), cut as **v0.16.0**. After it, `.tar.gz` through a
codec layer kept apart from the tokenizers (#127), cut as **v0.17.0**.
After it, zstd in the same layer (#129), PDF object streams (#130), and
tfind on binary formats (#131), cut as **v0.18.0**. After it, the PDF
page tree (#133) and the text PDF pages show, searchable (#134), cut as
**v0.19.0**. After it, tar's extracted tree (#136), cut as **v0.20.0**.
After it, MHTML and MIME bodies read as a reader does (#138), cut as **v0.21.0**.
After it, mailboxes (#140), mailboxes past 512 MiB read in
windows (#141), zips past 512 MiB read by range (#142), and tars
past 512 MiB read by range (#143), cut as **v0.22.0**.
After it, MDZip archives (#146).

## PR #146 — mdz: MDZip archives (mdzip.org) · 2026-12-19

- A `.mdz` (MDZip, spec 1.2.2) is a zip of Markdown documents and their
  assets with an optional `manifest.json`. It is tokenized as a zip (the
  same tape); `formats/mdz.js` holds the spec's rules as pure functions
  and `formats/mdz.view.js` applies them to the archive's entries.
- `--report` adds an `mdzip:` section and `mdz-` findings: invalid
  entry paths, NFC duplicates, a file that is also a directory, case-only
  twins, names not UTF-8 or UTF-8 without bit 11, symbolic links (never
  followed) and special files, methods other than 0 and 8, encryption,
  the spec's reference resource limits; the manifest checked field by
  field (critical fields are errors, descriptive ones ignored with a
  warning, duplicate members reported, a missing cover); the entry point
  by Section 5.5 without silent fallback; every link in every Markdown
  document resolved per Section 9.3 — percent-decoded once, NFC,
  case-sensitive, `..` never clamped — and counted as inside, URL,
  outside the archive, or unresolved (a finding).
- tfind searches the documents' text, each match named by its line.
- The zip view no longer inflates an entry past its declared size: one
  that does is `size-mismatch` (the spec's forged-size zip bomb), as is
  intact data whose size differs from the headers'.
- `conformance/mdzip/`: the spec's shared fixtures, copied with their
  CC BY 4.0 attribution; `conformance/mdzip.js` runs them. All 136 rule
  cases (paths, entry sets, NFC matching, manifests, entry points, links)
  pass, and its 12 archives — symlinks, BZIP2, project mode, hostile
  content, three zip bombs — report what the cases expect. The rendering
  checks and producer round-trips do not apply (nothing is rendered or
  written).
- `samples/sample.mdz`: a small guide with a manifest, two chapters, an
  SVG cover, a URL, a link outside the archive, and one link left
  unresolved on purpose.

## v0.22.0 · 2026-12-15

Four steps after v0.21.0 (#140–#143): **mailboxes**, and files past
Node's 512 MiB string limit. An mbox splits at its envelope lines, each
message read as eml, with envelope checks (dates, Content-Length,
duplicate Message-IDs). A larger mbox is read in 256 MiB windows cut
before a `From ` line. A zip or a tar past 512 MiB is read by range: the
headers (and a zip's directory) come from the file, each member's data
stays there as an extent, and zip CRCs are checked by streaming.
Zip64 archives past 4 GiB work. 57 local mailboxes up to 670 MB
(about 49,500 messages) stay lossless with no throws; generated zips
of 631 MB and 4.4 GB and a 639 MB tar read lossless.

## PR #143 — tar: past 512 MiB, read by range · 2026-12-15

- A tar's headers say how far it is to the next one, so a tar past the
  string limit is read the way #142 reads a zip: `openSource` hands the
  tokenizer a `ByteSource`, each header is read where the sizes before
  it put it, and each member's data goes on the tape as an extent — as do
  a damaged run skipped to the next header, record padding and trailing
  bytes, past 1 MiB. The end's padding is scanned a block at a time.
- A pax or GNU long-name header past 1 MiB is left in the file too, and
  reported (`extension-not-read`): its records are not applied.
- The helper that emits a run of bytes as text or as an extent is shared
  (`extentEmitter` in `bytes.js`), used by zip and tar; a ByteSource
  has `charAt`.
- A compressed tar (`.tar.gz`, `.tar.zst`) is unwrapped in memory as
  before, then read by range when the result is past 512 MiB.
- Tests: every tar the tar tests build, and 300 fuzzed ones, give the
  same tape, outline and report read by range as read whole; the sample
  tar, tar.gz and tar.zst opened by range; a 5 GiB tar that is never
  written reads with its offsets past 4 GiB.
- Checked locally on a 639 MB pax tar written by Windows' bsdtar (5,008
  members, 3 of 200 MiB): report in 0.4 s, outline 0.5 s, lossless; the
  same gzipped (629 MB → 639 MB) in 12 s, most of it the unwrapping.

## PR #142 — zip: past 512 MiB, read by range · 2026-12-15

- A zip says where everything is: its end record, its directory, and the
  offset of each entry's local header. So a zip past the string limit is
  no longer refused: `openSource` hands the tokenizer a `ByteSource`
  (`codecs/bytesource.js`), which answers the string methods a binary
  tokenizer uses (`charCodeAt`, `startsWith`, `slice`, `indexOf`, …)
  from the file through a small page cache. The zip tokenizer runs
  unchanged on it, except that each entry's data — and any run of
  unaccounted bytes past 1 MiB — goes on the tape as an **extent**: a
  token whose bytes stay in the file (`u.extentOf(t)` gives its range).
  The scans for signatures (a descriptor, another end record) look only
  outside the entries' data.
- Lossless for such a tape is `u.lossless()`: every token matches the
  file at its offset, extents cover their range, and together they run
  from the first byte to the last. Every tape has `lossless()` now; the
  tools use it in place of `reconstruct() === src`.
- Offsets past 4 GiB: a tape over such a file keeps them in a
  Float64Array (Uint32Array otherwise).
- `tdump --report` streams each extent through inflate for its CRC-32
  (zlib's `crc32`), so the report is asynchronous for such a zip; the
  outline, the dump (`‹N bytes at P, left in the file›`) and tfind read
  only the headers.
- The view now reads directory records through their zip64 extra: an
  archive past 4 GiB showed the 0xFFFFFFFF placeholders for sizes and
  offsets, and matched records to entries by them.
- Tests: every zip the zip tests build, and 300 fuzzed ones, give the
  same tape, outline and report read by range as read whole; a 5 GiB
  zip64 file that is never written (zeros but for its headers) reads
  with its offsets and sizes past 4 GiB.
- Checked locally on generated archives: 631 MB with 20,004 entries
  (report about 6 s, outline 0.5 s), and 4.4 GB zip64 (report about
  3 s), both lossless with every CRC ok, and listed and extracted the
  same by Windows' bsdtar.

## PR #141 — mbox: past 512 MiB, read in windows · 2026-12-14

- A tape holds its source as one string, and Node's strings stop at
  2^29 − 24 characters. An mbox is a run of independent messages, so a
  larger one is now read in windows (`openSource`/`windowsOf` in
  `codecs/index.js`): about 256 MiB each, cut just before a line that
  starts `From `, each its own tape and lossless on its own. The file is
  read window by window through a descriptor (a gzipped mbox from its
  unwrapped buffer), so memory is one window's, not the file's.
  `--window <MB>` (`-w`) asks for windows of another size, on any mbox.
- `tdump --report` adds the windows up: eml and mbox reports are now
  `collect` (one tape into the totals, returning its findings) and
  `lines` (the totals). Findings get their line in the file; a
  Message-ID first seen in an earlier window is still a duplicate ("first
  on line N"). The outline and the dump go window by window under a
  `── window k: bytes a–b of n, from line L ──` line; tfind searches
  each window and numbers messages through the file.
- A mailbox's many `multipart/related` are summed on one line (root,
  resource and reference lines for five or fewer), and attachments are
  listed up to 50, then counted.
- A zip or a pdf points back and forth by offset and cannot be cut like
  this; past 512 MiB they keep the clear refusal from #140.
- Checked locally on the seven mailboxes #140 could not read (540–670 MB,
  12,065 messages): each in 3 windows, lossless, about 10 s, Node's
  default memory; findings spot-checked to land on the right line. A
  275 MB mailbox read whole and in 64 MiB windows (5) gives the same
  report, finding for finding.

## PR #140 — mbox: mailboxes, each message read as eml · 2026-12-14

- `tokenizeMbox` (`formats/eml.js`, sharing the eml parser): every line
  starting `From ` separates, as mboxo, mboxrd and Thunderbird read it;
  each message is `message ~ … ~` from its envelope line, holding the
  entity the eml mode reads, so an unclosed multipart ends with its
  message instead of swallowing the next. `.mbox`/`.mbx`, and a file
  with no known extension whose first line is an envelope (Thunderbird's
  folders) is sniffed as mbox.
- Findings: `mbox-text-before-envelope`; `mbox-separator-not-an-envelope`
  (no sender and asctime date: a body line never escaped as `>From`,
  which splits its message there) or, when header fields follow,
  `mbox-envelope-without-date` (Thunderbird wrote a bare `From ` twice
  in the archive checked); `mbox-content-length-mismatch` (a reader
  that trusts it cuts the message elsewhere); `mbox-message-id-duplicate`.
- `formats/mbox.view.js`: `--report` sums up the envelopes — senders,
  the range of their dates, messages earlier than the one before, and
  how many Date: headers are more than a day from their envelope (arrival
  against sending time: sorting by the wrong one put a mail days down a
  list in a JMAP client) — Message-IDs, `>From` lines, blank lines
  before envelopes, then the eml summary over every message. tfind's
  decoded text names its message (`message 2 "Subject" (date)`).
- Content-IDs are now kept per message: in a mailbox the same newsletter
  logo's `cid:` is in many mails, and a reference must resolve within
  its own message. Before this, 1,653 duplicates were reported over the
  archive below, and references could land on another mail's part.
- `qpBytes` writes runs between escapes whole into one buffer: it pushed
  every character's bytes one by one, 3.4 s of a 25 MB mailbox's 4.7 s
  report.
- A file past Node's largest string (2^29 − 24 characters) cannot be one
  tape: tdump and tfind now say so instead of a bare "cannot read".
- `samples/sample.mbox`: three messages — a `>From` line, a QP
  multipart/alternative with an encoded Subject, a Date: twelve days
  before its envelope; `*.mbox` keeps its bytes in Git.
- Checked: a local mail archive (not in the repo), 50 mbox files up to
  381 MB, 37,431 messages: all lossless, none throws, at most 8.5 s a
  file. 9,569 Date: headers are more than a day from their envelope
  (mail copied in by Thunderbird keeps its copy time there). The three
  Content-Length mismatches are real (bodies changed in transit after
  the sender set it). Seven more files, 540–670 MB, are past the string
  limit and were not read. A 20,000-case mutation fuzz of mbox, MHTML and
  eml samples run as a mailbox: lossless, no throws.

## v0.21.0 · 2026-12-14

One step after v0.20.0 (#138): **MHTML** and MIME bodies read as a
reader does. Encoded bodies are decoded and checked (base64,
quoted-printable, unknown encodings, duplicate Content-IDs), and a
multipart/related resolves its root, resources and every reference by
`cid:` or Content-Location, honouring Content-Base and `<base href>`.
`--report` summarises it, and `tfind` searches the decoded HTML and
plain text. Eight Chrome-saved pages give no findings; 6,742 archived
messages stay lossless with no throws.

## PR #138 — eml: MHTML, and MIME bodies read as a reader does · 2026-12-14

- Prompted by Portable Markdown (`.pmd`, a new "PDF alternative" that
  embeds fonts and images as base64 in one text file): MIME solved the same
  problem in 1999 with `multipart/related` (RFC 2557) — a root document,
  resources with their own headers, `cid:` and Content-Location
  references — and Chrome still saves pages that way (`.mhtml`). The eml
  mode already parsed the structure; this reads what it holds.
- `formats/eml.parts.js`: the MIME entities on the tape (leaf bodies,
  multiparts, forwarded messages) with their headers, decoded bodies, and
  findings — `bad-base64` (outside the alphabet, padding inside, not a
  multiple of four), `bad-quoted-printable` ('=' not starting a hex pair
  or soft break; lower-case hex is decoded, not flagged),
  `unknown-transfer-encoding`, `encoded-multipart`,
  `content-id-duplicate`.
- Each `multipart/related` is resolved: the root (`start=`, else the
  first part), and every reference its HTML, CSS and SVG make, anywhere
  under it (the HTML of a mail often sits in a `multipart/alternative`
  that is the root) — by `cid:` (Content-ID, or Chrome's
  `Content-Location: cid:…`) or by Content-Location against the part's,
  `Content-Base` or `<base href>`. Findings: `related-cid-missing`,
  `related-unreferenced`, `related-start-missing`,
  `related-type-mismatch`, `content-location-duplicate`; references
  that leave the file are counted as external.
- `--report` adds transfer encodings and a `multipart/related:` block
  (root, resources by type, references found / missing / external,
  unreferenced); resources of a related are no longer listed as
  attachments. A body without a file name is named by its
  Content-Location in the outline. A body after a blank line (a layout
  token before its text) is now one outline line too.
- tfind: `view.inner` decodes quoted-printable and base64 HTML and plain
  bodies in their charset; HTML is read on a tape of its own for its text
  (not script or style), plain text by paragraph.
- `entities.js`: tdump's character-reference decoder, shared.
- `samples/sample.mhtml`: a hand-made saved page (QP HTML, CSS by
  `cid:`, two PNGs by location, relative and absolute); `*.mht` and
  `*.mhtml` keep their CRLF bytes in Git.
- Checked: 8 pages saved by Chrome (Wikipedia, MDN, the RFC editor,
  GitHub, …): no findings, every reference resolved, nothing unreferenced.
  6,742 real messages from a local mail archive (2005–2026; not in the
  repo): all lossless, none throws; findings went from 122 unreferenced
  resources (a first version that only scanned the related's own
  children) to 21, each checked by hand and real — HTML naming
  `spacer.gif` where the parts only have Content-IDs, a forwarded
  Outlook mail whose cid: and Content-ID disagree, unused Gmail inline
  images — plus 32 missing cid: (Outlook's `filelist.xml`), 3 bad base64
  and 2 bad quoted-printable. A 20,000-case mutation fuzz of MHTML and
  eml never throws and stays lossless (it found one crash: a damaged page
  leaving nameless tag tokens, now guarded).

## v0.20.0 · 2026-12-13

One step after v0.19.0 (#136) that closes tar-minefield. A **dry-run
extraction** creates the members in order and reports where two
extractors would write different trees: a path reused as another kind,
members under a symlink or a file, and hardlinks that point nowhere,
forward, at a symlink or directory, or at a target written again later.
All 188 cases stay lossless, every case to reject now has a finding, and
no case to accept gets one.

## PR #136 — tar: the extracted tree · 2026-12-05

- The last open part of tar-minefield: the 45 cases about kinds (K) and
  the order and state of the extracted tree (S). 30 of them, all to
  reject, had no finding; now every one does, and no case to accept gets
  one (all 188 cases, still lossless).
- A dry-run extraction (`treeFindings` in `formats/tar.js`) creates the
  members in order, with implied directories, and reports where two
  extractors would write different trees: a path reused as another kind
  (`duplicate-path`: a symlink then a file — replace the link, or write
  through it?), a member under a symlink (`through-symlink`) or a file
  (`under-file`), and hardlinks to a missing, later, symlink or directory
  target, to themselves, absolute, with a trailing slash, with another
  mode, or whose target is written again after the link
  (`hardlink-…`). A directory after its contents or listed twice, a file
  written twice, and a hardlink spelled `./a` stay ordinary.
- Per header: fifos and devices (`special-file`: created, written as empty
  files, or skipped), names that are `.` or end in `/.` on non-directories
  (`dot-name`), an empty name with a prefix (`prefix-without-name`), pax
  `mode` and ACL records (`pax-mode`, `pax-acl`), a base-256 mode
  (`mode-base256`).
- In the wild: 1,832 tar archives (npm tarballs, GNU tar, bsdtar, git and
  Python archives, compressed or not) give no tree finding but three, each
  in another tar library's deliberately bad test fixture (`invalid.tar`,
  `bad-link.tar`). A 20,000-case fuzz never throws.

## v0.19.0 · 2026-12-05

Two steps after v0.18.0 (#133–#134) that read a PDF the way a viewer
does. **The page tree** is walked with inheritance: `--report` lists the
pages with size, rotation, contents and fonts, and reports where a reader
trusting `/Count` or `/Parent` would show other pages. **Content streams**
are read as the token language they are, on tapes of their own: the text
each page shows comes through its fonts (ToUnicode maps, simple
encodings, glyph widths for word breaks) into the outline and the report,
and tfind searches it, and the objects inside object streams, too.

## PR #134 — pdf: content streams, the text pages show, searchable · 2026-12-05

- The pdf tokenizer gains a body mode (`tokenizePdf(src, { body: true })`):
  the bytes are a run of tokens, not a file, so a content stream's
  operators come out as keywords and an inline image's data (`ID … EI`) as
  one TEXT. Content streams and object streams are tokenized this way, on
  tapes of their own; the file's tape is unchanged.
- New `formats/pdf.text.js` reads the text a page shows: the font each
  string is in (`Tf`), what its codes mean (the font's ToUnicode CMap —
  codespaces, `bfchar`, both `bfrange` forms — else WinAnsi or
  `/Differences` glyph names), the strings `Tj`, `TJ`, `'` and `"` show.
  Words break where the pen jumps: positions are followed through `Tm`,
  `Td`, `TJ` gaps and the fonts' glyph widths, so per-glyph positioning
  stays one word and words placed apart get a space.
- The outline shows each page's content stream with its text
  (`content of page 1: text "Orders report North 1250, South 2500"`), the
  report each page's text, and tfind searches both the text pages show and
  the objects inside object streams, zooming to the text object (decoded,
  and its `BT … ET`) or the object.
- Setbacks, corrected on the way: Adobe's simple TrueType fonts carry
  ToUnicode maps written with 2-byte codes, which first decoded to U+FFFD
  everywhere (a simple font's codes are one byte, whatever the map's
  codespace says); and a space on every move spread per-glyph text out
  (`h t t p s`) until the pen was followed with real glyph widths.
- Not yet: text in form XObjects, fonts with no ToUnicode whose map lives
  only in the embedded font program (U+FFFD, counted), encrypted files.
- In the wild: text reads from 26 of the 45 local PDFs (datasheets,
  invoices, Adobe's samples, Edge's); a fuzz of 1,500 damaged PDFs and
  5,000 random content streams never throws, and every content tape is
  lossless.

## PR #133 — pdf: the page tree · 2026-12-05

- The pdf view gains a document model: objects by number the way a reader
  looks them up (a direct object, the last definition winning, else one in
  an object stream), the trailer, and references resolved through both.
  With no trailer (a cut-off file) the catalog is found by its `/Type`, as
  readers' repair finds it.
- `--report` walks the page tree from `/Root /Pages` as a viewer does,
  with `MediaBox`, `CropBox`, `Resources` and `Rotate` inherited, and lists
  the pages in order (the first 20):
  `page 2: 6 0 obj, 595×842, rotated 90, contents 4 0 R, fonts F1 Helvetica, annotations 1`.
- Findings where a reader trusting another field would show other pages:
  a `/Count` that is not the number of pages below it
  (`page-count-mismatch`), a `/Parent` that does not point back
  (`page-parent-mismatch`), a kid that is missing or not a page
  (`page-missing`), a kid reached twice (`page-tree-loop`), a catalog with
  no `/Pages` (`no-page-tree`).
- The outline stays in file order: the tape's order is the outline's.
- In the wild: the 45 local PDFs (1 to 132 pages) walk without a page-tree
  finding; 2,000 randomly damaged copies never throw. Damaged object
  streams now also report the pages they hid (`page-missing`).

## v0.18.0 · 2026-12-05

Three steps after v0.17.0 (#129–#131), each reaching what was compressed
or hidden. **zstd** joins gzip in the `codecs/` layer, kept out of the
tokenizers: `.tar.zst` reads as tar, its frames walked by hand for
findings on damage and on where zstd readers disagree. **PDF object
streams**, where most objects of a modern PDF live, are decoded: the
outline shows their objects under their stream, and `--report` checks them
against the xref; the PDF stream filters move into `codecs/` too.
**tfind** on a binary format zooms to the format's own outline lines
instead of raw bytes.

## PR #131 — tfind: binary formats zoom to their outline lines · 2026-12-05

- On a tar, zip, PDF or image, tfind's zoom printed the unit's raw bytes
  (a tar header's 512 bytes of padded fields). It now prints the unit's
  lines from tdump's outline, through the format's own view, dedented:
  `file "data/totals.csv": 55 bytes, 0644, 2026-12-01 08:00`, and for a
  nested unit (a JPEG's `APP1 "Exif" { tiff { … } }`) its nesting too.
- The zoom goes to the nearest unit the view draws a line for: a PDF
  match inside a dict or stream zooms to its `obj`; `--up` still zooms out
  from there.
- The match's header line shows binary data as tdump does (a string when
  it reads as text, else `<N bytes>`); a compressed file gets its
  `gzip:` / `zstd:` line first; `--lang` lists every language.
- `tdump.outlineView` takes a token range for this; `VIEWS` is exported.
- Not yet: objects inside a PDF object stream live on a tape of their
  own, so tfind does not find them.

## PR #130 — pdf: object streams decoded and checked · 2026-12-05

- Since PDF 1.5 most objects of a real file live in compressed object
  streams (`/Type /ObjStm`); the outline showed only the few left outside.
  Now the view decodes each object stream and runs the PDF tokenizer on
  the decoded bytes, on a tape of its own, never the file's, so every
  object it holds renders like any other, one level under its stream:
  `  13 0 obj << /Count 3 /Kids [18 0 R 1 0 R 3 0 R] /Type /Pages >>`.
- Stream filters move out of the view into `codecs/pdf-filters.js`
  (FlateDecode with its PNG predictors, and now ASCIIHexDecode and
  ASCII85Decode); the xref-stream check uses it too.
- `--report` checks the object streams against the xref, the way a reader
  that trusts one or the other would differ: an xref entry naming an
  index that holds another object, or an object that is no object stream
  (`xref-objstm-mismatch`); an object stream listed inside one
  (`objstm-in-objstm`); a header without its /N number pairs
  (`objstm-bad-header`), offsets out of order or past the data
  (`objstm-offset-mismatch`), data that does not decode
  (`objstm-unreadable`); objects in an object stream that no xref lists
  (`object-not-in-xref`). Objects by `/Type` now count the packed objects,
  and the Info dict is read when it is packed too.
- In the wild: the 13 local PDFs with object streams (Adobe's and
  others', up to 2,600 objects) decode without a finding, and a 3,000-case
  fuzz of object streams and damaged PDFs never throws.
- Tests: `makePdf` writes object streams; a new test covers the outline,
  the report and each finding; the PDF fuzz gains an object-stream seed.

## PR #129 — zstd: .tar.zst through the codec layer · 2026-12-05

- `codecs/zstd.js` beside `codecs/gzip.js`; `codecs/index.js` now picks a
  codec by its magic bytes from a list of two. `.zst` reads as its inner
  file and `.tar.zst`/`.tzst` as tar; the tokenizers are unchanged.
- The frames are walked by hand (RFC 8878): the header's fields, every
  block header, the checksum. That way frame boundaries and trailing bytes
  are known without decompressing, and `node:zlib` (Node 22.15+)
  decompresses each data frame on its own. Findings, by offset in the
  compressed file: damage (`zstd-checksum-mismatch`, `zstd-block-cut-off`,
  `zstd-checksum-cut-off`, `zstd-header-cut-off`, `zstd-bad-data`,
  `zstd-reserved-bit`, `zstd-reserved-block-type`, `zstd-block-too-large`,
  `zstd-size-mismatch`, `zstd-bad-magic`) and where zstd readers disagree:
  several data frames (`zstd-multiple-frames`), skippable frames, data
  every decoder passes over in silence (`zstd-skippable-frame`), bytes
  after the last frame, which node's own decoder ignores without a word
  (`zstd-trailing-zeros`, `zstd-trailing-bytes`), a window over the 8 MiB
  a decoder must support (`zstd-large-window`), and a dictionary ID with
  no dictionary (`zstd-needs-dictionary`).
- Setback, accepted: node's zstd gives no partial output, so a cut-off
  frame yields no data at all, where a cut-off gzip member still gives
  the tar inside what was there.
- `samples/sample.tar.zst` is `samples/sample.tar` at level 19 with a
  checksum. DuckDB's three zstd test files decompress to the same bytes as
  `zstdDecompressSync` and have no findings; 40,000 seeded cuts and flips
  never throw.

## v0.17.0 · 2026-12-05

One step after v0.16.0 (#127): **compressed files**, kept out of the
tokenizers. A `codecs/` layer unwraps gzip before any mode sees the bytes,
so `.tar.gz` and `.tgz` read as tar, and any `x.<ext>.gz` reads in its inner
format, while `unilexer.js` and `formats/` stay free of compression. The
wrapper is read by hand, so it gets findings of its own the way tar, zip
and PDF do: damage, and where gzip readers disagree (several members,
trailing bytes, a stored name that leaves the directory). 1,850 real
gzip files, 1,628 of them npm tarballs, decompress to the same bytes as
zlib's gunzip.

## PR #127 — gzip: .tar.gz through a codec layer · 2026-12-05

- Compression stays out of the tokenizers: a new `codecs/` directory
  (`gzip.js`, and `index.js` with `readSource`) unwraps a gzip file before
  any mode sees it, and tdump, tfind and tfreq read through it. The format
  is the inner file's (`.tar.gz`/`.tgz` → tar, `.svgz` → xml, `x.json.gz`
  → json5; on stdin a tar is recognised by its `ustar` magic); offsets on
  the tape are the decompressed data's.
- The wrapper is read by hand (RFC 1952), not just inflated, so it has
  findings of its own, by offset in the compressed file: damage
  (`gzip-crc-mismatch`, `gzip-size-mismatch`, `gzip-data-cut-off`,
  `gzip-trailer-cut-off`, `gzip-header-cut-off`, `gzip-bad-data`,
  `gzip-bad-method`, `gzip-header-crc`, `gzip-reserved-flags`) and the
  places gzip readers disagree: a second member, part of the data to
  gunzip but dropped by some libraries (`gzip-multiple-members`), bytes
  after the last member, a warning to gunzip, an error elsewhere
  (`gzip-trailing-zeros`, `gzip-trailing-bytes`), and a stored name that
  `gunzip -N` would write outside the directory (`gzip-unsafe-name`). A
  damaged member keeps what could be inflated, so the tar inside still
  gets its own cut-off findings.
- `samples/sample.tar.gz` is `samples/sample.tar` gzipped.
- In the wild: 1,850 gzip files on this machine, including 1,628 npm package
  tarballs, decompress to the same bytes as zlib's gunzip, and every
  tarball inside reads lossless. The only findings were on deliberate test
  fixtures: concatenated and blocked (BGZF) gzip, a cut-off footer, an extra
  field longer than its file, and a cut-off tarball.

## v0.16.0 · 2026-12-04

Two more formats after v0.15.0 through #125, and a theme: **where readers
disagree**. **tar** (`.tar`) resolves ustar, GNU and pax extensions once,
by the spec, and reports every place two readers would list different
files — checked against all 188 cases of tar-minefield. **PDF** (`.pdf`)
puts the object syntax on the tape as the token language it is and
compares the xref with where the objects really are, the repair readers
make silently; `--report` inflates compressed xref streams to check them
too. **zip** gains the same view of its own two readers — the local
headers a streaming reader follows, the directory an extractor uses:
duplicate names, overlapping entries, a hidden end record, a Unicode Path
that names another path, zip64 records that disagree, names that leave
the extraction directory. Real archives and PDFs from a dozen writers
read lossless and clean, apart from genuine findings; seeded fuzzes of all
three run in the tests.

## PR #125 — zip: where zip readers disagree · 2026-12-04

- Tar's lesson applied to zip: its two views — the local headers a
  streaming reader follows, the directory an extractor uses — were
  already compared; now also what makes two readers list different files.
  New findings: two directory entries of one name (`duplicate-name`),
  entries sharing or overlapping their bytes (`overlapping-entries`, the
  non-recursive zip bomb's construction), an end record outside the
  entries' data (`multiple-end-records`, e.g. in the archive comment,
  which a search from the end finds first), a Unicode Path extra that
  names another path or whose CRC is stale (`unicode-path-mismatch`; the
  extra spelling out a CP437 name in UTF-8 is its ordinary use, not a
  finding), a zip64 placeholder with no zip64 extra and a zip64 end
  record that disagrees with the classic one, a stored entry sized only
  by its descriptor (`stored-with-descriptor`: a streaming reader cannot
  find its end), a name flagged UTF-8 that is not, and names that leave
  the extraction directory (`unsafe-path`, shared with tar through
  `bytes.js`). `header-mismatch` now also compares the method and the
  encryption and UTF-8 flags.
- Checked locally: 94 real archives (Office templates, NuGet packages, a
  wheel, zips; git archive, Windows' bsdtar, Python's zipfile, PowerShell's
  Compress-Archive) lossless, one finding: Windows PowerShell 5.1's
  Compress-Archive writes `data\België.txt` with backslashes, which
  `unzip` elsewhere takes as part of the name (`unsafe-path`, rightly). A
  20,000-case fuzz seeded from them. 1 test with the zip writer, which
  gains extra fields, flags and raw names.

## PR #124 — pdf: objects, streams, the xref against the bytes · 2026-12-04

- A new `pdf` mode (`tokenizePdf`, `.pdf`), read as bytes. Inside an
  object the token language: names (I), integers (N), reals (D), literal
  and hex strings ("), keywords (k), whitespace and comments as tokens,
  `<< >>` dicts linked as `dict { }`, arrays as brackets. Around them the
  file's layout: `obj { … }` from `12 0 obj` to `endobj` (a missing endobj
  closes zero-width where the next object starts), `stream { data }` with
  the data one TEXT, `xref ~ … ~` with each 20-byte entry one TEXT,
  `trailer` and `startxref` keywords, `%PDF-1.7` and each `%%EOF` as
  keywords; bytes that are no PDF are TEXT up to the next line that
  starts an object or section. A new class table, `TAG_CLASS_PDF`.
- Findings, by byte offset, from comparing the xref with where the
  objects are: an offset that misses its object (or every one shifted by
  the same amount), an object no xref lists, a startxref or /Prev that
  lands on no xref, xref entries not 20 bytes or fewer than the
  subsection says; and from the bytes: a /Length that does not reach
  endstream or is missing (the data then ends at endstream), a stream
  keyword without an end of line, a stream or string cut off, a missing
  endobj, stray, leading or trailing bytes, no header, no %%EOF.
- `--report` inflates compressed xref streams (PDF 1.5; the PNG predictor
  undone) and checks their offsets the same way, then sums up: version,
  linearized, revisions, objects by /Type and in object streams, xref
  tables and streams, the trailer, encryption, the Info dict (UTF-16 and
  PDFDocEncoding text, dates). The outline is one line per object.
- Fix found on real files: a linearized file's first-page trailer says
  `startxref 0`, which readers ignore (ISO 32000 Annex F) — not a finding.
- Synthetic `samples/sample.pdf` (one page, a content stream, a UTF-16
  title, an incremental update replacing the Info dict); 4 tests with a
  small PDF writer (an xref table or a compressed xref stream), including
  a seeded fuzz (1500). Locally: 40 PDFs from Adobe Acrobat (linearized,
  hybrid, xref streams, PDF 1.2–2.0) and 4 from Edge's print-to-PDF
  lossless with no findings; a 30,000-case fuzz seeded from them.

## PR #123 — tar: members, extensions, where readers disagree · 2026-12-04

- A new `tar` mode (`tokenizeTar`, `.tar`), read as bytes like zip:
  `tar { … }` closed by its two zero blocks (record padding after them
  punct), an element per header named for its type — `file`, `dir`,
  `symlink`, `hardlink`, `pax`, `pax-global`, `longname`, `longlink`,
  … — with the header's names and owners as STRINGs, the data TEXT, a pax
  header's records one TEXT each, the padding punct. A block that is no
  header is TEXT up to the next one that is.
- Extension headers stay elements of their own where they lie; their
  effect is resolved once, by the spec (pax local over global over the
  header; a pax `size` frames the data), and kept on the result for the
  view, so the outline shows the name and size each member really gets.
- Findings, by byte offset: damage (a bad checksum, a header or data cut
  off, padding that is not zero, no end, bytes after it) and where tar
  readers disagree — a checksum that matches only as a signed sum,
  numbers that are not plain octal, an odd magic, ustar/GNU/pax mixed, two
  extensions for one member, a global header among a member's, a pax
  record whose length is wrong, a pax size that differs from the header's
  or is malformed, empty pax values (tombstones), a size on a type with no
  data, a lone zero block, names not UTF-8, with a NUL or newline, empty,
  with a trailing slash, or leaving the directory (absolute, `..`, a drive
  letter, a backslash), sparse files, GNU's special types, star's format.
- `--report` sums up the format, members by kind, extension headers, pax
  keywords and the end.
- Sources: the POSIX pax spec, the GNU tar manual, Astral's tar-codec post
  (William Woodruff) for where readers disagree, and tar-minefield (Harmen
  Stoppels, William Woodruff) for the cases.
- Checked locally: all 188 tar-minefield cases lossless — every framing
  and name case it rejects has a finding, no case it accepts does (its
  tree cases are about extraction and stay out); GNU tar (v7, oldgnu,
  gnu, ustar, posix), Windows' bsdtar, git archive and Python's tarfile
  archives with no findings, except bsdtar's gnutar format writing a name
  in the local code page (`not-utf8`, rightly); 1,623 npm package
  tarballs lossless with no findings; a 50,000-case fuzz.
- Synthetic `samples/sample.tar` (a global header like git archive's,
  pax path and mtime, a UTF-8 name, a symlink, record padding); 3 tests
  with a small tar writer, including a seeded fuzz (1500).
- Fix: the README's quick-start paths for the jpeg and png samples had
  lost their backslash.

## v0.15.0 · 2026-12-01

The first **binary formats**, after v0.14.0 through #121: **zip**,
**JPEG/TIFF with their EXIF**, and **PNG**. A binary file is read as
latin1, one char per byte, so the tape needs no change: offsets are
byte offsets and the reconstruction is the file. Each format lays its
regions down in byte order (a TIFF's directories point anywhere, so they
are collected first), and damage — cut-off records, offsets out of
range, loops, overlaps, CRC mismatches — becomes a finding, not a lost
byte; seeded fuzzes of all of them run in the tests. Then the formats
moved into modules of their own: `formats/<name>.js` for the tokenizer,
`formats/<name>.view.js` for how tdump shows it, `tape-defs.js` and
`bytes.js` for what they share.

## PR #121 — refactor: formats/ and their views · 2026-12-01

- The tape's vocabulary (classes, tag bytes, class tables) moved from
  unilexer.js to `tape-defs.js`; the document and binary formats (qmd,
  ics, eml, zip, image) to `formats/<name>.js` — still UniLexer methods,
  so every caller is unchanged. unilexer.js is down from 3,659 lines to
  about 1,660 (the code languages).
- Each format's view moved out of tdump into `formats/<name>.view.js`:
  `line()` for the outline, `report()` for what `--report` adds. tdump
  keeps the generic outline and report and a table of views.
- `bytes.js`: the byte readers, CRC-32 and bytes label the binary formats,
  their views and the tests had each copied.
- PNG's chunk CRCs are now the tokenizer's own findings (`repairMap()`),
  not only `--report`'s; zip's CRCs and PNG's image data still need
  decompression and stay in the view.
- Fix: `--report`'s Orientation is the main image's (IFD0). An
  Orientation only in IFD1 (the thumbnail's — some rotating tools leave a
  stale one there) is shown apart, and only when it disagrees with the
  main image's.
- Checked against main: every sample's report, outline, C-like outline
  and full dump identical; 400 real PNGs identical; 96 real photos
  identical except the Orientation line of the 18 a tool had rewritten.
  2 new assertions (the Orientation rule, the PNG CRC finding).

## PR #120 — png: chunks, CRCs, the image data · 2026-12-01

- New `png` mode (`tokenizePng`, `.png`, `.apng`), read as bytes:
  `png { … }` from the signature, closed by the IEND chunk; each chunk an
  element named for its type — the tag spans length and type, the data
  is TEXT, the CRC PUNCT. Text chunks (tEXt, zTXt, iTXt) split their
  keyword off as a STRING; `eXIf` holds a TIFF block, read by the same
  code as a JPEG's EXIF.
- Findings: leading and trailing bytes, a chunk cut off, a type that is
  not four letters, IHDR not first, IDAT chunks not consecutive, PLTE
  after IDAT, an unknown critical chunk. `tdump --report` adds every
  chunk's CRC-32, and inflates the IDAT stream: it must inflate, and
  (not interlaced) to the size IHDR gives.
- `tdump --outline` decodes IHDR (`8×8, 8-bit RGB`), text chunks (zTXt
  inflated, iTXt as UTF-8), tIME, pHYs, gAMA; `--report` summarises
  size, chunks, CRCs, image data, text and EXIF.
- Synthetic `samples/sample.png`; 3 tests including a seeded fuzz
  (1500). Locally: 400 PNGs from Windows and Program Files lossless with
  no findings, and a 30,000-case fuzz.
- `.gitattributes`: `*.png` binary.

## PR #119 — jpeg / tiff: images and their EXIF · 2026-12-01

- New `jpeg` and `tiff` modes (`tokenizeJpeg`, `tokenizeTiff`), read as
  bytes like zip. A JPEG is `image { … }` from SOI to EOI with a segment
  per marker, the entropy-coded scan inside `SOS`; standalone markers are
  void, fill bytes hidden.
- The EXIF block (`APP1 "Exif"`) and a TIFF file are the same `tiff ~ … ~`
  block. Its directories point at each other and at values by offset, so
  the regions are collected first, then laid down in byte order: each
  directory with its entries as void tags named for their tag
  (`Orientation`, GPS and Interop tags by their own numbering), values
  longer than 4 bytes where they lie, the thumbnail (or a raw file's
  preview) an image again, strips and tiles as data, bytes nothing points
  at as text.
- Findings: leading and trailing bytes (an image straight after an EOI,
  as in multi-picture files, is read as an image), bytes that are no
  marker, segments cut off or with a bad length, a bad TIFF header,
  BigTIFF not read, offsets outside the block, directories cut off or
  reached twice (a loop), overlapping data.
- `tdump --outline` shows each entry's value, decoded in the block's byte
  order (`Orientation: 6 (rotate 90 CW)`, `ExposureTime: 1/250`) and each
  segment on one line (`SOF0 (baseline): 8×8, 1 component, 8-bit`);
  `--report` gives findings by byte offset and a summary: images and
  sizes, segments, directories, camera, Orientation, dates, GPS.
- Synthetic `samples/sample.jpg` (big-endian EXIF, GPS, a thumbnail) and
  `samples/sample.tif` (little-endian, one strip); 4 tests including a
  seeded fuzz of both (1500 each). Windows' own wallpapers (up to 6400×4000)
  read lossless with no findings.
- `.gitattributes`: `*.jpg` and `*.tif` binary.

## PR #118 — docs: formats on the list (EXIF and more) · 2026-12-01

- The design doc gains §13g, the format ideas that were only in PR notes:
  **EXIF** (JPEG marker segments, the TIFF IFD graph in APP1, findings
  like offsets out of range or an IFD chain that loops, and the
  Orientation tag), PNG, PDF and tar, plus follow-ups to the modes that
  exist — Office XML inside zip, HTML parts in email, mbox, an ics
  writer for importers that choke on tab folds, tfind on binary data.
  The README's pointer to §13 mentions it.

## PR #117 — zip: the first binary format · 2026-12-01

- A new `zip` mode (`.zip`, `.jar`, `.docx`, `.xlsx`, `.pptx`, `.odt`,
  `.ods`, `.odp`, `.epub`). The file is read as **latin1** — one char
  per byte — so the tape needs no change: offsets are byte offsets, and
  `reconstruct()` turned back into latin1 bytes is the file.
  `sourceEncoding(lang)` tells tdump, tfind and tfreq how to read it.
- On the tape: `entry ~ … ~` per local entry (its 30-byte header as the
  tag, the name, extra fields, the data as one opaque TEXT, a data
  descriptor), `directory { file ~ … ~ … }` with one record per entry,
  closed by the end-of-central-directory record — a real closer, so an
  archive cut off before it leaves the directory unclosed; zip64 records
  as punct; the archive comment as text.
- Findings, by byte offset, from comparing the two views a zip gives: a
  directory offset that is not a local header, an entry the directory
  does not list, a name or size or CRC that differs between the headers,
  an entry count that differs from the end record's, leading bytes (a
  self-extractor stub), unaccounted bytes, bytes past the comment's
  declared length, data or a record cut off, no end record, offsets
  short by a prepended stub. `--report` also decompresses stored and
  deflated entries and checks their CRC-32, and sums up entries by
  method and their sizes. The outline shows `entry "data/totals.csv":
  deflate, 33 → 520 bytes` and `file "…": … @ 127`, names decoded as
  UTF-8 when flag bit 11 says so.
- **Setback, corrected:** a first fuzz of 20,000 damaged archives (cut,
  flipped, spliced, signatures inserted) lost bytes in about 5%: damage
  that made two regions claim the same bytes — data running into the
  directory, a negative size, an end record inside a zip64 record —
  emitted tokens out of order. Each region now starts no earlier than
  the last one ended; 100,000 cases pass, and a seeded fuzz joins the
  tests. `samples/sample.zip` is generated (stored, deflated, a
  directory entry, a UTF-8 name with a descriptor, a comment); the tests
  build their damaged archives with a small zip writer.
- Not yet: reading the XML inside a `.docx`/`.xlsx` entry (it needs
  inflating first), tfind's zoomed view of binary data (it prints the
  raw bytes).

## v0.14.0 · 2026-12-01

Two new languages beside the code and markup modes, after v0.13.0
through #115: **iCalendar/vCard** (`.ics`, `.vcf`) and **MIME email**
(`.eml`, `.mht`). Both are line formats with folded lines and named
structure — `BEGIN`/`END` components, multiparts declared by their
`boundary=` — and go onto the tape losslessly, folds included, while the
outline shows them joined and decoded. `tdump --report` (any language)
prints the lossless check and every finding with its line, plus a
summary for ics (components, folds by space or tab, line ends) and eml
(bodies by type, nesting, attachments). A seeded fuzz of both modes runs
in the tests.

## PR #115 — eml: MIME email mode · 2026-12-01

- A new `eml` mode (`.eml`, `.mht`, `.mhtml`). An entity — the message or
  a part — is header fields, a blank line, a body. A header field is an
  element like an ics property; folds stay inside its value. The body is
  an element named by its content type, except a multipart, whose
  `boundary=` parameter declares its delimiter lines: `--b` opens a
  `part ~ … ~`, `--b--` closes `multipart/mixed { … }` (a real closer in
  the source), preamble and epilogue are text, and parts nest. A
  forwarded `message/rfc822` is parsed as a mail of its own.
- The outline shows a header field on one line, RFC 2047 encoded words
  decoded in `--clike` (`Subject: "Orders report – België"`), and a body
  on one line: a preview, quoted-printable decoded in its charset, or an
  attachment as `text/csv "totals.csv": base64, 26 bytes`.
- Findings: a multipart with no close delimiter (unclosed; an outer
  boundary's delimiter ends it), a multipart without a boundary or whose
  boundary never appears, a header line that is not `Name: value`, lines
  over RFC 5322's 998 octets. `--report` adds header fields, bodies by
  type, multipart nesting, attachments and line ends.
- **Setback, corrected:** a first fuzz run (20,000 random mixes) lost
  bytes in 9: a nested multipart reusing its parent's boundary searched
  for delimiters past the end of its part. The search now stops at the
  entity's end; 100,000 cases pass, and a seeded fuzz of the ics and eml
  modes joins the tests. `samples/sample.eml` is synthetic (CRLF, kept
  exact by `.gitattributes`).

## PR #114 — ics: iCalendar and vCard mode, tdump --report · 2026-12-01

- A new `ics` mode (`.ics`, `.vcf`): `BEGIN:`/`END:` are linked component
  tags (`VEVENT { … }`), and each property is an element — its name, its
  parameters as attributes (`TZID="…"`), `:`, the value as text, closed
  `~` at the end of its logical line. A folded line (CRLF plus one space
  or tab, anywhere, even mid-word) stays inside the tokens it falls in,
  so the tape is lossless; the outline shows it joined, with `\n` `\,`
  `\;` decoded: `DTSTART;TZID="W. Europe Standard Time": "20261207T093000"`.
- Findings beyond balance (an END that skips an open component leaves it
  unclosed; one with no BEGIN is an orphan): LF-only line ends (one
  finding, counted), a fold that splits a UTF-8 character, UTF-8 read as
  Latin-1 upstream (`Ã«` for `ë`), a line without `:`.
- `tdump --report` (any language): the lossless check and every finding
  with its line; for ics also components, properties, folds continued
  with a space or a tab, line ends and the longest line in octets.
- Why: Outlook exports fold long lines (its `UID`s) with a **tab**, which
  RFC 5545 allows but importers may not handle; the report makes that
  visible. Checked on a real Outlook export kept out of the repo (lossless,
  15 tab folds, one mis-decoded `ë`). `samples/sample.ics` is synthetic,
  CRLF with space and tab folds; `.gitattributes` keeps `.ics`/`.vcf` bytes
  exact.

## v0.13.0 · 2026-12-01

qmd after v0.12.0, through #112: ATX closing hashes hidden, indented
code labels read from the code's column, and a **CommonMark spec
conformance harness** (`conformance/commonmark.js`, 652 examples, pinned
by a test) with the structure fixes it found — a heading or an HTML
block in a list item ending with the item, spaced nested and indented
quote markers, Pandoc's blank line before a list, indented code in
quotes and after headings, and lazy quoted paragraphs with fewer `>`.
All 652 examples are lossless and 640 match the expected block
structure; the other 12 follow Pandoc (6) or are edges (6). The 24 real
Quarto pages and Pandoc's manual (8,317 lines) go onto the tape
losslessly with no findings.

## PR #112 — qmd: an HTML block in a list item ends with the item · 2026-12-01

- `- <div>` then `- foo` nested the second item inside the div: an HTML
  element opened in a list item never ended, since lists never end an
  element. Like a heading's section (#107), it now ends with its item:
  an optional-end element with `~`, one that needs its end tag left
  unclosed and reported, as at EOF. A div closed inside its item is
  unchanged.
- CommonMark #175 now matches (640 of 652). No gaps are left in the
  spec's known differences: 6 follow Pandoc, 6 are edges. The 24 real
  pages and Pandoc's manual are unchanged.

## PR #111 — qmd: fewer > marks continue a quoted paragraph · 2026-12-01

- `>>> foo` then `> bar` closed the two inner quotes, so `bar` left the
  paragraph it continues. A line's last `>` now keeps deeper quotes open
  when the rest is lazy paragraph text (not a block start, not a rule,
  not indented code); a blank `>` or a block start still ends them, and
  the paragraph ends with them, so a list may follow (`> > x` over
  `> - y`).
- CommonMark #251 now matches (639 of 652). The 24 real pages and
  Pandoc's manual are unchanged.

## PR #110 — qmd: indented code in quotes and right after a heading · 2026-12-01

- Indented code inside a block quote (`>     code`) was text: indented
  code was never looked for in a quote. It now is; its lines carry their
  `>` marks (one text token, like a fenced body in a quote) and a line
  without them ends it. A new quote's first line starts a block, and
  lazy continuation into a quote is for paragraphs only, so `>     foo`
  over `    bar` is quoted code, then code.
- Indented code may follow a heading or other code without a blank
  line (`# H` over `    foo`), and a setext heading may follow code.
  After paragraph text it is still the paragraph's continuation.
- Columns inside a quote count from where its content started on its
  first line, so a list in a quote lines up when later lines put their
  `>` marks elsewhere. In `--outline --clike`, a quoted code label no
  longer pads its first line by the `>` marks' width.
- CommonMark #6, #115, #236 and #252 now match (638 of 652). The 24 real
  pages and Pandoc's manual are unchanged.

## PR #109 — qmd: a list needs a blank line after a paragraph · 2026-12-01

- A list marker right under paragraph text opened a list: `…my house is`
  over `14.  The number…`, or a display-math line starting `+ \mathrm`
  in cross-references.qmd (a `ul` in the middle of an equation).
  Pandoc needs a blank line before a list (`lists_without_preceding_blankline`
  is off by default), so outside a list such a line is now paragraph text.
  After a blank line, a heading or a rule, and inside a list (a nested
  sublist, a sibling item) it is a list as before.
- CommonMark #285, #304 and #367 now match; #303 and #305, where
  CommonMark lets a list interrupt a paragraph, join the Pandoc
  differences (634 of 652). One label set changes on one real page
  (the equation above); Pandoc's manual is unchanged.

## PR #108 — qmd: spaced nested and indented quote markers · 2026-12-01

- `> > > foo` gave two quotes and the text `"> foo"`, and a quote
  indented one to three spaces (`   > # Foo`) lost its heading: a
  block's indent was measured from the item base only, so the content
  after a third `>` or an indented `>` looked like indented text. It is
  now measured from just after the line's last `>` and its optional
  space.
- CommonMark #230, #250 and #259 now match (633 of 652). The 24 real
  pages and Pandoc's manual are unchanged.

## PR #107 — qmd: a heading in a list item ends with the item · 2026-12-01

- `- # Foo` then `- Bar` nested `Bar` inside the `Foo` section: a
  section opened inside a list item never ended, since lists never end
  a section. A section whose container is an item now ends with that
  item; document sections are unchanged.
- An item's content starts a block, as after a blank line, so `- Bar`
  over `  ---` is a setext heading inside the item. An underline left
  of the item's content column (`- Foo` over `---`) stays a rule after
  the list.
- CommonMark #300 now matches (630 of 652). The 24 real pages and
  Pandoc's manual are unchanged.

## PR #106 — CommonMark spec conformance harness · 2026-12-01

- `conformance/commonmark.js` runs qmd mode over the 652 examples of the
  CommonMark spec 0.31.2 (vendored, CC BY-SA 4.0). Every example must
  reconstruct byte for byte; its block structure (headings, lists,
  items, block quotes, code blocks, thematic breaks) is compared with the
  spec's expected HTML, read with our own HTML mode.
- All 652 are lossless; 629 match. The 23 that differ are listed in
  `KNOWN` with a reason: 12 gaps to fix, 4 places where qmd follows
  Pandoc (a leading `---` is front matter, an HTML block ends with its
  tag line), 7 edges. A test pins the set, so a regression fails and a
  fix must remove its example.
- Gaps it found that the real pages and Pandoc's manual did not: a
  heading in a list item swallowing the next items, nested and indented
  quote markers, and lists starting mid-paragraph.

## PR #105 — tdump: indented code labels dedented · 2026-12-01

- In `--outline --clike` on a `.qmd` file, an indented code block's
  label kept the indent on every line after the first
  (`"| The limerick…\n    | In space…"`, from Pandoc's manual): its
  text starts after the first line's indent, so #99's common-indent
  dedent found none. The label now counts that first indent, so every
  line reads from the code's column; the code's own nesting stays.
- The view only: the tape keeps every byte. 134 labels in Pandoc's
  manual and 7 on three of the 24 real Quarto pages change
  (cross-references, interactive layout, html code); one test's
  expected label updated.

## PR #104 — qmd: ATX closing hashes · 2026-12-01

- Pandoc's manual writes its headings as `### Bullet lists ###`; the
  closing run stayed in the title (`"Bullet lists ###"`). A closing `#`
  run after a space is now punct, hidden like a setext underline, as in
  Pandoc and CommonMark. `C#` and `\#` keep theirs; a title of only `#`s
  is empty.
- Found by running Pandoc's `MANUAL.txt` (8,317 lines, lossless, no
  findings): 109 of its headings change. None of the 24 real Quarto
  pages change.

## v0.12.0 · 2026-12-01

qmd after v0.11.0, through #102: Pandoc's fancy list markers (`a.`,
`iv.`, `(1)`, `#.`, `(@)`) as `ol`, with a change of style starting a new
list; fence bodies in list items shown from their fence column; a
thematic break after a list item ending the list; and line blocks as
`lineblock ~`. All 24 real Quarto pages go onto the tape losslessly with
no findings; the one known gap left is block content inside grid-table
cells.

## PR #102 — qmd: line blocks · 2026-12-01

- Pandoc's line blocks — `| ` lines that keep their line breaks, for
  addresses and verse — came out as text. They now open
  `lineblock ~ "line" … ~`; the `|` markers are punct, hidden like a
  table's pipes. A line that starts with a space continues the one
  before; a blank or any other line ends the block.
- Only after a blank line, as in Pandoc; a `|` line with a delimiter
  row under it is still a pipe table. The sample gains an address.
- None of the 24 real pages change.

## PR #101 — qmd: a thematic break after a list item ends the list · 2026-12-01

- A `---` (or `***`, `___`) right after a list item, at the list's own
  column, was read as lazy text and stayed inside the item. CommonMark
  and Pandoc read it as a thematic break that closes the list; it now
  ends the list like any other block start. At the item's content
  column (`  ---`) it is still the item's.
- None of the 24 real pages change.

## PR #99 — tdump: qmd text labels dedented · 2026-11-30

- In `--outline --clike` on a `.qmd` file, a code block fenced inside a
  list item showed the item's indent in its label
  (`"    ---\n    title…"`, from Quarto's reveal.js page). A multi-line
  text label now drops the indent its lines share, so it reads from the
  fence's column (`"---\ntitle…"`); the body's own nesting stays.
- The view only: the tape keeps every byte. Four labels on two of the 23
  real pages change (pdf-basics, revealjs presenting); the rest are
  unchanged.

## PR #98 — qmd: fancy list markers · 2026-11-30

- Pandoc's other ordered-list markers — letters (`a.`, `B)`), roman
  numerals (`iv.`), parentheses (`(1)`, `(a)`), `#.` and example lists
  (`(@)`, `(@label)`) — came out as text, so their items and the blocks
  under them dropped out of the outline. They now open `ol ~ li ~ … ~ ~`
  like `1.`.
- Only after a blank line or inside a list, so `a) …` in the middle of a
  paragraph stays text; a capital with a period needs two spaces
  (`B.  item`), so `B. Smith wrote` stays text; a marker needs text after
  it.
- A change of style — enumerator kind or delimiter — starts a new list,
  as in Pandoc and CommonMark. A lone `i`/`v`/`x`/`c`/… is read from its
  list: roman under `i.`, a letter under `a.`. **Setback, corrected:**
  `1.` followed by `2)` used to continue one list, and a test said so; it
  is two lists now.
- `samples/sample.qmd` gains a lettered list with a roman one nested.
  The 23 real pages have none: their outlines are unchanged.

## v0.11.0 · 2026-11-24

qmd's block structure, through #96: raw HTML blocks (`<div>` … `</div>`
as `div { … }`, Markdown inside, optional end tags implied), fenced divs
with attributes only named by their first key (`div[layout-ncol]`),
setext headings, and Pandoc's simple and multiline tables in the same
`[ [ cells ] ]` layout as pipe and grid tables. The repository now lints
with ESLint 10 and runs lint and tests in CI on Node 22, 24 and 26
(#91); Node 22+ is required. The 22 real Quarto pages are lossless with
no findings. Still text: fancy list markers (`a.`, `i.`, `#.`) and block
content inside grid-table cells (the tape keeps source order).

## PR #96 — qmd: simple and multiline tables · 2026-11-24

- Pandoc's tables without pipes — columns set by runs of dashes — came out
  as lines of text. They now take the same `[ [ cells ] … ]` layout as
  pipe and grid tables, so a `: caption` after one attaches too:
  - simple: a header line over a line of two or more dash runs, one row
    per line, to a blank line (or a closing dash line); a blank cell is
    an empty `""` so the columns stay aligned;
  - multiline: a dash border, header lines, the dash-run line, rows
    separated by blank lines, a closing border; a row's lines follow one
    another in it, like a grid row;
  - the headerless forms, which start with the dash-run line.
- A cell is the text from its dash run's start to the next run's start
  (Pandoc's rule), so right-aligned numbers and left-aligned text both
  land in their column. Dash lines are punct, hidden in the outline.
- Only after a blank line and outside block quotes. A lone `-----` or
  `- - -` stays a thematic break, `Text` over `---` a setext heading, and
  a border that never reaches a column line and a closing border is text.
- `samples/sample.qmd` gains a currency table in simple form. The 22 real
  pages have none: their outlines are unchanged.

## PR #95 — qmd: setext headings · 2026-11-24

- A heading written as a paragraph over an underline — `===` for h1,
  `---` for h2, the CommonMark/Pandoc setext form — came out as two lines
  of text, so its section was missing from the outline. It now opens the
  same `h1 ~`/`h2 ~` section as `#`/`##`, ended `~` by the next heading;
  a title may run over several lines, and the underline is punct inside
  the section (hidden in the outline, like a table's delimiter row).
- Only after a blank line (or at the start), outside block quotes, and
  never for a list item, table row, fence or other block over the line.
  `- - -` and `***` stay thematic breaks; front matter is matched before.
- `samples/sample.qmd`'s Details section is underlined now; its outline
  is unchanged. The 22 real pages have no setext headings: their outlines
  are unchanged.

## PR #93 — qmd: attribute-only divs named by their key · 2026-11-24

- A fenced div with attributes but no class or id — Quarto's layout grids,
  `::: {layout-ncol=4}`, `::: {layout="[[1],[1,1]]"}` — came out as a
  bare `div`, the same as an HTML `<div>` since #89, so the outline lost
  what the div does. It is now named by its first attribute's key:
  `div[layout-ncol] {`, `div[layout] {`. A class or id still names it
  (`div.callout-note`, `div#tbl-x`), and `::: {}` stays `div`.
- Quoted attribute values are hidden before the class/id/key search, so
  `{src="a.png" .x}` is `div.x`, not `div.png`.
- 22 divs renamed across typst.qmd, tables.qmd, execution-options.qmd and
  website-navigation.qmd (`div[layout-ncol]` ×19, `div[layout]` ×2,
  `div[layout-nrow]` ×1); no other change in the 22 real pages, all
  lossless, no findings. sample.qmd gains a two-column layout div.

## PR #91 — ESLint 10 and CI · 2026-11-24

- No PR had ever been checked automatically ("no checks" on every one).
  `.github/workflows/ci.yml` now runs `npm ci`, `npm run lint` and
  `npm test` on Node 22, 24 and 26 for every push and pull request — the
  same workflow as rinie/pulsespaceindex.
- `eslint.config.mjs` (ESLint 10 flat config, the pulsespaceindex
  settings, ESM): `js.configs.recommended`, `@stylistic/semi: always`,
  `@stylistic/no-extra-semi`, `eqeqeq: always`, `prefer-const`, `no-var`.
  `samples/` and `openapi-exploration/` are ignored: they are scanner
  input, deliberately broken or foreign code. ESLint and its plugins are
  dev dependencies only; there are still no runtime dependencies.
- Six findings, all fixed: two `re == null` in `harvest.js` (now `=== null
  || === undefined`, the same test; the harvested C table is unchanged),
  an unused `IS_CLOSE` set and an unused `idx` assignment in
  `unilexer.js`, an unused `lineStart` and a useless `\"` escape in
  `demos/demo-unilexer.js`. Tests and every demo unchanged.
- `engines.node` is now `>=22` (was `>=18`): ESLint 10 needs a current
  Node, and 18 is past end of life.

## PR #89 — qmd: raw HTML blocks · 2026-11-23

- A line starting with a block-level tag (CommonMark's HTML-block names:
  `<div>`, `<p>`, `<details>`, `<table>`, …) was a text line, so the
  revealjs page's `<div>` … `</div>` around a `{=html}` iframe came out
  as two loose strings. Such a line's block-level tags are now elements,
  as in the HTML mode: `<div>` opens `div {` (the opener spans the start
  tag, attributes hidden), `</div>` closes it, and the lines between are
  Markdown again (Pandoc's `markdown_in_html_blocks`) — lists, fences
  and headings nest inside.
- HTML's own tolerance carries over: optional end tags (`<p>`, `<li>`,
  `<td>`, …) are implied `~` by a sibling, a parent's end tag or EOF;
  void ones (`<hr>`) and `<x/>` are complete `hr;`; `<script>`,
  `<style>`, `<pre>`, `<textarea>` hold raw text to their end tag. Inline
  tags (`<span>`, `<kbd>`, `<b>`) and autolinks (`<https://…>`) stay
  text. An end tag with nothing open is an orphan finding; an element
  that needs its end tag and never gets one is unclosed.
- revealjs index.qmd: `div { raw.html { … } }`. Every other `<…>` line in
  the sixteen pages sits inside a code example; all unchanged, lossless,
  no findings. sample.qmd gains a `<details>` block holding a list.

## v0.10.0 · 2026-11-23

qmd's block structure, through #86: indented code, footnotes as
containers, definition lists, raw blocks named by their format
(`raw.html`) and table captions, each found on Quarto's own docs pages.
Sixteen real pages (callouts, markdown-basics, tables, figures,
cross-references, diagrams, title-blocks, citations, execution-options,
revealjs, article-layout, html-basics, website-navigation, includes,
pdf-basics, hello/vscode) are lossless with no findings. Still text:
raw HTML blocks, setext headings, and block content inside grid-table
cells (the tape keeps source order).

## PR #86 — qmd: table captions · 2026-11-23

- Pandoc puts a table's caption on a `:` line after it —
  `: Fruit prices {.striped .hover}`, or just attributes,
  `: {tbl-colwidths="30,70"}` — which came out as a loose paragraph
  `": …"` after the table's `]`. A `: ` or `Table: ` line right after a
  pipe or grid table (blank lines between allowed) is now
  `caption ~ … ~`, holding the rest of its paragraph; the marker is
  hidden like a list marker. Elsewhere a `:` line is still text or a
  definition.
- Quarto's tables.qmd: six captions; markdown-basics.qmd: one;
  website-navigation.qmd: two. The `: definition` lines inside a grid
  table's cells stay cell text. Every other page unchanged; all lossless,
  no findings. sample.qmd's pipe table gains a caption.

## PR #84 — qmd: raw blocks are raw.format · 2026-11-23

- Pandoc raw blocks (```` ```{=html} ````, `{=latex}`, `{=typst}`) — passed
  to that output format untouched — came out as a bare `code`: `=`
  matched neither the cell nor the code-block rule, so the format was
  lost. They are now `raw.html { … }`, `raw.latex { … }`, …, apart from
  code that is only shown. The body stays one raw text token.
- Quarto's revealjs index.qmd: one `raw.html` (an iframe between raw
  `<div>` lines, which stay text); tables.qmd: four. The other `{=…}`
  fences in these pages sit inside ```` ```` markdown ```` examples and
  stay code text. citations, execution-options and the earlier pages
  unchanged. All lossless, no findings. sample.qmd gains a raw HTML block.

## PR #82 — qmd: definition lists · 2026-11-23

- Quarto's title-blocks.qmd lists its three `title-block-style` options as a
  Pandoc definition list (a term line, then `:   definition`), which came
  out as six loose paragraphs. A term — one line after a blank line, with a
  `:` or `~` marker (indented 0–3) on the next line or after one blank
  line — now opens `dl ~` (zero-width) with `dt ~ … ~`; each definition is
  `dd ~ … ~`, an item like an `li` whose content column follows the
  marker, so its indented paragraphs, lists and code stay in it. More
  terms and definitions continue the `dl`; anything else ends it.
- A `:` line right after a paragraph line is still text (a term needs a
  blank line before it), and `:::` is still a div. Not inside a block
  quote yet.
- title-blocks.qmd: one `dl` of three terms; callouts, cross-references,
  diagrams, figures, markdown-basics, tables unchanged. All lossless, no
  findings. sample.qmd gains a two-term definition list.

## PR #80 — qmd: indented code and footnotes · 2026-11-22

- Quarto's cross-references.qmd shows cells as Markdown source, indented 4
  spaces (`    ```{{python}}` …): an indented code block, which came out as
  one text line per source line. A line 4+ columns past the block indent,
  after a blank line, now opens `code ~` — one raw text body, running while
  lines stay that deep or blank (trailing blanks excluded), closed by an
  implied `~`. Without the blank line it still continues the paragraph;
  inside a list item it is measured from the item's content column; not
  inside a block quote (its lines carry `>` marks).
- That alone turned markdown-basics.qmd's footnotes into code: `[^2]:`'s
  later paragraphs are indented 4 because they belong to the footnote. A
  footnote definition `[^id]:` is now a container like a list item,
  `fn.id ~ … ~`, with its content 4 columns in — its paragraphs stay in
  it, and 8 columns is code inside it.
- cross-references.qmd: three indented code blocks; markdown-basics.qmd:
  three footnotes (one with code); callouts.qmd, figures.qmd, tables.qmd
  unchanged. All lossless, no findings. sample.qmd gains a footnote with
  indented code.

## v0.9.0 · 2026-11-22

qmd beyond its first sketch, through #78: lists, pipe and grid tables in a
`[]` layout, block quotes, escaped cells with their language, and the
fixes Quarto's own docs pages turned up (a list item's line as a block,
a sibling item after a nested one, a table right after a tag in the
outline). Every real page tried (callouts, markdown-basics, tables,
figures) is lossless with no findings.

## PR #78 — qmd: block quotes · 2026-11-22

- `>` lines are a block quote: `blockquote ~ … ~` (no closer in the
  source, so an implied `~`). The first `>` is the opener's span, later
  ones are `>` punct. The rest of a `>` line is a block of its own —
  lists, fences, headings, divs and nested `> >` quotes work inside.
- A quote ends at a blank line, or at a line without `>` that is not a
  lazy continuation of its paragraph; a blank `>` line ends quotes nested
  deeper. A fence inside closes on a `>` line, or ends with its quote as
  `code ~`; its body keeps the `> ` marks (raw text, lossless).
- Simplified: in `> > a` / `> b`, `b` returns to the outer quote
  (CommonMark keeps it in the inner paragraph); a pipe or grid table inside
  a quote stays text.
- Quarto's markdown-basics.qmd: the Gruber quote is now a `blockquote`;
  callouts.qmd, figures.qmd, tables.qmd outline unchanged. sample.qmd
  gains a quote holding a list.

## PR #77 — qmd: escaped cells keep their language · 2026-11-22

- Quarto's ```` ```{{python}} ```` / ```` ```{{r}} ```` is an escaped cell: shown
  with its fences, not run. The fence label rule allowed one `{`, so the
  double brace fell through to a bare `code { … }`. Up to two braces now
  give `code.python` / `code.r` — `code`, not `cell`, since nothing runs.
- Quarto's figures.qmd: five escaped cells now carry their language,
  tables.qmd one; callouts.qmd, markdown-basics.qmd and sample.qmd outline
  unchanged. All lossless, no new findings.

## PR #75 — qmd: a sibling item after a nested one · 2026-11-22

- Quarto's `docs/authoring/tables.qmd` (a list table) has `  - Count
  items:` then `    - Works on lists` / `    - Works on strings`: the
  second item came out as text inside the first. Block indent (≤ 3) was
  measured from the innermost open item — `Works on lists`, content at 6 —
  so `- Works on strings` at 4 was "indented −2", not a block line, and
  was never seen as a marker.
- A line's indent is now measured from the innermost open item it can
  belong to (content column ≤ its column): the outer item, at 4. tables.qmd
  outlines as `ul ~ li ~ "Works on lists" ~ li ~ "Works on strings" ~ ~`,
  lossless, no findings; callouts.qmd, markdown-basics.qmd and sample.qmd
  outline unchanged.

## PR #73 — tdump: a qmd table right after a tag keeps its brackets · 2026-11-22

- `tdump --outline` skips a start tag's attribute tokens, up to the next
  tag/text/comment/declaration. qmd tags have no attributes, but the skip
  ran there too: right after `{{< pagebreak >}}` or a `:::` opener, a
  table's zero-width `[` (and its border/pipe punct) was skipped, so the
  outline showed its cells and `]` with no opening `[`. sample.qmd's new
  grid table showed it; a div opening straight onto a pipe table had the
  same gap. Attribute skipping is now XML/HTML only; their outlines are
  byte-identical.

## PR #72 — qmd: grid tables · 2026-11-22

- Grid tables (`+---+` borders, `+===+` under a header, `|` lines) use the
  pipe tables' `[]` layout: a zero-width `[` table of `[` rows `[` cells `]`
  `]`. Borders are punctuation, like the pipe table's `|---|` row.
- A row is every `|` line between two borders, so a multi-line cell's lines
  follow one another inside its row; the tape stays in source order, and
  cells are not merged across lines. Only a `|` on a border column (a `+` in
  the border above) splits cells, so `a|b` in a cell is text. A blank cell
  line is layout and prints nothing.
- Cell content is inline text (shortcodes included); a fence or list
  written inside a cell stays text. Quarto's markdown-basics.qmd: its
  seven syntax/output tables now outline as `[ [ "Markdown Syntax"
  "Output" ] … ]`, still lossless with no findings. samples/sample.qmd
  gains one (a two-line cell with `{{< meta date >}}`).

## PR #71 — qmd: a list item's line is a block of its own · 2026-11-22

- Quarto's `docs/authoring/markdown-basics.qmd` reported five stray `:::`.
  Its list-tables write `- - ``` markdown` and `  - ::: pad-to-code-block`:
  after a marker, #69 treated the rest of the line as text, so a div opened
  there was never opened and its `:::` closer looked stray (a nested marker
  or a fence on the same line was missed the same way).
- The per-line dispatch is now one `block(cs, ce, next, col)` function, and
  a marker re-enters it for the rest of its line at the item's content
  column — nested marker, div, fence, heading. markdown-basics.qmd: no
  findings, lossless; its list-tables nest as `ul ~ li ~ ul ~ li ~
  code.markdown { … }`.
- Still text there: the page's grid tables (`+---+` boxes).

## PR #69 — qmd: lists and pipe tables · 2026-11-22

- **Lists**: `- ` / `* ` / `+ ` open `ul`, `1. ` / `1) ` `ol`, every marker
  an `li`. Nothing in the source closes them (HTML's `<li>` again), so they
  end with `~`: at the next sibling marker, or at a line less indented than
  the item's content after a blank line or that starts another block. A
  marker at the content column nests; a lazy continuation line stays in the
  item; a thematic break (`* * *`) is not a list. Blocks inside an item are
  measured from its content column, so a fence indented under `1.  ` is a
  fence (the old "indented 4+" limit is gone inside lists).
- **Pipe tables** take a `[]` layout: a `|` line over a `|---|:--:|`
  delimiter row opens `[`, each row is `[` cells `]`. The brackets are
  ZERO-WIDTH — rows are line-delimited, nothing in the source closes them,
  the same call as Python's `:{ }:` indentation tokens — on a qmd class
  table of its own (`TAG_CLASS_QMD`), so XML's `[` stays punct. Cells are
  TEXT (shortcodes still recognised); an empty cell is a zero-width `""`,
  so columns stay aligned; pipes, escaped `\|` and `|` inside `` `code` ``
  are handled; the pipes and the delimiter row are punct (hidden).
- Checked on Quarto's own `docs/authoring/callouts.qmd`: lossless, no
  findings, its bullet lists and appearance table structured.
  `samples/sample.qmd` gains a table and a nested list.
- Still text: setext headings, block quotes, grid/simple tables, fancy list
  markers (`a.`, `i.`, `#.`).

## v0.8.0 · 2026-11-22

The first numbered version: everything below, through #67. `package.json`
is the single source (`version.js` reads it), and every CLI tool's
`--version` reports it — they all said `0.1.0` until now. Releases are
marked here as `## vX.Y.Z` lines between the PR entries.

## PR #67 — qmd: argument-less shortcodes are complete · 2026-11-22

- `{{< pagebreak >}}` printed as an empty `sc.pagebreak {` … `}` block. A
  shortcode with no arguments is now ONE self-linked `/` token spanning the
  whole shortcode, like `<br/>`: `sc.pagebreak;` in `--clike`,
  `/ sc.pagebreak` in the default outline. Shortcodes with arguments keep
  their `{ … }` pair; the tape stays lossless.

## PR #65 — qmd: Quarto Markdown block structure (prototype) · 2026-11-22

- Prompted by Quarto 2's parser post ("Parsing and Source Maps", Posit, May
  2026), which makes the opposite choice — a formal grammar, and a document
  that fails it is refused. The tape takes the other half of Postel's Law:
  structure recorded tolerantly, imbalance reported, both boundaries kept,
  `reconstruct()` lossless (so nothing is lost the way `*a*`/`_a_` merge in
  a Pandoc AST).
- `unilexer.tokenizeQmd` (`-l qmd`, `.qmd`), on the XML/HTML tag bytes:
  front matter as one `!`; ATX headings open `h1`…`h6`, ended by a heading
  of the same or a higher level with a zero-width `~` (the HTML optional-end
  idea), never past an enclosing div; `::: {.callout-note}` opens
  `div.callout-note` (with `#id`), a bare `:::` closes the nearest div and
  the sections inside it; ```` ```{r} ```` opens `cell.r`, other fences
  `code.<lang>` / `code`, with ONE raw-text body (fences, `:::`, shortcodes
  inside are code; CommonMark's at-least-as-long closer); inline
  `{{< name … >}}` is `sc.name { … }`, skipped inside `` `code` `` and when
  escaped `{{{< >}}}`; a `<!--` block is a comment.
- Findings: a stray `:::` is an orphan close, an unclosed div, fence or
  shortcode an unclosed opener — on the tape, not an error.
- `tdump --outline` (both layouts; `--clike` text is not entity-decoded
  here), `tfind` breadcrumbs (`div.summary <- h3 <- h2 <- h1`) and `tfreq`
  work unchanged. `samples/sample.qmd` has one deliberate stray `:::`.
- Not handled yet: setext headings, block quotes and list items as
  containers, other raw HTML, indented code; `scan.js` (lexical-scanner)
  has no qmd table.

## PR #64 — samples/sample.html: &amp; entities · 2026-11-16

- The sample page now escapes `&` as `&amp;` in a link's text and `href`,
  a table header and the closing paragraph, so `tdump --outline 99 --clike`
  shows #62's decoding on HTML too (`"Orders & returns"`, `"Amount & VAT"`,
  `"Done & dusted"`); the `<script>`'s `&&` stays raw. The sample test
  checks both. Structure, verdict and implied list are unchanged.

## PR #62 — --clike: character references decoded · 2026-11-16

- `--clike` text now shows what it says, not how it was escaped:
  `"XML &amp; the art of &gt; brackets"` reads `"XML & the art of > brackets"`.
  Numeric references (`&#65;`, `&#x42;`) and XML's five named entities are
  decoded everywhere, plus a handful of common HTML names (`&nbsp;`,
  `&hellip;`, `&mdash;`, …) in HTML. An unknown or malformed reference stays
  as written.
- HTML `<script>`/`<style>` text is raw, so `&amp;` there is left alone;
  `<title>`/`<textarea>` do decode. CDATA is a declaration, not text, and is
  never touched. The tape and the default outline are unchanged.

## PR #61 — --clike: trailing layout whitespace trimmed · 2026-11-15

- Text that runs up to an omitted end tag keeps the line break and the next
  line's indentation (`"Amount\n    "`) — right for the tape, noise in the
  C-like view. `--clike` now drops a trailing whitespace run that contains a
  line break; a same-line trailing space (`"Intro with "`) is content and
  stays. The tape and the default outline are unchanged.

## PR #60 — --clike: braces match · 2026-11-15

- In #59's layout an element whose HTML end tag was omitted opened with `{`
  and closed with `~` (`li {` … `~`), so the `{` had no `}`. It now opens
  with `~` too (`li ~` … `~`, folded `li ~ … 10 … ~`): every `{` has its
  `}`, and every `~` opener has its `~`.
- This also applies to an element the scanner closes implicitly although its
  end tag was required (the `<b>` in `samples/sample.html`); `scan.js`
  still reports that one.

## PR #59 — tdump --outline --clike: a C-like layout for XML/HTML · 2026-11-15

- A second layout for the XML/HTML outline, next to the default one where
  the symbol comes first (`{ book` … `} book`). With `--clike` the name
  comes before the brace and the close is a bare brace (`book {` … `}`).
  An element with no content is a statement (`br;`), and text is a quoted
  string. A folded element reads `book { … 33 … }`.
- An omitted HTML end tag still shows as `~`, not `}`, so the view never
  shows a close that is not in the source. An orphan close keeps its name
  (`} z …?`) so you can tell which one it is.
- Only `--outline` uses it, and only for XML/HTML; other languages print
  as before. `--clike` without `--outline` is a usage error.

## PR #57 — tfind: one-line match headers · 2026-11-15

- An HTML text token keeps its trailing newline, so `tfind 25.50
  samples/sample.html` split the `── token N: … ──` header across two
  lines. Newlines in the header are now shown as `\n` (and `\r` as `\r`),
  as `tdump` shows them. The zoomed text below is unchanged.

## PR #56 — samples/sample.html · 2026-11-15

- An HTML sample for `HTML_TABLE` and unilexer's HTML mode. It omits every
  end tag the spec allows, puts markup-looking text in `<title>`, `<style>`
  and `<script>`, and uses void elements. It also has one deliberate seam:
  an unclosed `<b>` inside a `<p>` that a `<div>` ends.
- `validate.js` runs it under the library policy, and `test.js` checks the
  verdict (only the `<b>`), the implied closes, and that unilexer
  reconstructs it losslessly.

## PR #55 — tdump --outline hides XML/HTML attributes · 2026-11-15

- In XML/HTML, `--outline` printed every attribute as three rows under its
  tag (`I lang`, `=`, `" "en"`), which buried the element tree. The outline
  now skips a start tag's attributes up to its `>` or `/>`. They stay on the
  tape, and the dump modes (`--brief`, `--signal`, `--full`) still show them.
- An element closed by `/>` after attributes (`<b y="2"/>`) printed as
  `{ b` with no close, because the `/>` was dropped as punctuation. It is now
  one `/ b` line, the same as an attribute-free `<c/>`.
- A folded element's count (`{ book … 12 … }`) now counts only its content,
  not its attributes.
- Other languages are unchanged.

## PR #54 — HTML: `<head>` and `<colgroup>` end at content they can't hold · 2026-11-15

- `<head><title>t</title><div>` left the `<div>` inside `<head>`. Only
  `<body>` ended `<head>`, and `<colgroup>` waited for a table start tag.
  A browser ends both elements at the first content they cannot contain.
- New `HTML_TABLE.endedByContent` maps each element to the start tags it may
  hold. `<head>` may hold `<meta>`, `<link>`, `<title>`, `<style>`,
  `<script>`, `<noscript>`, `<template>`, `<base>` and a few legacy ones.
  `<colgroup>` may hold `<col>` and `<template>`.
- Any other start tag ends the element, and so does text that is not
  whitespace. The end is a zero-width `~` token where that content starts.
  unilexer keeps leading whitespace inside the element and starts the text
  token at the first visible character. Comments and whitespace do not end
  the element.
- If the source still has an explicit `</head>` after body content, it is
  reported as `orphan-close-tag`. A browser ignores that tag too.

## PR #53 — HTML: a block start tag ends `<p>` through inline elements · 2026-11-15

- `<p><b>x<div>` reported the `<p>` as unclosed: a start tag only looked
  through the run of optional-end elements on top of the stack, and the
  `<b>` stopped the search. A browser closes both.
- The search now also passes over inline (phrasing) elements — the new
  `HTML_TABLE.phrasingElements` set: `a`, `b`, `em`, `span`, `strong`, …
  A block element (`<div>`, `<ul>`) still bounds it, and so do the inline
  elements the HTML parser treats as scope barriers (`<button>`,
  `<object>`), which are left out of the set.
- Everything down to the ended element closes as zero-width `~` tokens, in
  both scanners. The `<p>`'s end is optional, so it is not reported; the
  `<b>`'s end is not, so `scan.js` still reports it once as
  `improper-nesting` ("still open when <div> ended <p>") — the same rule
  applies to `<li><a>x<li>`.

## PR #52 — HTML mode for unilexer (tdump, tfind, tfreq) · 2026-11-15

- `.html`/`.htm` went through unilexer's plain XML mode, so `tdump
  --outline` showed every `<br>`, `<li>` and `<p>` as an unmatched `…?`, and
  a `<` inside a `<script>` opened a bogus tag.
- New `tokenizeHtml()` — `tokenizeXml()` with the `HTML_TABLE` rules,
  IMPORTED from `lexical-scanner.js` so both scanners share one rule list:
  names fold to lower case, void elements are complete `/` tokens, omitted
  optional end tags become zero-width `~` tokens linked to their opener,
  and raw-text elements (`<script>`, `<style>`, `<textarea>`, `<title>`)
  hold one TEXT token. The last rule is new to `scan.js` as well.
- `tfind` breadcrumbs now include name-matched openers: in XML/HTML the
  chain is the enclosing elements (`li <- ul#menu <- body`), and the zoom is
  the innermost element, through its close tag (or up to where it was
  implicitly ended).
- The language dispatch that tdump, tfind and tfreq each carried a copy of
  is now `langOfPath()` / `tokenizeAs()` in `unilexer.js`; `--lang html`
  everywhere.

## PR #51 — HTML: optional end tags are implied, not seams · 2026-11-15

- Follow-up to the HTML table: `<p>one<p>two`, `<li>a<li>b</ul>`,
  `<tr><td>1<td>2</table>` and a document that never writes `</body>` or
  `</html>` were reported as unclosed tags / improper nesting, though the
  spec allows every one of those omissions.
- `HTML_TABLE.optionalEnd` lists, per element, the start tags that end it
  (the WHATWG "optional tags" rules: p, li, dt/dd, rt/rp, option/optgroup,
  colgroup, caption, thead/tbody/tfoot, tr, td/th, html/head/body). Such an
  element is also ended by its parent's close tag and by end of input.
- An implied end is a ZERO-WIDTH token with its own projection char `~` (at
  the offset of whatever ended it), linked like a real close — the tape
  never claims a `</p>` that is not in the source.
- Linter-grade, deliberately: a start tag only ends elements in the run of
  optional-end elements on top of the stack, so a nested list's `<li>`
  can't close the outer one, but `<p><b>x<div>` still reports the `<p>`
  (a browser would close it — fixed in #53). Content-based
  rules (a `<colgroup>` ended by any non-`<col>` content) are left out
  (added in #54). Plain XML is unchanged.

## PR #50 — review fixes: lexer edge cases, tool hangs, a test suite · 2026-11-15

- Setback, found in a code review: `unilexer.js` had no assertions at all —
  `validate.js` only exercised `lexical-scanner.js`, and the demos print but
  never check. Every bug below passed the existing suite. New `test.js` (20
  regression assertions, wired into `npm test` via a new `package.json`)
  fails on each of them against the old code.
- `tfind` looped forever on a malformed object (`{"k": }`, `[{ "k" }]`): a
  closer in value position linked backward and the key walk restarted.
- unilexer: `/*/` closed the block comment it opened (JS/Rust/JSON5 and SQL);
  JS `#private` names and the `#!` hashbang were tagged with the COMMENT byte;
  a UTF-8 BOM glued onto the first identifier; `1e`-without-digits was read
  as an exponent and the BigInt `n` suffix was accepted in every language.
- Python: a bracket closing mid-line left stale line-start state (`) + 1`
  opened a phantom indent level), and `\` line continuation was ignored;
  `//=` is now one operator.
- YAML: an apostrophe inside a plain scalar (`don't`) opened a quoted string
  that swallowed the following lines; `#` opened a comment mid-word; hex
  numbers were tagged as floats.
- `mergeGate` compared warning-class seams only, so a merge that left a
  string or block comment unterminated was judged safe. Errors count now.
- `sfdiff` / `defuse` took nested `function` declarations (inside an arrow
  body or IIFE) for top-level units. Depth 0 only now. `sfdiff.js` also lost
  its literal NUL/SOH bytes (now `\u0000` escapes) — git had treated the
  file as binary.
- `scan.js`: `.html`/`.htm` get an HTML table (case-insensitive names, void
  elements like `<br>`/`<img>` complete on their own); XML improper nesting is
  reported once per open tag instead of once per later close; a bare `<` in
  text no longer swallows the next tag; `*`/`?` in the last path segment are
  expanded by the tool itself, so the README's `kernel\*.c` works from cmd.

## PR #49 — XML: DOCTYPE internal subset stays one declaration (fixes #48) · 2026-11-14

- Setback, found by comparing against another XML viewer: a
  `<!DOCTYPE root [ … ]>` ended at the first `>` inside its internal subset
  (the one closing `<!ENTITY …>`), so the rest of the subset leaked onto the
  tape as a `text` token. `scan.js` still said clean — `lexical-scanner.js`
  had the same bug and silently skipped the leftover as text — and the
  lossless check couldn't catch it, because the text token carried the
  missing bytes. A wrong split that round-trips is still a wrong split.
- Both scanners now share one rule (`xmlDeclEnd`, duplicated so
  `lexical-scanner.js` stays import-free): a DOCTYPE's `[ … ]` is opaque,
  with quotes, comments and PIs inside it skipped so their `>` / `]` don't
  end it. Case-insensitive `<!doctype`.
- An unterminated internal subset is now reported by `scan.js` as an
  `unterminated-tag` error instead of passing as clean; `unilexer.js` stays
  tolerant and runs the declaration to EOF.
- Regression sample: `samples/doctype-subset.xml` (comment, PI, quoted `>`
  and `]>` inside the subset). Existing `samples/sample.xml` output unchanged.

## PR #47 — tfind.js: truncate long match lexemes; a Transsmart cross-cutting example · 2026-07-06

- Setback, found by using it: the `── token N: … ──` header printed the whole
  matched lexeme. A match inside a Postman request body, which is stored as
  one string of several KB, produced a header line thousands of characters
  long. The header now truncates at 80 characters; the zoomed text below
  still prints in full.
- `openapi-exploration/transsmart/README.md` gains an example where one
  search cuts across many requests.

## PR #46 — agv README: tfind.js findings across all 5 specs · 2026-07-06

- `openapi-exploration/agv/README.md` gains a "Zooming in with tfind.js"
  section covering all five AGV specs, including a case where the nearest
  label is a bare `$ref` wrapper and `-u 3` widens to the full response
  block.

## PR #45 — tfind.js: zoom into a tape by content, not depth · 2026-07-05

- New tool, `tfind.js`, answering the question `--outline` can't: "where
  does THIS text live in a file too big to peel depth-layer by depth-layer,
  and what's the natural unit around it." For every token matching a
  substring: a breadcrumb of enclosing containers (innermost first, each
  labelled by its own JSON key — the OpenAPI/schema convention — or by a
  `name`/`title` sibling — the Postman-collection convention, neither
  guessed at semantically, both read straight off the key/value and
  sibling structure already on the tape), then the nearest labelled
  ancestor's exact source text (lossless, the same offset-span slice
  §13b already uses elsewhere).
- `--up N` widens the zoom past the nearest label when it's too narrow (in
  deeply nested JSON almost every level is technically "keyed," so the
  nearest one alone isn't always the meaningful unit) — the same "raise to
  peel" ergonomics `--outline` already has, applied to content-search
  instead of depth.
- Verified on both labelling conventions: a Postman request found via its
  `name` sibling three levels up from a URL match (surfacing 2 more
  matches — the same URL echoed in two recorded example responses'
  `originalRequest`, which the breadcrumb alone makes obvious); an AGV
  OpenAPI example value found via its enclosing schema's own JSON key.

## PR #40 — CSV-loaded keyword vocabulary + shared imported-keyword byte (SQL, Rust, Python) · 2026-07-05

- Investigated (at the user's request) a CSV-driven keyword table before
  building anything: cross-checking SQL's 86 Oracle keywords against every
  other table found only 21 exact-spelling reuse candidates; the remaining
  ~65 would all be equally-illegible block bytes no matter which specific
  values they got — hand-picking had stopped buying anything at this point.
- New shape instead of more block bytes: **a keyword IS an identifier,
  lexically** — every non-reused SQL keyword shares ONE byte (`T_EXTKW`),
  classed IDENT, interned into the SAME pool as any other identifier.
  `tfreq`'s identifier listing picks them up for free (zero tooling change);
  the mnemonic column shows a stable `id{n}` — n is the word's position
  among the CSV's non-reused entries, never a per-file pool index, so it
  can't depend on what else is in whatever file is scanned. Appending a
  keyword is now genuinely unlimited: the byte was already spent once, up
  front, forever — "out of bytes" can't happen again.
- Follow-up (owner's call, "overlapping assignments across different
  languages" are fine as long as the C/JS base stays in core): Rust's and
  Python's OWN former block-byte tiers (Rust's as/crate/dyn/enum/extern/
  impl/loop/match/mod/move/ref/Self/trait/type/use/where; Python's and/or/
  not/is/from/with/lambda/nonlocal/assert/elif/except/pass/as) moved onto
  the SAME `T_EXTKW` + CSV mechanism, retiring `KW_LITERAL` (the per-word
  block-byte decode table) entirely — nothing hardcoded needs a block byte
  anymore. Rust's `id7` and Python's `id7` are unrelated and never
  compared, so the overlap is harmless; `_result()`/`_tape().finish()` now
  take an explicit `extkwIndex` parameter (each language passes its OWN
  index map) instead of `mnemonicOf` hardcoding a single table.
- What stays hardcoded, explicit, and in-core (never CSV, never
  auto-discovered from another table at runtime): the C/JS-grounded base
  (`KEYWORDS` in token-tags.js) and the hand-curated reuse/role-grounded
  tiers that read from it (`RUST_KEYWORDS`, `PY_KEYWORDS`,
  `SQL_KEYWORD_REUSE`) — auto-discovery would mean editing one language's
  table could silently change another's byte assignments, the opposite of
  the stability this whole mechanism is for.
- The vocabulary itself moved out of hardcoded `Set`/`Map` entries into
  `sql-keywords-oracle.csv`, `rust-keywords.csv`, and `python-keywords.csv`,
  loaded via `loadKeywordCsv()` at module load, resolved relative to
  `unilexer.js` via `import.meta.url` — the same "derive a table from an
  external source" move `harvest.js` already makes
  for TextMate grammars. One rule: append, don't insert — inserting a word
  mid-file shifts every id after it; appending only ever adds a new one.

## PR #41 — Add openapi-exploration folder: AGV specs + Transsmart collection · 2026-07-05

- New `openapi-exploration/` folder: the 5 hand-written AGV OpenAPI specs
  (conventional per-resource REST, a contrast against HostNet's single
  generic-endpoint + 30-way `oneOf`), and a real Transsmart APIv2 Postman
  collection export (~3.4MB, 46k tokens) — kept as raw Postman JSON rather
  than converted to OpenAPI, since it's already lossless through
  `tokenizeJson5` and `--outline` works on it directly.

## PR #42 — README: real --outline example against the Transsmart collection · 2026-07-05

- Added a concrete `--outline 2` example against the Transsmart collection
  to the Quick start section, verified to match a fresh run exactly.

## PR #43 — openapi-exploration: per-folder README with --outline output · 2026-07-05

- `agv/README.md`: `--outline 3` for each of the 5 specs. `transsmart/
  README.md`: `--outline 2` for the collection top level plus the peeled
  folder/request tree (9→10, corrected — see #44).

## PR #44 — transsmart README: add --outline depth 3 and 4 output · 2026-07-05

- Depth 3: collection metadata plus each of the 10 top-level sections
  folded to span size ("2.0 Shipment management" the largest at 13113
  tokens, "0. Introduction" the smallest at 116). Depth 4: opens each
  section to name/item/description/auth/event — each section's
  description links back to its matching devdocs.transsmart.com anchor,
  and every section but Introduction/Reports carries its own auth
  override.

## PR #39 — per-keyword mnemonic bytes for Python (PY_KEYWORDS) · 2026-07-05

- Closed the last generic-byte bucket: Python's `elif`/`except`/`pass`/
  `with`/`as`/`from`/`is`/`not`/`and`/`or`/`lambda`/`global`/`nonlocal`/
  `assert` no longer share one undifferentiated 'k' byte — each gets its own
  role byte, same discipline as Rust's table.
- `RUST_KW_LITERAL` renamed to `KW_LITERAL` and made shared across every
  language's keyword table, not private to Rust — so a role assigned a block
  byte in one language is visible when Python's table is built next to it,
  and the same role can never quietly land on two different bytes.
- `as` deliberately REUSES Rust's role byte (0xA7) rather than taking a new
  one — same spelling, same "reinterpret as" family (import-as/with-as/
  except-as vs Rust's type-cast as); `global` took the one remaining
  free-letter fit ('g') after Rust's mut/pub/struct; everything else
  Python-only took a fresh block byte past Rust's highest (0xB7-0xC2).
- `samples/sample.py` extended with a section exercising every newly-mapped
  keyword; still lossless.

## PR #38 — per-keyword mnemonic bytes for Rust (RUST_KEYWORDS) · 2026-07-05

- Closes the "honest gap" left by PR #29: Rust words no longer all tokenize
  as generic IDENT. Worked the alphabet budget in three tiers rather than one
  shared generic byte: (1) same lexeme AND role as JS — reuse the JS byte
  outright (else/false/for/if/in/let/return/true/while/break/continue/const/
  async/await, plus static/super/try/typeof/yield where Rust's meaning
  drifts from JS's but the spelling stays the mnemonic); (2) different
  spelling, matching role — `fn` takes the SAME byte as JS's `function` and
  Python's `def` (one function role, three languages), `self` takes JS's
  `this` byte (the receiver role); (3) Rust-only concepts with no role to
  borrow — three genuine free-letter fits (mut/pub/struct), everything else
  (as/crate/dyn/enum/extern/impl/loop/match/mod/move/ref/Self/trait/type/
  use/where) takes a 0x80+ block byte decoded back to its spelling by a new
  `RUST_KW_LITERAL` table — the exact `OP_LITERAL` move, one tier down.
- The forcing insight: legible ASCII letters ran out (JS's own keyword table
  already claims nearly the whole alphabet), but byte VALUES didn't — 256 is
  plenty for one language's keywords. "Out of letters" means "block byte +
  decode table," never "share a byte between two different roles" — the
  §13e discipline held under real pressure instead of being relaxed.
- Left as plain IDENT on purpose: `union` (weak/contextual, like Python's
  soft `match`/`case`) and reserved-for-future words that don't appear in
  real code (become, box, priv, unsized, …).
- `samples/sample.rs` extended to exercise the new vocabulary (struct/impl/
  trait/enum/mod/match/loop/dyn/where/move/as, alongside the existing
  raw-string/lifetime coverage); still lossless.

## PR #37 — `tdump.js --outline`: breadth-first view over any of the 7 modes · 2026-07-05

- Ported `scan.js`'s folded breadth-first outline (fold at depth n; a matched
  span starting at depth n-1 collapses to one line via its jump pointer) onto
  the unified tape, generalised across unilexer's THREE bracket families —
  char-matched, name-matched (XML/SQL), indentation (Python/YAML) — with one
  uniform test instead of three per-family byte lists: a token is an OPENER
  iff it links FORWARD (`link(t) > t`). Trivia and bare structural punct
  (`:`/`,`/`;`) are always dropped — separator noise once indentation already
  shows the nesting.
- Motivated by reading a real 675KB OpenAPI spec (a `oneOf` of 30 alternative
  message-type schemas behind one generic POST endpoint) without a jq/XSLT
  mental model: `--outline 9` collapsed the spec to exactly the sibling list
  needed to see the 30 alternatives at a glance, each unexplored branch
  folded to `{ … 620 … }` — proving the "list children at a depth, skip
  whole subtrees via link before descending" idea from the JSON5 design note
  as a real, reusable CLI view rather than a one-off script.

## PR #36 — JSON5 mode (also accepts plain JSON) · 2026-07-05

- `tokenizeJson5` is `tokenize()` narrowed, not a new scan loop: object/array
  `{}[]` are the same char-matched bracket family as JS, `:`/`,` are already
  punct, and `true`/`false`/`null` reuse JS's own keyword bytes — a 3-entry
  keyword map is the entire vocabulary table.
- JSON5's relaxations over strict JSON (single-quoted strings, hex ints,
  unquoted identifier keys, `//`/`/* */` comments, trailing commas) were
  already things `tokenize()` accepted unconditionally, so plain JSON
  tokenizes identically under the same table — JSON is a subset, not a
  separate mode. A stricter table that flags those relaxations rather than
  silently accepting them is deferred (a validation pass over the same tape).
- Object keys carry no distinct tag byte from string values — "is this a
  key" is purely positional (first of a pair inside `{`, followed by `:`),
  recoverable from the tape without the lexer overloading anything for it.
- New fixtures `samples/sample.json` (strict) and `samples/sample.json5`
  (comments, unquoted keys, trailing commas, hex/leading-decimal numbers,
  mixed quoting); `tdump.js`/`tfreq.js` wired for `.json`/`.json5`/`.jsonc`.

## PR #35 — `_tape()` retrofit onto the four older modes · 2026-07-05

- `tokenize` (JS/Rust), `tokenizeXml`, and `tokenizeSql` each carried their own
  inline copy of the pool/grow/emit tape builder from before `_tape()` existed
  (`tokenizePy`/`tokenizeYaml` were the first to use it). All three now route
  through the shared builder; the direct `linkArr[a] = b; linkArr[b] = a;`
  writes scattered through bracket/tag/keyword linking became `link(a, b)`
  calls, and a `poolOf(t)` accessor was added to `_tape()` so XML's
  name-matched tag linking (which needs the interned pool slot, not just the
  token index) still works without reaching into the builder's private
  arrays. `tokenizeRust` needed no change — it already delegates to
  `tokenize`. Verified lossless (`reconstruct() === src`) across all six
  modes, plus `validate.js`, `tfreq.js`, and the `sfdiff` demo unaffected.

## PR #34 — Python + YAML modes: the indentation bracket family (`:{` `}:`) · 2026-06-12

- A third bracket family, after char-matched and name/keyword-matched:
  **indentation-based**. `TAG_INDENT`/`TAG_DEDENT` are zero-width tokens at
  the line's content start, linked like any bracket pair, rendered as the
  digraphs `:{` / `}:`; suppressed inside `([{` (implicit line joining); EOF
  closes whatever's still open.
- `tokenizePy`: triple-quoted (multiline) and single-quoted (newline-bounded)
  strings, string prefixes (`r/b/f/u` combinations), `:=` walrus → assignment
  role, `->` → arrow role, role-grounded keyword bytes for the ones worth
  naming (`def`, `del`, `raise`, `True`/`False`/`None`), generic keyword byte
  for the rest.
- `tokenizeYaml`: `#` comments, both quote styles (`''` is the single-quote
  escape), `---`/`...` document markers (closing all open indent levels),
  block scalars `|`/`>` consumed as ONE string token whose end is determined
  by dedent — an indentation-parameterised end, the same §2a row as Rust's
  raw strings.
- Bug found during verification: the shared whitespace-run scanner consumed
  straight through a newline into the next line's leading indent, so no
  INDENT token ever fired (column was always measured from the wrong
  position). Fixed by stopping ws runs immediately after their last
  `\n`/`\r`, leaving the indent for the line-start branch to measure.
- `tdump.js`/`tfreq.js` wired for `.py`/`.yaml`/`.yml`.

## PR #33 — Add tfreq.js — the frequency data the byte-allocation rule consumes · 2026-06-12

- A measurement tool, not a design change: walks a tree, lexes by extension,
  and reports token counts per class, operator counts per ROLE (grouped by
  tag byte, dialect spellings listed), and top keywords/builtins/identifiers.
  Turns "which byte should this role get" from intuition into a data
  question, per the §13e allocation rule.

## PR #32 — Doc: the complete byte-allocation rule for operators · 2026-06-12

- §13e written down in the user's own words: one byte is one role, roles
  never share a byte; frequency decides which role gets the short byte; the
  assignment is internal preference for reading the representation, not
  semantics. PR #31 was merged mid-flight while pushing this follow-up —
  re-rooted on `main` and pushed as its own PR rather than force-pushing over
  the merge.

## PR #31 — Operator ROLE registry: dialect spellings map to role bytes · 2026-06-12

- **The byte answers "what does it do"; the pool answers "how it was written."**
  OPS reframed as the operator-role registry with C/JS-grounded canonical
  spellings; dialects map their spellings onto roles: Oracle `:=` → assignment
  (0x3D), `=` → equality (0x80 — the Pascal/Oracle reading), `<>`/`!=`/`^=` →
  one not-equal role, `||` → a new CONCAT role byte (mapping it to logical-or
  would mis-role; mapping to `+` would overload arithmetic).
- **The swap C never made**: logical `&&`/`||` vastly outnumber bitwise, so the
  singles 0x26/0x7C now carry the LOGICAL roles and bitwise `&`/`|` moved to
  the block — frequency buys the short byte, the keyword rule applied to
  operators. Display unchanged everywhere (mnemonic column = canonical role
  spelling via OP_LITERAL, value = the lexeme; the ghost already showed
  lexemes).

## PR #30 — Oracle SQL/PL-SQL mode · 2026-06-12

- PL/SQL block keywords are the XML name-matched tag family wearing keyword
  clothes: `IF`/`LOOP`/`CASE`/`BEGIN` open as `{` with the kind as interned
  value; **`END IF` is one `}` token** (two keywords, one closer), name-matched
  tolerantly; plain `END` closes the nearest opener.
- The vocabulary split: keywords class `keyword` byte `k`, well-known
  **built-ins** class `builtin` byte `B` (NVL, SUBSTR, …); a word in both sets
  (REPLACE) is a builtin when `(` follows. Dialects are a data registry —
  oracle implemented; mysql/mssql/postgres/duckdb foreseen as word-set entries.
- Oracle lexical: `--` comments, `'it''s'` doubled-quote escape, `q'[…]'`
  q-quoting (another §2a parameterised end), `"Quoted"` = identifier.

## PR #29 — Rust lexical mode · 2026-06-12

- The §2a **parameterised end** in running code: raw strings `r#"…"#` close on
  `"` + the CAPTURED hash count (`r##"even a "# stays inside"##` is one
  token). Decided with **no backtracking** — the ident scan already stops at
  the `#`/`"`; bounded forward peek, tape stays append-only.
- The scan loop became parameterised per language (JS_OPTS/RUST_OPTS hooks) —
  one loop, never a third copy. Raw idents `r#match`, nested block comments
  (depth counter), char-vs-lifetime `'x'` vs `'static`. Gap: no Rust keyword
  table yet — words tokenize as IDENT.

## PR #28 — tdump: escape newlines in values · 2026-06-12

- Audit: multi-line TOKENS must display internal newlines as `\n`, never as
  real breaks. Templates leaked; fixed via escapeNl on all brief/signal values.
  Invariant: only the newline token (0x10) and the ghost produce real breaks.

## PR #27 — Newline is its own token (0x10) · 2026-06-11

- Each newline run is its own ws-class token — no structural value, but a line
  SIGNAL; ws runs split into newline + intra-line indent tokens (JS and XML).
- Comments KEEP their newlines: byte 0x11, rendered `C(n)`; and in the ghost a
  multi-line comment displays as the whitespace it occupies (its line breaks),
  keeping the ghost line-aligned with the source. tdump deltas moved to the
  indent token (`+`/`-`/`=`), sign first.

## PR #26 — Changelog catch-up #19–#25 · 2026-06-11

- This file brought up to date through the encoding wave.

## PR #25 — Operator/literal encoding arc · 2026-06-11

Six commits, three owner decisions, one rule at the end:

- **Ghost renders operators in full** (`I && I`, not `I & I`) — the projection
  may be wider than one char per token (the cpp-digraph precedent).
- **Every operator gets its OWN byte**: single-char ops their literal ASCII;
  the 33 multi-char JS ops a contiguous `0x80–0xA0` block (`OPS` map), decoded
  by `OP_LITERAL`. Free printables were rejected: ~22 free vs 33 ops, and a
  reused printable (`$` meaning `&&`) is a *false* mnemonic — worse than an
  opaque byte the table decodes. Bonus correctness: longest-match per operator
  (`a=+b` is `=` then `+`, not one bogus `=+` run).
- **Strings and templates carry their own delimiter byte**: `"` 0x22, `'` 0x27
  (also positioned for C char literals), backtick 0x60 for templates. `S` and
  `X` returned to the free letters; regex keeps `R` (`/` is division's).
- **The encoding rule, named** (design §13e): *indirection only for real
  variation, not for a lack of letters — a byte is enough for a programming
  language.* Closed vocabularies (keywords, operators, punctuation, brackets)
  get direct lexeme↔byte maps; open vocabularies (idents, strings, numbers,
  comments, text, ws) carry identity in the pool index. JS spends ~108 of 222
  usable bytes.

## PR #24 — Operators: first-char tag bytes · 2026-06-11  ⚠ superseded same day

- First step toward direct operator encoding: tag byte = the operator's first
  char (`&&` → `&`), pool carries the lexeme. To free `^`/`~`, two keyword
  reassignments: catch `^`→`H` (catcH, pairing with `h` = throw), false
  `~`→`u` (untrue).
- **Superseded within hours** by #25's per-operator bytes — the family-byte
  scheme answered "which family" but the owner wanted "which operator" from
  the byte alone. The keyword reassignments survived; the first-char rule
  did not. Recorded as the stepping stone it was.

## PR #23 — cpp digraphs + XML `>` absorption · 2026-06-10

- **RATFOR refinement: preserve the role, mark the family — never overload.**
  C's `#if` is bracket-role but not a brace: it renders as family-marked
  digraphs, the `#` bookending each block on the outside — `#{` opens, `}#`
  closes, and `#else`/`#elif` render as `}# #{` (a branch marker IS a
  close+open pair; each segment reads balanced by eye). Replaced the earlier
  ternary mnemonics `?:;`. Tag bytes stay single; digraphs live in the
  projection layer.
- **XML: the `>` belongs to the tag.** `<catalog>` is one tape token (the
  closing separator absorbed); `<br/>` one `/` token; only attribute-bearing
  tags keep a separator token (`>` elided from the signal view). Tag tokens
  reconstruct from source spans (§13b's offset+length option).

## PR #22 — defuse on unilexer; tdump views; XML mode · 2026-06-10

- **defuse.js migrated** to the unified tape (semantically identical;
  tokenizer.js is now demo-only). **§13f answered**: whitespace association is
  derivable by adjacency — a projection, never a tape column.
- **tdump.js**: three views over one tape — `--full` (lossless, revertible),
  `--brief` (quiet whitespace), `--signal` (no trivia). Brief whitespace
  notation: indent unit detected once; `' '` and `\n` quiet; level changes as
  sign-first deltas `+\n` / `-\n` (revised mid-PR from `\n+1` on owner
  feedback — the sign leads so changes jump out at the first glyph).
- ⚠ **Found mid-PR**: tdump had been running the **JS lexer over XML** (the
  owner's screenshot showed `<?` as an op token). Fixed by giving unilexer a
  real **XML mode**: open/close tags as `{`/`}` with the interned NAME as
  value (open and close share a pool slot — the O(1) name match visible),
  text `T`, declarations `!`. Bare dump values (the class column already
  implies the kind; quotes were noise).
- The **RATFOR principle** named and recorded: prefer the rational
  representation; don't follow the surface syntax too deep. The lexical table
  is the "FORTRAN backend" — the only place surface syntax may matter.

## PR #21 — Sync discipline: warn about open PRs · 2026-06-10

- New standing rule in §11: before starting a new slice, check
  `gh pr list --state open` and warn the owner — no silent stacking over an
  unmerged PR (the #5/#6 lesson, made procedure).

## PR #20 — Lexer consolidation: unilexer.js · 2026-06-10

- The repo had grown **three lexers** (tokenizer.js, lexical-scanner.js,
  valuetape.js), each with its own string/comment/regex classification.
  `unilexer.js` is the consolidation: one scan pass, one uniform tape carrying
  both layers — value pools (§13b: lossless, dedup by uniqueness, occurrence
  offsets) and structural links + depth.
- **The encoding decision**: the token-tags mnemonic byte IS the tape's tag
  byte, not a debug label; the coarse class is derived from it via a 256-entry
  lookup. `toPrintable()` becomes *ghost source*: `function add(a, b) {` →
  `f I(I, I) {`.
- Consolidation proven by migrating **sfdiff.js** with byte-identical output.
  valuetape.js marked historical; lexical-scanner.js (seams, cpp/XML families,
  harvested tables) the remaining target.

## PR #19 — Changelog catch-up #12–#18 · 2026-06-10

- This file brought up to date (it had stopped at #11); the stale `Unreleased`
  header dated, the CRLF footnote closed by #12 noted.

## PR #18 — Breadth-first views: folding outline + subforest diff · 2026-06-10

- `scan.js --outline <n>`: the tape **folded** at depth *n* — a matched opener
  collapses its whole span to one line (`{ … 12 … }`) via its jump pointer;
  raise *n* to peel one more layer. Unmatched openers are never folded (no
  guessed ends) — they print `…?`.
- `sfdiff.js` (**§13d, spiked**): the subforest diff — compare two versions as a
  forest of whole top-level units **matched by name**, fingerprinted over
  significant tokens. Whitespace and comments are separate kinds on the value
  tape, so reformatting reads as *unchanged*, a relocated unit as *moved*, and a
  one-token edit as *modified* with the first differing token shown for both
  sides. On the demo pair: ~11 changed lines on the line grid vs **one** changed
  token on the structural grid. Exit 0 = structurally identical, so it doubles
  as a reformat-safety check.

## PR #17 — Spike: structure-aware merge gate (§13c) · 2026-06-09

- `mergegate.js`: `splitConflict()` reconstructs ours/theirs from a
  conflict-marked file; `mergeGate()` rejects any resolution that is *more
  structurally broken than its parents* (a seam kind exceeding
  `max(ours, theirs)` was introduced by the merge). Demonstrated: a botched
  resolution dropping a `}` is rejected with `1× unmatched-open`; clean picks
  pass.
- Also demonstrated the §13c thesis literally: a conflict whose markers split a
  `while {` from its closing `}` leaves the reconstructed parent unbalanced —
  the line grid cutting across a structural span. Operation 1 (re-seaming
  conflicts to spans) remains future work.

## PR #16 — Spike: lossless fully-pooled value tape (§13b) · 2026-06-09

- `valuetape.js`: every token — whitespace and comments included — on a dense
  integer tape as `(kind, poolIndex, offset)`, with per-kind value pools beside
  it. **Dedup keyed to uniqueness**: ws/ident/keyword/punct interned (whitespace
  compressed ~6× on the sample), literals stored per occurrence. Interned
  entries carry occurrence offsets — the cross-reference §13a queries.
- `reconstruct()` rebuilds the source **byte-for-byte from the pools**, proving
  losslessness — the property that later made the subforest diff
  whitespace-blind for free. Templates are one token (no `${}` split) — noted
  limitation.

## PR #15 — `scan.js --tape` · 2026-06-09

- `-t/--tape` prints the structural tape as indented ASCII — one printable char
  per token, indented by nesting depth — for any language table.

## PR #14 — Cosmetic surface is liberal-only Postel · 2026-06-08  ⚠ correction

- **Setback (a mis-stated principle), corrected the same day.** #13 had recorded
  "accept both, warn for the exception" for line endings; the owner's actual
  position is *no warning at all* for cosmetics. The doc now draws the line:
  **structure** gets observe-and-report; **cosmetic surface** (line endings,
  slashes, case) gets only the liberal half — accept any variant, normalise
  silently. CRLF, lone `\r`, and mixed endings are explicitly *not* findings:
  "A4 vs Letter — a different paper size in the same printer."

## PR #13 — Unix `/` in scan output; surface conventions · 2026-06-08

- `scan.js` displays paths with `/` regardless of OS (input accepts either
  slash). Design §11 records the owner's surface conventions: lowercase, LF,
  and `/` in anything the project emits — Windows development notwithstanding.

## PR #12 — `.gitattributes`: normalise text to LF · 2026-06-08

- `* text=auto eol=lf` ends the recurring CRLF warning noted in this file's
  footnote (git was right to warn; the fix is declaring the canonical form).
  Renormalisation was a no-op — the blobs were already LF — so the change is
  the attribute file only. Warnings since flipped direction (`CRLF → LF`),
  confirming the attribute governs.

## PR #11 — Repository cleanup · 2026-06-08

- **Reorganised the tree**: `demos/` for the runnable demos, `docs/` for the
  design docs; source stays at the root. `README.md` rewritten as a real front
  door (it had described only the original tokenizer); `docs/DESIGN.md` given a
  scope note pointing at the structural-parser design. Added this CHANGELOG.
- No behaviour change; all demos, `validate.js`, `scan.js`, and `harvest.js`
  verified after the move.

## PR #10 — Recognise JS regex literals · 2026-06-08

- **Resolved the JS regex hole** discovered back in #3 and carried as a known
  limitation through six PRs. The fix was *character classification, not a regex
  engine*: a one-token left-context tracker (`prevValue`) tells division from a
  regex `/`, and `_skipRegex` delimits the literal with a stateful end (`/`
  closes only outside a `[ ]` class; `\` escapes; a newline means it was never a
  regex). `JS_TABLE` gains `regex: true`; other tables unaffected.
- Recorded the **recognition taxonomy** (design §2a): every span = start
  (simple/complex/context) × end (simple/complex/stateful/parameterised) + the
  inside rule. Regex is the context-start + stateful-end worked example.

## PR #9 — `scan.js` CLI · 2026-06-08

- A conventional command-line front end (`node:util` `parseArgs`, `--help`,
  extension→language detection, recursive walk, `--own`/`--lib`, `--defuse`,
  stdin, linter exit codes) so the scanner runs on real source trees, not just
  hardcoded demos.

## PR #8 — Breadth-first def/use spike (§13a) · 2026-06-08

- First *build* (not just doc) of the def/use projection: per top-level def, its
  direct uses of other top-level names; use-before-def as positional findings
  with provenance severity; Tarjan SCC for a suggested def-before-use reorder
  with mutual-recursion cycles reported as forward-decl clusters. Proves
  "adjacency at one level, don't drown in the DAG."

## PR #7 — §13c structure-aware merge · 2026-06-08

- Doc: a git conflict is a tape cut on the *line grid*; its markers don't line up
  with structural seams. Reframe as a **subforest, not a delta tree** — re-seam
  conflicts to whole structural spans, and gate a resolution on "introduced no
  new seam" (the scanner as a merge gate).

## PR #5 / #6 — Future-directions doc · 2026-06-08  ⚠ setback

- Recorded §13a/§13b (def/use projection + uniform per-token value/index mapping;
  dedup keyed to uniqueness; whitespace as a lossless indexed kind) and the
  **sync-discipline** conventions.
- **Setback — duplicate merge + conflict.** After #4 merged, a stray push
  *recreated* the deleted `topic/harvest-c` branch; it was then merged as #6,
  colliding with the intended #5 and leaving #5 `CONFLICTING`. Resolved by
  merging `main` back into the branch and **verifying content** (no markers,
  each section present once) rather than trusting the auto-merge. Lesson, now a
  standing rule: *before every local git action, fetch and check whether the
  remote branch is gone; if `main` moved, merge it in first.* This is why the two
  PRs share a title and merged seconds apart.

## PR #4 — Harvest a real C TextMate grammar · 2026-06-07

- The biggest step. Harvested VS Code's C grammar into a lexical table and proved
  the loop on the clean case — the harvested table matched the hand-written
  `C_TABLE` exactly.
- **Near-miss, caught.** The grammar's `string.quoted.other.lt-gt.include` scope
  (`<` → `>`) is `#include` highlighting; harvesting it naively would make every
  `<`/`>` a string delimiter and swallow whole files. The harvester rejects it;
  later it was re-admitted **gated to `#include`/`#import` lines** (the
  line-context gate).
- Added the **`#if … #endif` second bracket family** (keyword-matched, tolerant
  of crossing the braces), the **seam** model (unclosed/orphan/crossing as
  findings with both boundaries), and the **provenance policy** (lib = warning,
  own = error).
- Crystallised the **design spine**: Postel's Law (what) + Chesterton's Fence
  (why) — don't reject structure you don't understand; severity is provenance,
  not intrinsic; nothing swallowed in silence.

## PR #3 — Python table + real-file validation · 2026-06-07  ⚠ found a hole

- Added `PYTHON_TABLE` (triple-quoted strings exercise the multi-line-token
  rule) and `validate.js` — run a table over real files and report balance.
- **Setback recorded, not hidden.** Validating real files surfaced that
  `JS_TABLE` had **no regex awareness**: a regex containing a quote (`/['"]/`)
  was read as a string and threw a false seam. `samples/regex-hazard.js` was
  added to *prove* the hole rather than paper over it; it stayed a documented
  limitation until #10.

## PR #2 — Tolerant structural tape scanner (milestones 1–2) · 2026-06-06

- `bracket-scanner.js` (flat bracket tape, 0-based depth, jump pointers) and
  `lexical-scanner.js` (per-language lexical tables so brackets inside
  strings/comments are ignored).
- Two rules baked in from the start: **honest unterminated tokens** (a multi-line
  token running to EOF is recorded by where it *starts*; the end is never
  guessed) and **tolerant, name-matched XML** with no required root (improper
  nesting reported, not enforced).

## PR #1 — Improve dump readability · 2026-04-18  (pre-project baseline)

- Mnemonic labels + brace-depth indentation for the original value-token tape's
  hex dump. The starting point this project extended.

---

### Recurring footnote

Every push through PR #11 warned `LF will be replaced by CRLF` (Windows
checkout, no `.gitattributes`). Cosmetic; left as-is at the time — then
resolved in PR #12 by declaring LF canonical.
