// test.js — regression assertions for the unified tape and the tools that
// ride it. validate.js checks real files against the lexical tables; this file
// pins down specific lexing/structure behaviours that once went wrong.
//
//   node test.js            (exit 0 = all pass, 1 = a failure)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UniLexer, KLASS, tokenizeAs } from './unilexer.js';
import { crc32 } from './bytes.js';
import { gunzip } from './codecs/gzip.js';
import { unzstd } from './codecs/zstd.js';
import { langOfFile, windowsOf, openSource, readSource } from './codecs/index.js';
import { ByteSource, bufferSource } from './codecs/bytesource.js';
import { LexicalScanner, XML_TABLE, HTML_TABLE, JS_TABLE } from './lexical-scanner.js';
import { mergeGate } from './mergegate.js';
import { topLevelUnits } from './sfdiff.js';
import { analyze } from './defuse.js';
import { outlineView, reportView, dumpTokens } from './tdump.js';
import { parseCMap, fontDecoder, textObjects } from './formats/pdf.text.js';
import { view as emlView } from './formats/eml.view.js';
import { view as mboxView } from './formats/mbox.view.js';
import { envelopeDate } from './formats/eml.js';
import { base64Problem, qpProblem } from './formats/eml.parts.js';
import { deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import { runSpec, KNOWN } from './conformance/commonmark.js';
import { runRules as mdzRules, ARCHIVES as MDZ_ARCHIVES, archivePath as mdzFixture } from './conformance/mdzip.js';
import { markdownLinks, resolveLink } from './formats/mdz.js';
import { analyze as mdzAnalyze } from './formats/mdz.view.js';

const L = new UniLexer();
let failed = 0;
let passed = 0;

function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`); }
}
// a test that awaits: run after the others, in order
const later = [];
const testAsync = (name, fn) => later.push([name, fn]);

// significant tokens as [mnemonic, lexeme] pairs; every tape must also be lossless
function sig(tp) {
  assert.equal(tp.reconstruct(), tp.src, 'tape is not lossless');
  const out = [];
  for (let t = 0; t < tp.length; t++) {
    const k = tp.classOf(t);
    if (k !== KLASS.WS) out.push([tp.mnemonicOf(t), tp.lexemeOf(t)]);
  }
  return out;
}
const indentTokens = (tp) => sig(tp).filter(([m]) => m === ':{' || m === '}:');

console.log('── unilexer ──');

test("JS: '/*/' does not close the block comment it opens", () => {
  const s = sig(L.tokenize('a /*/ b */ c'));
  assert.deepEqual(s, [['I', 'a'], ['#', '/*/ b */'], ['I', 'c']]);
});

test("SQL: '/*/' does not close the block comment it opens", () => {
  const tp = L.tokenizeSql('select 1 /*/ (x */ from dual');
  assert.equal(tp.repairMap().length, 0);
});

test('JS: #private names are identifiers, not comments', () => {
  const s = sig(L.tokenize('class A { #x = 1; m() { return this.#x } }'));
  assert.equal(s.filter(([, l]) => l === '#x').length, 2);
  assert.ok(s.every(([m, l]) => l !== '#x' || m === 'I'));
});

test('JS: hashbang line is a comment', () => {
  const s = sig(L.tokenize('#!/usr/bin/env node\nlet a = 1'));
  assert.deepEqual(s[0], ['#', '#!/usr/bin/env node']);
});

test('JS: a UTF-8 BOM is whitespace, not part of the first identifier', () => {
  const s = sig(L.tokenize('\uFEFFimport x from "y"'));
  assert.deepEqual(s[0], ['M', 'import']);
});

test('numbers: exponent needs digits; BigInt suffix is JS-only', () => {
  assert.deepEqual(sig(L.tokenize('1n + 2e3'))[0], ['N', '1n']);
  assert.deepEqual(sig(L.tokenize('1n + 2e3'))[2], ['D', '2e3']);
  assert.deepEqual(sig(L.tokenizePy('x = 3eggs\n')).slice(2, 4), [['N', '3'], ['I', 'eggs']]);
});

test('Python: a bracket closing mid-line does not open an indent level', () => {
  assert.deepEqual(indentTokens(L.tokenizePy('x = foo(\n    a\n) + 1\ny = 2\n')), []);
});

test("Python: '\\' line continuation does not open an indent level", () => {
  assert.deepEqual(indentTokens(L.tokenizePy('x = 1 + \\\n    2\ny = 3\n')), []);
  assert.deepEqual(indentTokens(L.tokenizePy('x = 1 + \\\r\n    2\r\ny = 3\r\n')), []);
});

test('Python: real blocks still indent and dedent', () => {
  const tp = L.tokenizePy('if a:\n    b = (1,\n  2)\nc\n');
  assert.deepEqual(indentTokens(tp).map(([m]) => m), [':{', '}:']);
  assert.equal(tp.repairMap().length, 0);
});

test("Python: '//=' is one operator", () => {
  assert.ok(sig(L.tokenizePy('x //= 2\n')).some(([m, l]) => m === '//=' && l === '//='));
});

test("YAML: an apostrophe inside a plain scalar is not a quote", () => {
  const s = sig(L.tokenizeYaml("a:\n  msg: don't do it\n  b: [1, 2]\nc: 'x'\n"));
  assert.ok(s.some(([, l]) => l === "don't"));
  assert.ok(s.some(([m, l]) => m === "'" && l === "'x'"));
  assert.ok(s.some(([m]) => m === '['));
});

test("YAML: '#' opens a comment only after whitespace", () => {
  const s = sig(L.tokenizeYaml('a: foo#bar # c\n'));
  assert.ok(s.some(([m, l]) => m === 'I' && l === 'foo#bar'));
  assert.ok(s.some(([m, l]) => m === '#' && l === '# c'));
});

test('YAML: hex numbers are integers', () => {
  assert.ok(sig(L.tokenizeYaml('b: 0x1E\n')).some(([m, l]) => m === 'N' && l === '0x1E'));
});

console.log('\n── lexical-scanner ──');

test('XML: a bare < in text does not swallow the next tag', () => {
  const r = new LexicalScanner().scan('<p>a < b</p>', XML_TABLE);
  assert.equal(r.repairMap().length, 0);
});

test('XML: improper nesting is reported once per open tag', () => {
  const r = new LexicalScanner().scan('<a><b><c></a></b></c>', XML_TABLE);
  assert.deepEqual(r.repairMap().map((f) => `${f.kind}:${f.char}`), ['improper-nesting:b', 'improper-nesting:c']);
});

test('HTML: void elements and upper-case names balance', () => {
  const src = '<!DOCTYPE html>\n<HTML><head><meta charset="utf-8"><link rel="x"></head>\n'
    + '<body><p>a<br>b</P><img src="z"><hr/></body></html>\n';
  assert.equal(new LexicalScanner().scan(src, HTML_TABLE).repairMap().length, 0);
});

const htmlFindings = (src) => new LexicalScanner().scan(src, HTML_TABLE).repairMap().map((f) => `${f.kind}:${f.char}`);

test('HTML: optional end tags (li, p, dt/dd, option) are implied, not seams', () => {
  assert.deepEqual(htmlFindings('<ul><li>a<li>b<ul><li>c<li>d</ul><li>e</ul>'), []);
  assert.deepEqual(htmlFindings('<body><p>one<p>two<div>x</div><p>three<hr><p>four</body>'), []);
  assert.deepEqual(htmlFindings('<dl><dt>a<dd>b<dt>c<dd>d</dl>'), []);
  assert.deepEqual(htmlFindings('<select><optgroup label=x><option>1<option>2<optgroup label=y><option>3</select>'), []);
});

test('HTML: table sections, rows and cells close implicitly', () => {
  assert.deepEqual(htmlFindings('<table><thead><tr><th>A<th>B<tbody><tr><td>1<td>2<tr><td>3</table>'), []);
});

test('HTML: end of input closes html/head/body/p', () => {
  const r = new LexicalScanner().scan('<!DOCTYPE html><html><head><title>t</title><body><p>hi', HTML_TABLE);
  assert.equal(r.repairMap().length, 0);
  const implied = [...r.tags].map((t, i) => (t === 0x7E ? r.nameOf(i) : null)).filter(Boolean);
  assert.deepEqual(implied, ['head', 'p', 'body', 'html']);
});

test('HTML: a nested list item does not close the outer one', () => {
  const r = new LexicalScanner().scan('<ul><li>a<ul><li>b</ul></ul>', HTML_TABLE);
  const outerLi = 1;
  assert.equal(r.nameOf(outerLi), 'li');
  assert.equal(r.nameOf(r.jumps[outerLi]), 'li');
  assert.ok(r.offsets[r.jumps[outerLi]] > r.src.indexOf('</ul>'), 'outer li must close at the outer </ul>');
});

test('HTML: a block start tag ends <p> through inline elements', () => {
  const r = new LexicalScanner().scan('<p><b><i>x</i>y<div>z</div>', HTML_TABLE);
  assert.deepEqual(r.repairMap().map((f) => `${f.kind}:${f.char}`), ['improper-nesting:b']);
  const implied = [...r.tags].map((t, i) => (t === 0x7E ? r.nameOf(i) : null)).filter(Boolean);
  assert.deepEqual(implied, ['b', 'p'], 'the <b> and the <p> end where <div> starts');
  assert.deepEqual(htmlFindings('<ul><li><a href=x>a<li>b</ul>'), ['improper-nesting:a']);
  assert.deepEqual(htmlFindings('<p><b>x</b><div>y</div>'), []);
  // <button> is a scope barrier: the <div> inside it does not end the <p>
  assert.deepEqual(htmlFindings('<p><button>x<div>y</div></button>'), []);
  const b = new LexicalScanner().scan('<p><button>x<div>y</div></button>', HTML_TABLE);
  assert.equal(b.offsets[b.jumps[0]], b.src.length, 'the <p> ends at end of input, not at the <div>');
});

const impliedAt = (src) => {
  const r = new LexicalScanner().scan(src, HTML_TABLE);
  return [...r.tags].map((t, i) => (t === 0x7E ? `${r.nameOf(i)}@${r.offsets[i]}` : null)).filter(Boolean);
};

test('HTML: <head> ends at the first content it cannot hold', () => {
  const src = '<html><head><meta charset=x><title>t</title>\n<div>x</div></html>';
  assert.deepEqual(htmlFindings(src), []);
  assert.deepEqual(impliedAt(src), [`head@${src.indexOf('<div>')}`]);
  const text = '<head><link rel=a>\n  Hello';
  assert.deepEqual(impliedAt(text), [`head@${text.indexOf('Hello')}`]);
  // comments, whitespace and head content keep it open
  assert.deepEqual(impliedAt('<head><title>t</title> <!-- c --> <style>p{}</style></head>'), []);
  // a <noscript> in head is a required-end element: its <link> does not end <head>
  assert.deepEqual(impliedAt('<head><noscript><link></noscript><p>a'), ['head@33', 'p@37']);
  // an explicit </head> after body content has nothing left to close
  assert.deepEqual(htmlFindings('<head><title>t</title>x</head>'), ['orphan-close-tag:head']);
});

test('HTML: <colgroup> ends at anything but <col>', () => {
  assert.deepEqual(impliedAt('<table><colgroup><col><col><tr><td>1</table>'), ['colgroup@27', 'td@36', 'tr@36']);
  assert.deepEqual(impliedAt('<table><colgroup><col> x </table>'), ['colgroup@23']);
  assert.deepEqual(htmlFindings('<table><colgroup><col>\n<caption>c</caption><tr><td>1</table>'), []);
});

test('HTML: required end tags are still reported', () => {
  assert.deepEqual(htmlFindings('<div><b>x</div>'), ['improper-nesting:b', 'unclosed-tag:b']);
  assert.deepEqual(htmlFindings('<p>a</p></p>'), ['orphan-close-tag:p']);
  assert.deepEqual(htmlFindings('<div><p>a'), ['unclosed-tag:div']);
});

test('XML: optional end tags are an HTML-only rule', () => {
  const r = new LexicalScanner().scan('<ul><li>a<li>b</ul>', XML_TABLE);
  assert.deepEqual(r.repairMap().map((f) => f.kind).sort(), ['improper-nesting', 'improper-nesting', 'unclosed-tag', 'unclosed-tag']);
});

console.log('\n── unilexer HTML mode ──');

const HTML_PAGE = '<!DOCTYPE html>\n<HTML><head><meta charset="utf-8"><title>a<b</title>\n'
  + '<script>if (a<b && c>d) x="</div>";</script><body><ul id="m"><li>a<li>b <b>c</b></ul>'
  + '<table><tr><td>1<td>2<tr><td>3</table><p>one<p>two<br><img src="x"/><div>x</div>';

test('HTML: lossless, balanced, same verdict as the structural scanner', () => {
  const t = L.tokenizeHtml(HTML_PAGE);
  assert.equal(t.reconstruct(), HTML_PAGE);
  assert.deepEqual(t.repairMap(), []);
  assert.deepEqual(new LexicalScanner().scan(HTML_PAGE, HTML_TABLE).repairMap(), []);
});

test('HTML: implied closes are zero-width ~ tokens linked to their opener', () => {
  const t = L.tokenizeHtml('<ul><li>a<li>b</ul>');
  const rows = [];
  for (let i = 0; i < t.length; i++) if (t.classOf(i) === KLASS.TAG) rows.push(`${t.mnemonicOf(i)}${t.lexemeOf(i)}@${t.offsetOf(i)}→${t.linkOf(i)}`);
  assert.deepEqual(rows, ['{ul@0→7', '{li@4→3', '~li@9→1', '{li@9→6', '~li@14→4', '}ul@14→0']);
  for (let i = 0; i < t.length; i++) if (t.tagOf(i) === 0x7E) assert.equal(t.rawOf(i), '', 'implied close must be zero-width');
});

test('HTML: unilexer ends <p> through inline elements too', () => {
  const t = L.tokenizeHtml('<p><b>x<div>y</div>');
  const ends = [];
  for (let i = 0; i < t.length; i++) if (t.tagOf(i) === 0x7E) ends.push(`${t.lexemeOf(i)}@${t.offsetOf(i)}`);
  assert.deepEqual(ends, ['b@7', 'p@7']);
  assert.deepEqual(t.repairMap(), []);
});

test('HTML: unilexer ends <head>/<colgroup> on content, at the first visible char', () => {
  for (const src of ['<head><link rel=a>\n  Hello <b>w</b>', '<table><colgroup><col><tr><td>1</table>']) {
    const t = L.tokenizeHtml(src);
    assert.equal(t.reconstruct(), src);
    assert.deepEqual(t.repairMap(), []);
  }
  const t = L.tokenizeHtml('<head><link rel=a>\n  Hello');
  const i = [...Array(t.length).keys()].find((k) => t.tagOf(k) === 0x7E);
  assert.equal(t.lexemeOf(i), 'head');
  assert.equal(t.offsetOf(i), 21);
  assert.equal(t.lexemeOf(i + 1), 'Hello');
});

test('HTML: void elements are complete; names fold to lower case', () => {
  const s = sig(L.tokenizeHtml('<P>a<BR>b<img src="x"></p>'));
  assert.deepEqual(s.filter(([m]) => '{}/~'.includes(m)).map(([m, l]) => m + l), ['{p', '/br', '/img', '}p']);
});

test('HTML: script/style/title content is text, not markup', () => {
  const s = sig(L.tokenizeHtml('<script>if (a<b) x = "</div>";</script><title>a<b</title>'));
  assert.deepEqual(s.map(([m]) => m).join(' '), '{ T } { T }');
});

test('XML mode is unchanged by the HTML rules', () => {
  const t = L.tokenizeXml('<ul><li>a<li>b</ul><br>');
  assert.equal(t.repairMap().map((f) => f.kind).sort().join(), 'unclosed-tag,unclosed-tag,unclosed-tag');
});

test('tfind: HTML breadcrumb names elements and zooms to the innermost', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tfind-'));
  try {
    const f = join(dir, 'page.html');
    writeFileSync(f, '<body><ul id="menu"><li>Home<li>About <b>us</b></ul><p>x</body>');
    const r = spawnSync(process.execPath, ['tfind.js', 'About', f], { timeout: 5000, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /breadcrumb \(innermost first\): li <- ul#menu <- body/);
    assert.match(r.stdout, /\n<li>About <b>us<\/b>\n/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tfind: a match ending in a newline keeps its header on one line', () => {
  const r = spawnSync(process.execPath, ['tfind.js', '25.50', 'samples/sample.html'], { timeout: 5000, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^── token \d+: 25\.50\\n {3}──$/m);   // '25.50\n  ' + ' ──'
});

console.log('\n── unilexer qmd mode ──');

// structural tokens (tags + declarations) as 'mnemonic lexeme'; lossless
const qmdTags = (src) => {
  const tp = L.tokenizeQmd(src);
  assert.equal(tp.reconstruct(), src, 'tape is not lossless');
  const out = [];
  for (let t = 0; t < tp.length; t++) {
    const k = tp.classOf(t);
    if (k === KLASS.TAG || k === KLASS.DECL) out.push(`${tp.mnemonicOf(t)} ${tp.lexemeOf(t)}`);
  }
  return { out, findings: tp.repairMap().map((f) => `${f.kind}:${f.char}`), tp };
};

test('qmd: a heading of the same or a higher level ends a section (~)', () => {
  const { out, findings } = qmdTags('# A\ntext\n## B\n### C\n## D\n# E\n');
  assert.deepEqual(out, ['{ h1', '{ h2', '{ h3', '~ h3', '~ h2', '{ h2', '~ h2', '~ h1', '{ h1', '~ h1']);
  assert.deepEqual(findings, []);
});

test('qmd: a ::: closer ends the sections inside its div; a stray one is an orphan', () => {
  const { out, findings } = qmdTags('::: {.callout-note #c1}\n## In\nx\n:::\n## Out\n:::\n');
  assert.deepEqual(out, ['{ div.callout-note#c1', '{ h2', '~ h2', '} div.callout-note#c1', '{ h2', '} :::', '~ h2']);
  assert.deepEqual(findings, ['orphan-close-tag::::']);
  // an unclosed div is reported, its sections still end at EOF
  assert.deepEqual(qmdTags('::: aside\n# H\n').findings, ['unclosed-tag:div.aside']);
});

test('qmd: code bodies are raw text — fences, ::: and shortcodes inside are code', () => {
  const { out, findings, tp } = qmdTags('```{r}\n::: x\n{{< y >}}\n```\n````\n```\n````\n~~~ python\nz\n');
  assert.deepEqual(out, ['{ cell.r', '} cell.r', '{ code', '} code', '{ code.python']);
  assert.deepEqual(findings, ['unclosed-tag:code.python']);   // runs to EOF, reported
  const texts = [];
  for (let t = 0; t < tp.length; t++) if (tp.classOf(t) === KLASS.TEXT) texts.push(tp.lexemeOf(t));
  assert.deepEqual(texts, ['::: x\n{{< y >}}\n', '```\n', 'z\n']);
  // an escaped cell ({{python}}: shown, not run) is code in its language
  assert.deepEqual(qmdTags('```{{python}}\n1\n```\n```{.r}\n2\n```\n').out,
    ['{ code.python', '} code.python', '{ code.r', '} code.r']);
});

test('qmd: front matter, comments, shortcodes (not in inline code, not escaped)', () => {
  const { out, findings, tp } = qmdTags('---\na: 1\n---\n<!-- ::: -->\nSee {{< meta a >}}, `{{< no >}}` and {{{< esc >}}}, {{< pagebreak >}}{{% br %}} or {{< open\n');
  // an argument-less shortcode is one complete '/' token, like <br/>
  assert.deepEqual(out, ['! ---\na: 1\n---', '{ sc.meta', '} sc.meta', '/ sc.pagebreak', '/ sc.br', '{ sc.open']);
  assert.deepEqual(findings, ['unclosed-tag:sc.open']);
  assert.ok([...Array(tp.length).keys()].some((t) => tp.classOf(t) === KLASS.COMMENT));
});

