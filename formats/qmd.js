// formats/qmd.js — the qmd mode: UniLexer methods (unilexer.js installs
// them on the prototype), building the tape with this._tape() like every
// other mode.

import { TAG_IMPLIED, KLASS, TAG_COMMENT, TAG_COMMENT_ML, TAG_CLASS_QMD } from '../tape-defs.js';

// ── Quarto Markdown (qmd) mode — the BLOCK structure, tolerantly ──────────
// A prototype: the constructs that nest or delimit, on the same tape and
// with the same tag bytes as XML/HTML (names CSS-like, attributes hidden in
// the opener's span). Inline Markdown (emphasis, links) is grammar, not
// classification, and stays plain text.
//
//   front matter   ---…--- at the very start: ONE '!' declaration token
//   sections       '# …' / '## …' open h1…h6; a heading of the same or a
//                  higher level ends them with a zero-width '~' (the HTML
//                  optional-end idea) — never past an enclosing div. A
//                  setext heading (a paragraph over a === or --- line,
//                  after a blank line) is the same h1/h2
//   fenced divs    '::: {.callout-note}' / '::: summary' opens div.callout-
//                  note / div.summary (#id kept: div.panel-tabset#tbl-x;
//                  attributes only: the first key, div[layout-ncol]);
//                  a bare ':::' closes the nearest open div, ending any
//                  sections opened inside it. Nothing open: an orphan '}'
//   code           ```{r} opens cell.r (executable), ```python / ~~~bash
//                  code.python / code.bash, a bare fence 'code'. The body
//                  is ONE raw TEXT token (like <script>): fences, ':::' and
//                  shortcodes inside are code. Closed by the same fence
//                  char at least as long (CommonMark); unclosed runs to EOF
//   shortcodes     {{< name args >}} / {{% … %}} inline: sc.name { args };
//                  without arguments ({{< pagebreak >}}) one complete '/'
//                  token, sc.pagebreak;
//                  `inline code` and escaped {{{< … >}}} are skipped; no
//                  closer on the line: an unclosed opener, the rest is text
//
//   comments       a line starting '<!--' opens a comment through '-->'
//   lists          '- ' / '* ' / '+ ' open ul, '1. ' / '1) ' ol, each
//                  marker an li; like HTML's <li> nothing closes them in
//                  the source, so they end with '~': at the next sibling
//                  marker, or at a line less indented than the item's
//                  content after a blank line (or a block that is not
//                  text). A marker at the content column nests; a lazy
//                  continuation line (no blank before) stays in the item.
//                  Blocks inside an item are measured from its content
//                  column (a fence indented under '- ' is a fence).
//                  Pandoc's fancy markers open ol too: 'a.' 'B)' 'iv.'
//                  '(1)' '#.' and example lists '(@)' — after a blank line
//                  or inside a list; a capital with a period ('B.  x')
//                  needs two spaces, so 'B. Smith' stays text
//   pipe tables    a '|' line over a '|---|:--:|' delimiter row, then '|'
//                  rows: the table is '[' rows ']', a row '[' cells ']' —
//                  ZERO-WIDTH brackets (rows are line-delimited, like the
//                  indentation family), cells TEXT (an empty cell a
//                  zero-width TEXT, so columns stay aligned); the pipes and
//                  the delimiter row are punct
//
//   raw HTML       a line starting with a block-level tag (<div>, <p>,
//                  <table>, …): its block-level tags are elements as in
//                  HTML mode (optional end tags implied '~', void ones
//                  complete), the lines between Markdown again; inline
//                  tags stay text; <script>/<style>/<pre> bodies are raw
//   (also: block quotes, footnotes, indented code, definition lists,
//   grid tables, simple and multiline (dash) tables, table captions,
//   raw {=format} blocks, line blocks ('| ' lines as lineblock ~) —
//   see below)
//
// Not handled (text): block content inside grid-table cells.
export function tokenizeQmd(src) {
  const tp = this._tape();
  const { emit, link } = tp;
  const len = src.length;
  const stack = [];   // open divs/sections/lists/items: { idx, name, kind, … }
  let depth = 0;
  let prevBlank = true;   // the previous line was blank (or none)
  let rawBlank = false;   // … and blank outside any quote too (ends quotes)
  let lineQ = 0;          // '>' marks seen so far on this line
  let qBase = 0;          // the column after this line's last '>' (and its space)

  const ws = (from, to) => {
    if (to > from) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, from, to, depth);
  };
  // text [a,b) as TEXT with its leading/trailing blanks as WS
  const textOrWs = (a, b) => {
    if (a >= b) return;
    const s = src.slice(a, b);
    const lead = a + s.search(/\S|$/);
    const trail = a + s.replace(/\s+$/, '').length;
    if (lead >= trail) { ws(a, b); return; }
    ws(a, lead);
    emit(0x54, KLASS.TEXT, src.slice(lead, trail), lead, depth);
    ws(trail, b);
  };
  const closeTop = (off, tag) => {
    const e = stack.pop();
    depth = depth > 0 ? depth - 1 : 0;
    link(e.idx, emit(tag, KLASS.TAG, e.name, off, depth));
  };
  const endSections = (off, level) => {
    while (stack.length && stack[stack.length - 1].kind === 'section' && stack[stack.length - 1].level >= level) closeTop(off, TAG_IMPLIED);
  };
  // a line's inline content: shortcodes are the only structure
  const inline = (a, b) => {
    let t = a;
    let k = a;
    while (k < b) {
      const ch = src.charCodeAt(k);
      if (ch === 0x60) {                                       // `code span`
        let r = k; while (r < b && src.charCodeAt(r) === 0x60) r++;
        const fence = src.slice(k, r);
        let c = src.indexOf(fence, r);
        while (c !== -1 && c < b && src.charCodeAt(c + fence.length) === 0x60) c = src.indexOf(fence, c + fence.length + 1);
        k = c !== -1 && c + fence.length <= b ? c + fence.length : r;
        continue;
      }
      const kind = src[k + 2];
      if (ch === 0x7B && src.charCodeAt(k + 1) === 0x7B && (kind === '<' || kind === '%') && src[k - 1] !== '{') {
        const m = /^\{\{[<%][ \t]*([^\s>%}]+)/.exec(src.slice(k, b));
        if (!m) { k++; continue; }
        const name = `sc.${m[1]}`;
        const nameEnd = k + m[0].length;
        const cEnd = src.indexOf(kind === '<' ? '>}}' : '%}}', nameEnd);
        textOrWs(t, k);
        const closed = cEnd !== -1 && cEnd + 3 <= b;
        if (closed && /^\s*$/.test(src.slice(nameEnd, cEnd))) {
          // no arguments: complete on its own — ONE self-linked '/' token
          // spanning the whole shortcode, like <br/> (prints sc.name;)
          const idx = emit(0x2F, KLASS.TAG, name, k, depth);
          link(idx, idx);
          t = k = cEnd + 3;
          continue;
        }
        const idx = emit(0x7B, KLASS.TAG, name, k, depth);
        if (!closed) { t = k = nameEnd; continue; }            // unclosed: rest is text
        depth++; textOrWs(nameEnd, cEnd); depth--;
        link(idx, emit(0x7D, KLASS.TAG, name, cEnd, depth));
        t = k = cEnd + 3;
        continue;
      }
      k++;
    }
    textOrWs(t, b);
  };
  const lineAt = (p) => {                                      // [start, content end, next line)
    let le = src.indexOf('\n', p); if (le === -1) le = len;
    const ce = le > p && src.charCodeAt(le - 1) === 0x0D ? le - 1 : le;
    return { ce, next: Math.min(le + 1, len) };
  };
  const colOf = (s) => {                                       // indent width, tab = to next 4
    let col = 0;
    for (const ch of s) col = ch === '\t' ? col + 4 - (col % 4) : col + 1;
    return col;
  };
  // the content column of the innermost open list item (0 outside lists)
  const itemBase = () => {
    for (let s = stack.length - 1; s >= 0; s--) if (stack[s].kind === 'item') return stack[s].contentCol;
    return 0;
  };
  // the content column of the innermost open item a line at column col can
  // belong to: deeper items it is left of are about to end (a '- b' at 4
  // after '- a' at 4 opened an item whose content is at 6)
  const baseFor = (col) => {
    for (let s = stack.length - 1; s >= 0; s--) if (stack[s].kind === 'item' && stack[s].contentCol <= col) return stack[s].contentCol;
    return 0;
  };
  // a line at column col ends the list items / lists it is not part of
  const endLists = (off, col, mk, lazy) => {
    for (;;) {
      const top = stack[stack.length - 1];
      if (!top) return;
      if (top.kind === 'item') {
        if (col >= top.contentCol || lazy) return;           // its content / a lazy line
        closeTop(off, TAG_IMPLIED);
      } else if (top.kind === 'list') {
        if (mk && mk.type === top.name && mk.style === top.style && col >= top.markerCol) return;   // a sibling item
        closeTop(off, TAG_IMPLIED);
      } else if (top.kind === 'section' || top.kind === 'html') {
        // a heading or an HTML block inside a list item ('- # Foo',
        // '- <div>'): it is the item's and ends with it — a section or
        // an optional-end element with '~', an element that needs its
        // end tag left unclosed (as at EOF). A document-level one is
        // never a list's.
        let s = stack.length - 2;
        while (s >= 0 && (stack[s].kind === 'section' || stack[s].kind === 'html')) s--;
        if (s < 0 || stack[s].kind !== 'item') return;
        if (col >= stack[s].contentCol || lazy) return;
        if (needsEnd(top)) dropTop();
        else closeTop(off, TAG_IMPLIED);
      } else return;                                         // lists never end a div
    }
  };
  const LIST_MARKER = /^([-*+]|\d{1,9}[.)])([ \t]+|$)/;
  // Pandoc's fancy_lists and example_lists: letters, roman numerals, '#'
  // and '@label' enumerators, as 'x.', 'x)' or '(x)'; text must follow
  const ENUM = '(?:\\d{1,9}|#|@[\\w-]*|[a-zA-Z]|[ivxlcdm]{1,8}|[IVXLCDM]{1,8})';
  const FANCY_MARKER = new RegExp(`^(\\(${ENUM}\\)|${ENUM}[.)])([ \\t]+)(?=\\S)`);
  const fancyMarker = (content) => {
    const m = FANCY_MARKER.exec(content);
    if (!m || LIST_MARKER.test(content)) return null;          // 1. / 1) are plain ol
    if (/^[A-Z]+\.$/.test(m[1]) && !(m[2].length >= 2 || m[2].includes('\t'))) return null;
    return m;
  };
  // an ol marker's style — enumerator kind and delimiter, '1.' 'a)' 'i()'
  // — a change of style starts a new list (Pandoc). A lone i/v/x/l/c/d/m
  // is roman under a roman list, a letter under a letter list; with none
  // open, 'i' is roman and the rest letters.
  const olStyle = (marker, col) => {
    const delim = marker[0] === '(' ? '()' : marker.slice(-1);
    const e = marker.replace(/^\(|[.)]$/g, '');
    // the list this marker could continue: none if it nests in an item
    let open = '';
    for (let s = stack.length - 1; s >= 0; s--) {
      if (stack[s].kind === 'item' && stack[s].contentCol <= col) break;
      if (stack[s].kind === 'list' && stack[s].markerCol <= col) { open = stack[s].style || ''; break; }
    }
    let k;
    if (/^\d+$/.test(e)) k = '1';
    else if (e === '#' || e[0] === '@') k = e[0];
    else if (/^[ivxlcdm]+$/.test(e) && (e.length > 1 || open[0] === 'i' || (e === 'i' && open[0] !== 'a'))) k = 'i';
    else if (/^[IVXLCDM]+$/.test(e) && (e.length > 1 || open[0] === 'I' || (e === 'I' && open[0] !== 'A'))) k = 'I';
    else k = e === e.toLowerCase() ? 'a' : 'A';
    return k + delim;
  };
  const LINE_BLOCK = /^\|(?:[ \t]|$)/;                 // a line block line: '| ' or a bare '|'
  const THEMATIC = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const TABLE_DELIM = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
  // pipe positions in [a,b): not escaped, not inside `code`
  const pipesIn = (a, b) => {
    const out = [];
    for (let k = a; k < b; k++) {
      const ch = src.charCodeAt(k);
      if (ch === 0x5C) { k++; continue; }
      if (ch === 0x60) {
        let r = k; while (r < b && src.charCodeAt(r) === 0x60) r++;
        const c = src.indexOf(src.slice(k, r), r);
        k = c !== -1 && c < b ? c + (r - k) - 1 : r - 1;
        continue;
      }
      if (ch === 0x7C) out.push(k);
    }
    return out;
  };
  // one table row [a,b): zero-width '[' … ']' around its cells
  const tableRow = (a, b) => {
    const idx = emit(0x5B, KLASS.BRACKET, '', a, depth);
    depth++;
    const pipes = pipesIn(a, b);
    const bounds = [a - 1, ...pipes, b];
    for (let s = 0; s + 1 < bounds.length; s++) {
      const x = bounds[s] + 1;
      const y = bounds[s + 1];
      const blank = src.slice(x, y).trim() === '';
      const edge = (s === 0 && pipes.length && blank) || (s + 2 === bounds.length && pipes.length && blank);
      if (edge) ws(x, y);                                    // outside a leading/trailing pipe
      else if (blank) { ws(x, y); emit(0x54, KLASS.TEXT, '', y, depth); }   // empty cell
      else inline(x, y);
      if (s + 2 < bounds.length) emit(0x7C, KLASS.PUNCT, '|', y, depth);
    }
    depth--;
    link(idx, emit(0x5D, KLASS.BRACKET, '', b, depth));
  };
  // grid tables: +---+---+ borders (+===+ under a header), rows of | lines
  const GRID_SEP = /^\+(?:[-=:]+\+)+[ \t]*$/;
  const plusCols = (s) => [...s.matchAll(/\+/g)].map((x) => x.index);
  // one line of a grid row [a,b): only a '|' on a border column splits
  // cells ('|' elsewhere is cell text); a blank cell line is layout
  const gridLine = (a, b, cols) => {
    const cell = (x, y) => { if (src.slice(x, y).trim()) inline(x, y); else ws(x, y); };
    let t = a;
    for (const k of cols) {
      const p = a + k;
      if (p < t || p >= b || src.charCodeAt(p) !== 0x7C) continue;
      cell(t, p);
      emit(0x7C, KLASS.PUNCT, '|', p, depth);
      t = p + 1;
    }
    cell(t, b);
  };

  let i = 0;    // front matter: '---' on the first line, closed by '---' or '...'
  if (/^---[ \t]*\r?\n/.test(src)) {
    const re = /^(?:---|\.\.\.)[ \t]*\r?$/gm;
    re.lastIndex = src.indexOf('\n') + 1;
    const m = re.exec(src);
    if (m) {
      i = m.index + m[0].replace(/\r$/, '').length;
      emit(0x21, KLASS.DECL, src.slice(0, i), 0, 0);
    }
  }

  // block quotes: the open ones, innermost last
  const quotesOpen = () => stack.reduce((a, e, k) => (e.kind === 'quote' && a.push(k), a), []);
  const closeDownTo = (off, s) => { while (stack.length > s) closeTop(off, TAG_IMPLIED); };
  // the '>' marks and blanks of a quote prefix [a,b)
  const marks = (a, b) => {
    let t = a;
    for (let k = a; k < b; k++) {
      if (src.charCodeAt(k) !== 0x3E) continue;
      ws(t, k);
      emit(0x3E, KLASS.PUNCT, '>', k, depth);
      t = k + 1;
    }
    ws(t, b);
  };
  // a line that ends an open quote's paragraph instead of lazily continuing it
  const LAZY_STOP = /^(?:[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|`{3,}|~{3,}|:{3,}|#{1,6}(?:[ \t]|$)|<!--|\+[-=:])/;

  // definition lists (Pandoc): a one-line term, then ':' or '~' definitions
  const DD_MARK = /^([:~])([ \t]+)(?=\S)/;
  let termJust = false;   // the last block line was a dt (blank lines between are fine)
  let tableJust = false;  // … or a pipe/grid table: ': caption' may follow
  let paraJust = false;   // … or paragraph text: a list marker under it is text
  let codeOk = false;     // … or a heading or code: indented code may follow, no blank

  // raw HTML blocks: a line starting with a block-level tag (CommonMark's
  // HTML block names) or <script>/<style>/<pre>/<textarea>. Its block-level
  // tags are structure — <div> opens div, </div> closes it — and the lines
  // between are Markdown again (Pandoc's markdown_in_html_blocks). Other
  // tags on the line (<span>, <kbd>, …) stay text.
  const HTML_BLOCK = new Set(('address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt ' +
    'fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem ' +
    'nav noframes ol optgroup option p param search section summary table tbody td tfoot th thead title tr track ul').split(' '));
  const HTML_RAW = new Set(['script', 'style', 'pre', 'textarea']);           // body is raw text
  const HTML_VOID = new Set(['base', 'basefont', 'col', 'frame', 'hr', 'link', 'param', 'track']);
  const HTML_OPT = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'option', 'optgroup', 'colgroup', 'caption', 'head', 'body', 'html']);
  const HTML_START = /^<\/?([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/;
  const TAG_RE = /<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
  // an open element whose end tag is optional ends where this one starts
  const endsOnOpen = (top, name) =>
    (top === 'p' && HTML_BLOCK.has(name)) || (top === name && (top === 'li' || top === 'tr' || top === 'option')) ||
    ((top === 'td' || top === 'th') && (name === 'td' || name === 'th' || name === 'tr')) ||
    ((top === 'dt' || top === 'dd') && (name === 'dt' || name === 'dd')) || (top === 'option' && name === 'optgroup');
  // an element that needs its end tag (or a ':::' div) is left unclosed:
  // dropped from the stack with its link at -1, a finding
  const needsEnd = (e) => e.kind === 'div' || (e.kind === 'html' && !HTML_OPT.has(e.name));
  const dropTop = () => { stack.pop(); depth = depth > 0 ? depth - 1 : 0; };
  const openHtml = (off, name) => {
    for (let top = stack[stack.length - 1]; top && top.kind === 'html' && HTML_OPT.has(top.name) && endsOnOpen(top.name, name); top = stack[stack.length - 1]) closeTop(off, TAG_IMPLIED);
    const idx = emit(0x7B, KLASS.TAG, name, off, depth);         // spans the start tag
    stack.push({ idx, name, kind: 'html' });
    depth++;
  };
  const closeHtml = (off, name) => {
    let s = stack.length - 1;
    while (s >= 0 && !(stack[s].kind === 'html' && stack[s].name === name)) s--;
    if (s === -1) { emit(0x7D, KLASS.TAG, name, off, depth); return; }   // orphan
    while (stack.length - 1 > s) {
      if (needsEnd(stack[stack.length - 1])) dropTop();
      else closeTop(off, TAG_IMPLIED);                         // sections, lists, <li>, …
    }
    closeTop(off, 0x7D);
  };
  // one HTML block line from cs: its block-level tags and the text between
  // (a tag may run onto the next lines; a raw element runs to its end tag)
  const htmlLine = (cs, ce) => {
    let lineEnd = ce;
    let t = cs;
    let pos = cs;
    const reach = (p) => { if (p > lineEnd) lineEnd = lineAt(p).ce; };
    while (pos < lineEnd) {
      const lt = src.indexOf('<', pos);
      if (lt === -1 || lt >= lineEnd) break;
      TAG_RE.lastIndex = lt;
      const m = TAG_RE.exec(src);
      if (!m || /\n[ \t]*\r?\n/.test(m[0])) { pos = lt + 1; continue; }
      const name = m[2].toLowerCase();
      const end = lt + m[0].length;
      const raw = HTML_RAW.has(name);
      if (!HTML_BLOCK.has(name) && !raw) { pos = end; reach(end); continue; }   // inline tag: text
      inline(t, lt);
      if (m[1]) closeHtml(lt, name);
      else if (m[4] || HTML_VOID.has(name)) { const idx = emit(0x2F, KLASS.TAG, name, lt, depth); link(idx, idx); }
      else if (raw) {
        const re = new RegExp(`</${name}\\s*>`, 'ig');
        re.lastIndex = end;
        const c = re.exec(src);
        const bodyEnd = c ? c.index : len;
        const idx = emit(0x7B, KLASS.TAG, name, lt, depth);
        depth++;
        textOrWs(end, bodyEnd);                                // raw: no shortcodes inside
        depth--;
        if (!c) return len;                                    // unclosed: link stays -1
        link(idx, emit(0x7D, KLASS.TAG, name, c.index, depth));
        t = pos = c.index + c[0].length;
        reach(pos);
        continue;
      } else openHtml(lt, name);
      t = pos = end;
      reach(end);
    }
    inline(t, lineEnd);
    return lineEnd;
  };
  // an open dl a definition marker at column col continues (only lists and
  // items above it, which the marker ends)
  const dlOpen = (col) => {
    for (let s = stack.length - 1; s >= 0; s--) {
      const e = stack[s];
      if (e.kind === 'list' && e.name === 'dl') return e.markerCol <= col;
      if (e.kind !== 'item' && e.kind !== 'list') return false;
    }
    return false;
  };
  // the line from p (after at most one blank line) is a definition marker
  // at column col to col+3: the line before it is a term
  const termAhead = (p, col) => {
    if (p >= len) return false;
    let l = lineAt(p);
    if (!src.slice(p, l.ce).trim()) { p = l.next; if (p >= len) return false; l = lineAt(p); }
    const lt = src.slice(p, l.ce);
    const ind = /^[ \t]*/.exec(lt)[0];
    const c = colOf(ind);
    return c >= col && c - col <= 3 && DD_MARK.test(lt.slice(ind.length));
  };

  // setext headings (CommonMark/Pandoc): a paragraph whose lines are
  // followed by a === (h1) or --- (h2) underline. From the paragraph's
  // second line p: its further lines and the underline, or null.
  const SETEXT_UL = /^(=+|-+)[ \t]*$/;
  const setextAhead = (p, col) => {
    const base = baseFor(col);
    const lines = [];
    while (p < len) {
      const l = lineAt(p);
      const lt = src.slice(p, l.ce);
      const ind = /^[ \t]*/.exec(lt)[0];
      const body = lt.slice(ind.length);
      if (!body) return null;                                  // a blank line ends the paragraph
      const u = SETEXT_UL.exec(body);
      // the underline sits in the paragraph's container: in an item, at
      // or past its content column ('- Foo' over '---' is a list, a rule)
      if (u && colOf(ind) >= base && colOf(ind) - base <= 3) return { level: u[1][0] === '=' ? 1 : 2, lines, ul: { at: p + ind.length, ce: l.ce } };
      if (body[0] === '>' || body[0] === '|' || LAZY_STOP.test(body) || THEMATIC.test(body) || DD_MARK.test(body) || HTML_START.test(body)) return null;
      lines.push({ cs: p + ind.length, ce: l.ce });
      p = l.next;
    }
    return null;
  };

  // simple and multiline tables (Pandoc): columns come from runs of
  // dashes, not pipes. Simple: a header line over a line of 2+ dash runs,
  // one row per line, to a blank line (or a closing dash line). Multiline:
  // a full dash border, header lines, the dash-run line, rows separated
  // by blank lines, a closing border. Headerless forms start with the
  // dash-run line. A cell is the text from its run's start to the next
  // run's start, the last one to the end of the line.
  const dashRuns = (p, ce) => {                               // run starts, relative to p
    const s = src.slice(p, ce);
    if (!/^[ \t]*-[- \t]*$/.test(s)) return null;
    const runs = [...s.matchAll(/-+/g)];
    if (runs.length === 1 ? runs[0][0].length < 3 : runs.some((r) => r[0].length < 2)) return null;
    return runs.map((r) => r.index);
  };
  // from the line [ls,ce): { kind: 'simple'|'multi', cols, lines } or null;
  // lines are the non-blank lines, each { p, ce, dash, gap (a blank before) }
  const dashTable = (ls, ce, next) => {
    const at = (p) => {
      const l = lineAt(p);
      const blank = !src.slice(p, l.ce).trim();
      return { p, ce: l.ce, next: l.next, blank, dash: blank ? null : dashRuns(p, l.ce), gap: false };
    };
    const ends = (r) => r.next >= len || at(r.next).blank;     // a closer stands before a blank line
    const first = { p: ls, ce, next, dash: dashRuns(ls, ce), gap: false };
    const lines = [first];
    if (!first.dash) {                                         // simple, with a header
      if (next >= len) return null;
      const d = at(next);
      if (!d.dash || d.dash.length < 2) return null;
      lines.push(d);
      let rows = 0;
      for (let p = d.next; p < len;) {
        const r = at(p);
        if (r.blank) break;
        lines.push(r);
        if (r.dash) break;
        rows++;
        p = r.next;
      }
      return rows ? { kind: 'simple', cols: d.dash, lines } : null;
    }
    const headed = first.dash.length === 1;                    // a border: multiline with a header
    let cols = headed ? null : first.dash;
    let gap = false;
    let rows = 0;
    for (let p = next; p < len;) {
      const r = at(p);
      if (r.blank) {
        if (!cols || gap || !rows) return null;                // no gap in the header, none doubled
        gap = true;
        p = r.next;
        continue;
      }
      r.gap = gap;
      gap = false;
      lines.push(r);
      if (r.dash && !cols) {                                   // the column line under the header
        if (r.dash.length < 2 || lines.length < 3 || r.gap) return null;
        cols = r.dash;
      } else if (r.dash) {                                     // the closer
        if (!rows || !ends(r)) return null;
        const multi = r.dash.length === 1;
        if (headed && !multi) return null;
        if (!multi && lines.some((x) => x.gap)) return null;   // a simple table has no gaps
        return { kind: multi ? 'multi' : 'simple', cols, lines };
      } else if (cols) rows++;
      p = r.next;
    }
    return null;
  };
  // a dash table's tape: the same [ [ cells ] … ] layout as a pipe table;
  // dash lines are punct. A multiline row is every line up to a blank
  // line or a dash line (source order, like a grid row).
  const emitDashTable = ({ kind, cols, lines }, cs) => {
    const tIdx = emit(0x5B, KLASS.BRACKET, '', cs, depth);
    depth++;
    let rowIdx = -1;
    let lastCe = cs;
    const endRow = () => {
      if (rowIdx === -1) return;
      depth--;
      link(rowIdx, emit(0x5D, KLASS.BRACKET, '', lastCe, depth));
      rowIdx = -1;
    };
    for (const [k, l] of lines.entries()) {
      const from = k === 0 ? cs : l.p;
      if (l.dash || l.gap || kind === 'simple') endRow();
      if (l.dash) {
        const at = l.p + /^[ \t]*/.exec(src.slice(l.p, l.ce))[0].length;
        ws(lastCe, Math.max(at, from));
        emit(0x2D, KLASS.PUNCT, src.slice(Math.max(at, from), l.ce), Math.max(at, from), depth);
      } else {
        ws(lastCe, from);
        if (rowIdx === -1) { rowIdx = emit(0x5B, KLASS.BRACKET, '', from, depth); depth++; }
        const clamp = (x) => Math.min(Math.max(x, from), l.ce);
        for (let c = 0; c < cols.length; c++) {
          const x = c === 0 ? from : clamp(l.p + cols[c]);
          const y = c + 1 < cols.length ? clamp(l.p + cols[c + 1]) : l.ce;
          if (src.slice(x, y).trim()) inline(x, y);
          else {                                               // blank: layout (simple: an empty cell)
            ws(x, y);
            if (kind === 'simple') emit(0x54, KLASS.TEXT, '', y, depth);
          }
        }
      }
      lastCe = l.ce;
    }
    endRow();
    depth--;
    link(tIdx, emit(0x5D, KLASS.BRACKET, '', lastCe, depth));
    tableJust = true;
    return lastCe;
  };

  // One block line from cs (its content start) to ce at column col: what
  // it is, which lists it ends, and its tokens. Returns where scanning
  // resumes. Re-entered for the rest of a list-item line.
  const block = (cs, ce, next, col) => {
    const content = src.slice(cs, ce);
    const small = col - Math.max(baseFor(col), qBase) <= 3;    // block indent, item- or quote-relative
    if (small && src.charCodeAt(cs) === 0x3E) return quoteLine(cs, ce, next, col);

    // what this line is decides which lists it ends (a lazy text line
    // continues the item's paragraph)
    // a fancy marker only after a blank line or inside a list (Pandoc:
    // 'a) foo' in the middle of a paragraph is text); any marker right
    // under paragraph text outside a list is text too ('…my house is' /
    // '14.  The number…') — Pandoc needs a blank line before a list
    const inList = stack.some((e) => e.kind === 'item' || e.kind === 'list');
    const afterPara = paraJust;
    paraJust = false;
    const afterCodeOk = codeOk;
    codeOk = false;
    const mk0 = small && !THEMATIC.test(content) && ((!afterPara || prevBlank || inList) && LIST_MARKER.exec(content) ||
      ((prevBlank || inList) && fancyMarker(content)));
    const mk = mk0 ? (/^[-*+]$/.test(mk0[1]) ? { m: mk0, type: 'ul' } : { m: mk0, type: 'ol', style: olStyle(mk0[1], col) }) : null;
    const nextLine = next < len ? src.slice(next, lineAt(next).ce).trim() : '';
    const tableHead = small && !mk && content.includes('|') && nextLine.includes('|') && TABLE_DELIM.test(nextLine);
    const gridHead = small && !mk && GRID_SEP.test(content) && /^[|+]/.test(nextLine);
    const fn = small && !mk && /^\[\^([^\]\s]+)\]:/.exec(content);   // footnote definition
    const afterTerm = termJust;
    termJust = false;
    const afterTable = tableJust;
    tableJust = false;
    const blockStart = small && /^(?:<!--|`{3,}|~{3,}|:{3,}|#{1,6}(?:[ \t]|$))/.test(content);
    // a table's caption (Pandoc): ': Caption {attrs}' or 'Table: …' after it
    const cap = small && afterTable && /^(?:Table)?:[ \t]+/.exec(content);
    const hs = small && !blockStart && HTML_START.exec(content);
    const html = hs && (HTML_BLOCK.has(hs[1].toLowerCase()) || HTML_RAW.has(hs[1].toLowerCase()));
    const dd = small && !mk && !cap && (m0 => m0 && (afterTerm || dlOpen(col)) ? m0 : null)(DD_MARK.exec(content));
    const dt = small && !cap && !dd && !mk && !fn && !html && !tableHead && !gridHead && !blockStart && prevBlank && lineQ === 0 && termAhead(next, col);
    const ls = src.lastIndexOf('\n', cs - 1) + 1;              // a dash table starts its line
    const dashT = small && !cap && !dd && !dt && !mk && !fn && !html && !tableHead && !gridHead && !blockStart && prevBlank && lineQ === 0 &&
      /^[ \t]*$/.test(src.slice(ls, cs)) && dashTable(ls, ce, next);
    const setext = small && !dashT && !cap && !dd && !dt && !mk && !fn && !html && !tableHead && !gridHead && !blockStart && (prevBlank || afterCodeOk) && lineQ === 0 &&
      !THEMATIC.test(content) && setextAhead(next, col);
    const hr = small && !mk && THEMATIC.test(content);       // a thematic break is never lazy text
    // a line block (Pandoc): '| ' lines after a blank line, not a pipe
    // table (that needs its delimiter row under the header)
    const lineB = small && !mk && !tableHead && !gridHead && prevBlank && lineQ === 0 && LINE_BLOCK.test(content);
    const structural = mk || fn || cap || dd || dt || setext || dashT || html || tableHead || gridHead || blockStart || hr || lineB;
    endLists(cs, col, mk || (dd || dt ? { type: 'dl' } : null), !structural && !prevBlank);
    const afterBlank = prevBlank;
    prevBlank = false;

    if (small && content.startsWith('<!--')) {                // HTML comment block:
      const e = src.indexOf('-->', cs + 4);                    // ':::' inside is prose
      const end = e === -1 ? len : e + 3;
      const cmt = src.slice(cs, end);
      emit(cmt.includes('\n') ? TAG_COMMENT_ML : TAG_COMMENT, KLASS.COMMENT, cmt, cs, depth);
      return end;
    }
    if (html) return htmlLine(cs, ce);
    let m;
    if (small && (m = /^(`{3,}|~{3,})[ \t]*(.*)$/.exec(content)) && !(m[1][0] === '`' && m[2].includes('`'))) {
      // code fence: opener token spans the fence line (info string hidden)
      const info = m[2].trim();
      let lang;
      if ((lang = /^\{([A-Za-z][\w-]*)/.exec(info))) lang = `cell.${lang[1]}`;
      // {=html}: a raw block, passed to that output format untouched
      else if ((lang = /^\{=([A-Za-z][\w-]*)/.exec(info))) lang = `raw.${lang[1]}`;
      // {{python}} is an escaped cell, shown not run: code, not cell
      else if ((lang = /^\{{0,2}\.?([A-Za-z][\w+-]*)/.exec(info))) lang = `code.${lang[1]}`;
      else lang = 'code';
      const idx = emit(0x7B, KLASS.TAG, lang, cs, depth);
      depth++;
      // in a block quote every body line carries the quote's '>' marks; a
      // line without them ends the quote, and the fence with it
      const qPre = lineQ ? `(?:[ \\t]{0,3}>[ \\t]?){${lineQ}}` : '';
      const inQuote = new RegExp(`^${qPre}`);
      const closeRe = new RegExp(`^${qPre}[ \\t]{0,${itemBase() + 3}}${m[1][0] === '`' ? '`' : '~'}{${m[1].length},}[ \\t]*$`);
      let p = next;
      let closeAt = -1;
      let lastCe = ce;
      while (p < len) {
        const l = lineAt(p);
        const lt = src.slice(p, l.ce);
        if (lineQ && !inQuote.test(lt)) break;
        if (closeRe.test(lt)) { closeAt = p; break; }
        lastCe = l.ce;
        p = l.next;
      }
      const quoteEnded = closeAt === -1 && lineQ > 0 && p < len;
      const bodyStart = Math.min(ce + (src.charCodeAt(ce) === 0x0D ? 2 : 1), len);
      const bodyEnd = closeAt !== -1 ? closeAt : quoteEnded ? lastCe : len;
      if (bodyEnd > ce) ws(ce, bodyStart);
      if (bodyEnd > bodyStart) {
        const body = src.slice(bodyStart, bodyEnd);
        if (/^\s+$/.test(body)) ws(bodyStart, bodyEnd);
        else emit(0x54, KLASS.TEXT, body, bodyStart, depth);
      }
      depth--;
      if (quoteEnded) {                                        // ends with its quote: ~
        link(idx, emit(TAG_IMPLIED, KLASS.TAG, lang, lastCe, depth));
        return lastCe;
      }
      if (closeAt === -1) return len;                          // unclosed: link stays -1
      const l = lineAt(closeAt);
      const fenceOff = closeAt + new RegExp(`^${qPre}[ \\t]*`).exec(src.slice(closeAt, l.ce))[0].length;
      marks(closeAt, fenceOff);
      link(idx, emit(0x7D, KLASS.TAG, lang, fenceOff, depth));
      return l.ce;
    }
    if (small && (m = /^:{3,}[ \t]*(.*?)[ \t]*$/.exec(content))) {
      const rest = m[1];
      if (rest) {                                              // opener
        let name = 'div';
        if (rest[0] === '{') {
          // quoted values hidden first: src="a.png" is not a class
          const attrs = rest.replace(/"[^"]*"|'[^']*'/g, '""');
          const cls = /\.([\w-]+)/.exec(attrs);
          const id = /#([\w:.-]+)/.exec(attrs);
          if (cls) name += `.${cls[1]}`;
          if (id) name += `#${id[1]}`;
          // no class or id: the first attribute's key says what it is
          // (::: {layout-ncol=2} is div[layout-ncol], not a bare div)
          const key = !cls && !id && /([A-Za-z_][\w:.-]*)\s*=/.exec(attrs);
          if (key) name += `[${key[1]}]`;
        } else name += `.${rest.split(/\s/)[0]}`;
        const idx = emit(0x7B, KLASS.TAG, name, cs, depth);
        stack.push({ idx, name, kind: 'div' });
        depth++;
      } else {                                                 // closer: nearest open div
        let s = stack.length - 1;
        while (s >= 0 && stack[s].kind !== 'div') s--;
        if (s === -1) emit(0x7D, KLASS.TAG, ':::', cs, depth);  // orphan
        else {
          while (stack.length - 1 > s) closeTop(cs, TAG_IMPLIED);  // sections inside it
          closeTop(cs, 0x7D);
        }
      }
      return ce;
    }
    if (small && (m = /^(#{1,6})(?:[ \t]+|$)/.exec(content))) {
      const level = m[1].length;
      endSections(cs, level);
      const idx = emit(0x7B, KLASS.TAG, `h${level}`, cs, depth);
      stack.push({ idx, name: `h${level}`, kind: 'section', level });
      depth++;
      codeOk = true;                                           // indented code may follow
      // a closing '#' run (after a space, or the whole title) is punct,
      // not title text: '### Notes ###'; 'C#' and '\#' keep theirs
      const ts = cs + m[0].length;
      const close = /(?:^|[ \t]+)(#+)[ \t]*$/.exec(src.slice(ts, ce));
      if (!close) { inline(ts, ce); return ce; }
      const te = ts + close.index;
      const hs = ts + close.index + close[0].indexOf('#');
      const he = hs + close[1].length;
      if (te > ts) inline(ts, te);
      ws(te, hs);
      emit(0x2D, KLASS.PUNCT, close[1], hs, depth);           // 0x23 is the comment byte
      ws(he, ce);
      return ce;
    }
    if (dashT) return emitDashTable(dashT, cs);
    if (setext) {
      // the same section as '#'/'##': its title lines, then the
      // underline as punct inside it (the section ends ~ like ATX's)
      const { level, lines, ul } = setext;
      endSections(cs, level);
      const idx = emit(0x7B, KLASS.TAG, `h${level}`, cs, depth);
      stack.push({ idx, name: `h${level}`, kind: 'section', level });
      depth++;
      inline(cs, ce);
      let lastCe = ce;
      for (const l of lines) { ws(lastCe, l.cs); inline(l.cs, l.ce); lastCe = l.ce; }
      ws(lastCe, ul.at);
      emit(0x2D, KLASS.PUNCT, src.slice(ul.at, ul.ce), ul.at, depth);
      codeOk = true;
      return ul.ce;
    }
    if (lineB) {
      // lineblock ~ "line" … ~: each '|' marker is punct (hidden like a
      // table's pipes); a line that starts with a space continues the
      // one before; a blank or any other line ends the block
      const idx = emit(0x7B, KLASS.TAG, 'lineblock', cs, depth);
      depth++;
      let lastCe = cs;
      let p = cs;
      let e = ce;
      let nx = next;
      for (;;) {
        if (src.charCodeAt(p) === 0x7C) {
          ws(lastCe, p);
          emit(0x7C, KLASS.PUNCT, '|', p, depth);
          lastCe = p + 1;
          p++;
        }
        const s = p + /^[ \t]*/.exec(src.slice(p, e))[0].length;
        if (s < e) { ws(lastCe, s); inline(s, e); lastCe = e; }
        if (nx >= len) break;
        const l = lineAt(nx);
        const lt = src.slice(nx, l.ce);
        const ind = /^[ \t]*/.exec(lt)[0].length;
        if (ind === lt.length) break;                          // blank
        const c = colOf(lt.slice(0, ind));
        if (c === col && LINE_BLOCK.test(lt.slice(ind))) p = nx + ind;   // the next line
        else if (c > col) p = nx + ind;                         // a continuation
        else break;
        e = l.ce;
        nx = l.next;
      }
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'lineblock', lastCe, depth));
      return lastCe;
    }
    if (cap) {
      // caption ~ … ~: the ':' line and the rest of its paragraph (no
      // closer in the source); in a quote, just the one line
      const idx = emit(0x7B, KLASS.TAG, 'caption', cs, depth);
      depth++;
      inline(cs + cap[0].length, ce);
      let lastCe = ce;
      let p = next;
      while (lineQ === 0 && p < len) {
        const l = lineAt(p);
        const lt = src.slice(p, l.ce);
        const ind = /^[ \t]*/.exec(lt)[0].length;
        if (ind === lt.length || LAZY_STOP.test(lt.slice(ind))) break;
        ws(lastCe, p + ind);
        inline(p + ind, l.ce);
        lastCe = l.ce;
        p = l.next;
      }
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'caption', lastCe, depth));
      return lastCe;
    }
    if (dt || dd) {
      // dl ~ dt ~ "term" ~ dd ~ … ~ ~: a term opens the dl (zero-width)
      // unless one is open; each ':' definition is an item like an li
      const top = stack[stack.length - 1];
      if (!top || top.kind !== 'list' || top.name !== 'dl') {
        const idx = emit(0x7B, KLASS.TAG, 'dl', cs, depth);
        stack.push({ idx, name: 'dl', kind: 'list', markerCol: col });
        depth++;
      }
      if (dt) {                                                // one line; ends ~ at its end
        const idx = emit(0x7B, KLASS.TAG, 'dt', cs, depth);
        depth++;
        inline(cs, ce);
        depth--;
        link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'dt', ce, depth));
        termJust = true;
        return ce;
      }
      const gap = colOf(dd[2]);
      const contentCol = col + 1 + (gap > 4 ? 1 : gap);
      const idx = emit(0x7B, KLASS.TAG, 'dd', cs, depth);
      stack.push({ idx, name: 'dd', kind: 'item', contentCol });
      depth++;
      return block(cs + dd[0].length, ce, next, contentCol);
    }
    if (mk) {
      // a sibling continues the open list; anything else opens one
      const top = stack[stack.length - 1];
      if (!top || top.kind !== 'list') {
        const idx = emit(0x7B, KLASS.TAG, mk.type, cs, depth);  // zero-width: the li follows
        stack.push({ idx, name: mk.type, kind: 'list', markerCol: col, style: mk.style });
        depth++;
      }
      const marker = mk.m[1].length;
      const gap = mk.m[2] ? colOf(mk.m[2]) : 0;
      // content starts after the marker and its spaces (5+ spaces: the
      // item's content is indented code, so one space counts)
      const contentCol = col + marker + (gap === 0 || gap > 4 ? 1 : gap);
      const idx = emit(0x7B, KLASS.TAG, 'li', cs, depth);
      stack.push({ idx, name: 'li', kind: 'item', contentCol });
      depth++;
      // the rest of the line is a block of its own at the content column
      // (- - nested, - ::: div, - ``` fence)
      // — and starts a block, as after a blank line ('- Bar' over '  ---'
      // is a setext heading)
      const restAt = cs + mk.m[0].length;
      if (restAt < ce) prevBlank = true;
      return restAt < ce ? block(restAt, ce, next, contentCol) : ce;
    }
    if (fn) {
      // [^id]: a container like a list item; its later blocks are indented
      // 4 columns (8 for code inside it). Ends ~ where a line is less
      // indented and not a lazy continuation.
      const name = `fn.${fn[1]}`;
      const idx = emit(0x7B, KLASS.TAG, name, cs, depth);
      stack.push({ idx, name, kind: 'item', contentCol: col + 4 });
      depth++;
      inline(cs + fn[0].length, ce);
      return ce;
    }
    if (tableHead) {
      const tIdx = emit(0x5B, KLASS.BRACKET, '', cs, depth);   // the table: [ rows ]
      depth++;
      tableRow(cs, ce);
      let lastCe = ce;
      let p = next;
      let first = true;                                        // the delimiter row
      while (p < len) {
        const l = lineAt(p);
        const rowInd = /^[ \t]*/.exec(src.slice(p, l.ce))[0].length;
        const rcs = p + rowInd;
        const row = src.slice(rcs, l.ce);
        if (!first && (!row.includes('|') || !row.trim())) break;
        ws(lastCe, rcs);                                       // newline + indent
        if (first) emit(0x2D, KLASS.PUNCT, row, rcs, depth);   // |---|:--:| — punct
        else tableRow(rcs, l.ce);
        first = false;
        lastCe = l.ce;
        p = l.next;
      }
      depth--;
      link(tIdx, emit(0x5D, KLASS.BRACKET, '', lastCe, depth));
      tableJust = true;
      return lastCe;
    }
    if (gridHead) {
      // the same [ [ cells ] … ] layout as a pipe table: a row is every
      // | line between two borders, so a multi-line cell's lines follow
      // one another inside its row (the tape stays in source order)
      const tIdx = emit(0x5B, KLASS.BRACKET, '', cs, depth);
      depth++;
      emit(0x2D, KLASS.PUNCT, content, cs, depth);              // +---+ border — punct
      let cols = plusCols(content);
      let rowIdx = -1;
      let lastCe = ce;
      let p = next;
      const endRow = () => {
        if (rowIdx === -1) return;
        depth--;
        link(rowIdx, emit(0x5D, KLASS.BRACKET, '', lastCe, depth));
        rowIdx = -1;
      };
      while (p < len) {
        const l = lineAt(p);
        const rcs = p + /^[ \t]*/.exec(src.slice(p, l.ce))[0].length;
        const row = src.slice(rcs, l.ce);
        const sep = GRID_SEP.test(row);
        if (!sep && row[0] !== '|') break;
        if (sep) {
          endRow();
          ws(lastCe, rcs);
          emit(0x2D, KLASS.PUNCT, row, rcs, depth);
          cols = plusCols(row);
        } else {
          ws(lastCe, rcs);
          if (rowIdx === -1) { rowIdx = emit(0x5B, KLASS.BRACKET, '', rcs, depth); depth++; }
          gridLine(rcs, l.ce, cols);
        }
        lastCe = l.ce;
        p = l.next;
      }
      endRow();                                                // no closing border
      depth--;
      link(tIdx, emit(0x5D, KLASS.BRACKET, '', lastCe, depth));
      tableJust = true;
      return lastCe;
    }
    if (!small && (afterBlank || afterCodeOk)) {
      // indented code: 4+ columns past the block indent, after a blank
      // line (otherwise it continues a paragraph) or right after a
      // heading or code. It runs while lines stay that deep or blank; no
      // closer in the source, so it ends ~. In a quote every line
      // carries its '>' marks (one text token, like a fence body) and
      // the depth counts from after them; a line without them ends it.
      const qPre = lineQ ? new RegExp(`^(?:[ \\t]{0,3}>[ \\t]?){${lineQ}}`) : null;
      const iBase = baseFor(col);
      let lastCe = ce;
      let p = next;
      while (p < len) {
        const l = lineAt(p);
        const lt = src.slice(p, l.ce);
        let pre = '';
        if (qPre) {
          const qm = qPre.exec(lt);
          if (!qm) break;
          pre = qm[0];
        }
        const body = lt.slice(pre.length);
        const ind = /^[ \t]*/.exec(body)[0];
        if (!qPre && ind.length === lt.length) { p = l.next; continue; }   // blank inside
        if (ind.length < body.length && colOf(pre + ind) - Math.max(iBase, colOf(pre)) < 4) break;
        if (ind.length < body.length) lastCe = l.ce;          // blank lines inside, not trailing
        p = l.next;
      }
      const idx = emit(0x7B, KLASS.TAG, 'code', cs, depth);  // zero-width: the body follows
      depth++;
      emit(0x54, KLASS.TEXT, src.slice(cs, lastCe), cs, depth);
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'code', lastCe, depth));
      codeOk = true;
      return lastCe;
    }
    inline(cs, ce);
    paraJust = !hr;                                            // a rule is not a paragraph
    return ce;
  };

  // A '>' mark at cs: it opens a block quote, or continues the open one at
  // this depth; the rest of the line is a block of its own inside it.
  const quoteLine = (cs, ce, next, col) => {
    lineQ++;
    if (lineQ <= quotesOpen().length) emit(0x3E, KLASS.PUNCT, '>', cs, depth);
    else {
      endLists(cs, col, null, false);
      const idx = emit(0x7B, KLASS.TAG, 'blockquote', cs, depth);   // spans its '>'
      stack.push({ idx, name: 'blockquote', kind: 'quote' });
      depth++;
      prevBlank = true;                                        // a new quote starts a block
    }
    let r = cs + 1;
    while (r < ce && (src.charCodeAt(r) === 0x20 || src.charCodeAt(r) === 0x09)) r++;
    ws(cs + 1, r);
    if (r >= ce || src.charCodeAt(r) !== 0x3E) {               // the last mark: deeper quotes end —
      // unless the rest continues their paragraph lazily ('>>> foo'
      // then '> bar': bar is still the innermost quote's)
      const rest = src.slice(r, ce);
      const lazy = r < ce && paraJust && !LAZY_STOP.test(rest) && !THEMATIC.test(rest) && !/^[ \t]{4}/.test(rest);
      const deeper = quotesOpen()[lineQ];
      if (deeper !== undefined && !lazy) {
        closeDownTo(r, deeper);
        paraJust = false;                                      // their paragraph ended with them
      }
    }
    if (r >= ce) { prevBlank = true; return ce; }              // '>' alone: blank inside the quote
    // the quote's content starts after '>' and one optional space: a
    // block's indent is measured from there ('> > >', '   > # Foo')
    // Columns inside count from where the quote's content started on its
    // first line, so an item opened there lines up with later lines whose
    // '>' marks sit elsewhere ('   > > 1.  one' then '>>     two').
    const sp = src.charCodeAt(cs + 1);
    qBase = col + 1 + (sp === 0x20 || sp === 0x09 ? 1 : 0);
    const qe = stack[quotesOpen()[lineQ - 1]];
    if (qe.cb === undefined) qe.cb = qBase;
    const shift = qe.cb - qBase;
    qBase += shift;
    return block(r, ce, next, col + colOf(src.slice(cs, r)) + shift);
  };

  while (i < len) {
    const c0 = src.charCodeAt(i);
    if (c0 === 0x0A || c0 === 0x0D) {                          // newline run
      let j = i; while (j < len && (src.charCodeAt(j) === 0x0A || src.charCodeAt(j) === 0x0D)) j++;
      if ((src.slice(i, j).match(/\n/g) || []).length > 1) prevBlank = rawBlank = true;
      ws(i, j); i = j; continue;
    }
    const { ce, next } = lineAt(i);
    const line = src.slice(i, ce);
    const ind = /^[ \t]*/.exec(line)[0].length;
    const cs = i + ind;
    const content = line.slice(ind);
    ws(i, cs);
    if (!content) { prevBlank = rawBlank = true; i = ce; continue; }   // blank line
    // open quotes end at a blank line, or at a line without '>' that is
    // not a lazy continuation of their paragraph
    lineQ = 0;
    qBase = 0;
    const q = quotesOpen();
    // (only a paragraph continues lazily: after a quote's code or heading
    // a line without '>' ends it)
    if (q.length && (rawBlank || (content[0] !== '>' && (prevBlank || !paraJust || LAZY_STOP.test(content) || THEMATIC.test(content))))) {
      closeDownTo(cs, q[0]);
      paraJust = false;                                        // its paragraph ended with it
    }
    rawBlank = false;
    i = block(cs, ce, next, colOf(line.slice(0, ind)));
  }

  // EOF ends every open section and list (and <p>, <li>, …); a div or an
  // element that needs its end tag still open stays unclosed
  while (stack.length) {
    if (!needsEnd(stack[stack.length - 1])) closeTop(len, TAG_IMPLIED);
    else dropTop();
  }

  return tp.finish(this, src, TAG_CLASS_QMD, true);
}
