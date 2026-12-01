// conformance/commonmark.js — qmd mode against the CommonMark spec examples.
//
// For each of the spec's 652 examples: the qmd tape must reconstruct the
// Markdown byte for byte, and its BLOCK structure must match the spec's
// expected HTML (read with our own HTML mode). Block structure is the
// sequence of events: h1–h6, <ul>/<ol>/<li>/<blockquote> opens and closes,
// pre (a code block), hr. Inline Markdown stays text on the tape, so inlines
// and paragraphs are not compared.
//
// KNOWN lists the examples whose structure differs, each with its reason: a
// gap still to fix, a place where qmd follows Pandoc, or an edge left alone.
// test.js pins the set exactly — a fix must remove its example here.
//
//   node conformance/commonmark.js        (summary + every difference)

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { UniLexer } from '../unilexer.js';

export const SPEC = fileURLToPath(new URL('./commonmark/spec-0.31.2.json', import.meta.url));

export const KNOWN = {
  // gaps
  115: 'gap: indented code right after a heading, no blank line',
  175: 'gap: an unclosed <div> in a list item swallows the next item',
  230: 'gap: a quote marker indented 1–3 spaces',
  236: 'gap: indented code inside a block quote',
  250: 'gap: spaced nested quote markers (> > >)',
  251: 'gap: lazy continuation with fewer > marks',
  252: 'gap: indented code inside a block quote',
  259: 'gap: a quote marker indented 1–3 spaces',
  285: 'gap: a list starting mid-paragraph (Pandoc needs a blank line)',
  300: 'gap: a heading in a list item swallows the next items',
  304: 'gap: a list starting mid-paragraph (Pandoc needs a blank line)',
  367: 'gap: a list starting mid-paragraph (Pandoc needs a blank line)',
  // Pandoc
  96: 'pandoc: a leading --- opens YAML front matter',
  98: 'pandoc: a leading --- opens YAML front matter',
  161: 'pandoc: an HTML block ends with its tag line, Markdown after it',
  301: 'pandoc: a new bullet character continues the list',
  // edges
  6: 'edge: tabs after a quote marker make indented code',
  7: 'edge: tabs after a list marker make indented code',
  182: 'edge: a CDATA block',
  216: 'edge: a link reference definition over a setext underline',
  273: 'edge: a list item that opens with indented code',
  274: 'edge: a list item that opens with indented code',
  278: 'edge: a list item that starts empty, content on the next line',
};

const PAIRED = new Set(['ul', 'ol', 'li', 'blockquote']);
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

// the block events of a tape, as one string ('md' = qmd tape, 'html' = the
// expected output)
export function blockEvents(u, side) {
  const K = u.KLASS;
  const ev = [];
  const closers = new Map();
  for (let t = 0; t < u.length; t++) {
    if (closers.has(t)) { ev.push(`</${closers.get(t)}>`); continue; }
    const c = u.classOf(t);
    if (c === K.TAG) {
      const tag = u.tagOf(t);
      const name = u.lexemeOf(t).toLowerCase();
      if (tag === 0x7B) {
        const link = u.linkOf(t);
        if (/^h[1-6]$/.test(name)) ev.push(name);
        else if (PAIRED.has(name)) {
          ev.push(`<${name}>`);
          if (link !== -1) closers.set(link, name);
        } else if (name === 'pre' || (side === 'md' && /^(code|cell|raw)\b/.test(name))) {
          ev.push('pre');
          if (link !== -1) t = link;                             // the body is code
        }
      } else if (tag === 0x2F && name === 'hr') ev.push('hr');
    } else if (side === 'md' && c === K.TEXT) {
      // a thematic break is text on the qmd tape: the rest of its line
      const off = u.offsetOf(t);
      const ls = u.src.lastIndexOf('\n', off - 1) + 1;
      const le = u.src.indexOf('\n', off);
      const rest = u.src.slice(off, le === -1 ? undefined : le);
      const lead = u.src.slice(ls, off).replace(/^(?:[ \t]{0,3}>[ \t]?)*/, '');
      if (HR.test(/^[ \t]*$/.test(lead) ? lead + rest : rest) && HR.test(u.lexemeOf(t))) ev.push('hr');
    }
  }
  return ev.join(' ');
}

// every example: { example, section, markdown, lossless, got, want, match }
export function runSpec(file = SPEC) {
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  return spec.map((e) => {
    const md = new UniLexer().tokenizeQmd(e.markdown);
    const got = blockEvents(md, 'md');
    const want = blockEvents(new UniLexer().tokenizeHtml(e.html), 'html');
    return { example: e.example, section: e.section, markdown: e.markdown,
      lossless: md.reconstruct() === e.markdown, got, want, match: got === want };
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rs = runSpec();
  const ok = rs.filter((r) => r.match).length;
  console.log(`CommonMark 0.31.2: lossless ${rs.filter((r) => r.lossless).length}/${rs.length}, ` +
    `block structure matches ${ok}/${rs.length}`);
  for (const r of rs.filter((x) => !x.match)) {
    console.log(`\n#${r.example} ${r.section} — ${KNOWN[r.example] || 'NEW'}`);
    console.log(`  md:   ${JSON.stringify(r.markdown)}`);
    console.log(`  got:  ${r.got}\n  want: ${r.want}`);
  }
  for (const n of Object.keys(KNOWN)) {
    if (rs.find((r) => r.example === +n)?.match) console.log(`\n#${n} now matches: remove it from KNOWN`);
  }
}