test('qmd: lists — siblings, nesting at the content column, ends with ~', () => {
  assert.deepEqual(qmdTags('- a\n- b\n  - c\n  - d\n- e\n\ntext\n').out,
    ['{ ul', '{ li', '~ li', '{ li', '{ ul', '{ li', '~ li', '{ li', '~ li', '~ ul', '~ li', '{ li', '~ li', '~ ul']);
  // a lazy line stays in the item, an indented paragraph after a blank too;
  // a bullet starts another list
  assert.deepEqual(qmdTags('1. a\nlazy\n2. b\n\n   more\n- c\n').out,
    ['{ ol', '{ li', '~ li', '{ li', '~ li', '~ ol', '{ ul', '{ li', '~ li', '~ ul']);
  // so does a change of delimiter, 1. to 2) (CommonMark, Pandoc)
  assert.deepEqual(qmdTags('1. a\n2) b\n').out, ['{ ol', '{ li', '~ li', '~ ol', '{ ol', '{ li', '~ li', '~ ol']);
  // blocks inside an item are measured from its content column
  assert.deepEqual(qmdTags('1.  x\n\n    ```\n    a\n    ```\n').out,
    ['{ ol', '{ li', '{ code', '} code', '~ li', '~ ol']);
  // a thematic break is not a list
  assert.deepEqual(qmdTags('* * *\n').out, []);
  // the rest of a marker line is a block of its own (quarto-web's list
  // tables: '- - ``` markdown', '  - ::: pad-to-code-block')
  const lt = qmdTags('- - ```md\n    ::: x\n    ```\n  - ::: pad\n\n    ::: a\n    :::\n\n    :::\n');
  assert.deepEqual(lt.out, ['{ ul', '{ li', '{ ul', '{ li', '{ code.md', '} code.md', '~ li', '{ li',
    '{ div.pad', '{ div.a', '} div.a', '} div.pad', '~ li', '~ ul', '~ li', '~ ul']);
  assert.deepEqual(lt.findings, []);
  // a sibling at the outer item's content column: '- a' at 4 opened an item
  // whose content is at 6; '- b' at 4 is measured from the outer item (4),
  // not that inner one (quarto-web tables.qmd)
  assert.deepEqual(qmdTags('- x\n  - y:\n\n    - a\n    - b\n').out,
    ['{ ul', '{ li', '{ ul', '{ li', '{ ul', '{ li', '~ li', '{ li', '~ li', '~ ul', '~ li', '~ ul', '~ li', '~ ul']);
});

test('qmd: block quotes nest, hold blocks, end with ~', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  // a lazy line continues the quote; a blank line ends it
  assert.deepEqual(view('> A\nlazy\n\nafter\n'), ['blockquote ~', '  "A"', '  "lazy"', '~', '"after"']);
  // nested quotes; a blank '>' line ends the inner one
  assert.deepEqual(view('> > a\n>\n> b\n'), ['blockquote ~', '  blockquote ~', '    "a"', '  ~', '  "b"', '~']);
  // a list inside: its items go on across '>' lines
  assert.deepEqual(qmdTags('> - a\n> - b\n').out, ['{ blockquote', '{ ul', '{ li', '~ li', '{ li', '~ li', '~ ul', '~ blockquote']);
  // a fence inside closes on a '>' line; one cut off by the quote's end is ~
  assert.deepEqual(qmdTags('> ```r\n> 1\n> ```\n').out, ['{ blockquote', '{ code.r', '} code.r', '~ blockquote']);
  const cut = qmdTags('> ```r\n> 1\n\nafter\n');
  assert.deepEqual(cut.out, ['{ blockquote', '{ code.r', '~ code.r', '~ blockquote']);
  assert.deepEqual(cut.findings, []);
  // in a list item: the item goes on after the quote
  assert.deepEqual(view('- i\n\n  > q\n\n  back\n'),
    ['ul ~', '  li ~', '    "i"', '    blockquote ~', '      "q"', '    ~', '    "back"', '  ~', '~']);
});

test('qmd: indented code after a blank line; footnotes hold indented blocks', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  // 4+ columns after a blank line is code (blank lines inside, not trailing);
  // without the blank line it continues the paragraph
  // (the label drops the 4-column indent from every line, not just the first)
  assert.deepEqual(view('text\n\n    a\n\n    b\n\nafter\n'), ['"text"', 'code ~', '  "a\\n\\nb"', '~', '"after"']);
  assert.deepEqual(view('text\n    more\n'), ['"text"', '"more"']);
  // inside a list item, measured from its content column
  assert.deepEqual(qmdTags('- a\n\n      code\n').out, ['{ ul', '{ li', '{ code', '~ code', '~ li', '~ ul']);
  // [^id]: a container — its 4-indented paragraphs stay in, 8 is code
  const fn = qmdTags('[^n]: One.\n\n    Two.\n\n        code\n\n[^m]: Three.\n\nafter\n');
  assert.deepEqual(fn.out, ['{ fn.n', '{ code', '~ code', '~ fn.n', '{ fn.m', '~ fn.m']);
  assert.deepEqual(fn.findings, []);
});

test('qmd: a ": caption" line after a table is caption ~ … ~', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  assert.deepEqual(view('| a |\n|---|\n\n: Fruit {.striped}\n  prices\n\nafter\n'),
    ['[', '  [', '    "a"', '  ]', ']', 'caption ~', '  "Fruit {.striped}"', '  "prices"', '~', '"after"']);
  assert.deepEqual(qmdTags('+---+\n| x |\n+---+\nTable: Grid.\n').out, ['{ caption', '~ caption']);
  // not after a table: a ':' line is text (or a definition, after a term)
  assert.deepEqual(view('a\n\n: b\n'), ['dl ~', '  dt ~', '    "a"', '  ~', '  dd ~', '    "b"', '  ~', '~']);
  assert.deepEqual(view('a\nb\n: c\n'), ['"a"', '"b"', '": c"']);
});

test('qmd: an attribute-only div is named by its first key; quoted values are not classes', () => {
  const names = (s) => qmdTags(s).out.filter((x) => x[0] === '{');
  assert.deepEqual(names('::: {layout-ncol=2}\n:::\n::: {layout="[[1],[1,1]]"}\n:::\n'), ['{ div[layout-ncol]', '{ div[layout]']);
  // a class or id still wins; '.png' inside a quoted value is not a class
  assert.deepEqual(names('::: {.grid layout-ncol=2}\n:::\n::: {src="a.png" .x}\n:::\n::: {}\n:::\n'), ['{ div.grid', '{ div.x', '{ div']);
});

test('qmd: setext headings — === is h1, --- is h2, sections like ATX', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  // a paragraph (one or more lines) over the underline; the underline is hidden
  assert.deepEqual(view('Title\n=====\n\nIntro.\n\nSub\npart two\n--\n\nbody\n\n# Next\n'),
    ['h1 ~', '  "Title"', '  "Intro."', '  h2 ~', '    "Sub"', '    "part two"', '    "body"', '  ~', '~', 'h1 ~', '  "Next"', '~']);
  // not underlines: a spaced thematic break, ***, and --- after a list item
  assert.deepEqual(view('Text\n- - -\n\nText\n***\n'), ['"Text"', '"- - -"', '"Text"', '"***"']);
  assert.ok(!view('- a\n---\n').some((x) => /h\d/.test(x)));
  const t = new UniLexer().tokenizeQmd('A\n===\nB\n---\n');
  assert.equal(t.reconstruct(), 'A\n===\nB\n---\n');
});

test('qmd: a thematic break after a list item ends the list, it is not lazy text', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // CommonMark / Pandoc: '- foo' then '---' is a list then a rule
  assert.equal(view('- foo\n---\n\nbar\n'), 'ul ~ li ~ "foo" ~ ~ "---" "bar"');
  assert.equal(view('- a\n\n  b\n***\n'), 'ul ~ li ~ "a" "b" ~ ~ "***"');
  // at the item's content column it stays inside the item
  assert.equal(view('- foo\n\n  ---\n'), 'ul ~ li ~ "foo" "---" ~ ~');
  const src = '- foo\n---\n';
  assert.equal(new UniLexer().tokenizeQmd(src).reconstruct(), src);
});

test('qmd: line blocks — "| " lines are a lineblock, a leading space continues a line', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // the '|' markers are hidden like a table's pipes; a bare '|' is an empty line
  assert.equal(view('Intro\n\n| one\n|    two, indented\n|\n| three\n  continued\n\nAfter.\n'),
    '"Intro" lineblock ~ "one" "two, indented" "three" "continued" ~ "After."');
  // a delimiter row under it makes a pipe table, as before; inside an item it nests
  assert.equal(view('| a | b |\n|---|---|\n| 1 | 2 |\n'), '[ [ "a" "b" ] [ "1" "2" ] ]');
  assert.equal(view('- item\n\n  | x\n  | y\n'), 'ul ~ li ~ "item" lineblock ~ "x" "y" ~ ~ ~');
  // mid-paragraph it is text (Pandoc needs a blank line before it)
  assert.equal(view('Text\n| not a block\n'), '"Text" "| not a block"');
  const src = '| one\n|\n| two\n  more\n';
  assert.equal(new UniLexer().tokenizeQmd(src).reconstruct(), src);
});

test('qmd: an ATX closing # run is punct, not title text', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // '### Notes ###' (Pandoc's manual style); trailing spaces after it too
  assert.equal(view('## Notes ##\n\n### Sub ###  \n'), 'h2 ~ "Notes" h3 ~ "Sub" ~ ~');
  // no space before it: title text ('C#', '\\#'); a title of only #s is empty
  assert.equal(view('# C# and \\#\n\n## ##\n'), 'h1 ~ "C# and \\\\#" h2 ~ ~ ~');
  const src = '## Notes ##  \n## ##\n# C#\n';
  assert.equal(new UniLexer().tokenizeQmd(src).reconstruct(), src);
});

test('qmd: fancy list markers — letters, roman, (n), #., (@) open ol; a style change starts a new one', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // a. list with a nested roman one, its sibling continues after it
  assert.equal(view('a. one\nb. two\n   i.  x\n   ii. y\nc. three\n'),
    'ol ~ li ~ "one" ~ li ~ "two" ol ~ li ~ "x" ~ li ~ "y" ~ ~ ~ li ~ "three" ~ ~');
  // each style its own list: (1), #., (@label), B. with two spaces
  assert.equal(view('(1) p\n(2) q\n\n#. h\n\n(@ex) e\n\nB.  b\n'),
    'ol ~ li ~ "p" ~ li ~ "q" ~ ~ ol ~ li ~ "h" ~ ~ ol ~ li ~ "e" ~ ~ ol ~ li ~ "b" ~ ~');
  // text: a capital with one space, a marker mid-paragraph, no text after it
  assert.equal(view('B. Smith wrote.\n\nSo\na) not a list\n\nc.\n'), '"B. Smith wrote." "So" "a) not a list" "c."');
});

test('tdump --outline --clike qmd: a fence body in a list item shows from its fence column', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).map((x) => x.trim());
  // the item's 4-column indent is layout; the body's own nesting stays
  assert.deepEqual(view('1.  x\n\n    ```yaml\n    a:\n      b: 1\n    ```\n'),
    ['ol ~', 'li ~', '"x"', 'code.yaml {', '"a:\\n  b: 1"', '}', '~', '~']);
  // the tape keeps every byte; only the label is dedented
  const src = '1.  x\n\n    ```yaml\n    a:\n      b: 1\n    ```\n';
  assert.equal(new UniLexer().tokenizeQmd(src).reconstruct(), src);
  // indented code: its text starts after the first line's indent, which
  // still counts — every line reads from the code's column, nesting kept
  assert.deepEqual(view('Text:\n\n    | one\n    |   two\n'), ['"Text:"', 'code ~', '"| one\\n|   two"', '~']);
  assert.deepEqual(view('- item\n\n        a\n          b\n'), ['ul ~', 'li ~', '"item"', 'code ~', '"a\\n  b"', '~', '~', '~']);
});

test('qmd: simple and multiline tables — columns from dash runs, the [ [ cells ] ] layout', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // simple: a row per line, a blank cell kept as "" so columns stay aligned
  assert.equal(view('  Id   Name\n----   ------\n   1   one\n   2\n\n: Ids\n'),
    '[ [ "Id" "Name" ] [ "1" "one" ] [ "2" "" ] ] caption ~ "Ids" ~');
  // multiline: header lines are one row, rows run to a blank line or the border
  assert.equal(view('--------------\n Key  Value\n---- ---------\n a    first\n      line\n\n b    two\n--------------\n'),
    '[ [ "Key" "Value" ] [ "a" "first" "line" ] [ "b" "two" ] ]');
  // headerless forms
  assert.equal(view('---- ----\n a    b\n---- ----\n'), '[ [ "a" "b" ] ]');
  // not tables: thematic breaks, a border with no column line, a lone run
  assert.equal(view('-----\n\ntext\n\n- - -\n\nA\n---\n'), '"-----" "text" "- - -" h2 ~ "A" ~');
  assert.equal(view('-----\ntext\n-----\n'), '"-----" "text" "-----"');
  const src = '  Id   Name\n----   ------\n   1   one\n\n';
  assert.equal(new UniLexer().tokenizeQmd(src).reconstruct(), src);
});

test('qmd: raw HTML blocks — block-level tags are structure, Markdown between', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  // <div> … </div> holds Markdown; inline tags (<b>, <kbd>) stay text
  assert.deepEqual(view('<div class="x">\n\n- a\n\n</div>\n<details>\n<summary>More <b>info</b></summary>\nSee <kbd>K</kbd>.\n</details>\n'),
    ['div {', '  ul ~', '    li ~', '      "a"', '    ~', '  ~', '}', 'details {', '  summary {', '    "More <b>info</b>"', '  }', '  "See <kbd>K</kbd>."', '}']);
  // optional end tags are implied (~), void elements complete (hr;), a raw
  // element's body is text even with a tag in it
  assert.deepEqual(view('<ul>\n<li>one\n<li>two\n</ul>\n<hr>\n<script>\nif (a < b) { </div> }\n</script>\n'),
    ['ul {', '  li ~', '    "one"', '  ~', '  li ~', '    "two"', '  ~', '}', 'hr;', 'script {', '  "if (a < b) { </div> }"', '}']);
  // an autolink and an inline tag at line start are text
  assert.deepEqual(view('<https://quarto.org>\n<span>x</span>\n'), ['"<https://quarto.org>"', '"<span>x</span>"']);
  // tolerant: an orphan end tag and an unclosed <section> are findings
  assert.deepEqual(qmdTags('</div>\n\n<section>\nx\n').findings, ['orphan-close-tag:div', 'unclosed-tag:section']);
  assert.deepEqual(qmdTags('<div>\n<p>a\n</div>\n').findings, []);
});

test('qmd: a {=format} fence is a raw block, raw.format', () => {
  assert.deepEqual(qmdTags('```{=html}\n<b>x</b>\n```\n``` {=typst} \n#x\n```\n').out, ['{ raw.html', '} raw.html', '{ raw.typst', '} raw.typst']);
});

test('qmd: definition lists are dl ~ dt ~ … ~ dd ~ … ~ ~', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  // a term (after a blank line) needs a ':' or '~' definition next, a blank
  // line between allowed; a definition holds its indented blocks
  assert.deepEqual(view('Apple\n\n:   A fruit.\n\n    - red\n: Two.\n\nPear\n  ~ Green.\n\nafter\n'),
    ['dl ~', '  dt ~', '    "Apple"', '  ~', '  dd ~', '    "A fruit."', '    ul ~', '      li ~', '        "red"', '      ~', '    ~', '  ~',
      '  dd ~', '    "Two."', '  ~', '  dt ~', '    "Pear"', '  ~', '  dd ~', '    "Green."', '  ~', '~', '"after"']);
  // ':' after a paragraph line is text, and ':::' is still a div
  assert.deepEqual(view('a\nb\n: c\n'), ['"a"', '"b"', '": c"']);
  assert.deepEqual(qmdTags('T\n\n: d\n\n::: x\n:::\n').out, ['{ dl', '{ dt', '~ dt', '{ dd', '~ dd', '~ dl', '{ div.x', '} div.x']);
  assert.deepEqual(qmdTags('T\n: d\n').findings, []);
});

test('qmd: pipe tables are [ rows [ cells ] ] with zero-width brackets', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  assert.deepEqual(view('| a | b |\n|---|:-:|\n| 1 |   |\n\nafter\n'),
    ['[', '  [', '    "a"', '    "b"', '  ]', '  [', '    "1"', '    ""', '  ]', ']', '"after"']);
  // no outer pipes; an escaped pipe and a pipe in `code` are cell content
  assert.deepEqual(view('a | b\n--|--\n`x|y` | c\\|d\nend\n'),
    ['[', '  [', '    "a"', '    "b"', '  ]', '  [', '    "`x|y`"', '    "c\\\\|d"', '  ]', ']', '"end"']);
  assert.deepEqual(qmdTags('| a |\n|---|\n').findings, []);
});

test('qmd: grid tables are the same [ rows [ cells ] ]; a row spans its | lines', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  const grid = [
    '+-----+--------------+',
    '| Day | Plan         |',
    '+=====+==============+',
    '| Mon | - a|b        |',   // '|' off a border column is cell text
    '|     | {{< br >}} c |',
    '+-----+--------------+',
    '| Tue |              |',
    '+-----+--------------+',
    '',
    'after',
    '',
  ].join('\n');
  assert.deepEqual(view(grid), ['[', '  [', '    "Day"', '    "Plan"', '  ]',
    '  [', '    "Mon"', '    "- a|b"', '    sc.br;', '    "c"', '  ]', '  [', '    "Tue"', '  ]', ']', '"after"']);
  assert.deepEqual(qmdTags(grid).findings, []);
  // a border with no | line after it is not a table
  assert.deepEqual(view('+---+\ntext\n'), ['"+---+"', '"text"']);
  // no closing border: the last row and the table still close
  assert.deepEqual(view('+---+\n| x |\n'), ['[', '  [', '    "x"', '  ]', ']']);
});

test('qmd outline: a table right after a tag keeps its [ (qmd tags have no attributes)', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1);
  assert.deepEqual(view('::: x\n| a |\n|---|\n:::\n'), ['div.x {', '  [', '    [', '      "a"', '    ]', '  ]', '}']);
  assert.deepEqual(view('{{< pagebreak >}}\n\n+---+\n| b |\n+---+\n'), ['sc.pagebreak;', '[', '  [', '    "b"', '  ]', ']']);
});

test('qmd: tdump --outline --clike and samples/sample.qmd', () => {
  assert.deepEqual(outlineView('# T\n::: note\nhi\n:::\n```{r}\n1\n```\n{{< pagebreak >}}\n', 'qmd', 99, { clike: true }).split('\n').slice(1),
    ['h1 ~', '  "T"', '  div.note {', '    "hi"', '  }', '  cell.r {', '    "1"', '  }', '  sc.pagebreak;', '~']);
  const src = readFileSync('samples/sample.qmd', 'utf8');
  const { findings } = qmdTags(src);
  assert.deepEqual(findings, ['orphan-close-tag::::'], 'one deliberate seam: the stray :::');
});

console.log('\n── tools ──');

test('every CLI tool reports the package.json version', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  for (const tool of ['scan.js', 'sfdiff.js', 'tdump.js', 'tfind.js', 'tfreq.js']) {
    const r = spawnSync(process.execPath, [tool, '--version'], { encoding: 'utf8' });
    assert.equal(r.stdout.trim(), version, tool);
  }
});

test('mergeGate: an unterminated string in the merge is not safe', () => {
  const ours = 'function a() {\n  return "1";\n}\n';
  const theirs = 'function a() {\n  return "2";\n}\n';
  assert.equal(mergeGate(ours, theirs, 'function a() {\n  return "2;\n}\n', JS_TABLE).safe, false);
  assert.equal(mergeGate(ours, theirs, theirs + '/* trailing', JS_TABLE).safe, false);
  assert.equal(mergeGate(ours, theirs, theirs, JS_TABLE).safe, true);
});

test('sfdiff: a function nested in top-level code is not a top-level unit', () => {
  const units = topLevelUnits(L.tokenize('const run = () => {\n  function helper() { return 1 }\n}\nfunction top() {}\n'));
  assert.deepEqual(units.map((u) => u.name), ['top', '(top-level code)']);
});

test('defuse: a function nested in top-level code is not a top-level def', () => {
  const { du } = analyze('(function () { function inner() {} })();\nfunction outer() { inner() }\n');
  assert.deepEqual(du.defs.map((d) => d.name), ['outer']);
});

test('tfind: malformed objects terminate (no infinite loop)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tfind-'));
  try {
    for (const [i, body] of ['{"needle": }', '[{ "needle" }]', '{"a": ], "needle": 1}'].entries()) {
      const f = join(dir, `bad${i}.json`);
      writeFileSync(f, body);
      const r = spawnSync(process.execPath, ['tfind.js', 'needle', f], { timeout: 5000, encoding: 'utf8' });
      assert.equal(r.error, undefined, `${body}: ${r.error?.code}`);
      assert.equal(r.status, 0, `${body}: exit ${r.status}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('samples/sample.html: one deliberate seam, every optional end implied', () => {
  const src = readFileSync('samples/sample.html', 'utf8');
  const r = new LexicalScanner().scan(src, HTML_TABLE);
  assert.deepEqual(r.repairMap().map((f) => `${f.kind}:${f.char}`), ['improper-nesting:b']);
  const implied = [...r.tags].map((t, i) => (t === 0x7E ? r.nameOf(i) : null)).filter(Boolean).sort();
  assert.deepEqual(implied, ['b', 'body', 'colgroup', 'dd', 'dt', 'head', 'html', 'li', 'li',
    'p', 'p', 'tbody', 'td', 'td', 'td', 'td', 'th', 'th', 'thead', 'tr', 'tr', 'tr']);
  const t = L.tokenizeHtml(src);
  assert.equal(t.reconstruct(), src);
  assert.deepEqual(t.repairMap(), []);
  // --clike decodes &amp; in text; the <script> && stays raw
  const text = outlineView(src, 'html', 99, { clike: true }).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('"'));
  for (const s of ['"Orders & returns"', '"Amount & VAT"', '"Done & dusted"']) assert.ok(text.includes(s), s);
  assert.ok(text.some((l) => l.startsWith('"if (a < b && c > d)')));
  assert.ok(!text.some((l) => l.includes('&amp;')));
});

test('tdump --outline --clike: name before the brace, bare close', () => {
  const body = (out) => out.split('\n').slice(1);
  const xml = '<a x="1"><b y="2"/><c/><d>t</d><e><f>u</f></e></a></z>';
  assert.deepEqual(body(outlineView(xml, 'xml', 3, { clike: true })),
    ['a {', '  b;', '  c;', '  d {', '    "t"', '  }', '  e {', '    f { … 1 … }', '  }', '}', '} z …?']);
  // an omitted HTML end tag: the element opens and closes with ~, so every
  // '{' has its '}' (also when folded)
  assert.deepEqual(body(outlineView('<ul><li>a<br>b</ul>', 'html', 3, { clike: true })),
    ['ul {', '  li ~', '    "a"', '    br;', '    "b"', '  ~', '}']);
  assert.deepEqual(body(outlineView('<ul><li>a<li>b</ul>', 'html', 2, { clike: true })),
    ['ul {', '  li ~ … 1 … ~', '  li ~ … 1 … ~', '}']);
  // trailing line break + indent is layout and is dropped; a same-line
  // trailing space is content and stays
  assert.deepEqual(body(outlineView('<p>a <b>b</b>\n<p>c\n  </p>', 'html', 3, { clike: true })),
    ['p ~', '  "a "', '  b {', '    "b"', '  }', '~', 'p {', '  "c"', '}']);
  // character references are decoded (numeric everywhere, XML's five, a few
  // HTML names); unknown ones stay as written, raw <script>/<style> text and
  // CDATA are never decoded
  assert.deepEqual(body(outlineView('<a>x &amp; &lt;y&gt; &#65;&#x42; &nbsp; &bogus; &#0;<![CDATA[&amp;]]></a>', 'xml', 3, { clike: true })),
    ['a {', '  "x & <y> AB &nbsp; &bogus; &#0;"', '  ! <![CDATA[&amp;]]>', '}']);
  assert.deepEqual(body(outlineView('<script>a &amp;&amp; b</script><title>A &amp; B&nbsp;&hellip;</title>', 'html', 3, { clike: true })),
    ['script {', '  "a &amp;&amp; b"', '}', 'title {', '  "A & B …"', '}']);
  // other languages are unchanged
  assert.equal(outlineView('{"a": [1]}', 'json5', 3, { clike: true }), outlineView('{"a": [1]}', 'json5', 3));
  const r = spawnSync(process.execPath, ['tdump.js', '--clike', 'samples/sample.xml'], { encoding: 'utf8' });
  assert.equal(r.status, 2, 'without --outline it is a usage error');
});

test('tdump --outline: XML/HTML attributes are hidden, the element tree stays', () => {
  const xml = `<a x="1"><b y="2"/><c/><d z=3 w='4'>t</d></a>`;
  const body = (out) => out.split('\n').slice(1);    // drop the header line
  assert.deepEqual(body(outlineView(xml, 'xml', 3)),
    ['{ a', '  / b', '  / c', '  { d', '    T t', '  } d', '} a']);
  const html = '<ul id="m" class=x><li><a href="/">Home</a><li><img src="i.png" alt="">x</ul>';
  assert.deepEqual(body(outlineView(html, 'html', 3)),
    ['{ ul', '  { li', '    { a … 1 … } a', '  ~ li', '  { li', '    / img', '    T x', '  ~ li', '} ul']);
  // other languages are untouched: a JSON key is not an attribute
  assert.match(outlineView('{"a": 1}', 'json5', 2), /" "a"/);
});

test('qmd: a heading in a list item is the item\'s; it ends with the item', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // CommonMark #300: '- # Foo' then '- Bar' are two items, not Bar inside Foo
  assert.equal(view('- # Foo\n- Bar\n  ---\n  baz\n'), 'ul ~ li ~ h1 ~ "Foo" ~ ~ li ~ h2 ~ "Bar" "baz" ~ ~ ~');
  // its sections nest inside the item; a heading at column 0 is the document's
  assert.equal(view('- # Foo\n\n  ## Sub\n\n  more\n\n# Top\n'),
    'ul ~ li ~ h1 ~ "Foo" h2 ~ "Sub" "more" ~ ~ ~ ~ h1 ~ "Top" ~');
  // an underline left of the item's content column is a rule after the list
  assert.equal(view('- Foo\n---\n'), 'ul ~ li ~ "Foo" ~ ~ "---"');
});

test('qmd: quote markers — spaced nested > > >, a quote indented 1–3 spaces', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // a block's indent counts from after '>' and its space: the third '>' nests
  assert.equal(view('> > > foo\n\nx\n'), 'blockquote ~ blockquote ~ blockquote ~ "foo" ~ ~ ~ "x"');
  // an indented quote keeps its heading and list (CommonMark #230, #259)
  assert.equal(view('   > # Foo\n   > bar\n'), 'blockquote ~ h1 ~ "Foo" "bar" ~ ~');
  assert.equal(view('   > > 1.  one\n'), 'blockquote ~ blockquote ~ ol ~ li ~ "one" ~ ~ ~ ~');
});

test('qmd: a list marker right under paragraph text is text (Pandoc needs a blank line)', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // mid-paragraph: '14.' / '+ ' (a display-math line) / an empty '*' stay text
  assert.equal(view('my house is\n14. The number\n'), '"my house is" "14. The number"');
  assert.equal(view('$$\nx\n+ y\n$$\n'), '"$$" "x" "+ y" "$$"');
  // after a blank line, a heading or a rule, and inside a list, it is a list
  assert.equal(view('Foo\n\n- bar\n'), '"Foo" ul ~ li ~ "bar" ~ ~');
  assert.equal(view('# H\n- a\n'), 'h1 ~ "H" ul ~ li ~ "a" ~ ~ ~');
  assert.equal(view('- a\n  - b\n'), 'ul ~ li ~ "a" ul ~ li ~ "b" ~ ~ ~ ~');
  assert.equal(view('- foo\n***\n- bar\n'), 'ul ~ li ~ "foo" ~ ~ "***" ul ~ li ~ "bar" ~ ~');
  // a quote that closes takes its paragraph with it
  assert.equal(view('> - foo\n- bar\n'), 'blockquote ~ ul ~ li ~ "foo" ~ ~ ~ ul ~ li ~ "bar" ~ ~');
});

test('qmd: indented code in a block quote, and right after a heading or code', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // 4 columns past '> ' is code; its lines carry their '>' marks; a line
  // without them ends the quote (code does not continue lazily)
  assert.equal(view('>     code\n>     more\n\n>    not code\n'),
    'blockquote ~ code ~ "code\\n> more" ~ ~ blockquote ~ "not code" ~');
  assert.equal(view('>     foo\n    bar\n'), 'blockquote ~ code ~ "foo" ~ ~ code ~ "bar" ~');
  // no blank line needed after a heading or code; a setext heading may follow
  assert.equal(view('# H\n    foo\nNext\n----\n    bar\n'),
    'h1 ~ "H" code ~ "foo" ~ h2 ~ "Next" code ~ "bar" ~ ~ ~');
  // still a paragraph's continuation after text
  assert.equal(view('text\n    more\n'), '"text" "more"');
  // a quote's '>' marks may move: columns count from its first line
  assert.equal(view('   > > 1.  one\n>>\n>>     two\n'), 'blockquote ~ blockquote ~ ol ~ li ~ "one" "two" ~ ~ ~ ~');
});

test('qmd: a line with fewer > marks continues a quoted paragraph lazily', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // CommonMark #251: bar and baz stay in the innermost quote's paragraph
  assert.equal(view('>>> foo\n> bar\n>>baz\n'), 'blockquote ~ blockquote ~ blockquote ~ "foo" "bar" "baz" ~ ~ ~');
  // a blank '>' or a block start ends the deeper quotes; a list may follow
  assert.equal(view('> > a\n>\n> b\n'), 'blockquote ~ blockquote ~ "a" ~ "b" ~');
  assert.equal(view('> > x\n> - y\n'), 'blockquote ~ blockquote ~ "x" ~ ul ~ li ~ "y" ~ ~ ~');
});

test('qmd: an HTML block in a list item ends with the item', () => {
  const view = (s) => outlineView(s, 'qmd', 99, { clike: true }).split('\n').slice(1).join(' ').replace(/\s+/g, ' ');
  // CommonMark #175: '- <div>' then '- foo' are two items; the div is
  // left unclosed (a finding, as at EOF), not foo's container
  assert.equal(view('- <div>\n- foo\n'), 'ul ~ li ~ div { …? ~ li ~ "foo" ~ ~');
  assert.deepEqual(new UniLexer().tokenizeQmd('- <div>\n- foo\n').repairMap().map((f) => f.kind), ['unclosed-tag']);
  // closed inside the item it is unchanged
  assert.equal(view('- <div>\n  text\n  </div>\n- foo\n'), 'ul ~ li ~ div { "text" } ~ li ~ "foo" ~ ~');
});

test('ics: components nest, a property is one line, folds unfold in the view only', () => {
  const ics = (lines) => lines.join('\r\n') + '\r\n';
  const view = (s) => outlineView(s, 'ics', 99, { clike: true }).split('\n').slice(1).map((x) => x.trim());
  const src = ics(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:abc', '\tdef',
    'DTSTART;TZID="W. Europe, Standard":20261207T093000', 'SUMMARY:A\\, B\\; C', 'DESCRIPTION:one\\ntw', ' o',
    'END:VEVENT', 'END:VCALENDAR']);
  assert.deepEqual(view(src), ['VCALENDAR {', 'VEVENT {', 'UID: "abcdef"',
    'DTSTART;TZID="W. Europe, Standard": "20261207T093000"', 'SUMMARY: "A, B; C"', 'DESCRIPTION: "one\\ntwo"', '}', '}']);
  // the tape keeps every byte, folds included; no findings
  const u = new UniLexer().tokenizeIcs(src);
  assert.equal(u.reconstruct(), src);
  assert.deepEqual(u.repairMap(), []);
  assert.equal(new UniLexer().tokenizeIcs(readFileSync('samples/sample.ics', 'utf8')).reconstruct(), readFileSync('samples/sample.ics', 'utf8'));
});

test('ics: findings — unclosed and orphan components, LF ends, split and mis-decoded characters', () => {
  const kinds = (s) => new UniLexer().tokenizeIcs(s).repairMap().map((f) => f.kind);
  // END:VCALENDAR skips an unclosed VEVENT; an END with no BEGIN is an orphan
  assert.deepEqual(kinds('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\nEND:VTODO\r\n'), ['unclosed-tag', 'orphan-close-tag']);
  // LF-only line ends: one finding, counted
  const lf = new UniLexer().tokenizeIcs('BEGIN:VCALENDAR\nEND:VCALENDAR\n').repairMap();
  assert.deepEqual(lf.map((f) => [f.kind, f.char]), [['lf-line-ends', '2']]);
  // a fold through a UTF-8 sequence, UTF-8 read as Latin-1, a line without ':'
  assert.deepEqual(kinds('SUMMARY:Belgi�\r\n �\r\n'), ['fold-splits-char']);
  assert.deepEqual(kinds('SUMMARY:BelgiÃ«\r\n'), ['utf8-as-latin1']);
  assert.deepEqual(kinds('BEGIN:VCALENDAR\r\nnot a content line\r\nEND:VCALENDAR\r\n'), ['bad-content-line']);
});

test('tdump --report: findings with lines; for ics the folds and line ends', () => {
  const r = spawnSync(process.execPath, ['tdump.js', '--report', 'samples/sample.ics'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /lossless PASS/);
  assert.match(r.stdout, /findings: none/);
  assert.match(r.stdout, /components: VCALENDAR 1, VTIMEZONE 1, STANDARD 1, DAYLIGHT 1, VEVENT 2, VALARM 1/);
  assert.match(r.stdout, /folded line breaks: 3 \(continued with a space: 2, with a tab: 1\)/);
  assert.match(r.stdout, /line ends: CRLF 46, LF 0/);
});

test('eml: headers, nested multiparts by boundary, a forwarded message — lossless', () => {
  const src = readFileSync('samples/sample.eml', 'utf8');
  const u = new UniLexer().tokenizeEml(src);
  assert.equal(u.reconstruct(), src);
  assert.deepEqual(u.repairMap(), []);
  const view = outlineView(src, 'eml', 99, { clike: true }).split('\n').slice(1).map((x) => x.trim());
  // RFC 2047 words decoded, a folded header joined, QP decoded in its charset
  assert.ok(view.includes('Subject: "Orders report – België"'));
  assert.ok(view.includes('To: "Richard Roe <richard.roe@example.com>, Orders team <orders@e…"'));
  assert.ok(view.some((x) => x.startsWith('text/plain: "Hi Richard, The totals for België are')));
  // multiparts close at --b--, parts end ~ at the next delimiter
  assert.deepEqual(view.filter((x) => /^(multipart\/\w+ \{|part ~|\}|~|message\/rfc822 ~)$/.test(x)),
    ['multipart/mixed {', 'part ~', 'multipart/alternative {', 'part ~', '~', 'part ~', '~', '}', '~', 'part ~', '~', 'part ~', 'message/rfc822 ~', '~', '~', '}']);
  assert.ok(view.includes('text/csv "totals.csv": base64, 26 bytes'));
  assert.ok(view.includes('From: "Orders bot <bot@example.com>"'));
});

test('eml: findings — no close delimiter, no or unused boundary, a bad header line, long lines', () => {
  const kinds = (s) => new UniLexer().tokenizeEml(s).repairMap().map((f) => f.kind);
  assert.deepEqual(kinds('Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n\r\nhi\r\n'), ['unclosed-tag']);
  assert.deepEqual(kinds('Content-Type: multipart/mixed\r\n\r\nbody\r\n'), ['boundary-missing']);
  assert.deepEqual(kinds('Content-Type: multipart/mixed; boundary="b"\r\n\r\nno parts\r\n'), ['unclosed-tag', 'boundary-unused']);
  assert.deepEqual(kinds('Subject: x\r\nnot a header\r\n\r\nbody\r\n'), ['bad-header-line']);
  assert.deepEqual(kinds(`Subject: x\r\n\r\n${'a'.repeat(999)}\r\n`), ['line-over-998-octets']);
  // an outer delimiter ends an inner multipart left open
  const nested = 'Content-Type: multipart/mixed; boundary=o\r\n\r\n--o\r\nContent-Type: multipart/alternative; boundary=i\r\n\r\n--i\r\n\r\nx\r\n--o--\r\n';
  assert.deepEqual(kinds(nested), ['unclosed-tag']);
  assert.equal(new UniLexer().tokenizeEml(nested).reconstruct(), nested);
  // a nested multipart reusing its parent's boundary stays inside its part
  // (found by fuzzing: it reached past its end and lost bytes)
  const same = 'Content-Type:multipart/;boundary="b"\n--b\nContent-Type:multipart/;boundary="b"\n--b\n';
  assert.equal(new UniLexer().tokenizeEml(same).reconstruct(), same);
  // an mbox envelope line is not a bad header
  assert.deepEqual(kinds('From jane@example.com Tue Dec  1 09:00:00 2026\r\nSubject: x\r\n\r\nbody\r\n'), []);
});

test('mbox: messages split at envelopes, each read as eml; report and tfind', () => {
  const src = readFileSync('samples/sample.mbox', 'utf8');
  assert.equal(new UniLexer().tokenizeMbox(src).reconstruct(), src);
  const r = spawnSync(process.execPath, ['tdump.js', '--report', 'samples/sample.mbox'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /findings: none/);
  assert.match(r.stdout, /messages: 3\n/);
  assert.match(r.stdout, /envelope dates: 3 readable, 2026-12-01 … 2026-12-13/);
  assert.match(r.stdout, /Date: headers: 3 readable; 1 more than a day from their envelope \(at most 12 days\)/);
  assert.match(r.stdout, /'>From ' lines \(mboxrd escaping\): 1/);
  assert.match(r.stdout, /bodies: text\/plain 3, text\/html 1/);
  // each message's header fields are its own: the outline repeats them per message
  const view = outlineView(src, 'mbox', 99, { clike: true }).split('\n').map((x) => x.trim());
  assert.equal(view.filter((x) => x === 'message ~').length, 3);
  assert.ok(view.includes('Subject: "Re: Agenda – café afterwards?"'));
  // tfind: the decoded body, its crumb ending in the message
  const f = spawnSync(process.execPath, ['tfind.js', 'café', 'samples/sample.mbox'], { encoding: 'utf8' });
  assert.match(f.stdout, /2 match\(es\)/);
  assert.match(f.stdout, /paragraph <- text\/plain <- multipart\/alternative <- message 2 "Re: Agenda – café afterwards\?" \(2026-12-02\)/);
});

test('mbox: envelopes, findings, and sniffing a file with no extension', () => {
  assert.equal(envelopeDate('From - Mon Dec 01 09:15:02 2026').toISOString(), '2026-12-01T09:15:02.000Z');
  assert.equal(envelopeDate('From MAILER-DAEMON Fri Jul  8 12:08:34 2011').toISOString(), '2011-07-08T12:08:34.000Z');
  assert.equal(envelopeDate('From 1234@xxx Mon Dec 01 09:15:02 +0000 2026').toISOString(), '2026-12-01T09:15:02.000Z');
  assert.equal(envelopeDate('From here on we go'), null);
  const kinds = (s) => { const u = new UniLexer().tokenizeMbox(s); return [...u.repairMap(), ...mboxView.report(u, 'mbox', s).findings].map((f) => f.kind); };
  const env = 'From - Mon Dec 01 09:15:02 2026\n';
  assert.deepEqual(kinds(`${env}Subject: a\n\nbody\n\n${env}Subject: b\n\n>From me\n`), []);
  assert.deepEqual(kinds(`hello\n${env}Subject: a\n\nx\n`), ['mbox-text-before-envelope']);
  assert.deepEqual(kinds(`${env}Subject: a\n\nhi\nFrom me to you\n`), ['mbox-separator-not-an-envelope']);
  assert.deepEqual(kinds(`${env}Subject: a\n\nhi\nFrom \r\nX-Account-Key: account1\r\n\r\nx\r\n`), ['mbox-envelope-without-date']);
  assert.deepEqual(kinds(`${env}Content-Length: 99\n\nbody\n`), ['mbox-content-length-mismatch']);
  assert.deepEqual(kinds(`${env}Content-Length: 5\n\nbody\n\n${env}Content-Length: 4\n\nbody\n`), []);
  assert.deepEqual(kinds(`${env}Message-ID: <a@x>\n\nx\n${env}Message-ID: <a@x>\n\ny\n`), ['mbox-message-id-duplicate']);
  // Content-IDs belong to their message: the same cid: in two mails is no
  // duplicate, and a reference resolves within its own message only
  const logo = (ref) => `${env}Content-Type: multipart/related; boundary=b\n\n--b\nContent-Type: text/html\n\n<img src="cid:${ref}">\n--b\nContent-Type: image/png\nContent-ID: <logo@x>\n\nx\n--b--\n`;
  assert.deepEqual(kinds(logo('logo@x') + logo('logo@x')), []);
  assert.deepEqual(kinds(logo('logo@x') + logo('gone@x')), ['related-cid-missing', 'related-unreferenced']);
  // an unclosed multipart ends with its message, not in the next one
  const open = `${env}Content-Type: multipart/mixed; boundary=b\n\n--b\n\nx\n${env}Subject: next\n\ny\n`;
  assert.equal(outlineView(open, 'mbox', 99).split('\n').filter((x) => x === '{ message').length, 2);
  // Thunderbird's folders have no extension: the envelope line says mbox
  const dir = mkdtempSync(join(tmpdir(), 'tt-mbox-'));
  writeFileSync(join(dir, 'Inbox'), readFileSync('samples/sample.mbox'));
  const r = spawnSync(process.execPath, ['tdump.js', '--report', join(dir, 'Inbox')], { encoding: 'utf8' });
  assert.match(r.stdout, /^report \(mbox\)/);
  rmSync(dir, { recursive: true, force: true });
});

test('mbox windows: cut before envelope lines, every byte once, lines counted on', () => {
  const env = (i) => `From - Mon Dec 01 09:15:0${i} 2026\n`;
  const box = Buffer.from([0, 1, 2, 3, 4].map((i) => `${env(i)}Subject: ${i}\n\n${'x'.repeat(i * 30)}\nFrom here\n\n`).join(''));
  const read = (p, l) => box.subarray(p, p + l);
  for (const size of [1, 7, 50, 100, 1e6]) {
    const ws = [...windowsOf(read, box.length, size)];
    assert.equal(ws.map((w) => w.src).join(''), box.toString(), `size ${size}`);
    assert.ok(ws.every((w) => w.src.startsWith('From ')));
    for (const w of ws) assert.equal(w.line, box.toString().slice(0, w.start).split('\n').length);
    if (size === 1) assert.equal(ws.length, 10);          // a body's 'From here' cuts too, as a reader splits there
  }
  // a large mbox read in windows reports what one tape reports
  const one = spawnSync(process.execPath, ['tdump.js', '--report', 'samples/sample.mbox'], { encoding: 'utf8' }).stdout;
  const win = spawnSync(process.execPath, ['tdump.js', '--report', '--window', '0.0003', 'samples/sample.mbox'], { encoding: 'utf8' }).stdout;
  assert.match(win, /^report \(mbox\): 183 tokens, 1345 bytes read in 3 windows, lossless PASS\n/);
  assert.equal(win.split('\n').slice(1).join('\n'), one.split('\n').slice(1).join('\n'));
  // findings land on their line in the file; a Message-ID seen in an earlier window is a duplicate
  const dir = mkdtempSync(join(tmpdir(), 'tt-win-'));
  const dup = `${env(0)}Message-ID: <a@x>\n\nx\n\n${env(1)}Subject: b\n\ny\n\n${env(2)}Message-ID: <a@x>\nContent-Length: 9\n\nz\n`;
  writeFileSync(join(dir, 'dup.mbox'), dup);
  const r = spawnSync(process.execPath, ['tdump.js', '-r', '-w', '0.00002', join(dir, 'dup.mbox')], { encoding: 'utf8' }).stdout;
  assert.match(r, /in 3 windows/);
  assert.match(r, /line {4}11 {2}mbox-message-id-duplicate {2}"<a@x>, first on line 1"/);
  assert.match(r, /line {4}15 {2}mbox-content-length-mismatch/);
  // a gzipped mbox is windowed after it is unwrapped
  writeFileSync(join(dir, 'box.mbox.gz'), gzipSync(readFileSync('samples/sample.mbox')));
  assert.match(spawnSync(process.execPath, ['tdump.js', '-r', '-w', '0.0003', join(dir, 'box.mbox.gz')], { encoding: 'utf8' }).stdout, /in 3 windows, lossless PASS/);
  // tfind numbers messages through the file, and names the window
  const f = spawnSync(process.execPath, ['tfind.js', '-w', '0.0003', 'café', 'samples/sample.mbox'], { encoding: 'utf8' }).stdout;
  assert.match(f, /^2 match\(es\)/);
  assert.match(f, /── window 2: bytes 349–1047 of 1345, from line 17 ──/);
  assert.match(f, /<- message 2 "Re: Agenda/);
  // the outline window by window
  const o = spawnSync(process.execPath, ['tdump.js', '-o', '1', '-w', '0.0003', 'samples/sample.mbox'], { encoding: 'utf8' }).stdout;
  assert.equal((o.match(/^── window \d/gm) || []).length, 3);
  assert.equal((o.match(/^outline/gm) || []).length, 1);
  // only an mbox
  const e = spawnSync(process.execPath, ['tdump.js', '-w', '1', 'samples/sample.eml'], { encoding: 'utf8' });
  assert.equal(e.status, 2);
  assert.match(e.stderr, /--window only applies to an mbox/);
  rmSync(dir, { recursive: true, force: true });
});

test('ics and eml: lossless on seeded random mixes of their line kinds', () => {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const cases = {
    tokenizeIcs: ['BEGIN:VCALENDAR\r\n', 'END:VCALENDAR\r\n', 'BEGIN:VEVENT\r\n', 'END:VEVENT\r\n', 'UID:abc\r\n', '\tdef\r\n', ' x\r\n',
      'X;A="b,c":v\r\n', 'bad\r\n', '\n', '\r', ';', ':', '\r\n'],
    tokenizeEml: ['Content-Type: multipart/mixed; boundary=a\r\n', 'Content-Type: multipart/alternative; boundary="b"\r\n',
      'Content-Type: message/rfc822\r\n', 'Subject: x\r\n', ' folded\r\n', '\r\n', '\n', '--a\r\n', '--a--\r\n', '--b\r\n', '--b--',
      'text\r\n', 'From x\r\n', ':\r\n', '\r', '--', 'Content-Type:multipart/;boundary="b"\n', '--b\n',
      'Content-Type: multipart/related; boundary=a; start="<x>"; type=text/html\r\n', 'Content-Type: text/html\r\n',
      'Content-ID: <x>\r\n', 'Content-Location: cid:y\r\n', 'Content-Location: a/b.png\r\n', 'Content-Transfer-Encoding: base64\r\n',
      'Content-Transfer-Encoding: quoted-printable\r\n', '<img src="cid:x"><base href="http://h/">\r\n', 'url(b.png) =ZZ\r\n', 'QUJD=\r\n'],
    tokenizeMbox: ['From - Mon Dec 01 09:15:02 2026\n', 'From x\n', '>From y\n', 'From MAILER-DAEMON Fri Jul  8 12:08:34 2011\r\n',
      'Content-Type: multipart/mixed; boundary=a\n', '--a\n', '--a--\n', 'Subject: =?UTF-8?Q?caf=C3=A9?=\n', 'Message-ID: <m@x>\n',
      'Content-Length: 5\n', 'Content-Length: x\n', 'Date: Mon, 1 Dec 2026 10:14:58 +0100\n', 'Content-Transfer-Encoding: base64\n',
      'Content-Type: text/html\n', 'body\n', '\n', '\r\n', 'From ', ':\n'],
  };
  for (const [mode, parts] of Object.entries(cases)) {
    for (let n = 0; n < 3000; n++) {
      let s = '';
      for (let k = 1 + rnd(14); k > 0; k--) s += parts[rnd(parts.length)];
      const u = new UniLexer()[mode](s);
      assert.equal(u.reconstruct(), s, `${mode} ${JSON.stringify(s)}`);
      if (mode === 'tokenizeEml') { emlView.report(u, 'eml', s); emlView.inner(u); }
      if (mode === 'tokenizeMbox') { mboxView.report(u, 'mbox', s); mboxView.inner(u, s); }
    }
  }
});

test('tdump --report eml: bodies, nesting, attachments, line ends', () => {
  const r = spawnSync(process.execPath, ['tdump.js', '--report', 'samples/sample.eml'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /lossless PASS/);
  assert.match(r.stdout, /bodies: text\/plain 2, text\/html 1, text\/csv 1/);
  assert.match(r.stdout, /multipart nesting: 2/);
  assert.match(r.stdout, /attachments:\n {4}text\/csv "totals.csv": base64, 26 bytes\n/);
  assert.match(r.stdout, /line ends: CRLF 52, LF 0/);
});

test('eml: an MHTML page — root, resources, references by cid: and by location', () => {
  const src = readFileSync('samples/sample.mhtml', 'utf8');
  assert.equal(new UniLexer().tokenizeEml(src).reconstruct(), src);
  const r = spawnSync(process.execPath, ['tdump.js', '--report', 'samples/sample.mhtml'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /findings: none/);
  assert.match(r.stdout, /transfer encodings: quoted-printable 2, base64 2/);
  assert.match(r.stdout, /attachments: none/);                 // resources, not attachments
  assert.match(r.stdout, /multipart\/related: 1\n {4}root: text\/html "https:\/\/example.org\/orders\/report.html"\n {4}resources: 3 \(text\/css 1, image\/png 2\)\n {4}references: 3 found, 0 missing, 0 external; unreferenced: 0/);
  // the body's outline line is named by where it came from
  assert.match(outlineView(src, 'eml', 99, { clike: true }), /image\/png "https:\/\/example.org\/orders\/images\/logo.png": base64, 70 bytes/);
  // tfind reads the quoted-printable HTML decoded, its text only
  const f = spawnSync(process.execPath, ['tfind.js', 'België', 'samples/sample.mhtml'], { encoding: 'utf8' });
  assert.match(f.stdout, /1 match\(es\)/);
  assert.match(f.stdout, /text <- text\/html "https:\/\/example.org\/orders\/report.html" <- multipart\/related/);
  const units = emlView.inner(new UniLexer().tokenizeEml(src)).flatMap((x) => x.units.map((n) => n.text));
  assert.ok(units.includes('Orders report – België'));
  assert.ok(!units.some((x) => x.includes('not shown')));       // script is not text
});

test('eml: MIME findings — encodings, Content-IDs, multipart/related', () => {
  const kinds = (s) => emlView.report(new UniLexer().tokenizeEml(s), 'eml', s).findings.map((f) => f.kind);
  const one = (hs, body) => `${hs.join('\r\n')}\r\n\r\n${body}\r\n`;
  assert.equal(base64Problem('QUJD\r\nREVG'), '');
  assert.match(base64Problem('QUJ'), /not a multiple of four \(no padding\)/);
  assert.match(base64Problem('QU=D'), /before the end/);
  assert.match(base64Problem('QU.D'), /not in the alphabet/);
  assert.equal(qpProblem('a=3D=\r\nb= \r\nc=e9'), '');      // lower-case hex is decoded, not flagged
  assert.match(qpProblem('100=ni'), /followed by "ni"/);
  assert.deepEqual(kinds(one(['Content-Transfer-Encoding: base64'], 'QUJ')), ['bad-base64']);
  assert.deepEqual(kinds(one(['Content-Transfer-Encoding: quoted-printable'], 'a=XYb')), ['bad-quoted-printable']);
  assert.deepEqual(kinds(one(['Content-Transfer-Encoding: uuencode'], 'x')), ['unknown-transfer-encoding']);
  assert.deepEqual(kinds(one(['Content-Transfer-Encoding: x-private'], 'x')), []);
  const mp = (hs, parts, b = 'b') => one(hs, parts.map(([h, body]) => `--${b}\r\n${one(h, body)}`).join('') + `--${b}--`);
  assert.deepEqual(kinds(mp(['Content-Type: multipart/mixed; boundary=b', 'Content-Transfer-Encoding: base64'], [[[], 'x']])), ['encoded-multipart']);
  assert.deepEqual(kinds(mp(['Content-Type: multipart/mixed; boundary=b'], [[['Content-ID: <a@x>'], 'x'], [['Content-ID: <a@x>'], 'y']])), ['content-id-duplicate']);
  const rel = (params, parts) => mp([`Content-Type: multipart/related; boundary=b${params}`], parts);
  const html = (body, hs = []) => [['Content-Type: text/html', ...hs], body];
  const png = (hs) => [['Content-Type: image/png', 'Content-Transfer-Encoding: base64', ...hs], 'QUJD'];
  // found by Content-ID, by Content-Location relative to the root's, by <base href>
  assert.deepEqual(kinds(rel('', [html('<img src="cid:i1@x">'), png(['Content-ID: <i1@x>'])])), []);
  assert.deepEqual(kinds(rel('', [html('<img src="img/a.png">', ['Content-Location: http://h/p/index.html']), png(['Content-Location: http://h/p/img/a.png'])])), []);
  assert.deepEqual(kinds(rel('', [html('<base href="http://h/q/"><img src="a.png">'), png(['Content-Location: http://h/q/a.png'])])), []);
  // the HTML may sit in a multipart/alternative that is the root
  const alt = `Content-Type: multipart/alternative; boundary=c\r\n\r\n--c\r\nContent-Type: text/html\r\n\r\n<img src="cid:i1@x">\r\n--c--`;
  assert.deepEqual(kinds(`Content-Type: multipart/related; boundary=b\r\n\r\n--b\r\n${alt}\r\n--b\r\n${one(['Content-Type: image/png', 'Content-ID: <i1@x>'], 'x')}--b--\r\n`), []);
  assert.deepEqual(kinds(rel('', [html('<img src="cid:gone@x">'), png(['Content-ID: <i1@x>'])])), ['related-cid-missing', 'related-unreferenced']);
  assert.deepEqual(kinds(rel('; start="<nope>"', [html('x', ['Content-ID: <r>'])])), ['related-start-missing']);
  assert.deepEqual(kinds(rel('; type="text/html"', [png([])])), ['related-type-mismatch']);
  assert.deepEqual(kinds(rel('', [html('<img src="http://h/a.png">'), png(['Content-Location: http://h/a.png']), png(['Content-Location: http://h/a.png'])])), ['content-location-duplicate', 'related-unreferenced']);
  // external references are counted, not found
  const s = rel('', [html('<img src="http://elsewhere/a.png"><a href="http://h/">link</a>')]);
  assert.match(emlView.report(new UniLexer().tokenizeEml(s), 'eml', s).lines.join('\n'), /references: 0 found, 0 missing, 1 external; unreferenced: 0/);
});

// a minimal zip writer for the zip tests: [{ name, data, method: 0|8,
// descriptor, extra (a Buffer in both headers), flags (added), rawName (latin1 bytes), rawData (a Buffer) }]
function makeZip(entries, comment = '') {
  const parts = [];
  const dir = [];
  let off = 0;
  for (const e of entries) {
    const name = e.rawName !== undefined ? Buffer.from(e.rawName, 'latin1') : Buffer.from(e.name, 'utf8');
    const extra = e.extra ?? Buffer.alloc(0);
    const raw = e.rawData ?? Buffer.from(e.data ?? '', 'utf8');
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const flags = (/[^\x20-\x7e]/.test(e.name) ? 0x800 : 0) | (e.descriptor ? 8 : 0) | (e.flags ?? 0);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(flags, 6); h.writeUInt16LE(method, 8);
    h.writeUInt32LE(e.descriptor ? 0 : crc, 14); h.writeUInt32LE(e.descriptor ? 0 : body.length, 18);
    h.writeUInt32LE(e.descriptor ? 0 : raw.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(extra.length, 28);
    const desc = Buffer.alloc(e.descriptor ? 16 : 0);
    if (e.descriptor) { desc.writeUInt32LE(0x08074b50, 0); desc.writeUInt32LE(crc, 4); desc.writeUInt32LE(body.length, 8); desc.writeUInt32LE(raw.length, 12); }
    parts.push(h, name, extra, body, desc);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt16LE(extra.length, 30); c.writeUInt32LE(off, 42);
    dir.push(c, name, extra);
    off += 30 + name.length + extra.length + body.length + desc.length;
  }
  const cd = Buffer.concat(dir);
  const com = Buffer.from(comment, 'utf8');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16); end.writeUInt16LE(com.length, 20);
  return Buffer.concat([...parts, cd, end, com]);
}
const zipCases = [];                                       // read again by range, below
const zipKinds = (buf) => {
  zipCases.push(buf);
  const s = buf.toString('latin1');
  const u = new UniLexer().tokenizeZip(s);
  assert.equal(u.reconstruct(), s, 'lossless');
  return reportView(s, 'zip').split('\n').filter((l) => /^ {2}offset/.test(l)).map((l) => l.trim().split(/\s+/)[2]);
};

test('zip: entries, the directory closed by its end record, every byte kept', () => {
  const bytes = readFileSync('samples/sample.zip');
  const s = bytes.toString('latin1');
  const u = new UniLexer().tokenizeZip(s);
  assert.ok(Buffer.from(u.reconstruct(), 'latin1').equals(bytes));
  assert.deepEqual(u.repairMap(), []);
  assert.deepEqual(outlineView(s, 'zip', 99, { clike: true }).split('\n').slice(1), [
    'entry "readme.txt": stored, 52 → 52 bytes',
    'entry "data/": stored, 0 → 0 bytes',
    'entry "data/totals.csv": deflate, 33 → 520 bytes',
    'entry "notes/België.txt": deflate, 42 → 43 bytes, descriptor',
    'directory {',
    '  file "readme.txt": stored, 52 → 52 bytes @ 0',
    '  file "data/": stored, 0 → 0 bytes @ 92',
    '  file "data/totals.csv": deflate, 33 → 520 bytes @ 127',
    '  file "notes/België.txt": deflate, 42 → 43 bytes @ 205',
    '}',
    '"tape-tokenizer sample archive"',
  ]);
  const r = reportView(s, 'zip');
  assert.match(r, /findings: none/);
  assert.match(r, /entries: 4 \(stored 2, deflate 2\); directory records: 4/);
  assert.match(r, /CRC-32: 4 ok, 0 bad, 0 not checked/);
});

test('zip: findings from comparing the local headers, the directory and the data', () => {
  const z = makeZip([{ name: 'a.txt', data: 'alpha\n'.repeat(5), method: 0 }, { name: 'b.txt', data: 'beta\n'.repeat(9) },
    { name: 'c.txt', data: 'gamma\n', descriptor: true }], 'note');
  assert.deepEqual(zipKinds(z), []);
  const cdAt = z.indexOf('PK\x01\x02', 0, 'latin1');
  const eocd = z.lastIndexOf('PK\x05\x06', z.length, 'latin1');
  // cut off in the directory: unclosed, the record cut short, no end record
  assert.deepEqual(zipKinds(z.subarray(0, cdAt + 60)), ['unclosed-tag', 'record-cut-off', 'no-end-record']);
  // cut off in the data: a stored entry's CRC fails, a deflated one does not inflate
  assert.deepEqual(zipKinds(z.subarray(0, 50)), ['data-cut-off', 'crc-mismatch', 'no-end-record']);
  assert.deepEqual(zipKinds(z.subarray(0, z.indexOf('b.txt', 0, 'latin1') + 9)), ['data-cut-off', 'data-does-not-inflate', 'no-end-record']);
  // a stub prepended without fixing the offsets
  assert.deepEqual(zipKinds(Buffer.concat([Buffer.from('MZ stub'), z])), ['leading-bytes', 'offsets-shifted']);
  // a flipped data byte: the stored entry's CRC no longer matches
  const flip = Buffer.from(z); flip[40] ^= 0xFF;
  assert.deepEqual(zipKinds(flip), ['crc-mismatch']);
  // the second record points at the first entry's data
  const off = Buffer.from(z); off.writeUInt32LE(10, cdAt + 46 + 5 + 42);
  assert.deepEqual(zipKinds(off), ['entry-not-in-directory', 'directory-offset-mismatch']);
  // the end record counts one entry too many; a local name differs; bytes after the comment
  const count = Buffer.from(z); count.writeUInt16LE(4, eocd + 10);
  assert.deepEqual(zipKinds(count), ['entry-count-mismatch']);
  const name = Buffer.from(z); name[30] = 0x41;
  assert.deepEqual(zipKinds(name), ['name-mismatch']);
  assert.deepEqual(zipKinds(Buffer.concat([z, Buffer.from('junk')])), ['trailing-bytes']);
  assert.deepEqual(zipKinds(Buffer.from('not a zip')), ['leading-bytes', 'no-end-record']);
});

test('zip: findings where zip readers disagree — names, overlaps, extras, zip64', () => {
  const a = { name: 'a.txt', data: 'alpha\n'.repeat(5) };
  const b = { name: 'b.txt', data: 'beta\n'.repeat(9), method: 0 };
  // two entries of one name; names that leave the directory; a name flagged UTF-8 that is not
  assert.deepEqual(zipKinds(makeZip([a, { ...b, name: 'a.txt' }])), ['duplicate-name']);
  assert.deepEqual(zipKinds(makeZip([{ ...a, name: '../evil.txt' }, { ...b, name: 'C:\\b.txt' }])), ['unsafe-path', 'unsafe-path']);
  assert.deepEqual(zipKinds(makeZip([{ ...a, rawName: 'caf\xe9.txt', flags: 0x800 }])), ['not-utf8']);
  // a stored entry with only a descriptor's sizes: a streaming reader cannot find its end
  assert.deepEqual(zipKinds(makeZip([a, { ...b, descriptor: true }])), ['stored-with-descriptor']);
  // the local header says deflate, the directory stored
  const m = makeZip([b, a]); m.writeUInt16LE(8, 8);
  assert.deepEqual(zipKinds(m), ['header-mismatch', 'data-does-not-inflate']);
  // two directory records for one local entry: its bytes read twice
  const z = makeZip([a, b]);
  const cd2 = z.indexOf('PK\x01\x02', z.indexOf('PK\x01\x02', 0, 'latin1') + 4, 'latin1');
  const twice = Buffer.from(z); twice.writeUInt32LE(0, cd2 + 42);
  assert.ok(zipKinds(twice).includes('overlapping-entries'));
  // an end record in the archive comment, which a search from the end finds first
  const fake = Buffer.concat([z.subarray(0, z.length), Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'latin1')]);
  fake.writeUInt16LE(22, z.length - 2);
  assert.ok(zipKinds(fake).includes('multiple-end-records'));
  // the Unicode Path extra naming another path than the header; a stale one
  const upath = (target, nameCrc) => { const n = Buffer.from(target, 'utf8'); const x = Buffer.alloc(9 + n.length); x.writeUInt16LE(0x7075, 0); x.writeUInt16LE(5 + n.length, 2); x[4] = 1; x.writeUInt32LE(nameCrc, 5); n.copy(x, 9); return x; };
  assert.deepEqual(zipKinds(makeZip([{ ...a, extra: upath('../b.txt', crc32('a.txt')) }])), ['unicode-path-mismatch', 'unicode-path-mismatch']);
  assert.deepEqual(zipKinds(makeZip([{ ...a, extra: upath('a.txt', 1) }])), ['unicode-path-mismatch', 'unicode-path-mismatch']);
  // the extra's ordinary use: a CP437 name (no UTF-8 flag) spelled out in UTF-8 — no finding
  assert.deepEqual(zipKinds(makeZip([{ ...a, name: 'cafe.txt', rawName: 'caf\x82.txt', extra: upath('café.txt', crc32('caf\x82.txt')) }])), []);
  // a zip64 placeholder with no zip64 extra; a zip64 end record that disagrees with the classic one
  const ph = Buffer.from(z); ph.writeUInt32LE(0xFFFFFFFF, z.indexOf('PK\x01\x02', 0, 'latin1') + 24);
  assert.ok(zipKinds(ph).includes('zip64-without-extra'));
  const eocd = z.lastIndexOf('PK\x05\x06', z.length, 'latin1');
  const rec = Buffer.alloc(56); rec.writeUInt32LE(0x06064b50, 0); rec.writeUInt32LE(44, 4); rec.writeUInt32LE(3, 24); rec.writeUInt32LE(3, 32);
  rec.writeUInt32LE(z.readUInt32LE(eocd + 12), 40); rec.writeUInt32LE(z.readUInt32LE(eocd + 16), 48);
  const loc = Buffer.alloc(20); loc.writeUInt32LE(0x07064b50, 0); loc.writeUInt32LE(eocd, 8); loc.writeUInt32LE(1, 16);
  const z64 = Buffer.concat([z.subarray(0, eocd), rec, loc, z.subarray(eocd)]);
  assert.ok(zipKinds(z64).includes('zip64-end-mismatch'));
});

// MDZip (.mdz): a zip of Markdown, checked by the spec's rules
const mdzKinds = (buf) => {
  const s = buf.toString('latin1');
  assert.ok(tokenizeAs(s, 'mdz').lossless(), 'lossless');
  return reportView(s, 'mdz').split('\n').filter((l) => /^ {2}offset/.test(l)).map((l) => l.trim().split(/\s+/)[2]).filter((k) => k.startsWith('mdz-'));
};
test('mdz: the MDZip spec\'s fixtures — every rule case, and its archives', () => {
  const { ran, fails } = mdzRules();
  assert.equal(ran, 136);
  assert.deepEqual(fails, []);
  for (const [f, want] of Object.entries(MDZ_ARCHIVES)) {
    const s = readFileSync(mdzFixture(f), 'latin1');
    const u = tokenizeAs(s, 'mdz');
    assert.ok(u.lossless(), f);
    const kinds = reportView(s, 'mdz').split('\n').filter((l) => /^ {2}offset/.test(l)).map((l) => l.trim().split(/\s+/)[2]).filter((k) => k.startsWith('mdz-') || k === 'size-mismatch');
    assert.deepEqual(kinds.sort(), want.kinds, f);
    assert.equal(mdzAnalyze(u).info.entry.entry, want.entry, f);
  }
  assert.equal(langOfFile('guide.MDZ'), 'mdz');
});

test('mdz: the sample — manifest, entry point, links resolved, documents searchable', () => {
  const s = readFileSync('samples/sample.mdz', 'latin1');
  assert.deepEqual(reportView(s, 'mdz').split('\n').filter((l) => /^ {2}offset|^mdzip|^ {2}(manifest|entry|entries|links)/.test(l)), [
    '  offset      216  mdz-link-unresolved  "index.md: glossary.md (not-found)"',
    '  entries: 6 (deflate 5, stored 1); directory records: 6',
    'mdzip (spec 1.2.2):',
    '  manifest: manifest.json, spec 1.2.2, title "Field guide to tapes"; mode: document',
    '  entry point: "index.md" (manifest entryPoint)',
    '  entries: 5 files (3 Markdown documents read), 1 directory',
    '  links: 5 inside the archive, 1 URL, 1 outside the archive, 1 unresolved',
  ]);
  const r = spawnSync(process.execPath, ['tfind.js', 'folded', 'samples/sample.mdz'], { encoding: 'utf8' });
  assert.match(r.stdout, /── index\.md \(Markdown, inflated\): line 7 ──/);
});

test('mdz: findings on entries, names, the manifest and links', () => {
  const doc = (name, data = '# x\n', o = {}) => ({ name, data, ...o });
  const man = (m) => doc('manifest.json', typeof m === 'string' ? m : JSON.stringify(m));
  assert.deepEqual(mdzKinds(makeZip([doc('index.md')])), []);
  // names: NFC duplicates, a file that is also a directory, a case-only twin, not UTF-8, unflagged UTF-8, a bad path
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('café.md'), doc('cafe\u0301.md')])), ['mdz-duplicate-path']);
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('docs'), doc('docs/a.md')])), ['mdz-path-conflict']);
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('Index.md')])), ['mdz-case-collision']);
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('x', 'y', { rawName: 'caf\xe9.md' })])), ['mdz-name-not-utf8']);
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('x', 'y', { rawName: 'caf\xc3\xa9.txt' })])), ['mdz-utf8-flag-missing']);
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('a:b.md')])), ['mdz-path-invalid']);
  // encryption flagged; a Markdown document that is not UTF-8
  assert.deepEqual(mdzKinds(makeZip([doc('index.md', '# x', { flags: 1 })])), ['mdz-zip-encrypted']);
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('b.md', '', { rawData: Buffer.from([0x23, 0xff]) })])), ['mdz-markdown-not-utf8']);
  // the manifest: unreadable, a critical field wrong, a descriptive one ignored, a member twice, a cover not there
  assert.deepEqual(mdzKinds(makeZip([man('{"title": "x",}'), doc('index.md')])), ['mdz-manifest-invalid']);
  assert.deepEqual(mdzKinds(makeZip([man({ spec: { version: '2.0.0' } }), doc('index.md')])), ['mdz-version-unsupported']);
  assert.deepEqual(mdzKinds(makeZip([man({ spec: { version: '0.9.0' } }), doc('index.md')])), ['mdz-version-older']);
  assert.deepEqual(mdzKinds(makeZip([man({ mode: 'Project' }), doc('index.md')])), ['mdz-mode-unsupported']);
  assert.deepEqual(mdzKinds(makeZip([man({ title: '' }), doc('index.md')])), ['mdz-manifest-field-ignored']);
  assert.deepEqual(mdzKinds(makeZip([man('{"title": "a", "title": "b"}'), doc('index.md')])), ['mdz-manifest-duplicate-member']);
  assert.deepEqual(mdzKinds(makeZip([man({ cover: 'images/c.png' }), doc('index.md')])), ['mdz-cover-missing']);
  // the entry point: invalid, missing, unresolved — never a silent fallback
  assert.deepEqual(mdzKinds(makeZip([man({ entryPoint: 'img.png' }), doc('index.md'), doc('img.png')])), ['mdz-entrypoint-invalid']);
  assert.deepEqual(mdzKinds(makeZip([man({ entryPoint: 42 }), doc('index.md')])), ['mdz-entrypoint-invalid']);
  assert.deepEqual(mdzKinds(makeZip([man({ entryPoint: 'start.md' }), doc('index.md')])), ['mdz-entrypoint-missing']);
  assert.deepEqual(mdzKinds(makeZip([doc('a.md'), doc('b.md')])), ['mdz-entrypoint-unresolved']);
  // links: inside, missing, through a directory, invalid
  const links = '[a](b.md) [c](docs/) [d](/abs.md) [e](https://x.org) [f](../up.md) ![g](img/x.png)';
  assert.deepEqual(mdzKinds(makeZip([doc('index.md', links), doc('b.md'), doc('docs/c.md')])), ['mdz-link-unresolved', 'mdz-link-unresolved', 'mdz-link-unresolved']);
  // limits: a ratio past 1000:1 for an entry past 1 MiB
  assert.deepEqual(mdzKinds(makeZip([doc('index.md'), doc('zeros.bin', '\0'.repeat(3 * 2 ** 20))])), ['mdz-limit-exceeded']);
});

test('mdz: Markdown link destinations — inline, images, references, HTML, never in code', () => {
  const t = 'See [a](a.md "t") and ![b](<my b.png>).\n[![c](c.png)](d.md) `[x](code.md)`\n\n```\n[no](fence.md)\n```\n[ref]: ../e.md\n<img src="f.svg"> <a href=\'g.md#h\'>g</a>\n[p](a\\(b\\).md) [q](x(y).md)\n';
  const ls = markdownLinks(t);
  assert.deepEqual(ls.map((l) => [l.href, l.embed]), [['a.md', false], ['my b.png', true], ['c.png', true], ['d.md', false], ['../e.md', false], ['f.svg', true], ['g.md#h', false], ['a(b).md', false], ['x(y).md', false]]);
  for (const l of ls.filter((x) => !/[\\()]/.test(t.slice(x.at, x.at + x.href.length)) || x.href === 'x(y).md')) assert.equal(t.slice(l.at, l.at + l.href.length), l.href);
  assert.deepEqual(resolveLink('docs/a.md', '../b.md#x?y', (p) => p === 'b.md'), { kind: 'internal', entry: 'b.md', fragment: 'x?y' });
});

test('zip: lossless on seeded random cuts, flips and inserted signatures', () => {
  const z = makeZip([{ name: 'a.txt', data: 'alpha', method: 0 }, { name: 'b/c.txt', data: 'beta\n'.repeat(9), descriptor: true }], 'c');
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const sigs = 'PK\x03\x04PK\x01\x02PK\x05\x06PK\x07\x08PK\x06\x06PK\x06\x07';
  for (let n = 0; n < 1500; n++) {
    let b = Buffer.from(z);
    for (let k = 1 + rnd(4); k > 0; k--) {
      const r = rnd(10);
      const p = rnd(b.length + 1);
      if (r < 3) b = b.subarray(0, p);
      else if (r < 6 && b.length) b[Math.min(p, b.length - 1)] = rnd(256);
      else if (r < 8) b = Buffer.concat([b.subarray(0, p), Buffer.from(sigs.slice(rnd(24)), 'latin1'), b.subarray(p)]);
      else { const q = rnd(b.length + 1); b = Buffer.concat([b.subarray(0, p), b.subarray(q, q + 40)]); }
    }
    const s = b.toString('latin1');
    assert.equal(new UniLexer().tokenizeZip(s).reconstruct(), s, b.toString('hex'));
    reportView(s, 'zip');
    if (n % 5 === 0) zipCases.push(b);
  }
});

// a zip read by range (codecs/bytesource.js) is the same tape, its entries'
// data extents: every zip the tests above built, and 300 of the fuzzed ones
// buf read whole and read by range: the same tape (an extent's bytes the
// text's), findings, outline and report
async function sameByRange(buf, lang) {
  const s = buf.toString('latin1');
  const src = bufferSource(buf);
  const a = tokenizeAs(s, lang);
  const b = tokenizeAs(src, lang);
  const hex = buf.toString('hex');
  assert.equal(b.length, a.length, hex);
  for (let t = 0; t < a.length; t++) {
    assert.ok(a.tagOf(t) === b.tagOf(t) && a.offsetOf(t) === b.offsetOf(t) && a.linkOf(t) === b.linkOf(t) && a.depthOf(t) === b.depthOf(t), `token ${t}: ${hex}`);
    assert.equal(b.extentOf(t) ? b.rawOf(t) : b.lexemeOf(t), a.lexemeOf(t), `token ${t}: ${hex}`);
  }
  assert.ok(b.lossless(), hex);
  assert.deepEqual(b.repairMap(), a.repairMap(), hex);
  assert.equal(outlineView(src, lang, 99, { clike: true }), outlineView(s, lang, 99, { clike: true }), hex);
  assert.equal(await reportView(src, lang), reportView(s, lang), hex);
}
testAsync('zip read by range: the same tape, report and outline as read whole', async () => {
  zipCases.push(readFileSync('samples/sample.zip'));
  for (const buf of zipCases) await sameByRange(buf, 'zip');
  // an mdz the same way: its documents and manifest read from the file
  for (const f of ['samples/sample.mdz', ...Object.keys(MDZ_ARCHIVES).map(mdzFixture)]) await sameByRange(readFileSync(f), 'mdz');
  // the extents in a dump, and a run of unaccounted bytes past 1 MiB left in the file too
  const z = makeZip([{ name: 'a.txt', data: 'alpha'.repeat(50) }]);
  const stub = Buffer.concat([Buffer.alloc(1100000, 0x41), z]);
  const u = new UniLexer().tokenizeZip(bufferSource(stub));
  const kept = [...Array(u.length).keys()].map((t) => u.extentOf(t)).filter(Boolean);
  assert.deepEqual(kept.map(([x, y]) => y - x), [1100000, deflateRawSync('alpha'.repeat(50)).length]);
  assert.ok(u.lossless());
  assert.match(outlineView(bufferSource(stub), 'zip', 99), /^<1100000 bytes>$/m);
  assert.match(dumpTokens(bufferSource(stub), 'full', 'zip'), /‹1100000 bytes at 0, left in the file›[\s\S]*lossless: PASS \(value column reverts to the original, the ‹…› ranges read from the file\)/);
  assert.equal(await reportView(bufferSource(stub), 'zip'), reportView(stub.toString('latin1'), 'zip'));
  // openSource reads a zip by range when asked (or past 512 MiB)
  const o = openSource('samples/sample.zip', null, 'js', { byRange: true });
  assert.equal(typeof o.src, 'object');
  assert.equal(o.lang, 'zip');
  assert.equal(await reportView(o.src, 'zip'), reportView(readFileSync('samples/sample.zip', 'latin1'), 'zip'));
  o.src.close();
  assert.throws(() => `${o.src}`, /not one string/);
});

// past 4 GiB: offsets wider than 32 bits, zip64 sizes and offsets, on a file
// that is all zeros but where its headers are (never written to disk)
test('zip read by range: past 4 GiB, zip64 offsets and sizes', () => {
  const big = 5 * 2 ** 30;                                     // one stored entry of 5 GiB
  const name = Buffer.from('big.bin');
  const x64 = (vals) => { const b = Buffer.alloc(4 + 8 * vals.length); b.writeUInt16LE(1, 0); b.writeUInt16LE(8 * vals.length, 2); vals.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + 8 * i)); return b; };
  const lx = x64([big, big]);
  const loc = Buffer.alloc(30);
  loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(45, 4); loc.writeUInt32LE(0xFFFFFFFF, 18); loc.writeUInt32LE(0xFFFFFFFF, 22);
  loc.writeUInt16LE(name.length, 26); loc.writeUInt16LE(lx.length, 28);
  const head = Buffer.concat([loc, name, lx]);
  const second = head.length + big;                            // a small entry past 4 GiB
  const n2 = Buffer.from('small.txt');
  const loc2 = Buffer.alloc(30);
  loc2.writeUInt32LE(0x04034b50, 0); loc2.writeUInt16LE(20, 4); loc2.writeUInt32LE(crc32('hello'), 14); loc2.writeUInt32LE(5, 18); loc2.writeUInt32LE(5, 22); loc2.writeUInt16LE(n2.length, 26);
  const tail0 = Buffer.concat([loc2, n2, Buffer.from('hello')]);
  const cdAt = second + tail0.length;
  const rec = (nm, size, crc, at, x) => { const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(45, 4); c.writeUInt16LE(45, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(size, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt16LE(x.length, 30); c.writeUInt32LE(at, 42); return Buffer.concat([c, nm, x]); };
  const cd = Buffer.concat([rec(name, 0xFFFFFFFF, 0, 0, x64([big, big])), rec(n2, 5, crc32('hello'), 0xFFFFFFFF, x64([second]))]);
  const z64 = Buffer.alloc(56); z64.writeUInt32LE(0x06064b50, 0); z64.writeBigUInt64LE(44n, 4);
  z64.writeBigUInt64LE(2n, 24); z64.writeBigUInt64LE(2n, 32); z64.writeBigUInt64LE(BigInt(cd.length), 40); z64.writeBigUInt64LE(BigInt(cdAt), 48);
  const lc = Buffer.alloc(20); lc.writeUInt32LE(0x07064b50, 0); lc.writeBigUInt64LE(BigInt(cdAt + cd.length), 8); lc.writeUInt32LE(1, 16);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0xFFFF, 8); end.writeUInt16LE(0xFFFF, 10); end.writeUInt32LE(0xFFFFFFFF, 12); end.writeUInt32LE(0xFFFFFFFF, 16);
  const parts = [[0, head], [second, Buffer.concat([tail0, cd, z64, lc, end])]];
  const size = second + parts[1][1].length;
  const read = (pos, len) => {
    const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
    for (const [at, p] of parts) if (at < pos + b.length && at + p.length > pos) p.copy(b, Math.max(0, at - pos), Math.max(0, pos - at), Math.min(p.length, pos + b.length - at));
    return b;
  };
  const src = new ByteSource(read, size, () => { throw new Error('no streaming here'); });
  const u = new UniLexer().tokenizeZip(src);
  assert.ok(u.lossless());
  assert.deepEqual(u.repairMap(), []);
  const o = outlineView(src, 'zip', 99).split('\n').slice(1);
  assert.deepEqual(o, [
    'entry "big.bin": stored, 5368709120 → 5368709120 bytes',
    'entry "small.txt": stored, 5 → 5 bytes',
    '{ directory',
    '  file "big.bin": stored, 5368709120 → 5368709120 bytes @ 0',
    `  file "small.txt": stored, 5 → 5 bytes @ ${second}`,
    '} directory',
  ]);
  assert.ok(second > 2 ** 32 && u.offsetOf(u.length - 1) === cdAt + cd.length + 56 + 20);
});

const imageKinds = (buf, lang = 'jpeg') => {
  const s = buf.toString('latin1');
  assert.equal(tokenizeAs(s, lang).reconstruct(), s, 'lossless');
  return reportView(s, lang).split('\n').filter((l) => /^ {2}offset/.test(l)).map((l) => l.trim().split(/\s+/)[2]);
};

test('jpeg: segments, the EXIF block as directories of entries, the thumbnail an image again', () => {
  const bytes = readFileSync('samples/sample.jpg');
  const s = bytes.toString('latin1');
  const u = new UniLexer().tokenizeJpeg(s);
  assert.ok(Buffer.from(u.reconstruct(), 'latin1').equals(bytes));
  assert.deepEqual(u.repairMap(), []);
  const o = outlineView(s, 'jpeg', 99).split('\n').slice(1);
  assert.deepEqual(o.slice(0, 6), ['image {', '  APP1 "Exif" {', '    tiff (big-endian) {', '      IFD0 {',
    '        Make: "Tape"', '        Model: "Sample Camera"']);
  for (const l of ['        Orientation: 6 (rotate 90 CW)', '        ExposureTime: 1/250', '        FNumber: 2.8',
    '        ExifVersion: "0232"', '        GPSLatitude: 51 28 40', '        JPEGInterchangeFormatLength: 141',
    '      image {', '        SOS: 1 component, 1 byte of scan data', '  COM: "tape-tokenizer sample image"',
    '  SOF0 (baseline): 8×8, 1 component, 8-bit', '  DHT: 1 table']) assert.ok(o.includes(l), l);
  assert.equal(o[o.length - 1], '}');
  assert.deepEqual(outlineView(s, 'jpeg', 3).split('\n').slice(1, 4), ['image {', '  APP1 "Exif" {', '    tiff (big-endian) { … 68 … }']);
  const r = reportView(s, 'jpeg');
  assert.match(r, /lossless PASS\nfindings: none/);
  assert.match(r, /images: 1 \(8×8, 1 component, 8-bit, baseline\)\n {2}inside the EXIF block: 1/);
  assert.match(r, /segments: APP1 1, COM 1, DQT 1, SOF0 1, DHT 2, SOS 1/);
  assert.match(r, /directories: IFD0 10, ExifIFD 7, GPS 5, IFD1 3/);
  assert.match(r, /Orientation: 6 \(rotate 90 CW\)/);
  assert.match(r, /bytes outside any image: 0/);
});

test('tiff: a TIFF file is the same block — directories, values, a strip', () => {
  const s = readFileSync('samples/sample.tif').toString('latin1');
  assert.equal(tokenizeAs(s, 'tiff').reconstruct(), s);
  const o = outlineView(s, 'tiff', 99).split('\n').slice(1);
  assert.deepEqual([o[0], o[1], o[2], o[o.length - 2], o[o.length - 1]],
    ['tiff (little-endian) {', '  IFD0 {', '    ImageWidth: 8', '  <64 bytes>', '}']);
  assert.match(reportView(s, 'tiff'), /findings: none\ntiff:\n {2}directories: IFD0 13\n {2}ImageWidth: 8/);
  assert.deepEqual(imageKinds(Buffer.from(s, 'latin1').subarray(0, 230), 'tiff'), ['offset-out-of-range']);
  assert.deepEqual(imageKinds(Buffer.from('II+\0\x10\0\0\0', 'latin1'), 'tiff'), ['bigtiff-not-read']);
});

test('jpeg: findings — cut off, stray bytes, offsets out of range, loops, overlaps', () => {
  const j = readFileSync('samples/sample.jpg');
  assert.deepEqual(imageKinds(j), []);
  // the EXIF block starts at 12; IFD0 at 20, its entries from 22 (12 bytes each)
  assert.deepEqual(imageKinds(j.subarray(0, 300)), ['unclosed-tag', 'segment-cut-off', 'offset-out-of-range', 'offset-out-of-range',
    'ifd-cut-off', 'offset-out-of-range', 'offset-out-of-range', 'offset-out-of-range']);
  const loop = Buffer.from(j); loop.writeUInt32BE(8, 126);                       // ExifIFD → IFD0
  assert.deepEqual(imageKinds(loop), ['ifd-loop']);
  const far = Buffer.from(j); far.writeUInt32BE(0xFFFF, 138);                    // GPS → past the block
  assert.deepEqual(imageKinds(far), ['offset-out-of-range']);
  const lap = Buffer.from(j); lap.writeUInt32BE(10, 30);                         // Make's value inside IFD0
  assert.deepEqual(imageKinds(lap), ['overlapping-data']);
  const order = Buffer.from(j); order.write('XX', 12, 'latin1');
  assert.deepEqual(imageKinds(order), ['bad-tiff-header']);
  const com = j.indexOf('\xFF\xFE', 0, 'latin1');
  const short = Buffer.from(j); short.writeUInt16BE(1, com + 2);
  assert.deepEqual(imageKinds(short), ['bad-segment-length', 'not-a-marker']);
  const dqt = j.lastIndexOf('\xFF\xDB', j.length, 'latin1');
  assert.deepEqual(imageKinds(Buffer.concat([j.subarray(0, dqt), Buffer.from('xx'), j.subarray(dqt)])), ['not-a-marker']);
  assert.deepEqual(imageKinds(Buffer.concat([j, Buffer.from('junk')])), ['trailing-bytes']);
  assert.deepEqual(imageKinds(Buffer.concat([Buffer.from('junk'), j])), ['leading-bytes']);
  // the photo's Orientation is IFD0's: one only in IFD1 (the thumbnail's, as
  // some rotating tools leave it) is shown apart, never as the photo's
  const moved = Buffer.from(j);
  moved.writeUInt16BE(0x0113, 46);                                              // IFD0's Orientation → an unknown tag
  moved.writeUInt16BE(0x0112, moved.indexOf(Buffer.from([1, 3, 0, 3, 0, 0, 0, 1])));   // IFD1's Compression (6) → Orientation
  const rm = reportView(moved.toString('latin1'), 'jpeg');
  assert.doesNotMatch(rm, /^ {2}Orientation:/m);
  assert.match(rm, /^ {2}IFD1 Orientation: 6 \(rotate 90 CW\) \(the thumbnail's, not the main image's\)$/m);
  // a second image straight after the first (a multi-picture file) is an image, not trailing bytes
  assert.deepEqual(imageKinds(Buffer.concat([j, j])), []);
  assert.match(reportView(Buffer.concat([j, j]).toString('latin1'), 'jpeg'), /images: 2 \(/);
});

test('jpeg / tiff: lossless on seeded random cuts, flips and copied runs', () => {
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (const [file, lang] of [['samples/sample.jpg', 'jpeg'], ['samples/sample.tif', 'tiff']]) {
    const z = readFileSync(file);
    for (let n = 0; n < 1500; n++) {
      let b = Buffer.from(z);
      for (let k = 1 + rnd(4); k > 0; k--) {
        const r = rnd(10);
        const p = rnd(b.length + 1);
        if (r < 2) b = b.subarray(0, p);
        else if (r < 7 && b.length) b[Math.min(p, b.length - 1)] = rnd(4) ? rnd(256) : 0xFF;
        else { const q = rnd(b.length + 1); b = Buffer.concat([b.subarray(0, p), b.subarray(q, q + 1 + rnd(40)), b.subarray(p)]); }
      }
      const s = b.toString('latin1');
      assert.equal(tokenizeAs(s, lang).reconstruct(), s, b.toString('hex'));
      reportView(s, lang);
      outlineView(s, lang, 99);
    }
  }
});

// png: the sample split into chunks, and put back together with fresh CRCs
const pngSplit = (b) => {
  const out = [];
  for (let p = 8; p + 12 <= b.length; p += 12 + b.readUInt32BE(p)) out.push({ type: b.toString('latin1', p + 4, p + 8), data: b.subarray(p + 8, p + 8 + b.readUInt32BE(p)) });
  return out;
};
const pngJoin = (chunks) => Buffer.concat([Buffer.from('\x89PNG\r\n\x1A\n', 'latin1'), ...chunks.map(({ type, data }) => {
  const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'latin1');
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([h.subarray(4), data])), 0);
  return Buffer.concat([h, data, c]);
})]);

test('png: chunks, text keywords, eXIf as a TIFF block — every byte kept', () => {
  const bytes = readFileSync('samples/sample.png');
  const s = bytes.toString('latin1');
  const u = new UniLexer().tokenizePng(s);
  assert.ok(Buffer.from(u.reconstruct(), 'latin1').equals(bytes));
  assert.deepEqual(u.repairMap(), []);
  assert.deepEqual(outlineView(s, 'png', 99).split('\n').slice(1), [
    'png {', '  IHDR: 8×8, 8-bit RGB', '  gAMA: 0.45455', '  pHYs: 2835×2835 per metre', '  tIME: 2026-12-01 10:30:00',
    '  tEXt "Software": "tape-tokenizer"', '  iTXt "Title": "tape-tokenizer sample — België"',
    '  eXIf {', '    tiff (little-endian) {', '      IFD0 {', '        Orientation: 1 (normal)', '        Software: "tape-tokenizer"',
    '      }', '    }', '  }', '  IDAT: 20 bytes', '  IDAT: 86 bytes', '  IEND', '}',
  ]);
  const r = reportView(s, 'png');
  assert.match(r, /findings: none\npng:\n {2}image: 8×8, 8-bit RGB\n/);
  assert.match(r, /CRC-32: 10 ok, 0 bad, 0 cut off/);
  assert.match(r, /image data: 2 IDAT, 106 bytes, inflates to 200 \(IHDR says 200\)/);
  assert.match(r, /EXIF \(eXIf\):\n {4}directories: IFD0 2\n {4}Orientation: 1 \(normal\)/);
});

test('png: findings — cut off, CRCs, chunk order, image data size', () => {
  const b = readFileSync('samples/sample.png');
  const c = pngSplit(b);
  const k = (buf) => imageKinds(buf, 'png');
  assert.deepEqual(k(pngJoin(c)), []);
  assert.deepEqual(k(b.subarray(0, 300)), ['unclosed-tag', 'data-does-not-inflate', 'chunk-cut-off']);
  const flip = Buffer.from(b); flip[20] ^= 1;
  // a CRC is the tokenizer's own finding (no decompression needed)
  assert.deepEqual(new UniLexer().tokenizePng(flip.toString('latin1')).repairMap().map((f) => f.kind), ['crc-mismatch']);
  assert.deepEqual(k(flip), ['crc-mismatch', 'image-data-size']);
  assert.deepEqual(k(Buffer.concat([b, Buffer.from('junk')])), ['trailing-bytes']);
  assert.deepEqual(k(Buffer.concat([Buffer.from('junk'), b])), ['leading-bytes']);
  assert.deepEqual(k(Buffer.concat([b.subarray(0, 33), Buffer.from('\0\0\0\x01!!!!x\0\0\0\0'), b.subarray(33)])), ['unclosed-tag', 'bad-chunk-type']);
  const by = (t) => c.find((x) => x.type === t);
  const idat = c.filter((x) => x.type === 'IDAT');
  const end = by('IEND');
  assert.deepEqual(k(pngJoin([by('gAMA'), by('IHDR'), ...idat, end])), ['ihdr-not-first']);
  assert.deepEqual(k(pngJoin([by('IHDR'), idat[0], by('tEXt'), idat[1], end])), ['idat-not-consecutive']);
  assert.deepEqual(k(pngJoin([by('IHDR'), ...idat, { type: 'PLTE', data: Buffer.alloc(3) }, end])), ['plte-after-idat']);
  assert.deepEqual(k(pngJoin([by('IHDR'), { type: 'ABCD', data: Buffer.alloc(1) }, ...idat, end])), ['unknown-critical-chunk']);
  const wide = Buffer.from(by('IHDR').data); wide.writeUInt32BE(9, 0);
  assert.deepEqual(k(pngJoin([{ type: 'IHDR', data: wide }, ...idat, end])), ['image-data-size']);
});

test('png: lossless on seeded random cuts, flips and copied runs', () => {
  let seed = 5;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const z = readFileSync('samples/sample.png');
  for (let n = 0; n < 1500; n++) {
    let b = Buffer.from(z);
    for (let k = 1 + rnd(4); k > 0; k--) {
      const r = rnd(10);
      const p = rnd(b.length + 1);
      if (r < 2) b = b.subarray(0, p);
      else if (r < 7 && b.length) b[Math.min(p, b.length - 1)] = rnd(256);
      else { const q = rnd(b.length + 1); b = Buffer.concat([b.subarray(0, p), b.subarray(q, q + 1 + rnd(40)), b.subarray(p)]); }
    }
    const s = b.toString('latin1');
    assert.equal(tokenizeAs(s, 'png').reconstruct(), s, b.toString('hex'));
    reportView(s, 'png');
    outlineView(s, 'png', 99);
  }
});

// a minimal tar writer for the tar tests: a header with its checksum, a
// member with its data padded to a block, pax records with their lengths
const tarHeader = ({ name, size = 0, type = '0', linkname = '', magic = 'ustar\x0000', mode = 0o644 }) => {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'latin1');
  h.write(mode.toString(8).padStart(7, '0') + '\0', 100, 'latin1');
  h.write('0000000\0', 108, 'latin1');
  h.write('0000000\0', 116, 'latin1');
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 'latin1');
  h.write('15302223400\0', 136, 'latin1');
  h.write(type, 156, 'latin1');
  h.write(linkname, 157, 100, 'latin1');
  h.write(magic, 257, 'latin1');
  return tarSum(h);
};
const tarSum = (h) => {
  h.write('        ', 148, 'latin1');
  let sum = 0;
  for (const c of h) sum += c;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  return h;
};
const tarMember = (o, data = '') => {
  const d = Buffer.from(data, 'latin1');
  return Buffer.concat([tarHeader({ size: d.length, ...o }), d, Buffer.alloc((512 - (d.length % 512)) % 512)]);
};
const paxMember = (recs, type = 'x') => tarMember({ name: 'PaxHeader', type }, recs.map(([k, v]) => {
  const body = ` ${k}=${v}\n`;
  let n = body.length + 1;
  while (String(n).length + body.length !== n) n++;
  return n + body;
}).join(''));
const TAR_END = Buffer.alloc(1024);
const tarCases = [];                                       // read again by range, below
const tarKinds = (buf) => {
  tarCases.push(buf);
  const s = buf.toString('latin1');
  assert.equal(tokenizeAs(s, 'tar').reconstruct(), s, 'lossless');
  return reportView(s, 'tar').split('\n').filter((l) => /^ {2}offset/.test(l)).map((l) => l.trim().split(/\s+/)[2]);
};

test('tar: members, pax and global headers, the end — every byte kept', () => {
  const bytes = readFileSync('samples/sample.tar');
  const s = bytes.toString('latin1');
  const u = tokenizeAs(s, 'tar');
  assert.ok(Buffer.from(u.reconstruct(), 'latin1').equals(bytes));
  assert.deepEqual(u.repairMap(), []);
  assert.deepEqual(outlineView(s, 'tar', 99, { clike: true }).split('\n').slice(1), [
    'tar {',
    '  pax-global: comment="tape-tokenizer sample archive"',
    '  file "readme.txt": 57 bytes, 0644, 2026-12-01 08:00',
    '  dir "data/": 0755',
    '  file "data/totals.csv": 55 bytes, 0644, 2026-12-01 08:00',
    '  pax: path="data/reports/quarterly-quarterly-quarterly-quarterly-quarter…", mtime="1796112000.5"',
    '  file "data/reports/quarterly-quarterly-quarterly-quarterly-quarterly-quarterly-quarter…": 55 bytes, 0644, 2026-12-01 08:00',
    '  pax: path="notes/België.txt"',
    '  file "notes/België.txt": 25 bytes, 0644, 2026-12-01 08:00',
    '  symlink "latest" → "data/totals.csv"',
    '}',
  ]);
  const r = reportView(s, 'tar');
  assert.match(r, /findings: none/);
  assert.match(r, /format: ustar \(pax\)/);
  assert.match(r, /members: 6 \(file 4, dir 1, symlink 1\); extension headers: pax-global 1, pax 2/);
  assert.match(r, /end: two zero blocks at 8192, then 1024 bytes of record padding/);
  // names and owners are strings on the tape, the data text
  const strings = [];
  for (let t = 0; t < u.length; t++) if (u.classOf(t) === KLASS.STRING) strings.push(u.lexemeOf(t));
  assert.ok(strings.includes('data/totals.csv') && strings.includes('tape'));
});

test('tar: findings — damage, and where tar readers disagree', () => {
  const a = tarMember({ name: 'a.txt' }, 'alpha\n');
  const b = tarMember({ name: 'b.txt' }, 'beta\n'.repeat(200));
  assert.deepEqual(tarKinds(Buffer.concat([a, b, TAR_END])), []);
  // cut off: in the data, in a header, before the end
  assert.deepEqual(tarKinds(Buffer.concat([a, b]).subarray(0, 1700)), ['unclosed-tag', 'data-cut-off', 'no-end-marker']);
  assert.deepEqual(tarKinds(Buffer.concat([a, b.subarray(0, 300)])), ['unclosed-tag', 'header-cut-off', 'no-end-marker']);
  // a flipped header byte: the checksum fails, the block is skipped to the next header
  const flip = Buffer.concat([a, b, TAR_END]); flip[3] ^= 1;
  assert.deepEqual(tarKinds(flip), ['bad-checksum']);
  // one zero block hides what follows from most readers; bytes after the end
  assert.deepEqual(tarKinds(Buffer.concat([a, Buffer.alloc(512), b, TAR_END])), ['lone-zero-block']);
  assert.deepEqual(tarKinds(Buffer.concat([a, TAR_END, b])), ['trailing-bytes']);
  // pax: a size that changes the framing, a broken record, a tombstone
  assert.deepEqual(tarKinds(Buffer.concat([paxMember([['size', '5']]), tarMember({ name: 'c', size: 0 }), Buffer.from('12345'.padEnd(512, '\0')), TAR_END])), ['pax-size-override']);
  assert.deepEqual(tarKinds(Buffer.concat([tarMember({ name: 'PaxHeader', type: 'x' }, '99 path=x\n'), a, TAR_END])), ['bad-pax-record']);
  assert.deepEqual(tarKinds(Buffer.concat([paxMember([['path', '']]), a, TAR_END])), ['pax-tombstone']);
  // the families mixed: a pax path and a GNU long name for one member
  assert.deepEqual(tarKinds(Buffer.concat([paxMember([['path', 'p']]), tarMember({ name: '././@LongLink', type: 'L', magic: 'ustar  \0' }, 'q\0'), a, TAR_END])),
    ['mixed-formats', 'mixed-formats']);
  // two GNU long names; a size on a directory; padding that is not zero
  const gnu = (o, d) => tarMember({ magic: 'ustar  \0', ...o }, d);
  assert.deepEqual(tarKinds(Buffer.concat([gnu({ name: '././@LongLink', type: 'L' }, 'x\0'), gnu({ name: '././@LongLink', type: 'L' }, 'y\0'), gnu({ name: 'z' }, 'z'), TAR_END])), ['repeated-extension']);
  assert.deepEqual(tarKinds(Buffer.concat([tarHeader({ name: 'd/', type: '5', size: 512 }), Buffer.alloc(512, 0x41), TAR_END])), ['size-ignored', 'bad-checksum']);
  const pad = Buffer.concat([a, TAR_END]); pad[520] = 0x41;
  assert.deepEqual(tarKinds(pad), ['padding-not-zero']);
  // names that leave the directory; a number that is not octal; an extension with no member
  assert.deepEqual(tarKinds(Buffer.concat([tarMember({ name: '../evil' }, 'x'), TAR_END])), ['unsafe-path']);
  const num = tarHeader({ name: 'n' }); num.write('0000+44\0', 100, 'latin1'); tarSum(num);
  assert.deepEqual(tarKinds(Buffer.concat([num, TAR_END])), ['bad-number']);
  assert.deepEqual(tarKinds(Buffer.concat([paxMember([['path', 'x']]), TAR_END])), ['extension-without-member']);
  assert.deepEqual(tarKinds(Buffer.from('not a tar')), ['unclosed-tag', 'header-cut-off', 'no-end-marker']);
});

test('tar: the extracted tree — where two extractors would write different trees', () => {
  const tar = (...ms) => Buffer.concat([...ms.map(([o, d]) => tarMember(o, d)), TAR_END]);
  const file = (name, data = 'x', mode) => [{ name, ...(mode ? { mode } : {}) }, data];
  const dir = (name) => [{ name, type: '5', mode: 0o755 }];
  const sym = (name, linkname) => [{ name, type: '2', linkname }];
  const hard = (name, linkname, mode) => [{ name, type: '1', linkname, ...(mode ? { mode } : {}) }];
  // ordinary: a directory after its contents, listed twice, a file written twice, a hardlink spelled ./a
  assert.deepEqual(tarKinds(tar(file('d/a'), dir('d/'), dir('d/'), file('b'), file('b', 'y'), hard('c', './b'))), []);
  // a path reused as another kind
  assert.deepEqual(tarKinds(tar(sym('l', 'x'), file('l'))), ['duplicate-path']);
  assert.deepEqual(tarKinds(tar(file('d/a'), file('d'))), ['duplicate-path']);
  assert.deepEqual(tarKinds(tar(file('f'), dir('f/'))), ['duplicate-path']);
  // under a symlink or a file
  assert.deepEqual(tarKinds(tar(sym('l', 'elsewhere'), file('l/a'))), ['through-symlink']);
  assert.deepEqual(tarKinds(tar(file('f'), file('f/a'))), ['under-file']);
  // hardlinks
  assert.deepEqual(tarKinds(tar(hard('h', 'nowhere'))), ['hardlink-missing-target']);
  assert.deepEqual(tarKinds(tar(hard('h', 'a'), file('a'))), ['hardlink-to-later-member']);
  assert.deepEqual(tarKinds(tar(hard('h', 'h'))), ['hardlink-to-itself']);
  assert.deepEqual(tarKinds(tar(sym('s', 'x'), hard('h', 's'))), ['hardlink-to-symlink']);
  assert.deepEqual(tarKinds(tar(dir('d/'), hard('h', 'd'))), ['hardlink-to-dir']);
  assert.deepEqual(tarKinds(tar(hard('h', '/etc/passwd'))), ['hardlink-absolute']);
  assert.deepEqual(tarKinds(tar(file('a'), hard('h', 'a/'))), ['hardlink-target-trailing-slash']);
  assert.deepEqual(tarKinds(tar(file('a'), hard('h', 'a', 0o755))), ['hardlink-mode-differs']);
  assert.deepEqual(tarKinds(tar(file('a'), hard('h', 'a'), file('a', 'new'))), ['hardlink-target-overwritten']);
  // kinds: a fifo, a name that is a dot, an empty name with a prefix, pax mode and ACL records, a base-256 mode
  assert.deepEqual(tarKinds(tar([{ name: 'p', type: '6' }])), ['special-file']);
  assert.deepEqual(tarKinds(tar(file('a/.'))), ['dot-name']);
  assert.deepEqual(tarKinds(tar(sym('.', 'x'))), ['dot-name']);
  const pre = tarHeader({ name: '' });
  pre.write('dir', 345, 'latin1');
  assert.deepEqual(tarKinds(Buffer.concat([tarSum(pre), TAR_END])), ['prefix-without-name']);
  const preDir = tarHeader({ name: '', type: '5' });
  preDir.write('dir', 345, 'latin1');
  assert.deepEqual(tarKinds(Buffer.concat([tarSum(preDir), TAR_END])), []);
  assert.deepEqual(tarKinds(Buffer.concat([paxMember([['mode', '0755']]), tarMember({ name: 'a' }, 'x'), TAR_END])), ['pax-mode']);
  assert.deepEqual(tarKinds(Buffer.concat([paxMember([['SCHILY.acl.access', 'user::rwx']]), tarMember({ name: 'a' }, 'x'), TAR_END])), ['pax-acl']);
  const b256 = tarHeader({ name: 'a' });
  b256.fill(0, 100, 108);
  b256[100] = 0x80;
  b256[107] = 0o644 & 0xFF;
  b256[106] = 0o644 >> 8;
  assert.deepEqual(tarKinds(Buffer.concat([tarSum(b256), TAR_END])), ['mode-base256']);
});

test('tar: lossless on seeded random cuts, flips and copied blocks', () => {
  const t = Buffer.concat([paxMember([['comment', 'c']], 'g'), tarMember({ name: 'a.txt' }, 'alpha\n'),
    paxMember([['path', 'long/'.repeat(30)], ['size', '700']]), tarHeader({ name: 'b', size: 0 }), Buffer.alloc(1024, 0x62),
    tarMember({ name: '././@LongLink', type: 'L', magic: 'ustar  \0' }, 'gnu/name\0'), tarMember({ name: 'g', magic: 'ustar  \0' }, 'g'), TAR_END]);
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let n = 0; n < 1500; n++) {
    let b = Buffer.from(t);
    for (let k = 1 + rnd(4); k > 0; k--) {
      const r = rnd(10);
      const p = rnd(b.length + 1);
      if (r < 3) b = b.subarray(0, p);
      else if (r < 7 && b.length) b[Math.min(p, b.length - 1)] = rnd(256);
      else { const q = rnd(b.length + 1) & ~511; b = Buffer.concat([b.subarray(0, p & ~511), b.subarray(q, q + 512 * (1 + rnd(3))), b.subarray(p & ~511)]); }
    }
    const s = b.toString('latin1');
    assert.equal(tokenizeAs(s, 'tar').reconstruct(), s, b.toString('hex'));
    reportView(s, 'tar');
    outlineView(s, 'tar', 99, { clike: true });
    if (n % 5 === 0) tarCases.push(b);
  }
});

// a tar read by range: every tar the tests above built, and 300 fuzzed ones
testAsync('tar read by range: the same tape, report and outline as read whole', async () => {
  tarCases.push(readFileSync('samples/sample.tar'));
  for (const buf of tarCases) await sameByRange(buf, 'tar');
  // the data left in the file; trailing bytes past 1 MiB too; a pax header
  // past 1 MiB is not read, and says so
  const a = tarMember({ name: 'a.txt' }, 'alpha\n');
  const big = Buffer.concat([a, TAR_END, Buffer.alloc(1100000, 0x41)]);
  const u = tokenizeAs(bufferSource(big), 'tar');
  assert.deepEqual([...Array(u.length).keys()].map((t) => u.extentOf(t)).filter(Boolean), [[512, 518], [2048, 2048 + 1100000]]);
  assert.ok(u.lossless());
  assert.match(outlineView(bufferSource(big), 'tar', 99), /^ {2}file "a.txt": 6 bytes, 0644, [^\n]*\n} tar\n<1100000 bytes>$/m);
  assert.equal(reportView(bufferSource(big), 'tar'), reportView(big.toString('latin1'), 'tar'));
  const pax = Buffer.concat([paxMember([['comment', 'x'.repeat(1100000)]]), a, TAR_END]);
  const kinds = reportView(bufferSource(pax), 'tar').split('\n').filter((l) => /^ {2}offset/.test(l)).map((l) => l.trim().split(/\s+/)[2]);
  assert.deepEqual(kinds, ['extension-not-read']);
  assert.ok(tokenizeAs(bufferSource(pax), 'tar').lossless());
  // openSource reads a tar by range when asked (or past 512 MiB), a compressed one after unwrapping it
  for (const f of ['samples/sample.tar', 'samples/sample.tar.gz', 'samples/sample.tar.zst']) {
    const o = openSource(f, null, 'js', { byRange: true });
    assert.equal(typeof o.src, 'object', f);
    assert.equal(o.lang, 'tar', f);
    assert.equal(reportView(o.src, 'tar'), reportView(readSource(f).src, 'tar'), f);
    o.src.close?.();
  }
});

// past 4 GiB: a 5 GiB member, then one more, on a file that is all zeros
// but where its headers are (never written to disk)
test('tar read by range: past 4 GiB', () => {
  const big = 5 * 2 ** 30;
  const second = 512 + big;
  const tail = Buffer.concat([tarMember({ name: 'small.txt' }, 'hello'), TAR_END]);
  const parts = [[0, tarHeader({ name: 'big.bin', size: big })], [second, tail]];
  const size = second + tail.length;
  const read = (pos, len) => {
    const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
    for (const [at, p] of parts) if (at < pos + b.length && at + p.length > pos) p.copy(b, Math.max(0, at - pos), Math.max(0, pos - at), Math.min(p.length, pos + b.length - at));
    return b;
  };
  const src = new ByteSource(read, size, () => { throw new Error('no streaming here'); });
  const u = tokenizeAs(src, 'tar');
  assert.ok(u.lossless());
  assert.deepEqual(u.repairMap(), []);
  assert.deepEqual(outlineView(src, 'tar', 2).split('\n').slice(1).map((l) => l.replace(/, 0644.*/, '')), ['{ tar', '  file "big.bin": 5368709120 bytes', '  file "small.txt": 5 bytes', '} tar']);
  assert.equal(u.tar.end, second + 1024);
});

// gzip lives in codecs/, outside the tokenizers: tdump unwraps it, then the
// inner format reads the bytes
const gzKinds = (b) => gunzip(b).findings.map((f) => f.kind);

test('gzip: .tar.gz unwrapped before the tar mode, the tokenizer never sees it', () => {
  const gz = readFileSync('samples/sample.tar.gz');
  const g = gunzip(gz);
  assert.ok(g.bytes.equals(readFileSync('samples/sample.tar')));
  assert.deepEqual(g.findings, []);
  assert.equal(g.members[0].name, 'sample.tar');
  const r = spawnSync(process.execPath, ['tdump.js', '--report', 'samples/sample.tar.gz'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^gzip: 1 member, 570 -> 10240 bytes, name "sample\.tar"/);
  assert.match(r.stdout, /report \(tar\): \d+ tokens, 10240 bytes, lossless PASS/);
  assert.match(r.stdout, /members: 6 \(file 4, dir 1, symlink 1\)/);
  // the format comes from the inner name, or from the bytes on stdin
  assert.equal(langOfFile('x.tgz'), 'tar');
  assert.equal(langOfFile('x.svgz'), 'xml');
  assert.equal(langOfFile('x.json.gz'), 'json5');
  const o = spawnSync(process.execPath, ['tdump.js', '--outline', '2', '-'], { input: gz, encoding: 'utf8' });
  assert.match(o.stdout, /\n\{ tar\n/);
  const f = spawnSync(process.execPath, ['tfind.js', 'totals', 'samples/sample.tar.gz'], { encoding: 'utf8' });
  assert.match(f.stdout, /^gzip: 1 member, .*\n2 match\(es\) for "totals"/);
});

test('tfind: a binary format zooms to its outline lines, not raw bytes', () => {
  const run = (...a) => spawnSync(process.execPath, ['tfind.js', ...a], { encoding: 'utf8' }).stdout;
  const tar = run('totals', 'samples/sample.tar');
  assert.match(tar, /zoomed to the nearest labelled ancestor \("file", tokens \d+\.\.\d+\):\n\nfile "data\/totals\.csv": 55 bytes, 0644, 2026-12-01 08:00\n/);
  assert.match(tar, /\n\nsymlink "latest" → "data\/totals\.csv"\n/);
  assert.ok(!tar.includes('0000644'), 'no raw header bytes');
  // a pdf match inside a dict or stream zooms to its obj, as the outline draws it
  const pdf = run('Orders', 'samples/sample.pdf');
  assert.match(pdf, /breadcrumb \(innermost first\): stream <- obj\nzoomed to the nearest labelled ancestor \("obj", tokens \d+\.\.\d+\):\n\n6 0 obj << \/Length 99 >> stream <99 bytes>\n/);
  assert.match(pdf, /\n\n5 0 obj << \/Title "Orders report" /);
  const zip = run('totals', 'samples/sample.zip');
  assert.match(zip, /\n\nentry "data\/totals\.csv": deflate, 33 → 520 bytes\n/);
  // a nested unit keeps its own nesting, dedented
  assert.match(run('-i', 'exif', 'samples/sample.jpg'), /\n\nAPP1 "Exif" \{\n {2}tiff/);
});

test('gzip: findings on the wrapper — damage, and where gzip readers disagree', () => {
  const gz = readFileSync('samples/sample.tar.gz');
  const flip = (i) => { const b = Buffer.from(gz); b[i < 0 ? b.length + i : i] ^= 1; return b; };
  const one = (data, flags, extra) => Buffer.concat([Buffer.from([0x1f, 0x8b, 8, flags, 0, 0, 0, 0, 0, 3]), extra, deflateRawSync(data), Buffer.alloc(4, 0), Buffer.alloc(4, 0)]);
  const fixTrailer = (b, data) => { b.writeUInt32LE(crc32(data), b.length - 8); b.writeUInt32LE(data.length, b.length - 4); return b; };
  assert.deepEqual(gzKinds(gz.subarray(0, 300)), ['gzip-data-cut-off']);
  assert.deepEqual(gzKinds(gz.subarray(0, gz.length - 3)), ['gzip-trailer-cut-off']);
  assert.deepEqual(gzKinds(gz.subarray(0, 12)), ['gzip-header-cut-off']);
  assert.deepEqual(gzKinds(flip(-6)), ['gzip-crc-mismatch']);
  assert.deepEqual(gzKinds(flip(-2)), ['gzip-size-mismatch']);
  const reserved = Buffer.from(gz); reserved[3] |= 0x80;
  assert.deepEqual(gzKinds(reserved), ['gzip-reserved-flags']);
  assert.deepEqual(gzKinds(Buffer.concat([gz, gz])), ['gzip-multiple-members']);
  assert.equal(gunzip(Buffer.concat([gz, gz])).bytes.length, 20480);
  assert.deepEqual(gzKinds(Buffer.concat([gz, Buffer.alloc(64)])), ['gzip-trailing-zeros']);
  assert.deepEqual(gzKinds(Buffer.concat([gz, Buffer.from('junk')])), ['gzip-trailing-bytes']);
  const data = Buffer.from('hello');
  assert.deepEqual(gzKinds(fixTrailer(one(data, 8, Buffer.from('../x\0', 'latin1')), data)), ['gzip-unsafe-name']);
  assert.deepEqual(gzKinds(fixTrailer(one(data, 8, Buffer.from('x.txt\0', 'latin1')), data)), []);
  // FHCRC: the low 16 bits of the header's CRC-32
  const h = Buffer.from([0x1f, 0x8b, 8, 2, 0, 0, 0, 0, 0, 3]);
  const hcrc = Buffer.alloc(2); hcrc.writeUInt16LE(crc32(h) & 0xFFFF);
  assert.deepEqual(gzKinds(fixTrailer(one(data, 2, hcrc), data)), []);
  assert.deepEqual(gzKinds(fixTrailer(one(data, 2, Buffer.alloc(2)), data)), ['gzip-header-crc']);
  // a cut-off .tar.gz: the tar mode reports the cut-off tar too
  const r = spawnSync(process.execPath, ['tdump.js', '--report', '--lang', 'tar', '-'], { input: gz.subarray(0, 300), encoding: 'utf8' });
  assert.match(r.stdout, /gzip findings \(1\):\n {2}offset {7}\d+ {2}gzip-data-cut-off/);
  assert.match(r.stdout, /lossless PASS/);
  assert.match(r.stdout, /cut-off|no-end-marker/);
});

test('gzip: seeded random cuts and flips never throw', () => {
  const gz = readFileSync('samples/sample.tar.gz');
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let i = 0; i < 400; i++) {
    let b = Buffer.from(gz);
    if (rnd(2)) b = b.subarray(0, rnd(b.length + 1));
    for (let k = rnd(4); k > 0 && b.length; k--) b[rnd(b.length)] ^= 1 << rnd(8);
    const g = gunzip(b);
    const s = g.bytes.toString('latin1');
    assert.equal(tokenizeAs(s, 'tar').reconstruct(), s);
  }
});

// zstd, the same codec layer: frames walked by hand, node:zlib decompresses
const zstKinds = (b) => unzstd(b).findings.map((f) => f.kind);
// a hand-written frame: header descriptor, window descriptor, [dictionary
// ID], one raw last block holding data
const zstFrame = (fhd, wd, dict, data) => Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd, fhd, wd]), dict, Buffer.from([((data.length << 3) | 1) & 0xff, (data.length << 3) >> 8, 0]), data]);

test('zstd: .tar.zst unwrapped before the tar mode, like gzip', () => {
  const zst = readFileSync('samples/sample.tar.zst');
  const z = unzstd(zst);
  assert.ok(z.bytes.equals(readFileSync('samples/sample.tar')));
  assert.deepEqual(z.findings, []);
  const r = spawnSync(process.execPath, ['tdump.js', '--report', 'samples/sample.tar.zst'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^zstd: 1 frame, 530 -> 10240 bytes, window 10 KiB, 1 block, checksum/);
  assert.match(r.stdout, /report \(tar\): \d+ tokens, 10240 bytes, lossless PASS/);
  assert.equal(langOfFile('x.tzst'), 'tar');
  assert.equal(langOfFile('x.tar.zst'), 'tar');
  const o = spawnSync(process.execPath, ['tdump.js', '--outline', '2', '-'], { input: zst, encoding: 'utf8' });
  assert.match(o.stdout, /\n\{ tar\n/);
});

test('zstd: findings on the frames — damage, and where zstd readers disagree', () => {
  const zst = readFileSync('samples/sample.tar.zst');
  const flip = (i, x = 1) => { const b = Buffer.from(zst); b[i < 0 ? b.length + i : i] ^= x; return b; };
  assert.deepEqual(zstKinds(zst.subarray(0, 300)), ['zstd-block-cut-off']);
  assert.deepEqual(zstKinds(zst.subarray(0, zst.length - 2)), ['zstd-checksum-cut-off']);
  assert.deepEqual(zstKinds(flip(-1)), ['zstd-checksum-mismatch']);
  assert.deepEqual(zstKinds(flip(4, 8)), ['zstd-bad-data', 'zstd-reserved-bit']);
  assert.deepEqual(zstKinds(Buffer.concat([zst, zst])), ['zstd-multiple-frames']);
  assert.equal(unzstd(Buffer.concat([zst, zst])).bytes.length, 20480);
  assert.deepEqual(zstKinds(Buffer.concat([zst, Buffer.alloc(9)])), ['zstd-trailing-zeros']);
  assert.deepEqual(zstKinds(Buffer.concat([zst, Buffer.from('xx')])), ['zstd-trailing-bytes']);
  const skip = Buffer.alloc(12); skip.writeUInt32LE(0x184D2A5E, 0); skip.writeUInt32LE(4, 4);
  assert.deepEqual(zstKinds(Buffer.concat([skip, zst])), ['zstd-skippable-frame']);
  assert.ok(unzstd(Buffer.concat([skip, zst])).bytes.equals(readFileSync('samples/sample.tar')));
  const data = Buffer.from('hello');
  // window descriptor 0x50: 2^(10+10) = 1 MiB; 0x70: 16 MiB, over the 8 MiB every decoder supports
  assert.deepEqual(zstKinds(zstFrame(0, 0x50, Buffer.alloc(0), data)), []);
  assert.ok(unzstd(zstFrame(0, 0x50, Buffer.alloc(0), data)).bytes.equals(data));
  assert.deepEqual(zstKinds(zstFrame(0, 0x70, Buffer.alloc(0), data)), ['zstd-large-window']);
  assert.deepEqual(zstKinds(zstFrame(1, 0x50, Buffer.from([7]), data)), ['zstd-needs-dictionary']);
  assert.deepEqual(zstKinds(Buffer.from('not zstd')), ['zstd-bad-magic']);
});

test('zstd: seeded random cuts and flips never throw', () => {
  const zst = readFileSync('samples/sample.tar.zst');
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let i = 0; i < 400; i++) {
    let b = Buffer.from(zst);
    if (rnd(2)) b = b.subarray(0, rnd(b.length + 1));
    for (let k = rnd(4); k > 0 && b.length; k--) b[rnd(b.length)] ^= 1 << rnd(8);
    const s = unzstd(b).bytes.toString('latin1');
    assert.equal(tokenizeAs(s, 'tar').reconstruct(), s);
  }
});

// a minimal PDF writer for the pdf tests: [[num, body]] laid out with an
// xref table (or a compressed xref stream with the PNG Up predictor); with
// packed, [[num, body, xrefIndex?]] go in an object stream numbered stm
// (header written for them unless header is given), listed as xref-stream
// type 2 entries (at xrefIndex when given, to make the two disagree)
const makePdf = (objs, { xrefStream = false, packed = [], stm = 0, header } = {}) => {
  let out = '%PDF-1.7\n%\xE2\xE3\xCF\xD3\n';
  const offs = new Map();
  for (const [n, body] of objs) { offs.set(n, out.length); out += `${n} 0 obj\n${body}\nendobj\n`; }
  if (packed.length) {
    let bodies = '';
    const pairs = [];
    for (const [n, body] of packed) { pairs.push(`${n} ${bodies.length}`); bodies += body + '\n'; }
    const head = (header ?? pairs.join(' ')) + '\n';
    const data = deflateSync(Buffer.from(head + bodies, 'latin1')).toString('latin1');
    offs.set(stm, out.length);
    out += `${stm} 0 obj\n<< /Type /ObjStm /N ${packed.length} /First ${head.length} /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
  }
  const inStm = new Map(packed.map(([n, , ix], i) => [n, ix ?? i]));
  const top = Math.max(...offs.keys(), ...inStm.keys());
  if (!xrefStream) {
    const x = out.length;
    out += `xref\n0 ${top + 1}\n0000000000 65535 f \n`;
    for (let n = 1; n <= top; n++) out += offs.has(n) ? `${String(offs.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
    out += `trailer\n<< /Size ${top + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
  const xn = top + 1;
  const x = out.length;
  offs.set(xn, x);
  const rows = [];
  let prev = Buffer.alloc(6);
  for (let n = 0; n <= xn; n++) {
    const r = Buffer.alloc(6);
    if (offs.has(n)) { r[0] = 1; r.writeUInt32BE(offs.get(n), 1); } else if (inStm.has(n)) { r[0] = 2; r.writeUInt32BE(stm, 1); r[5] = inStm.get(n); } else { r[5] = 0xFF; }
    rows.push(Buffer.from([2]), Buffer.from(r.map((b, k) => (b - prev[k]) & 0xFF)));
    prev = r;
  }
  const data = deflateSync(Buffer.concat(rows)).toString('latin1');
  out += `${xn} 0 obj\n<< /Type /XRef /Size ${xn + 1} /W [1 4 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Columns 6 /Predictor 12 >> /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
};
const PDF_OBJS = [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'], [4, '<< /Length 21 >>\nstream\nBT (Hello, PDF) Tj ET\nendstream']];
const pdfKinds = (buf) => {
  const s = buf.toString('latin1');
  assert.equal(tokenizeAs(s, 'pdf').reconstruct(), s, 'lossless');
  return reportView(s, 'pdf').split('\n').filter((l) => /^ {2}offset/.test(l)).map((l) => l.trim().split(/\s+/)[2]);
};

test('pdf: objects, a stream, two revisions, the xref — every byte kept', () => {
  const bytes = readFileSync('samples/sample.pdf');
  const s = bytes.toString('latin1');
  const u = tokenizeAs(s, 'pdf');
  assert.ok(Buffer.from(u.reconstruct(), 'latin1').equals(bytes));
  assert.deepEqual(u.repairMap(), []);
  const o = outlineView(s, 'pdf', 99, { clike: true }).split('\n').slice(1);
  assert.deepEqual(o.slice(0, 3), ['%PDF-1.7', '1 0 obj << /Type /Catalog /Pages 2 0 R >>', '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >>']);
  assert.ok(o.includes('6 0 obj << /Length 99 >> stream <99 bytes>'));
  assert.ok(o[5].startsWith('5 0 obj << /Title "Orders report – België" /Producer'), o[5]);
  assert.deepEqual(o.slice(-4), ['xref: 2 entries, 1 in use, in 2 subsections', 'trailer << /Size 7 /Root 1 0 R /Info 5 0 R /Prev 665 >>', 'startxref 1033', '%%EOF']);
  const r = reportView(s, 'pdf');
  assert.match(r, /findings: none/);
  assert.match(r, /version: 1\.7; %%EOF markers: 2 \(incremental updates: 1\)/);
  assert.match(r, /xref: 2 tables, 0 streams; 9 entries, 7 in use; offsets: 7 ok, 0 bad/);
  assert.match(r, /info: Title "Orders report", .*ModDate 2026-12-01 10:00:00 \+01:00/);
});

test('pdf: findings — the xref against the objects, streams, the end', () => {
  const p = makePdf(PDF_OBJS);
  assert.deepEqual(pdfKinds(p), []);
  const s = p.toString('latin1');
  const swap = (a, b) => Buffer.from(s.replace(a, b), 'latin1');
  // bytes inserted after the header: every offset off by the same amount
  assert.deepEqual(pdfKinds(swap('%\xE2\xE3\xCF\xD3\n', '%\xE2\xE3\xCF\xD3\n% inserted\n')), ['offsets-shifted', 'startxref-mismatch']);
  // a wrong /Length; no /Length; a missing endobj
  assert.deepEqual(pdfKinds(swap('/Length 21', '/Length 20')), ['stream-length-mismatch']);
  assert.deepEqual(pdfKinds(swap('/Length 21 ', '')), ['stream-length-missing', 'startxref-mismatch']);
  assert.deepEqual(pdfKinds(swap('/Count 1 >>\nendobj', '/Count 1 >>')), ['missing-endobj', 'offsets-shifted', 'startxref-mismatch']);
  // one entry pointing elsewhere; an entry of 19 bytes; fewer entries than the subsection says
  const x = s.indexOf('xref\n');
  const e3 = s.indexOf(' 00000 n', x) + 20 * 2;
  assert.deepEqual(pdfKinds(Buffer.from(s.slice(0, e3 - 10) + '0000000009' + s.slice(e3), 'latin1')), ['xref-offset-mismatch']);
  assert.deepEqual(pdfKinds(swap(' 00000 n \n', ' 00000 n\n')), ['bad-xref-entry']);
  assert.deepEqual(pdfKinds(swap('xref\n0 5', 'xref\n0 6')), ['xref-count-mismatch']);
  // an object the xref does not list; garbage between objects; bytes after %%EOF; before %PDF
  assert.deepEqual(pdfKinds(swap('xref\n', '9 0 obj\n(hidden)\nendobj\nxref\n')), ['object-not-in-xref', 'startxref-mismatch']);
  assert.deepEqual(pdfKinds(swap('2 0 obj', 'garbage here\n2 0 obj')), ['stray-bytes', 'offsets-shifted', 'startxref-mismatch']);
  assert.deepEqual(pdfKinds(Buffer.concat([p, Buffer.from('junk')])), ['trailing-bytes']);
  assert.deepEqual(pdfKinds(Buffer.concat([Buffer.from('MZ'), p])), ['leading-bytes', 'offsets-shifted', 'startxref-mismatch']);
  // cut off: in the stream, so no endstream, endobj, xref or %%EOF
  assert.deepEqual(pdfKinds(p.subarray(0, s.indexOf('Hello') + 3)), ['missing-endobj', 'unclosed-tag', 'stream-cut-off', 'no-eof-marker']);
  assert.deepEqual(pdfKinds(Buffer.from('not a pdf')), ['no-header', 'stray-bytes', 'no-eof-marker']);
});

test('pdf: a compressed xref stream (PDF 1.5) — inflated, its offsets checked', () => {
  const p = makePdf(PDF_OBJS, { xrefStream: true });
  assert.deepEqual(pdfKinds(p), []);
  const r = reportView(p.toString('latin1'), 'pdf');
  assert.match(r, /xref: 0 tables, 1 stream; 6 entries, 5 in use; offsets: 5 ok, 0 bad/);
  // object 2 moved by a byte the xref stream does not know of
  const s = p.toString('latin1');
  assert.deepEqual(pdfKinds(Buffer.from(s.replace('2 0 obj', ' 2 0 obj'), 'latin1')), ['xref-offset-mismatch', 'xref-offset-mismatch', 'xref-offset-mismatch', 'xref-offset-mismatch', 'startxref-mismatch']);
});

test('pdf: object streams (PDF 1.5) — the objects in them, checked against the xref', () => {
  const objs = [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [4, '<< /Length 21 >>\nstream\nBT (Hello, PDF) Tj ET\nendstream']];
  const packed = [[2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>']];
  const p = makePdf(objs, { xrefStream: true, packed, stm: 5 });
  assert.deepEqual(pdfKinds(p), []);
  const s = p.toString('latin1');
  const o = outlineView(s, 'pdf', 99).split('\n');
  const at = o.findIndex((l) => l.startsWith('5 0 obj << /Type /ObjStm /N 2'));
  assert.ok(at > 0, o.join('\n'));
  assert.deepEqual(o.slice(at + 1, at + 3), ['  2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >>', '  3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >>']);
  // folded at depth 1: the object stream's line alone
  assert.ok(!outlineView(s, 'pdf', 1).includes('  2 0 obj'));
  const r = reportView(s, 'pdf');
  assert.match(r, /objects: 4 \(streams 3; by \/Type: .*Pages 1.*Page 1.*\); in 1 object stream: 2/);
  // the xref says index 1 holds object 2; a header with too few numbers; offsets out of order
  assert.deepEqual(pdfKinds(makePdf(objs, { xrefStream: true, packed: [[2, packed[0][1], 1], [3, packed[1][1], 0]], stm: 5 })), ['xref-objstm-mismatch', 'xref-objstm-mismatch']);
  assert.deepEqual(pdfKinds(makePdf(objs, { xrefStream: true, packed, stm: 5, header: '2 0 3' })), ['page-missing', 'objstm-bad-header']);
  assert.deepEqual(pdfKinds(makePdf(objs, { xrefStream: true, packed, stm: 5, header: '2 40 3 0' })), ['page-missing', 'objstm-offset-mismatch']);
  // the xref points into object 5, which is no object stream
  const notStm = Buffer.from(s.replace('/Type /ObjStm', '/Type /ObjStX'), 'latin1');
  assert.deepEqual(pdfKinds(notStm), ['page-missing', 'xref-objstm-mismatch', 'xref-objstm-mismatch']);
  // damaged compressed data
  const i = s.indexOf('stream\n', s.indexOf('/ObjStm')) + 9;
  const broken = Buffer.from(s.slice(0, i) + '\xFF\xFF\xFF\xFF' + s.slice(i + 4), 'latin1');
  assert.deepEqual(pdfKinds(broken), ['page-missing', 'objstm-unreadable']);
});

test('pdf: the page tree — pages in order, what they inherit, where readers would differ', () => {
  // two levels: a MediaBox and Resources inherited from the root, a rotated page
  const tree = [[1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 3 /MediaBox [0 0 612 792] /Resources << /Font << /F1 9 0 R >> >> >>'],
    [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'], [4, '<< /Length 21 >>\nstream\nBT (Hello, PDF) Tj ET\nendstream'],
    [5, '<< /Type /Pages /Parent 2 0 R /Kids [6 0 R 7 0 R] /Count 2 >>'],
    [6, '<< /Type /Page /Parent 5 0 R /MediaBox [0 0 595 842] /Rotate 90 /Contents [4 0 R 4 0 R] /Annots [8 0 R] >>'],
    [7, '<< /Type /Page /Parent 5 0 R >>'], [8, '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] >>'],
    [9, '<< /Type /Font /Subtype /Type1 /BaseFont /ABCDEF+Helvetica >>']];
  const p = makePdf(tree);
  assert.deepEqual(pdfKinds(p), []);
  const r = reportView(p.toString('latin1'), 'pdf').split('\n');
  const at = r.indexOf('  pages: 3');
  assert.deepEqual(r.slice(at + 1, at + 6), [
    '    page 1: 3 0 obj, 612×792, contents 4 0 R, fonts F1 Helvetica',
    '      text "Hello, PDF"',
    '    page 2: 6 0 obj, 595×842, rotated 90, contents 4 0 R 4 0 R, fonts F1 Helvetica, annotations 1',
    '      text "Hello, PDF Hello, PDF"',
    '    page 3: 7 0 obj, 612×792, no contents, fonts F1 Helvetica',
  ]);
  const swap = (a, b) => tree.map(([n, body]) => [n, body.replace(a, b)]);
  assert.deepEqual(pdfKinds(makePdf(swap('/Count 3', '/Count 4'))), ['page-count-mismatch']);
  assert.deepEqual(pdfKinds(makePdf(swap('/Parent 5 0 R >>', '/Parent 2 0 R >>'))), ['page-parent-mismatch']);
  assert.deepEqual(pdfKinds(makePdf(swap('[6 0 R 7 0 R]', '[6 0 R 17 0 R]'))), ['page-count-mismatch', 'page-missing', 'page-count-mismatch']);
  assert.deepEqual(pdfKinds(makePdf(swap('[6 0 R 7 0 R]', '[6 0 R 2 0 R]'))), ['page-tree-loop', 'page-count-mismatch', 'page-count-mismatch']);
  assert.deepEqual(pdfKinds(makePdf(swap('/Pages 2 0 R', '/Outlines 2 0 R'))), ['no-page-tree']);
  // no trailer (cut off before the xref): the catalog found by its /Type, as readers repair it
  const cut = p.subarray(0, p.indexOf('xref\n'));
  assert.match(reportView(cut.toString('latin1'), 'pdf'), /pages: 3\n/);
});

test('pdf: content streams — the text a page shows, through its fonts', () => {
  // a content stream on a tape of its own: operators are keywords, an inline image's data one TEXT
  const body = 'BT /F1 12 Tf (Hi) Tj ET BI /W 2 /H 1 ID \x00\xff) EI Q';
  const bu = new UniLexer().tokenizePdf(body, { body: true });
  assert.equal(bu.reconstruct(), body);
  assert.deepEqual(sig(bu).filter(([, l]) => /^(BT|Tf|Tj|ET|ID|EI|Q)$/.test(l)).map(([, l]) => l), ['BT', 'Tf', 'Tj', 'ET', 'ID', 'EI', 'Q']);
  // a ToUnicode CMap: codespace, bfchar, both bfrange forms
  const cm = parseCMap('begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0003> <0020> <0024> <0041> endbfchar 2 beginbfrange <0044> <0046> <0061> <0047> <0048> [<00E9> <0066006C>] endbfrange');
  assert.deepEqual(cm.ranges, [{ n: 2, lo: 0, hi: 0xFFFF }]);
  assert.deepEqual([3, 0x24, 0x44, 0x46, 0x47, 0x48].map((c) => cm.map.get(`2:${c}`)), [' ', 'A', 'a', 'c', 'é', 'fl']);
  const name = (v) => (v && typeof v === 'object' && 'name' in v ? v.name : null);
  const id = (v) => v;
  const cmapText = 'begincodespacerange <0000> <FFFF> endcodespacerange 3 beginbfchar <0003> <0020> <0024> <0041> <0011> <0042> endbfchar';
  const type0 = fontDecoder(new Map([['Subtype', { name: 'Type0' }], ['ToUnicode', { ref: 9 }]]), id, () => cmapText, name);
  assert.deepEqual(type0.decode('\x00\x24\x00\x03\x00\x11\x00\x99'), { text: 'A B�', unknown: 1, advance: 4 });
  // a simple font: WinAnsi, /Differences, a 2-byte ToUnicode written for 1-byte codes
  const simple = fontDecoder(new Map([['Subtype', { name: 'TrueType' }], ['Encoding', new Map([['BaseEncoding', { name: 'WinAnsiEncoding' }], ['Differences', [65, { name: 'bullet' }, { name: 'uni00E9' }]]])], ['FirstChar', 65], ['Widths', [250, 500]]]), id, () => null, name);
  assert.deepEqual(simple.decode('AB\x93x\x94'), { text: '•é“x”', unknown: 0, advance: 0.25 + 0.5 + 1.5 });
  const twoByte = fontDecoder(new Map([['Subtype', { name: 'TrueType' }], ['ToUnicode', { ref: 1 }]]), id, () => 'begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfchar <0041> <03A9> endbfchar', name);
  assert.equal(twoByte.decode('AB').text, 'ΩB');
  // spacing: per-glyph Td on one line stays one word; a wide TJ gap and a new line are spaces
  const fontOf = () => fontDecoder(new Map([['Subtype', { name: 'Type1' }], ['FirstChar', 32], ['Widths', Array(96).fill(500)]]), id, () => null, name);
  const text = (s) => textObjects(new UniLexer().tokenizePdf(s, { body: true }), fontOf).map((x) => x.text);
  assert.deepEqual(text('BT /F1 10 Tf 100 700 Td (W) Tj 5 0 Td (or) Tj 10 0 Td (d) Tj ET'), ['Word']);
  assert.deepEqual(text('BT /F1 10 Tf [(Two)-600(words)] TJ 0 -14 Td (next line) Tj ET'), ['Two words next line']);
  assert.deepEqual(text('BT /F1 10 Tf 1 0 0 1 72 700 Tm (A) Tj 1 0 0 1 200 700 Tm (B) Tj ET q ET'), ['A B']);

  // a page with a Type0 font and its ToUnicode, in an object stream: outline, report, tfind
  const cmap = 'begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0048> <0002> <0069> endbfchar';
  const content = 'BT /F2 12 Tf 72 700 Td <00010002> Tj ET';
  const objs = [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`], [6, `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`]];
  const packed = [[2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F2 7 0 R >> >> >>'],
    [7, '<< /Type /Font /Subtype /Type0 /BaseFont /XYZ /Encoding /Identity-H /ToUnicode 6 0 R >>']];
  const p = makePdf(objs, { xrefStream: true, packed, stm: 5 });
  assert.deepEqual(pdfKinds(p), []);
  const s = p.toString('latin1');
  assert.ok(outlineView(s, 'pdf', 99).split('\n').includes('  content of page 1: text "Hi"'));
  assert.match(reportView(s, 'pdf'), /page 1: 3 0 obj, 612×792, contents 4 0 R, fonts F2 XYZ\n {6}text "Hi"/);
  const dir = mkdtempSync(join(tmpdir(), 'tt-'));
  try {
    const f = join(dir, 'hi.pdf');
    writeFileSync(f, p);
    const r = spawnSync(process.execPath, ['tfind.js', 'Hi', f], { encoding: 'utf8' }).stdout;
    assert.match(r, /── content of page 1 \(4 0 obj\): "Hi" ──\nbreadcrumb \(innermost first\): text object \(BT … ET\) <- content 4 0 obj <- page 1\n/);
    assert.match(r, /\ntext "Hi"\nBT \/F2 12 Tf 72 700 Td "\\u0000\\u0001\\u0000\\u0002" Tj ET\n/);
    const x = spawnSync(process.execPath, ['tfind.js', 'XYZ', f], { encoding: 'utf8' }).stdout;
    assert.match(x, /── object stream 5 0 obj: 7 0 obj ──\nbreadcrumb \(innermost first\): 7 0 obj <- object stream 5 0 obj\n/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pdf: lossless on seeded random cuts, flips and copied runs', () => {
  const seeds = [makePdf(PDF_OBJS), makePdf(PDF_OBJS, { xrefStream: true }), makePdf(PDF_OBJS.filter(([n]) => n !== 2 && n !== 3), { xrefStream: true, packed: PDF_OBJS.filter(([n]) => n === 2 || n === 3), stm: 5 }), readFileSync('samples/sample.pdf')];
  let seed = 5;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const bits = ['(', ')', '<<', '>>', '<', '>', '[', ']', '/', '%', 'stream\n', 'endstream', 'endobj', '7 0 obj', 'xref\n0 2\n', 'trailer', 'startxref\n9', '%%EOF', '\\'];
  for (let n = 0; n < 1500; n++) {
    let b = Buffer.from(seeds[rnd(seeds.length)]);
    for (let k = 1 + rnd(4); k > 0; k--) {
      const r = rnd(10);
      const p = rnd(b.length + 1);
      if (r < 2) b = b.subarray(0, p);
      else if (r < 5 && b.length) b[Math.min(p, b.length - 1)] = rnd(256);
      else if (r < 8) b = Buffer.concat([b.subarray(0, p), Buffer.from(bits[rnd(bits.length)], 'latin1'), b.subarray(p)]);
      else { const q = rnd(b.length + 1); b = Buffer.concat([b.subarray(0, p), b.subarray(q, q + rnd(80))]); }
    }
    const s = b.toString('latin1');
    assert.equal(tokenizeAs(s, 'pdf').reconstruct(), s, b.toString('hex'));
    reportView(s, 'pdf');
    outlineView(s, 'pdf', 99, { clike: true });
  }
});

test('qmd: CommonMark spec — every example lossless, block structure as pinned', () => {
  const rs = runSpec();
  assert.equal(rs.length, 652);
  assert.deepEqual(rs.filter((r) => !r.lossless).map((r) => r.example), []);
  // the differing examples are exactly KNOWN: a new one is a regression, a
  // known one that now matches must leave KNOWN
  assert.deepEqual(rs.filter((r) => !r.match).map((r) => r.example),
    Object.keys(KNOWN).map(Number).sort((a, b) => a - b));
});

for (const [name, fn] of later) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`); }
}

console.log(`\n── ${passed} passed, ${failed} failed ──`);
process.exit(failed ? 1 : 0);
