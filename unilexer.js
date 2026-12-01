// unilexer.js — the lexer consolidation: ONE scan pass, ONE uniform tape.
//
// The repo had grown three lexers (tokenizer.js, lexical-scanner.js,
// valuetape.js), each with its own copy of string/comment/regex
// classification. This module is the consolidation target: a single pass that
// emits one tape carrying BOTH layers —
//
//   * the value layer: every token (whitespace and comments included) indexes a
//     per-class value pool, dedup keyed to uniqueness (§13b);
//   * the structural layer: brackets additionally carry a partner link (jump)
//     and a depth, tolerant and non-faulting.
//
// THE ENCODING PREFERENCE, made load-bearing: **the tape's tag byte IS the
// printable ASCII mnemonic** from token-tags.js — not a parallel debug label.
// One byte per token, self-describing in any dump (§7's visual grammar):
//
//   brackets/punct   their literal ASCII        ( ) { } [ ] ; , . :
//   keywords         lowercase mnemonics whisper f=function r=return i=if …
//   literals         UPPERCASE initials shout    I=IDENT N=NUMBER D=DOUBLE
//                                                R=REGEX ('/' is division's);
//                    strings/templates carry their own delimiter: " ' `
//   operators        their own byte: single-char ops their literal ASCII,
//                    multi-char ops a 0x80+ block (OPS in token-tags;
//                    OP_LITERAL decodes byte → text — '&&' is 0x89)
//   comments         '#' when single-line; a comment that CONTAINS newlines
//                    keeps them inside and tags 0x11, rendered C(n)
//   whitespace       intra-line runs ' ' (0x20); each newline run is its OWN
//                    token (0x10) — no structural value, but a line SIGNAL.
//                    toPrintable() breaks lines where the source does
//
// The coarse class (for programmatic queries) is DERIVED from the tag byte via
// a 256-entry lookup — no second per-token column. Mnemonic for humans, class
// for machines, one byte for both.
//
// Scope: JS, JSON5 (accepts plain JSON), Rust, XML, HTML, Oracle SQL/PL-SQL,
// Python, YAML and Quarto qmd (block structure). sfdiff.js, defuse.js, tdump.js, tfind.js and tfreq.js ride this
// module; lexical-scanner.js (scan/validate — seams, cpp conditionals,
// provenance policy) is still a migration target.

import { readFileSync } from 'node:fs';
import { T, KEYWORDS, OPS, OP_LITERAL, OP_CONCAT, SQL_OP_ROLES } from './token-tags.js';
import { HTML_TABLE } from './lexical-scanner.js';   // the HTML rules: ONE source of truth

const TAG_IMPLIED = 0x7E;     // '~'  zero-width implied close (HTML optional end tag)

// ── classes (coarse, derived from the tag byte) ──────────────────────────────
const KLASS = {
  WS: 0, COMMENT: 1, STRING: 2, TEMPLATE: 3, REGEX: 4,
  NUMBER: 5, IDENT: 6, KEYWORD: 7, OP: 8, PUNCT: 9, BRACKET: 10,
  TAG: 11, TEXT: 12, DECL: 13,          // XML mode
  BUILTIN: 14,                          // SQL: well-known built-in functions —
                                        // the owner's split: actual KEYWORDS vs
                                        // builtins (NVL, SUBSTR, …). Too many
                                        // for per-item bytes (the §13e rule's
                                        // boundary case): one byte 'B', interned
                                        // pool carries which.
};
const KLASS_NAME = ['ws', 'comment', 'string', 'template', 'regex',
  'number', 'ident', 'keyword', 'op', 'punct', 'bracket',
  'tag', 'text', 'decl', 'builtin'];

const TAG_WS      = 0x20;     // ' '  intra-line whitespace (spaces/tabs)
const TAG_NL      = 0x10;     // newline token — no structural value, but a line
                              // SIGNAL (owner's byte choice; the token stands
                              // for a control character, so a control-range
                              // byte matches its nature)
const TAG_INDENT  = 0x0E;     // SO (shift out)  — INDENT: a line opened a level.
const TAG_DEDENT  = 0x0F;     // SI (shift in)   — DEDENT: a level closed.
                              // The indentation bracket family (Python, YAML).
                              // Zero-width tokens at the line's content start;
                              // control-range like TAG_NL (line-signal tokens).
                              // Python's real { } dict braces stay brackets —
                              // the family must not overload them (RATFOR
                              // refinement) — so the projection renders the
                              // digraphs ':{' and '}:' (the colon that
                              // introduces blocks, bookended outside).
const TAG_COMMENT = 0x23;     // '#'  comment without newlines (// or one-line /* */)
const TAG_COMMENT_ML = 0x11;  // multi-line comment — newlines stay INSIDE the
                              // token; renders as C(n), n = newlines contained
const T_EXTKW = 0xC3;         // imported/extended keyword (runtime CSV-sourced
                              // vocabulary) — ONE shared byte regardless of how
                              // many words the CSV lists; class IDENT (keywords,
                              // imported keywords, and identifiers are the same
                              // lexical shape, so they're interned into the
                              // SAME pool). The mnemonic shows a stable 'id{n}'
                              // (n = the word's position among the CSV's
                              // non-reused entries) instead of the byte itself —
                              // see loadKeywordCsv() below.

// tag byte → class, built once from token-tags
const TAG_CLASS = new Uint8Array(256).fill(KLASS.PUNCT);
TAG_CLASS[TAG_WS] = KLASS.WS;
TAG_CLASS[TAG_NL] = KLASS.WS;             // a ws-class token of its own
TAG_CLASS[TAG_COMMENT] = KLASS.COMMENT;
TAG_CLASS[TAG_COMMENT_ML] = KLASS.COMMENT;
TAG_CLASS[T.STRING] = KLASS.STRING;       // "  double-quoted
TAG_CLASS[T.STRING_SQ] = KLASS.STRING;    // '  single-quoted
TAG_CLASS[T.TEMPLATE] = KLASS.TEMPLATE;   // X
TAG_CLASS[T.REGEX] = KLASS.REGEX;         // R
TAG_CLASS[T.NUMBER] = KLASS.NUMBER;       // N
TAG_CLASS[T.DOUBLE] = KLASS.NUMBER;       // D
TAG_CLASS[T.IDENT] = KLASS.IDENT;         // I
for (const byte of KEYWORDS.values()) TAG_CLASS[byte] = KLASS.KEYWORD;
// Operators are directly encoded — every operator has its OWN tag byte.
// Single-char ops use their literal ASCII (token-tags freed '^' and '~' for
// this: catch → 'H', false → 'u'); multi-char ops use the 0x80+ block from
// the OPS table, decoded back to text by OP_LITERAL.
for (const ch of '!%&*+-/<=>?@^|~') TAG_CLASS[ch.charCodeAt(0)] = KLASS.OP;
for (const byte of OPS.values()) TAG_CLASS[byte] = KLASS.OP;   // multi-char ops, 0x80+
TAG_CLASS[OP_CONCAT] = KLASS.OP;
for (const b of [T.LPAREN, T.RPAREN, T.LBRACKET, T.RBRACKET, T.LBRACE, T.RBRACE]) {
  TAG_CLASS[b] = KLASS.BRACKET;
}

// Dedup policy (§13b): intern the limited vocabularies, store literals per
// occurrence — the waste is acceptable. XML tag NAMES are a limited vocabulary
// (interned — open and close share the pool slot, making the name match
// visible); text/decl content is mostly unique (per occurrence).
const INTERNED = new Set([KLASS.WS, KLASS.IDENT, KLASS.KEYWORD, KLASS.OP, KLASS.PUNCT, KLASS.BRACKET, KLASS.TAG, KLASS.BUILTIN]);

// ── XML mode: structural role over surface syntax ────────────────────────────
// The mnemonic projection uses the STRUCTURAL role, not the source characters:
// every open tag is `{`, every close tag is `}` — the universal bracket
// mnemonics — with the tag NAME as the pooled value. `<book>` → `{ tag#1 book`,
// `</book>` → `} tag#1 book` (same pool slot). Text content is `T`, comments
// `#`, declarations/PI/CDATA `!`. Attributes inside a tag tokenize as
// ident/op/string; `>` and `/>` are punct.
const TAG_CLASS_XML = new Uint8Array(256).fill(KLASS.PUNCT);
TAG_CLASS_XML[TAG_WS] = KLASS.WS;
TAG_CLASS_XML[TAG_NL] = KLASS.WS;
TAG_CLASS_XML[TAG_COMMENT] = KLASS.COMMENT;     // #
TAG_CLASS_XML[TAG_COMMENT_ML] = KLASS.COMMENT;  // C(n)
TAG_CLASS_XML[0x21] = KLASS.DECL;               // !  <?…?> <!…> <![CDATA[…]]>
TAG_CLASS_XML[0x7B] = KLASS.TAG;                // {  open tag
TAG_CLASS_XML[0x7D] = KLASS.TAG;                // }  close tag
TAG_CLASS_XML[0x2F] = KLASS.TAG;                // /  complete self-closing tag
TAG_CLASS_XML[0x7E] = KLASS.TAG;                // ~  implied close (HTML optional end tag)
TAG_CLASS_XML[0x54] = KLASS.TEXT;               // T  text content
TAG_CLASS_XML[T.STRING] = KLASS.STRING;         // "  attribute values
TAG_CLASS_XML[T.STRING_SQ] = KLASS.STRING;      // '  attribute values
TAG_CLASS_XML[T.IDENT] = KLASS.IDENT;           // I  attribute names
TAG_CLASS_XML[T.OP] = KLASS.OP;                 // =

// qmd rides the XML table plus zero-width table brackets: a pipe table is
// '[' rows ']', a row '[' cells ']' (never an XML byte — XML keeps '[' punct)
const TAG_CLASS_QMD = TAG_CLASS_XML.slice();
TAG_CLASS_QMD[0x5B] = KLASS.BRACKET;
TAG_CLASS_QMD[0x5D] = KLASS.BRACKET;

// ── SQL / PL-SQL mode ─────────────────────────────────────────────────────────
// PL/SQL's block keywords are the XML name-matched tag family wearing keyword
// clothes: IF / LOOP / CASE / BEGIN open as '{' with the KIND as the interned
// value, and END IF is ONE '}' token (two keywords, one closer, value 'if'),
// name-matched tolerantly to its opener. SQL has no brace family to collide
// with, so plain { } per the RATFOR rule — exactly like XML tags.
//
// The vocabulary split (owner's call): actual KEYWORDS (closed, the language)
// class 'keyword' byte 'k'; well-known BUILT-IN functions class 'builtin' byte
// 'B' — both interned, the pool says which. Per-keyword mnemonic bytes are the
// same deferred vocabulary exercise as Rust's.
//
// Dialects: one scanner, swappable word sets. Oracle implemented; mysql /
// mssql / postgres / duckdb are foreseen entries in SQL_DIALECTS (different
// keyword/builtin/quoting choices — e.g. mysql backtick identifiers, mssql
// [bracket] identifiers — land here, not in the scanner).
const TAG_CLASS_SQL = new Uint8Array(256).fill(KLASS.PUNCT);
TAG_CLASS_SQL[TAG_WS] = KLASS.WS;
TAG_CLASS_SQL[TAG_NL] = KLASS.WS;
TAG_CLASS_SQL[TAG_COMMENT] = KLASS.COMMENT;
TAG_CLASS_SQL[TAG_COMMENT_ML] = KLASS.COMMENT;
TAG_CLASS_SQL[0x7B] = KLASS.TAG;                // {  block opener (if/loop/case/begin)
TAG_CLASS_SQL[0x7D] = KLASS.TAG;                // }  END / END IF / END LOOP / END CASE
TAG_CLASS_SQL[0x6B] = KLASS.KEYWORD;            // k  keyword (generic byte; pool says which)
TAG_CLASS_SQL[0x42] = KLASS.BUILTIN;            // B  built-in function
TAG_CLASS_SQL[T.STRING_SQ] = KLASS.STRING;      // '  string ('' doubles as the escape)
TAG_CLASS_SQL[T.IDENT] = KLASS.IDENT;           // I  identifier (incl. "Quoted" ones)
TAG_CLASS_SQL[T.NUMBER] = KLASS.NUMBER;
TAG_CLASS_SQL[T.DOUBLE] = KLASS.NUMBER;
for (const ch of '!%&*+-/<=>?@^|~') TAG_CLASS_SQL[ch.charCodeAt(0)] = KLASS.OP;
for (const byte of OPS.values()) TAG_CLASS_SQL[byte] = KLASS.OP;
TAG_CLASS_SQL[OP_CONCAT] = KLASS.OP;
for (const b of [T.LPAREN, T.RPAREN, T.LBRACKET, T.RBRACKET]) TAG_CLASS_SQL[b] = KLASS.BRACKET;

// Python rides the JS class table (same keyword/literal/op bytes) plus the
// indent family.
const TAG_CLASS_PY = TAG_CLASS.slice();
TAG_CLASS_PY[TAG_INDENT] = KLASS.TAG;
TAG_CLASS_PY[TAG_DEDENT] = KLASS.TAG;

// YAML: indent family + per-language byte choices — '|' and '>' are STRING
// bytes here (a block scalar is a string whose delimiter is its indicator);
// '!' is the DECL byte ('---' / '...' document markers).
const TAG_CLASS_YAML = new Uint8Array(256).fill(KLASS.PUNCT);
TAG_CLASS_YAML[TAG_WS] = KLASS.WS;
TAG_CLASS_YAML[TAG_NL] = KLASS.WS;
TAG_CLASS_YAML[TAG_COMMENT] = KLASS.COMMENT;
TAG_CLASS_YAML[TAG_COMMENT_ML] = KLASS.COMMENT;
TAG_CLASS_YAML[TAG_INDENT] = KLASS.TAG;
TAG_CLASS_YAML[TAG_DEDENT] = KLASS.TAG;
TAG_CLASS_YAML[0x22] = KLASS.STRING;            // "double"
TAG_CLASS_YAML[0x27] = KLASS.STRING;            // 'single' ('' doubles)
TAG_CLASS_YAML[0x7C] = KLASS.STRING;            // |  literal block scalar
TAG_CLASS_YAML[0x3E] = KLASS.STRING;            // >  folded block scalar
TAG_CLASS_YAML[0x21] = KLASS.DECL;              // !  --- / ... document markers
TAG_CLASS_YAML[T.IDENT] = KLASS.IDENT;
TAG_CLASS_YAML[T.NUMBER] = KLASS.NUMBER;
TAG_CLASS_YAML[T.DOUBLE] = KLASS.NUMBER;
for (const b of [T.LPAREN, T.RPAREN, T.LBRACKET, T.RBRACKET, T.LBRACE, T.RBRACE]) {
  TAG_CLASS_YAML[b] = KLASS.BRACKET;            // flow style [a, b] {k: v}
}

// End offset of an XML `<?…>` / `<!…>` declaration starting at i: the first '>'
// outside quotes — except that a `<!DOCTYPE … [ … ]>` internal subset is opaque.
// Its own markup declarations (`<!ENTITY …>`, comments, PIs) carry '>' bytes
// that do not end the DOCTYPE (issue #48). Tolerant: unterminated → EOF.
// Same rule as xmlDeclEnd in lexical-scanner.js.
function xmlDeclEnd(src, i) {
  const len = src.length;
  const isDoctype = src.slice(i, i + 9).toUpperCase() === '<!DOCTYPE';
  let j = i + 2;
  let q = 0;
  let inSubset = false;
  while (j < len) {
    const c = src.charCodeAt(j);
    if (q) { if (c === q) q = 0; j++; continue; }
    if (c === 0x22 || c === 0x27) { q = c; j++; continue; }       // " or '
    if (inSubset) {
      if (src.startsWith('<!--', j)) {
        const k = src.indexOf('-->', j + 4);
        if (k < 0) return len;
        j = k + 3; continue;
      }
      if (src.startsWith('<?', j)) {
        const k = src.indexOf('?>', j + 2);
        if (k < 0) return len;
        j = k + 2; continue;
      }
      if (c === 0x5D) inSubset = false;                              // ']'
      j++; continue;
    }
    if (c === 0x5B && isDoctype) { inSubset = true; j++; continue; } // '['
    if (c === 0x3E) return j + 1;                                    // '>'
    j++;
  }
  return len;
}

// Runtime-loaded keyword vocabulary: the CSV is the source of truth, so
// adding a keyword is a one-line edit to a data file, never a code change.
// One word per line; blank lines and '#'-prefixed comment lines are ignored.
// Resolved relative to THIS file (not the caller's cwd) — the same
// harvest.js precedent of deriving a table from an external source.
function loadKeywordCsv(relPath) {
  const text = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

// Every CSV word with no reuse candidate (see each language's REUSE map
// below) shares ONE tag byte (T_EXTKW, class IDENT — a keyword and an
// identifier are the same lexical shape) rather than a byte per word; what
// word it IS comes from the interned pool, exactly like a plain identifier.
// The mnemonic label is this word's STABLE position among the CSV's
// non-reused entries — appending word #87 is just 'id87'; it never
// renumbers id1..id86 (append, don't insert, to keep ids stable across
// edits). Since disambiguation is entirely by lexeme + THIS index (never by
// byte value), the byte and any given id number MAY overlap harmlessly
// across languages — Rust's id7 and Python's id7 are unrelated, each
// resolved only against its own CSV and never compared.
function buildExtkwIndex(words, reuseMap) {
  const index = new Map();
  let nextId = 1;
  for (const w of words) {
    if (reuseMap.has(w) || index.has(w)) continue;
    index.set(w, nextId++);
  }
  return index;
}
TAG_CLASS[T_EXTKW] = KLASS.IDENT;
TAG_CLASS_PY[T_EXTKW] = KLASS.IDENT;
TAG_CLASS_SQL[T_EXTKW] = KLASS.IDENT;

// Python keywords: same lexeme AND role as JS reuse the JS byte; role-
// grounded reuse where the SPELLING differs but the role matches (def/del/
// raise); one genuine free-letter fit left after Rust claimed mut/pub/struct
// (global -> 'g'). Everything else Python-only (and/or/not/is/from/with/
// lambda/nonlocal/assert/elif/except/pass/as) is runtime-loaded from
// python-keywords.csv — the "no free letter left" tier that used to mean
// hunting for a fresh block byte per word now means nothing at all: it's
// just another line in a CSV. Soft keywords (match/case) stay identifiers —
// Python's own analog of Rust's weak `union`.
const PY_KEYWORDS = new Map([
  // same lexeme, same byte as JS
  ...['if', 'else', 'for', 'while', 'return', 'class', 'import', 'in',
    'try', 'finally', 'continue', 'break', 'yield', 'await', 'async']
    .map((w) => [w, KEYWORDS.get(w)]),
  // role-grounded
  ['def', 0x66],     // the function role ('f')
  ['del', 0x64],     // the delete role ('d')
  ['raise', 0x68],   // the throw role ('h')
  ['True', 0x54], ['False', 0x75], ['None', 0x30],
  // last free-letter fit after Rust's mut/pub/struct
  ['global', 0x67],  // g
]);
for (const byte of PY_KEYWORDS.values()) TAG_CLASS_PY[byte] = KLASS.KEYWORD;
const PY_CSV_KEYWORDS = loadKeywordCsv('./python-keywords.csv');
const PY_EXTKW_INDEX = buildExtkwIndex(PY_CSV_KEYWORDS, PY_KEYWORDS);
const PY_EXTKW_SET = new Set(PY_CSV_KEYWORDS);

const SQL_ORACLE_KEYWORDS = loadKeywordCsv('./sql-keywords-oracle.csv');

// The only words worth an EXPLICIT reuse map are the ones with a genuinely
// C/JS-grounded byte (the core, kept in code, never CSV) — everything else,
// including words that happen to share a spelling with Python's or Rust's
// OWN csv-loaded vocabulary (and/or/not/is/with/raise/as/where/type), is
// just an ordinary SQL CSV word: each language resolves its own id
// independently, and that overlap across languages is fine (never
// auto-discovered from another table at runtime, so editing Python's or
// Rust's csv can't silently change SQL's assignments — the stability this
// is for).
const SQL_KEYWORD_REUSE = new Map([
  ['delete', KEYWORDS.get('delete')], ['null', KEYWORDS.get('null')],
  ['else', KEYWORDS.get('else')], ['function', KEYWORDS.get('function')],
  ['return', KEYWORDS.get('return')], ['while', KEYWORDS.get('while')],
  ['for', KEYWORDS.get('for')], ['in', KEYWORDS.get('in')],
  ['default', KEYWORDS.get('default')], ['true', KEYWORDS.get('true')],
  ['false', KEYWORDS.get('false')],
]);
for (const byte of SQL_KEYWORD_REUSE.values()) TAG_CLASS_SQL[byte] = KLASS.KEYWORD;
const SQL_EXTKW_INDEX = buildExtkwIndex(SQL_ORACLE_KEYWORDS, SQL_KEYWORD_REUSE);

const SQL_DIALECTS = {
  oracle: {
    // block structure: opener kinds; 'end' is handled specially (multi-word closer)
    openers: new Set(['if', 'loop', 'case', 'begin']),
    opRoles: SQL_OP_ROLES,   // spelling -> role byte (:= = <> != ^= ||)
    keywords: new Set(SQL_ORACLE_KEYWORDS),
    builtins: new Set([
      'nvl', 'nvl2', 'coalesce', 'decode', 'nullif', 'substr', 'instr',
      'length', 'upper', 'lower', 'initcap', 'trim', 'ltrim', 'rtrim', 'lpad',
      'rpad', 'replace', 'translate', 'concat', 'chr', 'ascii', 'to_date',
      'to_char', 'to_number', 'to_timestamp', 'cast', 'sysdate', 'systimestamp',
      'current_date', 'extract', 'add_months', 'months_between', 'last_day',
      'next_day', 'trunc', 'round', 'ceil', 'floor', 'abs', 'mod', 'power',
      'sqrt', 'sign', 'greatest', 'least', 'count', 'sum', 'avg', 'min', 'max',
      'listagg', 'row_number', 'rank', 'dense_rank', 'lag', 'lead',
      'regexp_like', 'regexp_substr', 'regexp_replace', 'regexp_instr', 'user',
    ]),
  },
  // mysql: {...}  mssql: {...}  postgres: {...}  duckdb: {...}   ← foreseen
};

const CLOSE_OF = { [T.LPAREN]: T.RPAREN, [T.LBRACKET]: T.RBRACKET, [T.LBRACE]: T.RBRACE };
const IS_OPEN  = new Set([T.LPAREN, T.LBRACKET, T.LBRACE]);

const REGEX_PRECEDING_KW = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'do', 'else', 'yield', 'await', 'throw', 'case',
]);
const OP_CHARS = new Set(['=', '!', '<', '>', '&', '|', '^', '~', '+', '-', '*', '%', '/', '?', '@']);

// U+FEFF (a UTF-8 BOM as decoded by readFileSync) is whitespace here — it
// would otherwise glue onto the first identifier of a Windows-saved file.
function isWs(c)         { return c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D || c === 0xFEFF; }
function isDigit(c)      { return c >= 0x30 && c <= 0x39; }
function isIdentStart(c) { return (c >= 0x61 && c <= 0x7A) || (c >= 0x41 && c <= 0x5A) || c === 0x5F || c === 0x24 || (c > 127 && c !== 0xFEFF); }
function isIdentPart(c)  { return isIdentStart(c) || isDigit(c); }

// Per-language scan options — the lexical-table idea (§2) arriving at the
// unified lexer: ONE scan loop, hooks per language, never a third copy of it.
const JS_OPTS = {
  keywords: KEYWORDS,    // lexeme → mnemonic byte (closed vocabulary)
  regex: true,           // /…/ literals via the prevValue gate
  templates: true,       // `…` literals
  charLifetimes: false,  // Rust ' handling (char literal vs lifetime)
  rawStrings: false,     // Rust r#"…"# (parameterised end) + r#ident
  nestedComments: false, // Rust /* /* */ */ — depth counter, not a flag
  bigint: true,          // 123n BigInt suffix (JS only)
};

// Rust keywords, same 13e allocation rule as everywhere else — byte-per-role,
// never overload — worked in two tiers now (the third moved to a CSV):
//   1. same lexeme AND same role as JS: reuse the JS byte outright (else,
//      false, for, if, in, let, return, true, while, break, continue, const,
//      async, await — plus static/super/try/typeof/yield/of, whose Rust
//      meaning differs somewhat from JS's but the SPELLING is the mnemonic,
//      same call already made for Python's 'in'/'or'/etc).
//   2. different spelling, matching ROLE: fn -> the function role (same
//      byte as JS's KW_FUNCTION AND Python's def — 'f' is the function
//      mnemonic across all three); self -> the receiver role (JS's KW_THIS);
//      three genuine free-letter fits (mut/pub/struct — the alphabet is
//      otherwise fully claimed by JS's own keyword table).
// Everything else Rust-only (as/crate/dyn/enum/extern/impl/loop/match/mod/
// move/ref/Self/trait/type/use/where) is runtime-loaded from
// rust-keywords.csv — the "no free legible letter" tier that used to mean a
// hand-picked 0x80+ block byte per word is now just another CSV line;
// overlap with Python's or SQL's own csv-loaded ids is harmless (each
// resolves only against its own vocabulary).
// Left as plain IDENT on purpose: 'union' (a WEAK/contextual keyword — only
// special in one syntactic position, like Python's soft match/case) and the
// handful of reserved-for-future-use words that essentially never appear in
// real code (become, box, priv, unsized, abstract, final, override, macro).
const RUST_KEYWORDS = new Map([
  ...['else', 'false', 'for', 'if', 'in', 'let', 'return', 'static', 'super',
    'true', 'try', 'typeof', 'while', 'yield', 'async', 'await',
    'break', 'continue', 'const']
    .map((w) => [w, KEYWORDS.get(w)]),
  ['fn', KEYWORDS.get('function')],   // the function role
  ['self', KEYWORDS.get('this')],     // the receiver role
  ['mut', 0x6D], ['pub', 0x70], ['struct', 0x53],
]);
for (const byte of RUST_KEYWORDS.values()) TAG_CLASS[byte] = KLASS.KEYWORD;
const RUST_CSV_KEYWORDS = loadKeywordCsv('./rust-keywords.csv');
const RUST_EXTKW_INDEX = buildExtkwIndex(RUST_CSV_KEYWORDS, RUST_KEYWORDS);
const RUST_EXTKW_SET = new Set(RUST_CSV_KEYWORDS);

const RUST_OPTS = {
  keywords: RUST_KEYWORDS,
  extKeywords: RUST_EXTKW_SET,        // csv-loaded, no dedicated byte
  extKeywordIndex: RUST_EXTKW_INDEX,  // -> stable id{n} for the mnemonic
  regex: false,
  templates: false,
  charLifetimes: true,
  rawStrings: true,
  nestedComments: true,
  hashAttr: true,        // '#' of #[derive(…)] is the ANNOTATION role — byte
                         // '@' (the C/JS-ground glyph: decorators/annotations).
                         // Without this the bare '#' would take byte 0x23,
                         // which the class table reads as COMMENT.
};

// JSON5 is JS's tokenize() with everything narrowed, never widened: the ONLY
// bare words are true/false/null (reusing JS's own bytes — no third meaning
// for T/u/0); no regex, no templates, no Rust hooks. Everything JSON5 is
// MORE permissive about than strict JSON — single-quoted strings, hex ints,
// // and /* */ comments, unquoted identifier keys, trailing commas — tokenize()
// already accepts unconditionally, so a plain-JSON file tokenizes identically
// under this table: JSON is a subset, not a separate mode. A stricter table
// that FLAGS the JSON5-only relaxations (rather than silently accepting them)
// is future work — a validation pass over this same tape, not a new lexer.
const JSON5_KEYWORDS = new Map([
  ['true',  T.KW_TRUE],
  ['false', T.KW_FALSE],
  ['null',  T.KW_NULL],
]);

const JSON5_OPTS = {
  keywords: JSON5_KEYWORDS,
  regex: false,
  templates: false,      // JSON5 strings are " or ' — never `
  charLifetimes: false,
  rawStrings: false,
  nestedComments: false,
};

class UniLexer {
  // JSON5 mode (also accepts plain JSON — see JSON5_OPTS above): object/array
  // brackets are the same char-matched family as JS's { } [ ], ':' and ','
  // are already punct, strings/numbers/comments already tolerant enough.
  // Object keys carry NO distinct byte from string values — "is this a key"
  // is purely positional (first of a pair inside '{', followed by ':'), which
  // a breadth-first visitor reads straight off the tape without the lexer
  // needing to overload anything for it.
  tokenizeJson5(src) {
    return this.tokenize(src, JSON5_OPTS);
  }
  // Rust mode: the §2a parameterised-end row in running code — raw strings
  // r"…" / r#"…"# / r##"…"## (closer = '"' + the CAPTURED hash count, no
  // escapes), raw identifiers r#match, byte/C-string prefixes b"…" br#"…"#
  // c"…" cr#"…"#, char literals 'x' vs lifetimes 'a, nested block comments.
  tokenizeRust(src) {
    return this.tokenize(src, RUST_OPTS);
  }

  tokenize(src, opts = JS_OPTS) {
    const len = src.length;
    const tp = this._tape();
    const emit = (tag, lexeme, off, depth) => tp.emit(tag, TAG_CLASS[tag], lexeme, off, depth);
    const { link } = tp;

    const stack = [];   // open brackets: { idx, tag }
    let depth = 0;
    let prevValue = false;
    let i = 0;

    while (i < len) {
      const start = i;
      const c = src.charCodeAt(i);
      let tag;
      let end;

      if (isWs(c)) {
        let j = i + 1; while (j < len && isWs(src.charCodeAt(j))) j++;
        // newline segments are their OWN tokens (TAG_NL); intra-line runs stay TAG_WS
        this._emitWs(emit, src, i, j, depth);
        i = j; continue;
      } else if (c === 0x2F && src.charCodeAt(i + 1) === 0x2F) {            // //
        let j = i + 2; while (j < len && src.charCodeAt(j) !== 0x0A) j++;
        end = j; tag = TAG_COMMENT;                                          // newline excluded
      } else if (c === 0x2F && src.charCodeAt(i + 1) === 0x2A) {            // /*
        let j;
        if (opts.nestedComments) {
          // Rust/D: block comments NEST — a depth counter, not a flag (§2a)
          let d = 1; j = i + 2;
          while (j < len && d > 0) {
            if (src.charCodeAt(j) === 0x2F && src.charCodeAt(j + 1) === 0x2A) { d++; j += 2; }
            else if (src.charCodeAt(j) === 0x2A && src.charCodeAt(j + 1) === 0x2F) { d--; j += 2; }
            else j++;
          }
          end = j;
        } else {
          // the closer is searched from AFTER the opener: '/*/' must not close
          j = i + 2; while (j < len && !(src.charCodeAt(j) === 0x2A && src.charCodeAt(j + 1) === 0x2F)) j++;
          end = Math.min(j + 2, len);
        }
        // newlines INSIDE a comment belong to the comment (C(n)); without, '#'
        tag = src.slice(i, end).includes('\n') ? TAG_COMMENT_ML : TAG_COMMENT;
      } else if (opts.charLifetimes && c === 0x27) {                         // Rust '
        // 'x' / '\n' are char literals (tag '); 'a / 'static are lifetimes
        // (ident-class — they NAME something). Decided by bounded peek:
        // ident-start after the quote with no closing quote right after it.
        const r = this._charOrLifetime(src, i);
        end = r.end; tag = r.lifetime ? T.IDENT : T.STRING_SQ;
      } else if (c === 0x22 || c === 0x27) {                                 // " '
        end = this._str(src, i, c); tag = c;   // tagged with its own quote
      } else if (opts.templates && c === 0x60) {                             // `
        end = this._tmpl(src, i); tag = T.TEMPLATE;
      } else if (opts.regex && c === 0x2F && !prevValue && (end = this._regex(src, i)) !== -1) {
        tag = T.REGEX;
      } else if (isDigit(c) || (c === 0x2E && isDigit(src.charCodeAt(i + 1)))) {
        end = this._num(src, i, !!opts.bigint);
        const lex = src.slice(i, end);
        // N = integer (incl. 0x/0b/0o/BigInt), D = float (decimal point / exponent)
        tag = (/^0[xXbBoO]/.test(lex) || !/[.eE]/.test(lex)) ? T.NUMBER : T.DOUBLE;
      } else if (isIdentStart(c)) {
        let j = i + 1; while (j < len && isIdentPart(src.charCodeAt(j))) j++;
        const word = src.slice(i, j);
        // Rust raw strings / raw idents: the ident scan ALREADY stopped at the
        // '#' or '"', so the decision point needs no backtracking — a bounded
        // forward peek from here (the parameterised-end row of §2a).
        if (opts.rawStrings && (word === 'r' || word === 'b' || word === 'br' || word === 'c' || word === 'cr')) {
          const r = this._rawOpen(src, j, word);
          if (r) { end = r.end; tag = r.tag; }
          else { end = j; tag = opts.keywords.get(word) ?? (opts.extKeywords?.has(word) ? T_EXTKW : T.IDENT); }
        } else {
          end = j;
          tag = opts.keywords.get(word) ?? (opts.extKeywords?.has(word) ? T_EXTKW : T.IDENT);
        }
      } else if (TAG_CLASS[c] === KLASS.BRACKET) {
        end = i + 1; tag = c;
      } else if (c === 0x3B || c === 0x2C || c === 0x3A) {                   // ; , :
        end = i + 1; tag = c;
      } else if (c === 0x2E) {                                               // . (incl. ...)
        if (src.charCodeAt(i + 1) === 0x2E && src.charCodeAt(i + 2) === 0x2E) { end = i + 3; tag = OPS.get('...'); }
        else { end = i + 1; tag = T.DOT; }
      } else if (OP_CHARS.has(src[i])) {
        // every operator gets its OWN byte: longest match against the OPS
        // table (maximal munch per OPERATOR, not per run — 'a=+b' is '=' then
        // '+'). Multi-char ops take their 0x80+ byte; single chars their ASCII.
        let oplen = 1;
        for (const l of [4, 3, 2]) {
          if (i + l <= len && OPS.has(src.slice(i, i + l))) { oplen = l; break; }
        }
        end = i + oplen;
        // singles route through OPS too: '&' / '|' are the BITWISE roles and
        // live in the block now (0x26/0x7C carry logical && / ||)
        tag = OPS.get(src.slice(i, end)) ?? c;
      } else if (c === 0x23) {
        // 0x23 is the comment-role byte, so a '#' must never fall through to
        // the bare-punct branch below (it would read back as a COMMENT).
        if (opts.hashAttr) {
          // Rust attribute hash: the ANNOTATION role, ground glyph '@'
          end = i + 1; tag = 0x40;
        } else if (i === 0 && src.charCodeAt(1) === 0x21) {
          // JS hashbang '#!…' on the first line — a line comment
          let j = 2; while (j < len && src.charCodeAt(j) !== 0x0A) j++;
          end = j; tag = TAG_COMMENT;
        } else {
          // JS private name '#x' — it NAMES something: one identifier token
          // (distinct from 'x' in the pool, as it is in the language)
          let j = i + 1; while (j < len && isIdentPart(src.charCodeAt(j))) j++;
          end = j; tag = T.IDENT;
        }
      } else {
        end = i + 1; tag = c < 128 ? c : T.OP;   // bare ASCII punct keeps its own byte
      }

      const lexeme = src.slice(start, end);
      const klass = TAG_CLASS[tag];

      // structural layer: brackets get depth + tolerant partner links
      let idx;
      if (klass === KLASS.BRACKET) {
        if (IS_OPEN.has(tag)) {
          idx = emit(tag, lexeme, start, depth);
          stack.push({ idx, tag });
          depth++;
        } else {
          depth = depth > 0 ? depth - 1 : 0;
          idx = emit(tag, lexeme, start, depth);
          const top = stack[stack.length - 1];
          if (top && CLOSE_OF[top.tag] === tag) {
            stack.pop();
            link(top.idx, idx);
          }
          // mismatch / orphan: link stays -1 — tolerant, reported via repairMap
        }
      } else {
        emit(tag, lexeme, start, depth);
      }

      // regex gate: trivia is transparent, keywords mostly end value position
      if (klass === KLASS.WS || klass === KLASS.COMMENT) { /* keep prevValue */ }
      else if (klass === KLASS.KEYWORD) prevValue = !REGEX_PRECEDING_KW.has(lexeme);
      else if (klass === KLASS.BRACKET) prevValue = (tag === T.RPAREN || tag === T.RBRACKET);
      else if (klass === KLASS.OP || klass === KLASS.PUNCT) prevValue = false;
      else prevValue = true;

      i = end;
    }

    return tp.finish(this, src, TAG_CLASS, false, opts.extKeywordIndex);
  }

  // ── XML mode — same uniform tape, structural-role mnemonics ───────────────
  // Open tag token = `<name` (byte '{', value = interned NAME); close tag =
  // `</name` (byte '}', same name pool). Inside a tag, attributes tokenize as
  // ident/op/string and '>' / '/>' as punct. Outside, text runs are one TEXT
  // token (whitespace-only runs are WS). Tag pairs are name-matched onto the
  // link array, tolerantly (no fault on improper nesting or orphans).
  //
  // HTML mode (tokenizeHtml) adds the HTML_TABLE rules shared with
  // lexical-scanner.js: names fold to lower case (the pooled value; rawOf
  // still reads the source span), void elements (<br>, <img>) are complete
  // '/' tokens, optional end tags (<p>, <li>, <td>, …) are ended by a
  // ZERO-WIDTH implied-close token '~' (never a fabricated '</p>'), and the
  // content of raw-text elements (<script>, <style>, <textarea>, <title>)
  // is one TEXT token — a '<' inside a script is not a tag.
  tokenizeXml(src, opts = {}) {
    const len = src.length;
    const tp = this._tape();
    const { emit, link } = tp;

    const isNameChar = (c) => (c >= 0x61 && c <= 0x7A) || (c >= 0x41 && c <= 0x5A) ||
      (c >= 0x30 && c <= 0x39) || c === 0x2D || c === 0x5F || c === 0x3A || c === 0x2E;

    const html = !!opts.html;
    const fold = html ? (s) => s.toLowerCase() : (s) => s;
    const voids = html ? HTML_TABLE.voidElements : null;
    const optEnd = html ? HTML_TABLE.optionalEnd : null;
    const rawText = html ? HTML_TABLE.rawTextElements : null;
    const phrasing = html ? HTML_TABLE.phrasingElements : null;
    const byContent = html ? HTML_TABLE.endedByContent : null;

    const stack = [];   // open tags: { idx, name }
    let depth = 0;
    let inTag = false;
    let curVoid = false;     // inside the attributes of a void element's tag
    let rawUntil = null;     // raw-text element whose content follows this tag
    let i = 0;

    const impliedClose = (entry, at) => {
      depth = depth > 0 ? depth - 1 : 0;
      const idx = emit(TAG_IMPLIED, KLASS.TAG, entry.name, at, depth);
      link(entry.idx, idx);
    };
    // A start tag ends the optional-end elements it may legally follow —
    // searched through the optional-end and inline (phrasing) elements on top
    // of the stack, so <p><b>x<div> ends the <b> and the <p> (same rule as
    // lexical-scanner's _scanXml, which also reports the inline one).
    const impliedByStart = (name, at) => {
      if (!optEnd) return;
      let target = -1;
      for (let s = stack.length - 1; s >= 0; s--) {
        const closers = optEnd.get(stack[s].name);
        const allowed = byContent.get(stack[s].name);
        if (closers) { if (closers.has(name) || (allowed && !allowed.has(name))) target = s; continue; }
        if (!phrasing.has(stack[s].name)) break;
      }
      while (target !== -1 && stack.length > target) impliedClose(stack.pop(), at);
    };
    // Text that is not whitespace ends a content-ended element (<head>,
    // <colgroup>) on top of the stack — same rule as lexical-scanner.
    const endsOnText = () => !!byContent && stack.length > 0 && byContent.has(stack[stack.length - 1].name);
    // After a raw-text element's start tag: everything up to its own close
    // tag is content (one TEXT token, or whitespace).
    const skipRawText = (from) => {
      const name = rawUntil;
      rawUntil = null;
      if (!name) return from;
      const re = new RegExp(`</${name}(?=[\\s/>]|$)`, 'ig');
      re.lastIndex = from;
      const m = re.exec(src);
      const end = m ? m.index : len;
      if (end > from) {
        if (/^\s+$/.test(src.slice(from, end))) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, from, end, depth);
        else emit(0x54, KLASS.TEXT, src.slice(from, end), from, depth);
      }
      return end;
    };

    while (i < len) {
      const start = i;
      const c = src.charCodeAt(i);

      if (!inTag) {
        if (c === 0x3C) {                                            // '<'
          if (src.startsWith('<!--', i)) {
            let j = i + 4; while (j < len && !src.startsWith('-->', j)) j++;
            j = Math.min(j + 3, len);
            const cmt = src.slice(start, j);
            emit(cmt.includes('\n') ? TAG_COMMENT_ML : TAG_COMMENT, KLASS.COMMENT, cmt, start, depth);
            i = j; continue;
          }
          if (src.startsWith('<![CDATA[', i)) {
            let j = i + 9; while (j < len && !src.startsWith(']]>', j)) j++;
            j = Math.min(j + 3, len);
            emit(0x21, KLASS.DECL, src.slice(start, j), start, depth);
            i = j; continue;
          }
          if (src.startsWith('<?', i) || src.startsWith('<!', i)) {
            const j = xmlDeclEnd(src, i);                            // tolerant: runs to EOF if unterminated
            emit(0x21, KLASS.DECL, src.slice(start, j), start, depth);
            i = j; continue;
          }
          const isClose = src.charCodeAt(i + 1) === 0x2F;            // '</'
          let j = i + (isClose ? 2 : 1);
          const nameStart = j;
          while (j < len && isNameChar(src.charCodeAt(j))) j++;
          const name = fold(src.slice(nameStart, j));
          if (!name) {                                               // bare '<' — punct
            if (endsOnText()) impliedClose(stack.pop(), start);
            emit(0x3C, KLASS.PUNCT, '<', start, depth);
            i++; continue;
          }
          if (!isClose) impliedByStart(name, start);                 // <li> ends an open <li>
          // attribute-less complete self-closing tag <br/> — ONE token, self-linked
          if (!isClose && src.charCodeAt(j) === 0x2F && src.charCodeAt(j + 1) === 0x3E) {
            const idx = emit(0x2F, KLASS.TAG, name, start, depth);   // '/'
            link(idx, idx);
            i = j + 2; continue;
          }
          if (isClose) {
            // tolerant name-match: nearest open with the same name
            let found = -1;
            for (let s = stack.length - 1; s >= 0; s--) {
              if (stack[s].name === name) { found = s; break; }
            }
            // HTML: optional-end elements still open inside it end here
            // (</ul> ends the last <li>) — implied, before the real close
            if (found !== -1 && optEnd) {
              for (let s = stack.length - 1; s > found; s--) {
                if (optEnd.has(stack[s].name)) impliedClose(stack.splice(s, 1)[0], start);
              }
            }
            depth = depth > 0 ? depth - 1 : 0;
            const idx = emit(0x7D, KLASS.TAG, name, start, depth);   // '}'
            if (found !== -1) {
              link(stack[found].idx, idx);
              stack.splice(found, 1);
            }
          } else if (voids && voids.has(name)) {
            // HTML void element <br> / <img src=…> — complete on its own:
            // the same self-linked '/' token as an XML <br/>
            const idx = emit(0x2F, KLASS.TAG, name, start, depth);   // '/'
            link(idx, idx);
            curVoid = true;
          } else {
            const idx = emit(0x7B, KLASS.TAG, name, start, depth);   // '{'
            stack.push({ idx, name });
            depth++;
            if (rawText && rawText.has(name)) rawUntil = name;
          }
          // '>' directly after the name (no attributes): the closing separator
          // belongs to the tag — <catalog> is ONE token. The token's span
          // includes the '>' (rawOf reads spans), so losslessness holds.
          if (src.charCodeAt(j) === 0x3E) { curVoid = false; i = skipRawText(j + 1); continue; }
          i = j; inTag = true; continue;
        }
        // text run up to the next '<'; whitespace-only runs split into
        // newline/intra-line tokens like everywhere else
        let j = i; while (j < len && src.charCodeAt(j) !== 0x3C) j++;
        const run = src.slice(start, j);
        if (/^\s+$/.test(run)) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, start, j, depth);
        else if (endsOnText()) {
          // leading whitespace stays inside; the element ends at the text
          const k = start + run.search(/\S/);
          if (k > start) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, start, k, depth);
          impliedClose(stack.pop(), k);
          emit(0x54, KLASS.TEXT, src.slice(k, j), k, depth);
        } else emit(0x54, KLASS.TEXT, run, start, depth);            // 'T'
        i = j; continue;
      }

      // inside a tag: attributes until '>' or '/>'
      if (c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D) {
        let j = i + 1; while (j < len && /\s/.test(src[j])) j++;
        this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, start, j, depth);
        i = j; continue;
      }
      if (c === 0x22 || c === 0x27) {                                // attr value
        let j = i + 1; while (j < len && src.charCodeAt(j) !== c) j++;
        j = Math.min(j + 1, len);
        emit(c, KLASS.STRING, src.slice(start, j), start, depth);   // its own quote
        i = j; continue;
      }
      if (c === 0x3E) {                                              // '>'
        emit(0x3E, KLASS.PUNCT, '>', start, depth);
        inTag = false; curVoid = false;
        i = skipRawText(i + 1); continue;
      }
      if (c === 0x2F && src.charCodeAt(i + 1) === 0x3E) {            // '/>' self-close
        if (curVoid) {                                               // <img …/>: already complete
          emit(0x3E, KLASS.PUNCT, '/>', start, depth);
          i += 2; inTag = false; curVoid = false; continue;
        }
        depth = depth > 0 ? depth - 1 : 0;
        const idx = emit(0x3E, KLASS.PUNCT, '/>', start, depth);
        const top = stack.pop();
        if (top) link(top.idx, idx);
        rawUntil = null;                                             // <script/> has no content
        i += 2; inTag = false; continue;
      }
      if (isNameChar(c)) {                                           // attr name
        let j = i + 1; while (j < len && isNameChar(src.charCodeAt(j))) j++;
        emit(T.IDENT, KLASS.IDENT, src.slice(start, j), start, depth);
        i = j; continue;
      }
      if (c === 0x3D) { emit(T.OP, KLASS.OP, '=', start, depth); i++; continue; }
      emit(c < 128 ? c : T.OP, KLASS.PUNCT, src[i], start, depth);
      i++;
    }

    // End of input ends every optional-end element still open (</body>,
    // </html>, a trailing </li> …) — zero-width, at EOF.
    if (optEnd) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (optEnd.has(stack[s].name)) impliedClose(stack.splice(s, 1)[0], len);
      }
    }

    return tp.finish(this, src, TAG_CLASS_XML, true);
  }

  tokenizeHtml(src) {
    return this.tokenizeXml(src, { html: true });
  }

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
  tokenizeQmd(src) {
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

  // ── iCalendar / vCard mode (RFC 5545 / 6350) ──────────────────────────────
  // Content lines: NAME *(;PARAM=value[,value]) : value, ended by CRLF. A
  // line longer than 75 octets is FOLDED: CRLF plus one space or tab
  // continues it, anywhere — mid-word, mid-name. BEGIN:X / END:X are a
  // component's open/close tags (`VEVENT {` … `}`, named and linked; an END
  // that matches nothing is an orphan, components left open are unclosed —
  // the same findings as XML). A property is an element too: its name a
  // tag spanning the name, its parameters attributes (IDENT = STRING, ';'
  // ',' punct), ':' punct, the value TEXT, closed '~' at the end of its
  // logical line. A fold stays inside the token it falls in, so the tape is
  // lossless; views unfold. Findings beyond balance: LF-only line ends, a
  // fold that splits a character (U+FFFD at the fold: the folder cut a
  // UTF-8 sequence), UTF-8 that was read as Latin-1 upstream ('Ã«' for
  // 'ë'), a line without ':'.
  tokenizeIcs(src) {
    const tp = this._tape();
    const { emit, link } = tp;
    const len = src.length;
    const found = [];
    const stack = [];       // open components: { idx, name }
    let depth = 0;
    const ws = (a, b) => { if (b > a) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, a, b, depth); };
    const unfold = (s) => s.replace(/\r?\n[ \t]/g, '');
    // a fold at k (CRLF or LF, then one space or tab): its length, else 0
    const foldAt = (k) => {
      if (src[k] === '\r' && src[k + 1] === '\n' && (src[k + 2] === ' ' || src[k + 2] === '\t')) return 3;
      if (src[k] === '\n' && (src[k + 1] === ' ' || src[k + 1] === '\t')) return 2;
      return 0;
    };
    // [k, le) up to the first of stops, stepping over folds
    const scanTo = (k, le, stops) => {
      while (k < le && !stops.includes(src[k])) k += foldAt(k) || 1;
      return k;
    };
    const bad = (at, s) => found.push({ kind: 'bad-content-line', char: unfold(s).slice(0, 30), offset: at });

    const contentLine = (ls, le) => {
      let k = scanTo(ls, le, ';:');
      if (k >= le) {                                             // no ':' — not a content line
        emit(0x54, KLASS.TEXT, src.slice(ls, le), ls, depth);
        bad(ls, src.slice(ls, le));
        return;
      }
      const name = unfold(src.slice(ls, k));
      const up = name.toUpperCase();
      if ((up === 'BEGIN' || up === 'END') && src[k] === ':') {
        const comp = unfold(src.slice(k + 1, le)).trim();
        if (up === 'BEGIN') {                                    // spans the whole line
          const idx = emit(0x7B, KLASS.TAG, comp, ls, depth);
          stack.push({ idx, name: comp.toUpperCase() });
          depth++;
          return;
        }
        let s = stack.length - 1;
        while (s >= 0 && stack[s].name !== comp.toUpperCase()) s--;
        if (s < 0) { emit(0x7D, KLASS.TAG, comp, ls, depth); return; }   // orphan END
        const open = stack[s];
        stack.length = s;                                        // what it skips stays unclosed
        depth = s;
        link(open.idx, emit(0x7D, KLASS.TAG, comp, ls, depth));
        return;
      }
      const idx = emit(0x7B, KLASS.TAG, name, ls, depth);        // the property: name
      depth++;
      while (src[k] === ';') {                                   // ;PARAM=v1,"v 2"
        emit(0x3B, KLASS.PUNCT, ';', k, depth);
        let a = ++k;
        k = scanTo(k, le, '=;:');
        if (k > a) emit(T.IDENT, KLASS.IDENT, src.slice(a, k), a, depth);
        if (src[k] !== '=') continue;
        emit(T.OP, KLASS.OP, '=', k, depth);
        k++;
        for (;;) {
          a = k;
          if (src[k] === '"') { k = src.indexOf('"', k + 1); k = k === -1 || k >= le ? le : k + 1; }
          else k = scanTo(k, le, ',;:');
          if (k > a) emit(T.STRING, KLASS.STRING, src.slice(a, k), a, depth);
          if (src[k] !== ',') break;
          emit(0x2C, KLASS.PUNCT, ',', k, depth);
          k++;
        }
      }
      if (src[k] === ':') { emit(0x3A, KLASS.PUNCT, ':', k, depth); k++; }
      else bad(ls, src.slice(ls, le));
      if (k < le) emit(0x54, KLASS.TEXT, src.slice(k, le), k, depth);
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, name, le, depth));
    };

    let i = 0;
    while (i < len) {
      // the logical line [i, le): physical lines joined at their folds
      let le = i;
      for (;;) {
        while (le < len && src[le] !== '\r' && src[le] !== '\n') le++;
        const f = foldAt(le);
        if (!f) break;
        le += f;
      }
      if (le > i) contentLine(i, le);
      let j = le;
      while (j < len && (src[j] === '\r' || src[j] === '\n')) j++;
      ws(le, j);
      if (j === le) j++;                                         // never stall
      i = j;
    }

    // RFC 5545 line ends are CRLF: LF-only ones are one finding, counted
    let lf = 0;
    let lfAt = -1;
    for (let k = src.indexOf('\n'); k !== -1; k = src.indexOf('\n', k + 1)) {
      if (src[k - 1] !== '\r') { lf++; if (lfAt < 0) lfAt = k; }
    }
    if (lf) found.push({ kind: 'lf-line-ends', char: `${lf}`, offset: lfAt });
    // a fold through a multi-byte character decodes as U+FFFD beside it
    for (const m of src.matchAll(/�+\r?\n[ \t]|\r?\n[ \t]�/g)) found.push({ kind: 'fold-splits-char', offset: m.index });
    // UTF-8 read as Latin-1/Windows-1252 somewhere upstream: 'ë' became 'Ã«'
    for (const m of src.matchAll(/[ÂÃ][\u0080-¿]/g)) found.push({ kind: 'utf8-as-latin1', char: m[0], offset: m.index });

    const r = tp.finish(this, src, TAG_CLASS_XML, true);
    const balance = r.repairMap;
    r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    return r;
  }

  // ── MIME email mode (RFC 5322, 2045–2049) ─────────────────────────────────
  // An entity (the message, or a part) is header fields, a blank line, a
  // body. A header field is an element like an ics property — its name a
  // tag, ':' punct, the value TEXT (folds — a line break before a space or
  // tab — stay inside it), closed '~' at the end of its logical line. The
  // body is an element named by its content type (`text/plain`, default
  // when there is no Content-Type) holding the body as one TEXT, except:
  //   multipart/*   its `boundary=` parameter declares the delimiter lines:
  //                 `--b` opens a part (`part ~ … ~`, ended by the next
  //                 delimiter), `--b--` closes the multipart (`multipart/
  //                 mixed { … }`, a real closer in the source). Preamble and
  //                 epilogue are text. Parts nest, and an outer boundary's
  //                 delimiter ends an inner multipart left open (unclosed).
  //   message/rfc822  (not base64/QP-encoded): a forwarded mail, parsed as
  //                 an entity of its own.
  // An envelope 'From ' first line (mbox style) is text. Findings beyond
  // balance: a multipart without a boundary, one whose boundary never
  // appears, a header line that is not 'Name: value' (the body starts
  // there), lines over 998 octets (RFC 5322's limit; one finding, counted).
  tokenizeEml(src) {
    const tp = this._tape();
    const { emit, link } = tp;
    const len = src.length;
    const found = [];
    let depth = 0;
    const ws = (a, b) => { if (b > a) this._emitWs((tg, lx, of, d) => emit(tg, KLASS.WS, lx, of, d), src, a, b, depth); };
    const text = (a, b) => {                                     // leading blank lines are layout
      if (b <= a) return;
      const s = a + /^\s*/.exec(src.slice(a, b))[0].length;
      ws(a, s);
      if (s < b) emit(0x54, KLASS.TEXT, src.slice(s, b), s, depth);
    };
    // the physical line at p: ce = end of its content, next = after its break
    const lineAt = (p) => {
      const nl = src.indexOf('\n', p);
      if (nl === -1) return { ce: len, next: len };
      return { ce: nl > p && src[nl - 1] === '\r' ? nl - 1 : nl, next: nl + 1 };
    };
    // a delimiter line of an open boundary at p (innermost first)
    const delimAt = (p, open) => {
      if (src[p] !== '-' || src[p + 1] !== '-') return null;
      const { ce, next } = lineAt(p);
      const line = src.slice(p + 2, ce);
      for (let k = open.length - 1; k >= 0; k--) {
        if (!line.startsWith(open[k])) continue;
        const rest = line.slice(open[k].length);
        if (/^[ \t]*$/.test(rest)) return { k, close: false, at: p, ce, next };
        if (/^--[ \t]*$/.test(rest)) return { k, close: true, at: p, ce, next };
      }
      return null;
    };
    const nextDelim = (p, open, limit) => {                   // before limit only: an entity never reaches past its end
      if (!open.length) return null;
      for (let q = p; q < limit;) {
        const d = delimAt(q, open);
        if (d) return d;
        const nl = src.indexOf('\n', q);
        if (nl === -1) break;
        q = nl + 1;
      }
      return null;
    };

    // header fields from p up to the blank line (or limit): what the entity is
    const headers = (p, limit) => {
      const info = { type: '', params: {}, cte: '', bodyAt: limit };
      while (p < limit) {
        let { ce, next } = lineAt(p);
        if (ce === p) { info.bodyAt = Math.min(next, limit); ws(p, info.bodyAt); return info; }   // the blank line
        while (next < limit && (src[next] === ' ' || src[next] === '\t')) ({ ce, next } = lineAt(next));
        const colon = src.indexOf(':', p);
        if (colon === -1 || colon > ce || !/^[!-9;-~]+$/.test(src.slice(p, colon))) {
          if (p === 0 && src.startsWith('From ', 0)) { text(0, ce); ws(ce, next); p = next; continue; }   // mbox envelope
          found.push({ kind: 'bad-header-line', char: src.slice(p, Math.min(ce, p + 30)), offset: p });
          info.bodyAt = p;                                       // no blank line: the body starts here
          return info;
        }
        const name = src.slice(p, colon);
        const idx = emit(0x7B, KLASS.TAG, name, p, depth);
        depth++;
        emit(0x3A, KLASS.PUNCT, ':', colon, depth);
        const vs = colon + 1 + /^[ \t]*/.exec(src.slice(colon + 1, ce))[0].length;
        ws(colon + 1, vs);
        if (ce > vs) emit(0x54, KLASS.TEXT, src.slice(vs, ce), vs, depth);
        depth--;
        link(idx, emit(TAG_IMPLIED, KLASS.TAG, name, ce, depth));
        ws(ce, Math.min(next, limit));
        const value = src.slice(vs, ce).replace(/\r?\n/g, '');
        const lname = name.toLowerCase();
        if (lname === 'content-type') {
          const m = /^\s*([^;\s]+)\s*([\s\S]*)$/.exec(value);
          if (m) {
            info.type = m[1].toLowerCase();
            for (const pm of m[2].matchAll(/;\s*([^=\s;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;\s]*)/g)) {
              info.params[pm[1].toLowerCase()] = pm[2].replace(/^"([\s\S]*)"$/, '$1');
            }
          }
        } else if (lname === 'content-transfer-encoding') info.cte = value.trim().toLowerCase();
        p = next;
      }
      return info;                                               // headers run to the entity's end
    };

    // an entity [p, limit): returns where it ends
    const entity = (p, open, limit) => {
      const h = headers(p, limit);
      const type = h.type || 'text/plain';
      const b = h.bodyAt;
      if (type.startsWith('multipart/')) {
        if (h.params.boundary) return multipart(b, type, h.params.boundary, open, limit);
        found.push({ kind: 'boundary-missing', char: type, offset: p });
      }
      const idx = emit(0x7B, KLASS.TAG, type, b, depth);         // zero-width: the body follows
      depth++;
      if (type === 'message/rfc822' && h.cte !== 'base64' && h.cte !== 'quoted-printable') entity(b, open, limit);
      else text(b, limit);
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, type, limit, depth));
      return limit;
    };

    const multipart = (b, type, bd, open, limit) => {
      const inner = [...open, bd];
      const ours = inner.length - 1;
      const idx = emit(0x7B, KLASS.TAG, type, b, depth);         // zero-width: preamble/parts follow
      depth++;
      let d = nextDelim(b, inner, limit);
      if (!d || d.k !== ours) found.push({ kind: 'boundary-unused', char: bd, offset: b });
      text(b, d ? d.at : limit);                                 // the preamble
      while (d && d.k === ours && !d.close) {
        const pIdx = emit(0x7B, KLASS.TAG, 'part', d.at, depth);  // spans its delimiter line
        ws(d.ce, d.next);
        depth++;
        const nd = nextDelim(d.next, inner, limit);
        const end = nd ? nd.at : limit;
        entity(d.next, inner, end);
        depth--;
        link(pIdx, emit(TAG_IMPLIED, KLASS.TAG, 'part', end, depth));
        d = nd;
      }
      depth--;
      if (d && d.k === ours && d.close) {                          // --b--: the multipart ends
        link(idx, emit(0x7D, KLASS.TAG, type, d.at, depth));
        ws(d.ce, d.next);
        const od = nextDelim(d.next, open, limit);
        const end = od ? od.at : limit;
        text(d.next, end);                                       // the epilogue
        return end;
      }
      return d ? d.at : limit;                                   // no close delimiter: unclosed
    };

    entity(0, [], len);

    let long = 0;
    let longAt = -1;
    for (let p = 0; p < len;) {
      const { ce, next } = lineAt(p);
      if (Buffer.byteLength(src.slice(p, ce)) > 998) { long++; if (longAt < 0) longAt = p; }
      p = next;
    }
    if (long) found.push({ kind: 'line-over-998-octets', char: `${long}`, offset: longAt });

    const r = tp.finish(this, src, TAG_CLASS_XML, true);
    const balance = r.repairMap;
    r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    return r;
  }

  // ── zip mode (PKWARE APPNOTE) — a binary format ──────────────────────────
  // The source is the file read as latin1: one char per byte, so offsets
  // are byte offsets and reconstruct() turned back into latin1 bytes is
  // the file. A zip says what it holds twice: each entry's LOCAL header
  // before its data, and the CENTRAL DIRECTORY at the end (one record per
  // entry, with the offset of its local header), found from the
  // end-of-central-directory record (EOCD) at the very end. On the tape:
  //   entry ~ … ~      the local header (tag), the name (STRING), extra
  //                    fields (punct), the data (one TEXT — compressed
  //                    bytes, opaque), a data descriptor (punct)
  //   directory { … }  its records as `file ~ … ~` (fixed part, name,
  //                    extra, comment), zip64 records as punct, closed by
  //                    the EOCD — a real closer, so an archive cut off
  //                    before it leaves the directory unclosed
  //   bytes no record accounts for — a self-extractor stub before the
  //   first entry, garbage between — are TEXT; the archive comment too.
  // Findings, from comparing the two views: a directory offset that is not
  // a local header, an entry the directory does not list, a name or size
  // that differs between the headers, an entry count that differs from the
  // EOCD's, leading or unaccounted bytes, bytes past the archive comment's
  // declared length, data cut off by the end of the file, no EOCD (a
  // truncated archive: entries and directory records are then found by
  // their signatures, the directory left unclosed), offsets short by a
  // prepended stub. Data is never decompressed here (tdump --report
  // checks CRCs).
  tokenizeZip(src) {
    const tp = this._tape();
    const { emit, link } = tp;
    const len = src.length;
    const found = [];
    const u16 = (p) => (p + 2 <= len ? src.charCodeAt(p) | (src.charCodeAt(p + 1) << 8) : 0);
    const u32 = (p) => (p + 4 <= len ? u16(p) + u16(p + 2) * 0x10000 : 0);
    const u64 = (p) => (p + 8 <= len ? u32(p) + u32(p + 4) * 0x100000000 : 0);
    const LOC = 'PK\x03\x04';
    const CEN = 'PK\x01\x02';
    const END = 'PK\x05\x06';
    const Z64END = 'PK\x06\x06';
    const Z64LOC = 'PK\x06\x07';
    const DESC = 'PK\x07\x08';
    const at = (p, s) => src.startsWith(s, p);
    const MAX32 = 0xFFFFFFFF;
    // zip64 extended information (extra id 0x0001): the 64-bit values of
    // the fields that are 0xFFFFFFFF, in this order
    const zip64Extra = (x, end, rec) => {
      while (x + 4 <= end) {
        const id = u16(x);
        const sz = u16(x + 2);
        if (id === 1) {
          let k = x + 4;
          for (const f of ['usize', 'csize', 'localOff']) if (f in rec && rec[f] === MAX32 && k + 8 <= x + 4 + sz) { rec[f] = u64(k); k += 8; }
          return;
        }
        x += 4 + sz;
      }
    };

    // the EOCD: the last one whose comment ends the file (else the last one)
    let eocd = -1;
    for (let p = len - 22; p >= Math.max(0, len - 22 - 0xFFFF); p--) {
      if (!at(p, END)) continue;
      if (eocd < 0) eocd = p;
      if (p + 22 + u16(p + 20) === len) { eocd = p; break; }
    }
    let cdOff;                                                   // from the end record, or found
    let count = 0;
    let z64 = -1;
    let z64loc = -1;
    let shift = 0;                                               // a prepended stub's length
    if (eocd >= 0) {
      count = u16(eocd + 10);
      let cdSize = u32(eocd + 12);
      cdOff = u32(eocd + 16);
      if (eocd >= 20 && at(eocd - 20, Z64LOC)) {
        z64loc = eocd - 20;
        const z = u64(z64loc + 8);
        if (at(z, Z64END)) { z64 = z; count = u64(z + 32); cdSize = u64(z + 40); cdOff = u64(z + 48); }
      }
      // a stub prepended without fixing the offsets (self-extractors):
      // they are then short by the stub's length
      const dirEnd = z64 >= 0 ? z64 : eocd;
      if (!at(cdOff, CEN) && cdSize > 0 && at(dirEnd - cdSize, CEN)) {
        shift = dirEnd - cdSize - cdOff;
        found.push({ kind: 'offsets-shifted', char: `${shift}`, offset: dirEnd - cdSize });
        cdOff = dirEnd - cdSize;
      }
    } else {
      // cut off before its end record: the directory is found by its first
      // record's signature and read as far as it goes (left unclosed)
      found.push({ kind: 'no-end-record', offset: len });
      cdOff = src.indexOf(CEN);
    }

    // the central directory's records
    const cen = [];
    const cenByOff = new Map();
    if (cdOff >= 0) {
      for (let q = cdOff; at(q, CEN) && q + 46 <= len;) {
        const nlen = u16(q + 28);
        const xlen = u16(q + 30);
        const clen = u16(q + 32);
        const rec = { at: q, end: Math.min(len, q + 46 + nlen + xlen + clen), nlen, xlen, clen, flags: u16(q + 8),
          method: u16(q + 10), crc: u32(q + 16), csize: u32(q + 20), usize: u32(q + 24), localOff: u32(q + 42),
          name: src.substr(q + 46, nlen) };
        zip64Extra(q + 46 + nlen, q + 46 + nlen + xlen, rec);
        if (shift > 0 && !at(rec.localOff, LOC) && at(rec.localOff + shift, LOC)) rec.localOff += shift;
        cen.push(rec);
        cenByOff.set(rec.localOff, rec);
        q = rec.end;
      }
      if (eocd >= 0 && cen.length !== count) found.push({ kind: 'entry-count-mismatch', char: `${cen.length} records, end record says ${count}`, offset: cdOff });
    }
    const dirStart = cdOff >= 0 && cdOff <= len ? cdOff : (eocd >= 0 ? eocd : len);

    // the bytes, front to back
    let depth = 0;
    const visited = new Set();
    const locals = [];
    const gap = (p, q, kind) => {
      if (q <= p) return;
      emit(0x54, KLASS.TEXT, src.slice(p, q), p, depth);
      if (kind) found.push({ kind, char: `${q - p} bytes`, offset: p });
    };
    // the next place something starts after p: a local header the
    // directory lists, the directory, or (with no directory) a signature
    const nextStart = (p) => {
      let n = dirStart > p ? dirStart : len;
      for (const r of cen) if (r.localOff > p && r.localOff < n) n = r.localOff;
      if (!cen.length) for (const sg of [LOC, CEN]) { const s = src.indexOf(sg, p + 1); if (s !== -1 && s < n) n = s; }
      return n;
    };
    const entry = (p) => {
      const nlen = u16(p + 26);
      const xlen = u16(p + 28);
      const flags = u16(p + 6);
      const rec = { flags, csize: u32(p + 18), usize: u32(p + 22) };
      zip64Extra(p + 30 + nlen, p + 30 + nlen + xlen, rec);
      const d = Math.min(len, p + 30 + nlen + xlen);
      const cd = cenByOff.get(p);
      let size = rec.csize;
      if ((flags & 8) || size === MAX32) {                      // sizes in the descriptor: from the
        const s = src.indexOf(DESC, d);                         // directory, else up to the descriptor
        size = cd ? cd.csize : (s !== -1 && s < nextStart(p) ? s : nextStart(p)) - d;   // or what follows
      }
      let e = d + Math.max(0, size);                             // never before its own header
      if (e > len) { found.push({ kind: 'data-cut-off', char: src.substr(p + 30, nlen), offset: p }); e = len; }
      let de = e;
      if (flags & 8 && e < len) {                              // the data descriptor
        const big = cd && (cd.csize >= MAX32 || cd.usize >= MAX32);
        de = Math.min(len, e + (at(e, DESC) ? 4 : 0) + (big ? 20 : 12));
      }
      const idx = emit(0x7B, KLASS.TAG, 'entry', p, depth);       // spans the 30-byte header
      depth++;
      if (nlen) emit(T.STRING, KLASS.STRING, src.slice(p + 30, Math.min(len, p + 30 + nlen)), p + 30, depth);
      if (xlen && p + 30 + nlen < len) emit(0x2B, KLASS.PUNCT, src.slice(p + 30 + nlen, d), p + 30 + nlen, depth);
      if (e > d) emit(0x54, KLASS.TEXT, src.slice(d, e), d, depth);
      if (de > e) emit(0x2B, KLASS.PUNCT, src.slice(e, de), e, depth);
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'entry', de, depth));
      visited.add(p);
      locals.push({ at: p, name: src.substr(p + 30, nlen), flags, crc: u32(p + 14), csize: rec.csize, usize: rec.usize, cd });
      return de;
    };
    const directory = (p) => {
      const idx = emit(0x7B, KLASS.TAG, 'directory', p, depth);   // zero-width: its records follow
      depth++;
      for (const r of cen) {
        if (r.at < p) continue;
        if (r.at > p) { gap(p, r.at, 'unaccounted-bytes'); }
        const f = emit(0x7B, KLASS.TAG, 'file', r.at, depth);    // spans the 46-byte fixed part
        depth++;
        const n0 = r.at + 46;
        if (r.nlen) emit(T.STRING, KLASS.STRING, src.slice(n0, Math.min(r.end, n0 + r.nlen)), n0, depth);
        if (r.xlen && n0 + r.nlen < r.end) emit(0x2B, KLASS.PUNCT, src.slice(n0 + r.nlen, Math.min(r.end, n0 + r.nlen + r.xlen)), n0 + r.nlen, depth);
        if (r.clen && n0 + r.nlen + r.xlen < r.end) emit(0x54, KLASS.TEXT, src.slice(n0 + r.nlen + r.xlen, r.end), n0 + r.nlen + r.xlen, depth);
        depth--;
        link(f, emit(TAG_IMPLIED, KLASS.TAG, 'file', r.end, depth));
        p = r.end;
      }
      if (z64 >= p) {                                            // zip64 end record and locator
        gap(p, z64, 'unaccounted-bytes');
        const z64end = Math.min(len, z64 + 12 + u64(z64 + 4));
        emit(0x2B, KLASS.PUNCT, src.slice(z64, z64end), z64, depth);
        p = z64end;
      }
      if (z64loc >= p) { gap(p, z64loc, 'unaccounted-bytes'); emit(0x2B, KLASS.PUNCT, src.slice(z64loc, z64loc + 20), z64loc, depth); p = z64loc + 20; }
      if (eocd < 0 || eocd < p) {                                // cut off: no end record, unclosed —
        gap(p, len, eocd < 0 ? 'record-cut-off' : 'unaccounted-bytes');   // the rest is a record cut
        depth--;                                                 // short (or the end record lies
        return { p: len, idx };                                  // inside a record before it)
      }
      depth--;
      if (eocd > p) { depth++; gap(p, eocd, 'unaccounted-bytes'); depth--; }
      link(idx, emit(0x7D, KLASS.TAG, 'directory', eocd, depth)); // the EOCD closes it
      const ce = Math.min(len, eocd + 22);
      const cEnd = Math.min(len, ce + u16(eocd + 20));
      if (cEnd > ce) emit(0x54, KLASS.TEXT, src.slice(ce, cEnd), ce, depth);   // the archive comment
      gap(cEnd, len, 'trailing-bytes');                          // past the comment's declared length
      return { p: len, idx };
    };

    let p = 0;
    let dirDone = false;
    while (p < len) {
      // the directory starts where it says or, when an entry's data ran
      // into it, where that entry ends (records before then are skipped)
      if (!dirDone && p >= dirStart) { p = directory(p).p; dirDone = true; continue; }
      if (at(p, LOC) && p + 30 <= len && (cenByOff.has(p) || !cen.length || p < dirStart)) { p = entry(p); continue; }
      const n = Math.max(p + 1, Math.min(nextStart(p), dirDone ? len : dirStart));
      gap(p, n, p === 0 ? 'leading-bytes' : 'unaccounted-bytes');
      p = n;
    }
    if (!dirDone && cen.length + (eocd >= 0 ? 1 : 0) > 0 && dirStart >= len) directory(len);

    // the two views compared
    for (const r of cen) if (!visited.has(r.localOff)) found.push({ kind: 'directory-offset-mismatch', char: r.name, offset: r.at });
    for (const l of locals) {
      if (!l.cd) { if (eocd >= 0) found.push({ kind: 'entry-not-in-directory', char: l.name, offset: l.at }); continue; }
      if (l.name !== l.cd.name) found.push({ kind: 'name-mismatch', char: `${l.name} / ${l.cd.name}`, offset: l.at });
      else if (!(l.flags & 8) && (l.csize !== l.cd.csize || l.usize !== l.cd.usize || l.crc !== l.cd.crc)) found.push({ kind: 'header-mismatch', char: l.name, offset: l.at });
    }

    const r = tp.finish(this, src, TAG_CLASS_XML, true);
    const balance = r.repairMap;
    r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    return r;
  }

  // ── jpeg / tiff — images and their EXIF, read as bytes (latin1) ───────────
  // A JPEG is a chain of marker segments: 0xFF, a code, and (all but the
  // standalone markers) a 16-bit big-endian length counting itself, then
  // the payload.
  //   image { … }      SOI opens it, EOI closes it (an image cut off before
  //                    its EOI is left unclosed)
  //   DQT ~ … ~        a segment, named for its marker (SOF0, DHT, APP1,
  //                    COM, …): the tag spans the marker and the length,
  //                    then the payload as TEXT — an APPn's identifier
  //                    ("Exif", "JFIF", "ICC_PROFILE", XMP's namespace) a
  //                    STRING before it; SOS also holds the entropy-coded
  //                    scan after its header, up to the next marker
  //   RST0; SOI;       standalone markers outside a scan: void
  //   fill 0xFF bytes before a marker are PUNCT
  // The EXIF block (APP1 "Exif\0\0") is a TIFF structure, and so is a TIFF
  // file and the camera raw formats built on it (DNG, NEF, CR2, ARW, RW2…):
  //   tiff ~ … ~       the 8-byte header (byte order II or MM, magic, the
  //                    first directory's offset); everything up to the
  //                    block's end lies inside, in byte order
  //   IFD0 ~ … ~       a directory: the tag spans its entry count, each
  //                    12-byte entry is a void tag named for its tag
  //                    (Orientation, Make, 0xC5D8 when unknown), then the
  //                    next directory's offset (PUNCT). ExifIFD, GPS,
  //                    Interop and SubIFDn are reached through pointer
  //                    tags, IFD1, IFD2… through the chain
  //   a value longer than 4 bytes sits at an offset: PUNCT where it lies
  //   (an image again when it holds one, as a raw file's preview does); the
  //   thumbnail (JPEGInterchangeFormat) is an image; strips and tiles are
  //   TEXT; bytes nothing points at (padding, maker-note innards) TEXT
  // Offsets point anywhere, so a block's regions are collected first and
  // laid down front to back. Findings: bytes before the first SOI or after
  // the last EOI (an image straight after one, as in multi-picture files,
  // is read as an image), bytes between segments that are no marker, a
  // segment longer than its image, a bad length; in a TIFF block a bad
  // header, an offset outside the block, a directory cut off, a directory
  // chain that loops, regions that overlap.
  //
  // A PNG is its 8-byte signature, then chunks — a 4-byte big-endian
  // length, a 4-letter type, the data, a CRC-32:
  //   png { … }        the signature opens it, the IEND chunk's end closes
  //                    it (no IEND: unclosed)
  //   IHDR ~ … ~       a chunk, named for its type: the tag spans length
  //                    and type, the data TEXT, the CRC PUNCT; a text
  //                    chunk's keyword (tEXt, zTXt, iTXt) a STRING before
  //                    its text; eXIf holds a TIFF block, read as above
  // Findings: leading or trailing bytes, a chunk cut off, a type that is
  // not four letters (the rest is TEXT), IHDR not first, IDAT chunks not
  // consecutive, PLTE after IDAT, an unknown critical chunk. CRCs and the
  // image data's zlib stream are checked by tdump --report.
  tokenizeJpeg(src) { return this._image(src, 'jpeg'); }
  tokenizeTiff(src) { return this._image(src, 'tiff'); }
  tokenizePng(src) { return this._image(src, 'png'); }
  _image(src, kind) {
    const tp = this._tape();
    const { emit, link } = tp;
    const len = src.length;
    const found = [];
    const b8 = (p) => (p < len ? src.charCodeAt(p) : 0);
    const be16 = (p) => (b8(p) << 8) | b8(p + 1);
    let depth = 0;
    const text = (p, q, kind) => {
      if (q <= p) return;
      emit(0x54, KLASS.TEXT, src.slice(p, q), p, depth);
      if (kind) found.push({ kind, char: `${q - p} bytes`, offset: p });
    };
    const isJpeg = (p, end) => p + 2 < end && src.startsWith('\xFF\xD8\xFF', p);

    const tiff = (b, end) => {
      const le = src.startsWith('II', b);
      const u16 = le ? (p) => b8(p) | (b8(p + 1) << 8) : be16;
      const u32 = le ? (p) => u16(p) + u16(p + 2) * 0x10000 : (p) => u16(p) * 0x10000 + u16(p + 2);
      const magic = u16(b + 2);
      const idx = emit(0x7B, KLASS.TAG, 'tiff', b, depth);       // spans the 8-byte header
      depth++;
      const size = end - b;
      const regions = [];
      if (size < 8 || !(le || src.startsWith('MM', b)) || ![42, 0x55, 0x4F52, 0x5352].includes(magic)) {
        found.push({ kind: magic === 43 ? 'bigtiff-not-read' : 'bad-tiff-header', offset: b });
      } else {
        const seen = new Set();
        const queue = [{ off: u32(b + 4), name: 'IFD0', from: b + 4 }];
        const inBlock = (off, n) => off >= 8 && off + n <= size;
        // the numbers an entry holds (SHORT, LONG, IFD), when they lie in the block
        const numbers = (type, count, at) => {
          const w = type === 3 ? 2 : type === 4 || type === 13 ? 4 : 0;
          if (!w || count > 100000 || at + w * count > end) return [];
          const out = [];
          for (let k = 0; k < count; k++) out.push(w === 2 ? u16(at + w * k) : u32(at + w * k));
          return out;
        };
        while (queue.length) {
          const { off, name, from } = queue.shift();
          if (seen.has(off)) { found.push({ kind: 'ifd-loop', char: name, offset: from }); continue; }
          if (!inBlock(off, 2)) { found.push({ kind: 'offset-out-of-range', char: name, offset: from }); continue; }
          seen.add(off);
          const at = b + off;
          let n = u16(at);
          let rEnd = at + 2 + 12 * n + 4;
          const cut = rEnd > end;
          if (cut) { found.push({ kind: 'ifd-cut-off', char: name, offset: at }); n = Math.floor((end - at - 2) / 12); rEnd = end; }
          regions.push({ at, end: rEnd, kind: 'ifd', name, n, cut, names: [] });
          const ifd = regions[regions.length - 1];
          const vals = new Map();
          for (let k = 0; k < n; k++) {
            const ep = at + 2 + 12 * k;
            const tag = u16(ep);
            const type = u16(ep + 2);
            const count = u32(ep + 4);
            const tname = exifTagName(tag, name);
            ifd.names.push(tname);
            const bytes = (TIFF_TYPE_SIZE[type] ?? 0) * count;
            let vAt = ep + 8;
            if (bytes > 4) {
              const vOff = u32(ep + 8);
              if (!inBlock(vOff, bytes)) { found.push({ kind: 'offset-out-of-range', char: `${name} ${tname}`, offset: ep }); continue; }
              vAt = b + vOff;
              regions.push({ at: vAt, end: vAt + bytes, kind: isJpeg(vAt, vAt + bytes) ? 'image' : 'value', name: tname });
            }
            if (name === 'GPS' || name === 'Interop') continue;
            vals.set(tag, numbers(type, count, vAt));
            const sub = tag === 0x8769 ? 'ExifIFD' : tag === 0x8825 ? 'GPS' : tag === 0xA005 ? 'Interop' : tag === 0x014A ? 'SubIFD' : '';
            if (sub) numbers(type, count, vAt).forEach((v, i) => queue.push({ off: v, name: sub === 'SubIFD' ? `SubIFD${i}` : sub, from: ep }));
          }
          // image data: the thumbnail, strips, tiles (offsets with byte counts)
          for (const [o, c, kind] of [[0x0201, 0x0202, 'thumbnail'], [0x0111, 0x0117, 'strip'], [0x0144, 0x0145, 'tile']]) {
            const offs = vals.get(o) || [];
            const lens = vals.get(c) || [];
            for (let k = 0; k < offs.length && k < lens.length; k++) {
              if (!lens[k]) continue;
              if (!inBlock(offs[k], lens[k])) { found.push({ kind: 'offset-out-of-range', char: `${name} ${kind}`, offset: at }); continue; }
              const s = b + offs[k];
              regions.push({ at: s, end: s + lens[k], kind: isJpeg(s, s + lens[k]) ? 'image' : 'data', name: kind });
            }
          }
          if (!cut) {
            const next = u32(at + 2 + 12 * n);
            const m = /^IFD(\d+)$/.exec(name);
            if (next) queue.push({ off: next, name: m ? `IFD${+m[1] + 1}` : `${name}.next`, from: at + 2 + 12 * n });
          }
        }
      }
      regions.sort((x, y) => x.at - y.at || (x.kind === 'ifd' ? -1 : y.kind === 'ifd' ? 1 : 0));
      let p = Math.min(end, b + 8);
      for (const r of regions) {
        if (r.at < p) { found.push({ kind: 'overlapping-data', char: r.name, offset: r.at }); continue; }
        text(p, r.at);
        if (r.kind === 'ifd') {
          const d = emit(0x7B, KLASS.TAG, r.name, r.at, depth);   // spans the entry count
          depth++;
          for (let k = 0; k < r.n; k++) { const v = emit(0x2F, KLASS.TAG, r.names[k], r.at + 2 + 12 * k, depth); link(v, v); }
          const q = r.at + 2 + 12 * r.n;
          if (r.cut) text(q, r.end);
          else emit(0x2B, KLASS.PUNCT, src.slice(q, q + 4), q, depth);
          depth--;
          link(d, emit(TAG_IMPLIED, KLASS.TAG, r.name, r.end, depth));
        } else if (r.kind === 'image') text(jpeg(r.at, r.end), r.end);
        else if (r.kind === 'value') emit(0x2B, KLASS.PUNCT, src.slice(r.at, r.end), r.at, depth);
        else text(r.at, r.end);
        p = r.end;
      }
      text(p, end);
      depth--;
      link(idx, emit(TAG_IMPLIED, KLASS.TAG, 'tiff', end, depth));
    };

    // one image from its SOI at p0, within [p0, end): where it ends
    const jpeg = (p0, end) => {
      const idx = emit(0x7B, KLASS.TAG, 'image', p0, depth);     // SOI
      depth++;
      let p = p0 + 2;
      while (p < end) {
        if (b8(p) !== 0xFF) {                                    // no marker here
          let q = src.indexOf('\xFF', p);
          if (q === -1 || q > end) q = end;
          text(p, q, 'not-a-marker');
          p = q;
          continue;
        }
        let m = p;
        while (m + 1 < end && b8(m + 1) === 0xFF) m++;           // fill bytes
        if (m > p) { emit(0x2B, KLASS.PUNCT, src.slice(p, m), p, depth); p = m; }
        if (p + 1 >= end) { text(p, end, 'segment-cut-off'); break; }
        const c = b8(p + 1);
        if (c === 0x00) { text(p, p + 2, 'not-a-marker'); p += 2; continue; }
        const name = jpegMarkerName(c);
        if (c === 0xD9) {                                        // EOI closes the image
          depth--;
          link(idx, emit(0x7D, KLASS.TAG, 'image', p, depth));
          return p + 2;
        }
        if (c === 0xD8 || (c >= 0xD0 && c <= 0xD7) || c === 0x01) { const v = emit(0x2F, KLASS.TAG, name, p, depth); link(v, v); p += 2; continue; }
        const s = emit(0x7B, KLASS.TAG, name, p, depth);         // marker and length
        depth++;
        const L = be16(p + 2);
        let e = p + 2 + L;
        if (p + 4 > end) { found.push({ kind: 'segment-cut-off', char: name, offset: p }); e = end; }
        else if (L < 2) { found.push({ kind: 'bad-segment-length', char: name, offset: p }); e = p + 4; }
        else if (e > end) { found.push({ kind: 'segment-cut-off', char: name, offset: p }); e = end; }
        let q = Math.min(e, p + 4);
        if (c >= 0xE0 && c <= 0xEF) {                            // APPn: its identifier
          const z = src.indexOf('\0', q);
          if (z !== -1 && z < Math.min(e, q + 40) && /^[\x20-\x7e]+$/.test(src.slice(q, z))) {
            const exif = c === 0xE1 && z === q + 4 && src.startsWith('Exif', q);
            const ze = exif ? Math.min(e, q + 6) : z + 1;        // Exif\0 and a pad byte
            emit(T.STRING, KLASS.STRING, src.slice(q, ze), q, depth);
            q = ze;
            if (exif) { tiff(q, e); q = e; }
          }
        }
        text(q, e);
        if (c === 0xDA) {                                        // the scan: up to the next marker
          let k = e;
          for (;;) {
            k = src.indexOf('\xFF', k);
            if (k === -1 || k + 1 >= end) { k = end; break; }
            const c2 = b8(k + 1);
            if (c2 === 0x00 || (c2 >= 0xD0 && c2 <= 0xD7)) { k += 2; continue; }
            break;
          }
          text(e, k);
          e = k;
        }
        depth--;
        link(s, emit(TAG_IMPLIED, KLASS.TAG, name, e, depth));
        p = e;
      }
      depth--;                                                   // no EOI: unclosed
      return end;
    };

    // a PNG from its signature at p0: where it ends
    const png = (p0) => {
      const idx = emit(0x7B, KLASS.TAG, 'png', p0, depth);       // the signature
      depth++;
      let p = p0 + 8;
      let first = true;
      let idat = 0;                                              // 0 none yet, 1 in the run, 2 after it
      while (p < len) {
        if (p + 8 > len) { text(p, len, 'chunk-cut-off'); p = len; break; }
        const type = src.substr(p + 4, 4);
        if (!/^[A-Za-z]{4}$/.test(type)) { text(p, len, 'bad-chunk-type'); p = len; break; }
        const d = p + 8;
        const ce = d + be16(p) * 0x10000 + be16(p + 2) + 4;      // data, then the CRC
        if (ce > len) found.push({ kind: 'chunk-cut-off', char: type, offset: p });
        if (first && type !== 'IHDR') found.push({ kind: 'ihdr-not-first', char: type, offset: p });
        first = false;
        if (type === 'IDAT') { if (idat === 2) found.push({ kind: 'idat-not-consecutive', offset: p }); idat = 1; }
        else if (idat === 1) idat = 2;
        if (type === 'PLTE' && idat) found.push({ kind: 'plte-after-idat', offset: p });
        if (type < 'a' && !PNG_CRITICAL.has(type)) found.push({ kind: 'unknown-critical-chunk', char: type, offset: p });
        const s = emit(0x7B, KLASS.TAG, type, p, depth);         // length and type
        depth++;
        const de = Math.min(ce - 4, len);
        let q = d;
        if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {   // the keyword
          const z = src.indexOf('\0', q);
          if (z > q && z < de && z - q <= 79) { emit(T.STRING, KLASS.STRING, src.slice(q, z + 1), q, depth); q = z + 1; }
        }
        if (type === 'eXIf' && q < de) { tiff(q, de); q = de; }
        text(q, de);
        const end = Math.min(ce, len);
        if (end > de) emit(0x2B, KLASS.PUNCT, src.slice(de, end), de, depth);
        depth--;
        link(s, emit(TAG_IMPLIED, KLASS.TAG, type, end, depth));
        p = end;
        if (type === 'IEND') { depth--; link(idx, emit(0x7D, KLASS.TAG, 'png', p, depth)); return p; }
      }
      depth--;                                                   // no IEND: unclosed
      return p;
    };

    if (kind === 'tiff') tiff(0, len);
    else if (kind === 'png') {
      let p = 0;
      if (!src.startsWith(PNG_SIGNATURE)) {
        const s = src.indexOf(PNG_SIGNATURE);
        p = s === -1 ? len : s;
        text(0, p, 'leading-bytes');
      }
      if (p < len) p = png(p);
      text(p, len, 'trailing-bytes');
    } else {
      let p = 0;
      if (!isJpeg(0, len)) {
        const s = src.indexOf('\xFF\xD8\xFF');
        p = s === -1 ? len : s;
        text(0, p, 'leading-bytes');
      }
      while (p < len) {
        if (isJpeg(p, len)) { p = jpeg(p, len); continue; }
        text(p, len, 'trailing-bytes');
        p = len;
      }
    }

    const r = tp.finish(this, src, TAG_CLASS_XML, true);
    const balance = r.repairMap;
    r.repairMap = () => [...balance(), ...found].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    return r;
  }

  // Split a whitespace run [from,to) into NEWLINE tokens (TAG_NL — each
  // maximal run of CR-LF chars) and intra-line runs (TAG_WS). The newline is a line
  // signal; the indent that follows is its own token.
  _emitWs(emit, src, from, to, depth) {
    let i = from;
    while (i < to) {
      const nl0 = src.charCodeAt(i) === 0x0A || src.charCodeAt(i) === 0x0D;
      let j = i + 1;
      while (j < to) {
        const cj = src.charCodeAt(j);
        if ((cj === 0x0A || cj === 0x0D) !== nl0) break;
        j++;
      }
      emit(nl0 ? TAG_NL : TAG_WS, src.slice(i, j), i, depth);
      i = j;
    }
  }

  // Shared tape builder — every mode (tokenize/tokenizeXml/tokenizeSql/
  // tokenizePy/tokenizeYaml) routes through this one emit/link/finish trio.
  _tape() {
    const pools = KLASS_NAME.map(() => []);
    const internMaps = KLASS_NAME.map((_, k) => (INTERNED.has(k) ? new Map() : null));
    let cap = 1024;
    let tagArr = new Uint8Array(cap);
    let poolArr = new Uint32Array(cap);
    let offArr = new Uint32Array(cap);
    let linkArr = new Int32Array(cap).fill(-1);
    let depthArr = new Uint32Array(cap);
    let n = 0;
    const grow = () => {
      cap *= 2;
      const a = new Uint8Array(cap); a.set(tagArr); tagArr = a;
      const b = new Uint32Array(cap); b.set(poolArr); poolArr = b;
      const c = new Uint32Array(cap); c.set(offArr); offArr = c;
      const d = new Int32Array(cap).fill(-1); d.set(linkArr.subarray(0, n)); linkArr = d;
      const e = new Uint32Array(cap); e.set(depthArr); depthArr = e;
    };
    const addToPool = (klass, lexeme, off) => {
      const pool = pools[klass];
      if (INTERNED.has(klass)) {
        const m = internMaps[klass];
        let idx = m.get(lexeme);
        if (idx === undefined) { idx = pool.length; pool.push({ lexeme, occ: [] }); m.set(lexeme, idx); }
        pool[idx].occ.push(off);
        return idx;
      }
      const idx = pool.length;
      pool.push({ lexeme, off });
      return idx;
    };
    const emit = (tag, klass, lexeme, off, depth) => {
      if (n >= cap) grow();
      tagArr[n] = tag;
      poolArr[n] = addToPool(klass, lexeme, off);
      offArr[n] = off;
      linkArr[n] = -1;
      depthArr[n] = depth;
      return n++;
    };
    const link = (a, b) => { linkArr[a] = b; linkArr[b] = a; };
    const poolOf = (t) => poolArr[t];
    const finish = (self, src, classTable, spanRaw, extkwIndex) =>
      self._result(src, tagArr, poolArr, offArr, linkArr, depthArr, n, pools, classTable, spanRaw, extkwIndex);
    return { emit, link, poolOf, finish };
  }

  // ── Python mode — the INDENTATION bracket family ───────────────────────────
  // Indentation IS the structure (depth is literally the column): a deeper
  // line opens TAG_INDENT, a shallower one closes with TAG_DEDENT — zero-width
  // tokens at the line's content start, linked like any bracket pair. Inside
  // ( [ { the family is suppressed (implicit line joining, the CPython rule);
  // blank and comment-only lines change nothing. EOF closes what's open —
  // a Python file always dedents implicitly. Tabs count to the next multiple
  // of 8 (the CPython tabstop).
  tokenizePy(src) {
    const tp = this._tape();
    const { emit, link } = tp;
    const len = src.length;
    const indents = [0];
    const indentTok = [];
    const brStack = [];     // ( [ { — real brackets, also suppress the family
    let depth = 0;
    let atLineStart = true;
    let joinNext = false;   // a '\' just ended the line (explicit joining)
    let i = 0;

    const PYPFX = /^[rRbBuUfF]{1,2}$/;
    const emitWsRun = (from, to) =>
      this._emitWs((tg, lx, of, dp) => emit(tg, KLASS.WS, lx, of, dp), src, from, to, depth);

    while (i < len) {
      let c = src.charCodeAt(i);

      if (atLineStart && brStack.length === 0) {
        let j = i; let col = 0;
        while (j < len) {
          const cj = src.charCodeAt(j);
          if (cj === 0x20) col += 1;
          else if (cj === 0x09) col += 8 - (col % 8);
          else break;
          j++;
        }
        if (j > i) emitWsRun(i, j);
        i = j;
        if (i >= len) break;
        c = src.charCodeAt(i);
        if (c !== 0x0A && c !== 0x0D && c !== 0x23) {     // real content
          if (col > indents[indents.length - 1]) {
            indents.push(col);
            const idx = emit(TAG_INDENT, KLASS.TAG, '', i, depth);
            indentTok.push(idx);
            depth++;
          } else {
            while (indents.length > 1 && col < indents[indents.length - 1]) {
              indents.pop();
              depth = depth > 0 ? depth - 1 : 0;
              const idx = emit(TAG_DEDENT, KLASS.TAG, '', i, depth);
              const open = indentTok.pop();
              if (open !== undefined) link(open, idx);
            }
          }
        }
        atLineStart = false;
        continue;
      }

      const start = i;
      if (isWs(c)) {
        if (joinNext) {
          // explicit line joining: the newline after a '\' and the next
          // line's leading blanks are plain whitespace, not a line start
          joinNext = false;
          let j = i;
          if (src.charCodeAt(j) === 0x0D) j++;
          if (src.charCodeAt(j) === 0x0A) j++;
          while (j < len && (src.charCodeAt(j) === 0x20 || src.charCodeAt(j) === 0x09)) j++;
          if (j === i) j = i + 1;
          emitWsRun(i, j);
          i = j; continue;
        }
        let j = i + 1; while (j < len && isWs(src.charCodeAt(j))) j++;
        // stop AFTER the last newline: the next line's leading indent must be
        // left for the line-start branch to measure. Inside ( [ { there is no
        // line start (implicit joining) — the run is consumed whole, so no
        // stale line-start state survives the bracket closing mid-line.
        if (brStack.length === 0) {
          const run = src.slice(i, j);
          const lastNl = Math.max(run.lastIndexOf('\n'), run.lastIndexOf('\r'));
          if (lastNl !== -1) {
            j = i + lastNl + 1;
            atLineStart = true;
          }
        }
        emitWsRun(i, j);
        i = j; continue;
      }
      if (c === 0x5C && (src.charCodeAt(i + 1) === 0x0A || src.charCodeAt(i + 1) === 0x0D)) {
        emit(c, KLASS.PUNCT, '\\', start, depth);             // '\' line continuation
        joinNext = true;
        i++; continue;
      }
      if (c === 0x23) {                                       // # comment
        let j = i + 1; while (j < len && src.charCodeAt(j) !== 0x0A) j++;
        emit(TAG_COMMENT, KLASS.COMMENT, src.slice(start, j), start, depth);
        i = j; continue;
      }
      if (c === 0x22 || c === 0x27) {                         // strings (no prefix)
        i = this._pyString(src, i, c, start, depth, emit);
        continue;
      }
      if (isDigit(c) || (c === 0x2E && isDigit(src.charCodeAt(i + 1)))) {
        const end = this._num(src, i);
        const lex = src.slice(start, end);
        emit(/[.eE]/.test(lex) && !/^0[xXbBoO]/.test(lex) ? T.DOUBLE : T.NUMBER, KLASS.NUMBER, lex, start, depth);
        i = end; continue;
      }
      if (isIdentStart(c)) {
        let j = i + 1; while (j < len && isIdentPart(src.charCodeAt(j))) j++;
        const word = src.slice(i, j);
        const q = j < len ? src.charCodeAt(j) : -1;
        if (PYPFX.test(word) && (q === 0x22 || q === 0x27)) { // r'…' b"…" f'…'
          i = this._pyString(src, j, q, start, depth, emit);
          continue;
        }
        const kw = PY_KEYWORDS.get(word);
        const tag = kw ?? (PY_EXTKW_SET.has(word) ? T_EXTKW : T.IDENT);
        emit(tag, kw ? KLASS.KEYWORD : KLASS.IDENT, word, start, depth);
        i = j; continue;
      }
      if (TAG_CLASS[c] === KLASS.BRACKET) {                   // ( [ { ) ] }
        if (c === 0x28 || c === 0x5B || c === 0x7B) {
          const idx = emit(c, KLASS.BRACKET, src[i], start, depth);
          brStack.push({ idx, close: CLOSE_OF[c] });
          depth++;
        } else {
          depth = depth > 0 ? depth - 1 : 0;
          const idx = emit(c, KLASS.BRACKET, src[i], start, depth);
          const top = brStack[brStack.length - 1];
          if (top && top.close === c) { brStack.pop(); link(top.idx, idx); }
        }
        i++; continue;
      }
      if (c === 0x3A && src.charCodeAt(i + 1) === 0x3D) {     // := walrus — assignment role
        emit(0x3D, KLASS.OP, ':=', start, depth);
        i += 2; continue;
      }
      if (c === 0x2D && src.charCodeAt(i + 1) === 0x3E) {     // -> — the arrow role
        emit(OPS.get('=>'), KLASS.OP, '->', start, depth);
        i += 2; continue;
      }
      if (OP_CHARS.has(src[i])) {
        let oplen = 1;
        for (const l of [3, 2]) {
          if (i + l <= len && OPS.has(src.slice(i, i + l))) { oplen = l; break; }
        }
        const lex = src.slice(i, i + oplen);
        emit(OPS.get(lex) ?? c, KLASS.OP, lex, start, depth);
        i += oplen; continue;
      }
      emit(c < 128 ? c : T.OP, KLASS.PUNCT, src[i], start, depth);
      i++;
    }
    while (indents.length > 1) {                              // implicit EOF dedents
      indents.pop();
      depth = depth > 0 ? depth - 1 : 0;
      const idx = emit(TAG_DEDENT, KLASS.TAG, '', len, depth);
      const open = indentTok.pop();
      if (open !== undefined) link(open, idx);
    }
    return tp.finish(this, src, TAG_CLASS_PY, true, PY_EXTKW_INDEX);
  }

  // Python string from its quote char (prefix already consumed into start):
  // triple-quoted is multiline; single-quoted is newline-bounded. The escape
  // skip is the same for raw strings (a backslash still defuses a closer).
  _pyString(src, qpos, quote, start, depth, emit) {
    const len = src.length;
    const triple = src.charCodeAt(qpos + 1) === quote && src.charCodeAt(qpos + 2) === quote;
    let j = qpos + (triple ? 3 : 1);
    while (j < len) {
      const c = src.charCodeAt(j);
      if (c === 0x5C) { j += 2; continue; }
      if (triple) {
        if (c === quote && src.charCodeAt(j + 1) === quote && src.charCodeAt(j + 2) === quote) { j += 3; break; }
      } else {
        if (c === 0x0A) break;                                 // newline-bounded
        if (c === quote) { j++; break; }
      }
      j++;
    }
    j = Math.min(j, len);
    emit(quote, KLASS.STRING, src.slice(start, j), start, depth);
    return j;
  }

  // ── YAML mode — indent family + linter-grade scalars ───────────────────────
  // '#' comments (line start or after whitespace), both quote styles ('' is
  // the single-quote escape), '---' / '...' document markers (DECL — they also
  // close all open indent levels), block scalars '|' / '>' consumed as ONE
  // string token whose end is the dedent (an indentation-parameterised end),
  // flow brackets [ ] { } linked, plain words as identifiers.
  tokenizeYaml(src) {
    const tp = this._tape();
    const { emit, link } = tp;
    const len = src.length;
    const indents = [0];
    const indentTok = [];
    const brStack = [];
    let depth = 0;
    let atLineStart = true;
    let lineCol = 0;
    let i = 0;

    const emitWsRun = (from, to) =>
      this._emitWs((tg, lx, of, dp) => emit(tg, KLASS.WS, lx, of, dp), src, from, to, depth);
    const closeAll = (at) => {
      while (indents.length > 1) {
        indents.pop();
        depth = depth > 0 ? depth - 1 : 0;
        const idx = emit(TAG_DEDENT, KLASS.TAG, '', at, depth);
        const open = indentTok.pop();
        if (open !== undefined) link(open, idx);
      }
    };
    // inside a plain scalar, ' " and # are ordinary characters (don't, a#b)
    const isWordChar = (c) => isIdentPart(c) || c === 0x2D || c === 0x2E || c === 0x2F
      || c === 0x27 || c === 0x22 || c === 0x23;

    while (i < len) {
      let c = src.charCodeAt(i);

      if (atLineStart && brStack.length === 0) {
        let j = i; let col = 0;
        while (j < len && src.charCodeAt(j) === 0x20) { col++; j++; }
        if (j > i) emitWsRun(i, j);
        i = j;
        if (i >= len) break;
        c = src.charCodeAt(i);
        if (c !== 0x0A && c !== 0x0D && c !== 0x23) {
          if ((src.startsWith('---', i) || src.startsWith('...', i))
              && (i + 3 >= len || isWs(src.charCodeAt(i + 3)))) {
            closeAll(i);                                       // marker resets structure
            emit(0x21, KLASS.DECL, src.slice(i, i + 3), i, depth);
            i += 3; lineCol = 0; atLineStart = false; continue;
          }
          if (col > indents[indents.length - 1]) {
            indents.push(col);
            const idx = emit(TAG_INDENT, KLASS.TAG, '', i, depth);
            indentTok.push(idx);
            depth++;
          } else {
            while (indents.length > 1 && col < indents[indents.length - 1]) {
              indents.pop();
              depth = depth > 0 ? depth - 1 : 0;
              const idx = emit(TAG_DEDENT, KLASS.TAG, '', i, depth);
              const open = indentTok.pop();
              if (open !== undefined) link(open, idx);
            }
          }
          lineCol = col;
        }
        atLineStart = false;
        continue;
      }

      const start = i;
      if (isWs(c)) {
        let j = i + 1; while (j < len && isWs(src.charCodeAt(j))) j++;
        // stop AFTER the last newline: the next line's leading indent must be
        // left for the line-start branch to measure
        // (inside a flow collection [ ] { } there is no line start)
        if (brStack.length === 0) {
          const run = src.slice(i, j);
          const lastNl = Math.max(run.lastIndexOf('\n'), run.lastIndexOf('\r'));
          if (lastNl !== -1) {
            j = i + lastNl + 1;
            atLineStart = true;
          }
        }
        emitWsRun(i, j);
        i = j; continue;
      }
      // What came right before c: whitespace/line start, or a flow indicator.
      // YAML only opens a comment after whitespace, and only opens a QUOTED
      // scalar where a scalar begins — an apostrophe inside a plain scalar
      // (don't, it's) is just a character of that scalar.
      const pc = i > 0 ? src.charCodeAt(i - 1) : 0x0A;
      const afterWs = isWs(pc);
      const scalarStart = afterWs || pc === 0x5B || pc === 0x7B || pc === 0x2C;   // [ { ,
      if (c === 0x23 && afterWs) {                             // comment
        let j = i + 1; while (j < len && src.charCodeAt(j) !== 0x0A) j++;
        emit(TAG_COMMENT, KLASS.COMMENT, src.slice(start, j), start, depth);
        i = j; continue;
      }
      if (c === 0x27 && scalarStart) {                         // 'single' — '' escape
        const end = this._sqlStr(src, i);
        emit(0x27, KLASS.STRING, src.slice(start, end), start, depth);
        i = end; continue;
      }
      if (c === 0x22 && scalarStart) {                         // "double" — backslash escape
        let j = i + 1;
        while (j < len && src.charCodeAt(j) !== 0x22) { if (src.charCodeAt(j) === 0x5C) j++; j++; }
        j = Math.min(j + 1, len);
        emit(0x22, KLASS.STRING, src.slice(start, j), start, depth);
        i = j; continue;
      }
      if ((c === 0x7C || c === 0x3E)) {                        // | or > block scalar
        let j = i + 1;
        while (j < len && /[+\-0-9]/.test(src[j])) j++;        // chomping/indent modifiers
        let k = j; while (k < len && (src.charCodeAt(k) === 0x20 || src.charCodeAt(k) === 0x09)) k++;
        const atEol = k >= len || src.charCodeAt(k) === 0x0A || src.charCodeAt(k) === 0x0D;
        if (atEol) {
          // consume following lines while blank or indented deeper than lineCol
          let p = k;
          for (;;) {
            // advance past the newline of the current line
            while (p < len && src.charCodeAt(p) !== 0x0A) p++;
            if (p >= len) break;
            p++;                                               // past the newline
            // measure next line
            let q = p; let col = 0;
            while (q < len && src.charCodeAt(q) === 0x20) { col++; q++; }
            const ch = q < len ? src.charCodeAt(q) : -1;
            if (ch === -1) { p = len; break; }
            if (ch === 0x0A || ch === 0x0D) { p = q; continue; }   // blank line — keep going
            if (col > lineCol) { p = q; continue; }                // body line — keep going
            p = p - 1; break;                                      // dedent: scalar ended before this line's newline... keep the newline outside
          }
          const end = Math.min(Math.max(p, k), len);
          emit(c, KLASS.STRING, src.slice(start, end), start, depth);
          i = end; continue;
        }
        emit(c < 128 ? c : T.OP, KLASS.PUNCT, src[i], start, depth);
        i++; continue;
      }
      if (TAG_CLASS_YAML[c] === KLASS.BRACKET) {               // flow style
        if (c === 0x28 || c === 0x5B || c === 0x7B) {
          const idx = emit(c, KLASS.BRACKET, src[i], start, depth);
          brStack.push({ idx, close: CLOSE_OF[c] });
          depth++;
        } else {
          depth = depth > 0 ? depth - 1 : 0;
          const idx = emit(c, KLASS.BRACKET, src[i], start, depth);
          const top = brStack[brStack.length - 1];
          if (top && top.close === c) { brStack.pop(); link(top.idx, idx); }
        }
        i++; continue;
      }
      if (isDigit(c)) {
        const end = this._num(src, i);
        const lex = src.slice(start, end);
        emit(/[.eE]/.test(lex) && !/^0[xXbBoO]/.test(lex) ? T.DOUBLE : T.NUMBER, KLASS.NUMBER, lex, start, depth);
        i = end; continue;
      }
      // plain scalar word. A ' " or # reaching here was NOT a quote/comment
      // start (see scalarStart / afterWs above) — it begins a plain scalar;
      // emitting it as punct would collide with its STRING/COMMENT class byte.
      if (isIdentStart(c) || c === 0x27 || c === 0x22 || c === 0x23) {
        let j = i + 1; while (j < len && isWordChar(src.charCodeAt(j))) j++;
        emit(T.IDENT, KLASS.IDENT, src.slice(start, j), start, depth);
        i = j; continue;
      }
      emit(c < 128 ? c : T.OP, KLASS.PUNCT, src[i], start, depth);  // : - & * ! ? , …
      i++;
    }
    closeAll(len);
    return tp.finish(this, src, TAG_CLASS_YAML, true);
  }

  // ── SQL / PL-SQL mode — keyword-matched block family, dialect word sets ────
  tokenizeSql(src, dialect = 'oracle') {
    const d = SQL_DIALECTS[dialect];
    if (!d) throw new Error(`unknown SQL dialect '${dialect}' (have: ${Object.keys(SQL_DIALECTS).join(', ')})`);
    const len = src.length;
    const tp = this._tape();
    const { emit, link } = tp;

    const kwStack = [];     // open block keywords: { idx, kindId }  (name-matched)
    const brStack = [];     // ( [ parens/brackets (LIFO)
    let depth = 0;
    let i = 0;

    const isSqlIdentStart = (c) => isIdentStart(c);
    const isSqlIdentPart = (c) => isIdentPart(c) || c === 0x24;   // $ in Oracle idents

    while (i < len) {
      const start = i;
      const c = src.charCodeAt(i);

      if (isWs(c)) {
        let j = i + 1; while (j < len && isWs(src.charCodeAt(j))) j++;
        this._emitWs((tg, lx, of, dp) => emit(tg, KLASS.WS, lx, of, dp), src, i, j, depth);
        i = j; continue;
      }
      if (c === 0x2D && src.charCodeAt(i + 1) === 0x2D) {           // -- line comment
        let j = i + 2; while (j < len && src.charCodeAt(j) !== 0x0A) j++;
        emit(TAG_COMMENT, KLASS.COMMENT, src.slice(start, j), start, depth);
        i = j; continue;
      }
      if (c === 0x2F && src.charCodeAt(i + 1) === 0x2A) {           // /* … */ (non-nested)
        let j = i + 2; while (j < len && !(src.charCodeAt(j) === 0x2A && src.charCodeAt(j + 1) === 0x2F)) j++;
        j = Math.min(j + 2, len);
        const cmt = src.slice(start, j);
        emit(cmt.includes(String.fromCharCode(0x0A)) ? TAG_COMMENT_ML : TAG_COMMENT, KLASS.COMMENT, cmt, start, depth);
        i = j; continue;
      }
      if (c === 0x27) {                                             // '…' — '' is the escape
        const end = this._sqlStr(src, i);
        emit(T.STRING_SQ, KLASS.STRING, src.slice(start, end), start, depth);
        i = end; continue;
      }
      if (c === 0x22) {                                             // "Quoted" IDENTIFIER (not a string)
        let j = i + 1; while (j < len && src.charCodeAt(j) !== 0x22) j++;
        j = Math.min(j + 1, len);
        emit(T.IDENT, KLASS.IDENT, src.slice(start, j), start, depth);
        i = j; continue;
      }
      if (isDigit(c) || (c === 0x2E && isDigit(src.charCodeAt(i + 1)))) {
        const end = this._num(src, i);
        const lex = src.slice(start, end);
        emit(/[.eE]/.test(lex) && !/^0[xXbBoO]/.test(lex) ? T.DOUBLE : T.NUMBER, KLASS.NUMBER, lex, start, depth);
        i = end; continue;
      }
      if (isSqlIdentStart(c)) {
        let j = i + 1; while (j < len && isSqlIdentPart(src.charCodeAt(j))) j++;
        const word = src.slice(i, j);
        const lower = word.toLowerCase();

        // q'[…]' — Oracle's parameterised-delimiter string (q-quoting)
        if ((lower === 'q' || lower === 'nq') && src.charCodeAt(j) === 0x27) {
          const end = this._qQuote(src, i, j);
          emit(T.STRING_SQ, KLASS.STRING, src.slice(start, end), start, depth);
          i = end; continue;
        }

        if (lower === 'end') {
          // the multi-word closer: END [IF|LOOP|CASE] — TWO keywords, ONE '}'
          let k = j; while (k < len && isWs(src.charCodeAt(k))) k++;
          let k2 = k; while (k2 < len && isSqlIdentPart(src.charCodeAt(k2))) k2++;
          const next = src.slice(k, k2).toLowerCase();
          let kind = null; let end = j;
          if (next === 'if' || next === 'loop' || next === 'case') { kind = next; end = k2; }
          depth = depth > 0 ? depth - 1 : 0;
          // emit the closer; value = the kind it closes (or the popped opener's kind)
          let closes = kind;
          let openAt = -1;
          if (kind) {
            for (let s = kwStack.length - 1; s >= 0; s--) {
              if (kwStack[s].kind === kind) { openAt = kwStack[s].idx; kwStack.splice(s, 1); break; }
            }
          } else if (kwStack.length) {
            const top = kwStack.pop();              // plain END: nearest opener, any kind
            closes = top.kind; openAt = top.idx;
          }
          const idx = emit(0x7D, KLASS.TAG, closes ?? 'end', start, depth);
          if (openAt !== -1) link(openAt, idx);
          i = end; continue;
        }

        if (d.openers.has(lower)) {                 // IF / LOOP / CASE / BEGIN → '{'
          const idx = emit(0x7B, KLASS.TAG, lower, start, depth);
          kwStack.push({ idx, kind: lower });
          depth++;
          i = j; continue;
        }

        // the split: keyword vs builtin vs plain identifier. A word in BOTH
        // sets (e.g. REPLACE) is a builtin when a '(' follows, else a keyword.
        let p = j; while (p < len && (src.charCodeAt(p) === 0x20 || src.charCodeAt(p) === 0x09)) p++;
        const calls = src.charCodeAt(p) === 0x28;
        if (d.builtins.has(lower) && (calls || !d.keywords.has(lower))) {
          emit(0x42, KLASS.BUILTIN, word, start, depth);             // B
        } else if (SQL_KEYWORD_REUSE.has(lower)) {
          emit(SQL_KEYWORD_REUSE.get(lower), KLASS.KEYWORD, word, start, depth);
        } else if (d.keywords.has(lower)) {
          // imported keyword — treated as an identifier (same lexical shape,
          // same interned pool), mnemonic decoded via SQL_EXTKW_INDEX
          emit(T_EXTKW, KLASS.IDENT, word, start, depth);
        } else {
          emit(T.IDENT, KLASS.IDENT, word, start, depth);            // I
        }
        i = j; continue;
      }
      if (c === 0x28 || c === 0x5B) {                               // ( [
        const idx = emit(c, KLASS.BRACKET, src[i], start, depth);
        brStack.push({ idx, close: c === 0x28 ? 0x29 : 0x5D });
        depth++;
        i++; continue;
      }
      if (c === 0x29 || c === 0x5D) {                               // ) ]
        depth = depth > 0 ? depth - 1 : 0;
        const idx = emit(c, KLASS.BRACKET, src[i], start, depth);
        const top = brStack[brStack.length - 1];
        if (top && top.close === c) {
          brStack.pop();
          link(top.idx, idx);
        }
        i++; continue;
      }
      if (c === 0x3A && src.charCodeAt(i + 1) === 0x3D) {           // := — assignment ROLE
        emit(d.opRoles.get(':='), KLASS.OP, ':=', start, depth);
        i += 2; continue;
      }
      if (c === 0x2E && src.charCodeAt(i + 1) === 0x2E) {           // .. range
        emit(OPS.get('..'), KLASS.OP, '..', start, depth);
        i += 2; continue;
      }
      if (OP_CHARS.has(src[i])) {                                   // ops, longest match
        // dialect spellings resolve to ROLE bytes first (= -> equality,
        // <> / ^= -> not-equal, || -> concat), then the shared registry
        let oplen = 1;
        for (const l of [3, 2]) {
          const cand = src.slice(i, i + l);
          if (i + l <= len && (d.opRoles.has(cand) || OPS.has(cand))) { oplen = l; break; }
        }
        const lex = src.slice(i, i + oplen);
        emit(d.opRoles.get(lex) ?? OPS.get(lex) ?? c, KLASS.OP, lex, start, depth);
        i += oplen; continue;
      }
      emit(c < 128 ? c : T.OP, KLASS.PUNCT, src[i], start, depth);  // ; , . : @ %…
      i++;
    }

    return tp.finish(this, src, TAG_CLASS_SQL, true, SQL_EXTKW_INDEX);
  }

  // Oracle string: '…' where '' (doubled quote) is the escape; may span lines.
  _sqlStr(src, i) {
    const len = src.length;
    let j = i + 1;
    while (j < len) {
      if (src.charCodeAt(j) === 0x27) {
        if (src.charCodeAt(j + 1) === 0x27) { j += 2; continue; }   // '' — escaped quote
        return j + 1;
      }
      j++;
    }
    return len;   // unterminated: token to EOF (start is honest)
  }

  // Oracle q-quoting: q'X…X' where X is a chosen delimiter; the bracket pairs
  // ( [ { < close with their partners. Another §2a parameterised end.
  _qQuote(src, i, quotePos) {
    const len = src.length;
    const open = src.charCodeAt(quotePos + 1);
    const PAIR = { 0x28: 0x29, 0x5B: 0x5D, 0x7B: 0x7D, 0x3C: 0x3E };
    const close = PAIR[open] ?? open;
    let j = quotePos + 2;
    while (j < len) {
      if (src.charCodeAt(j) === close && src.charCodeAt(j + 1) === 0x27) return j + 2;
      j++;
    }
    return len;
  }

  // Rust raw string / raw identifier, decided AFTER the ident scan stopped at
  // the '#' or '"' — bounded forward peek, no backtracking, nothing un-emitted.
  //   r#*"  …  "#*   raw string: the closer is '"' + the CAPTURED hash count;
  //                  NO escape processing inside (that is the point of raw)
  //   r#ident        raw identifier (exactly one hash, then ident-start)
  // Returns { end, tag } or null (plain ident after all — e.g. a variable r).
  _rawOpen(src, j, word) {
    const len = src.length;
    let k = j;
    while (k < len && src.charCodeAt(k) === 0x23) k++;   // count '#'s
    const hashes = k - j;
    if (k < len && src.charCodeAt(k) === 0x22) {
      // raw string: scan for '"' followed by `hashes` '#'s — parameterised end
      let p = k + 1;
      while (p < len) {
        if (src.charCodeAt(p) === 0x22) {
          let h = 0;
          while (h < hashes && src.charCodeAt(p + 1 + h) === 0x23) h++;
          if (h === hashes) return { end: p + 1 + hashes, tag: T.STRING };
        }
        p++;
      }
      return { end: len, tag: T.STRING };   // unterminated: token to EOF (start is honest)
    }
    if (word.endsWith('r') && hashes === 1 && k < len && isIdentStart(src.charCodeAt(k))) {
      let p = k + 1;
      while (p < len && isIdentPart(src.charCodeAt(p))) p++;
      return { end: p, tag: T.IDENT };      // raw identifier r#match
    }
    return null;
  }

  // Rust `'`: char literal ('x', '\n', '\u{1F600}') vs lifetime ('a, 'static).
  // Lifetime iff ident-start follows the quote and the char after that is not
  // the closing quote; '\…' is always a char literal.
  _charOrLifetime(src, i) {
    const len = src.length;
    const c1 = src.charCodeAt(i + 1);
    if (c1 === 0x5C) {                                  // '\…' — char with escape
      let p = i + 2;
      while (p < len && src.charCodeAt(p) !== 0x27 && src.charCodeAt(p) !== 0x0A) p++;
      return { end: Math.min(p + 1, len), lifetime: false };
    }
    if (isIdentStart(c1) && src.charCodeAt(i + 2) !== 0x27) {
      let p = i + 2;                                    // lifetime: 'name
      while (p < len && isIdentPart(src.charCodeAt(p))) p++;
      return { end: p, lifetime: true };
    }
    // plain char 'x' (or a lone quote — consume to the close on this line)
    let p = i + 1;
    while (p < len && src.charCodeAt(p) !== 0x27 && src.charCodeAt(p) !== 0x0A) p++;
    return { end: Math.min(p + 1, len), lifetime: false };
  }

  _str(src, i, quote) {
    const len = src.length;
    let j = i + 1;
    while (j < len) {
      const c = src.charCodeAt(j);
      if (c === 0x5C) { j += 2; continue; }
      if (c === 0x0A) return j;          // newline-bounded: token ends here
      if (c === quote) return j + 1;
      j++;
    }
    return len;
  }

  _tmpl(src, i) {
    const len = src.length;
    let j = i + 1;
    while (j < len) {
      const c = src.charCodeAt(j);
      if (c === 0x5C) { j += 2; continue; }
      if (c === 0x60) return j + 1;
      j++;
    }
    return len;   // unterminated: token runs to EOF (start is honest; see lexical-scanner for the seam)
  }

  _regex(src, i) {
    const len = src.length;
    let j = i + 1;
    let inClass = false;
    while (j < len) {
      const c = src.charCodeAt(j);
      if (c === 0x0A) return -1;
      if (c === 0x5C) { j += 2; continue; }
      if (c === 0x5B) inClass = true;
      else if (c === 0x5D) inClass = false;
      else if (c === 0x2F && !inClass) { j++; while (j < len && isIdentPart(src.charCodeAt(j))) j++; return j; }
      j++;
    }
    return -1;
  }

  _num(src, i, bigint = false) {
    const len = src.length;
    let j = i;
    if (src.charCodeAt(j) === 0x30 && j + 1 < len && /[xXbBoO]/.test(src[j + 1])) {
      j += 2; while (j < len && /[0-9a-fA-F_]/.test(src[j])) j++;
    } else {
      while (j < len && /[\d_]/.test(src[j])) j++;
      if (src[j] === '.' && /\d/.test(src[j + 1] ?? '')) { j++; while (j < len && /[\d_]/.test(src[j])) j++; }
      // an exponent only when digits follow ('1else' / '3eggs' stay apart)
      if (/[eE]/.test(src[j] ?? '')) {
        const k = /[+-]/.test(src[j + 1] ?? '') ? j + 2 : j + 1;
        if (/\d/.test(src[k] ?? '')) { j = k; while (j < len && /\d/.test(src[j])) j++; }
      }
    }
    if (bigint && src[j] === 'n') j++;   // BigInt (JS only)
    return j;
  }

  _result(src, tagArr, poolArr, offArr, linkArr, depthArr, n, pools, classTable = TAG_CLASS, xml = false, extkwIndex = null) {
    const tagOf    = (t) => tagArr[t];
    const charOf   = (t) => String.fromCharCode(tagArr[t]);
    const classOf  = (t) => classTable[tagArr[t]];
    const lexemeOf = (t) => pools[classTable[tagArr[t]]][poolArr[t]].lexeme;
    const offsetOf = (t) => offArr[t];
    const linkOf   = (t) => linkArr[t];
    const depthOf  = (t) => depthArr[t];

    // The exact source text of one token. For XML tag tokens the pooled value
    // is the NAME (interned, shared by open and close); the surrounding syntax
    // ('<', '</', an absorbed '>' or '/>') is recovered from the token's source
    // SPAN — tokens are contiguous, so span = this offset to the next. This is
    // §13b's offset+length raw-slice option, applied to the tag class.
    const rawOf = (t) => {
      if (xml && classTable[tagArr[t]] === KLASS.TAG) {
        return src.slice(offArr[t], t + 1 < n ? offArr[t + 1] : src.length);
      }
      return lexemeOf(t);
    };

    // The printable mnemonic of one token. Usually the tag byte's char;
    // OPERATORS render their full pooled lexeme ('&&', '>=', '++') — the tag
    // byte is the family, the lexeme is the exact operator, and ops are short
    // enough to show whole (the cpp-digraph precedent: the projection may be
    // wider than one char per token).
    const mnemonicOf = (t) => {
      const b = tagArr[t];
      if (b === TAG_NL) return '\\n';                      // printable escape (dumps)
      if (b === TAG_INDENT) return ':{';                     // indent family digraphs —
      if (b === TAG_DEDENT) return '}:';                     // role kept, braces not overloaded
      if (b === TAG_COMMENT_ML) {                            // C(n), n = newlines inside
        return `C(${(lexemeOf(t).match(/\n/g) || []).length})`;
      }
      if (classTable[b] === KLASS.OP) return OP_LITERAL[b] ?? lexemeOf(t);
      if (b === T_EXTKW && extkwIndex) {                       // imported keyword — the
        const lex = lexemeOf(t);                               // caller's own CSV-position
        const idx = extkwIndex.get(lex) ?? extkwIndex.get(lex.toLowerCase());  // index (exact
        return idx !== undefined ? `id${idx}` : 'I';           // case first, then ci fallback)
      }
      return String.fromCharCode(b);
    };

    // One mnemonic per token — keywords whisper, literals shout, brackets are
    // literal, operators show themselves, whitespace breathes. Ghost source.
    // (In XML mode, open/close tags project as `{` / `}` — the structural
    // role, not the surface syntax.)
    function toPrintable() {
      let out = '';
      // TAG_NL renders as a REAL newline here: the ghost breaks lines where
      // the source does (dumps use the escaped form via mnemonicOf). A
      // multi-line comment DISPLAYS AS THE WHITESPACE IT OCCUPIES — just its
      // line breaks — so the ghost stays line-aligned with the source
      // (C(n) is the dump form, not the ghost form).
      for (let t = 0; t < n; t++) {
        const b = tagArr[t];
        if (b === TAG_NL) out += '\n';
        else if (b === TAG_COMMENT_ML) out += '\n'.repeat((lexemeOf(t).match(/\n/g) || []).length);
        else out += mnemonicOf(t);
      }
      return out;
    }

    // Byte-for-byte reconstruction from the pools — the §13b losslessness proof,
    // now on the unified tape (tag tokens restore their implied '<' / '</').
    function reconstruct() {
      let out = '';
      for (let t = 0; t < n; t++) out += rawOf(t);
      return out;
    }

    // The listed-next-to-the-lexer view: tag char, class, depth, link, lexeme.
    function dump({ limit = n } = {}) {
      const rows = [];
      for (let t = 0; t < Math.min(n, limit); t++) {
        const lex = lexemeOf(t).replace(/\n/g, '↵').replace(/\t/g, '→');
        const link = linkArr[t] === -1 ? '' : ` →[${linkArr[t]}]`;
        rows.push(`[${String(t).padStart(4)}] ${mnemonicOf(t).padEnd(4)} ${KLASS_NAME[classOf(t)].padEnd(8)} d=${depthArr[t]}${link.padEnd(8)} ${lex.length > 28 ? lex.slice(0, 28) + '…' : lex}`);
      }
      return rows.join('\n');
    }

    function poolStats() {
      const tokensByClass = new Array(KLASS_NAME.length).fill(0);
      for (let t = 0; t < n; t++) tokensByClass[classTable[tagArr[t]]]++;
      return KLASS_NAME.map((name, k) => ({
        name, interned: INTERNED.has(k), tokens: tokensByClass[k], entries: pools[k].length,
      }));
    }

    function occurrences(klass, lexeme) {
      if (!INTERNED.has(klass)) return null;
      for (const e of pools[klass]) if (e.lexeme === lexeme) return e.occ;
      return [];
    }

    // Minimal balance query on the unified tape: unmatched/orphan brackets and
    // tags with both boundaries where known. (Full seam machinery — cpp family,
    // provenance — stays with lexical-scanner until that migration.)
    function repairMap() {
      const findings = [];
      for (let t = 0; t < n; t++) {
        const k = classTable[tagArr[t]];
        if ((k !== KLASS.BRACKET && k !== KLASS.TAG) || linkArr[t] !== -1) continue;
        const isTag = k === KLASS.TAG;
        const ch = isTag ? lexemeOf(t) : charOf(t);
        if (IS_OPEN.has(tagArr[t]) || tagArr[t] === 0x7B || tagArr[t] === TAG_INDENT) {
          findings.push({ kind: isTag ? 'unclosed-tag' : 'unmatched-open', char: ch, offset: offArr[t], startOffset: offArr[t], endOffset: src.length, tapeIndex: t });
        } else {
          findings.push({ kind: isTag ? 'orphan-close-tag' : 'orphan-close', char: ch, offset: offArr[t], tapeIndex: t });
        }
      }
      return findings;
    }

    return {
      length: n, tagArr, poolArr, offArr, linkArr, depthArr, pools, src,
      KLASS, KLASS_NAME, INTERNED,
      tagOf, charOf, classOf, lexemeOf, offsetOf, linkOf, depthOf, rawOf, mnemonicOf,
      toPrintable, reconstruct, dump, poolStats, occurrences, repairMap,
    };
  }
}

// ── jpeg / tiff names ───────────────────────────────────────────────────────
// JPEG markers by code; TIFF field types' sizes; TIFF/EXIF tags by number
// (GPS and Interop directories number their own tags from 0).
const JPEG_MARKERS = { 0x01: 'TEM', 0xC4: 'DHT', 0xC8: 'JPG', 0xCC: 'DAC', 0xD8: 'SOI', 0xD9: 'EOI', 0xDA: 'SOS',
  0xDB: 'DQT', 0xDC: 'DNL', 0xDD: 'DRI', 0xDE: 'DHP', 0xDF: 'EXP', 0xFE: 'COM' };
const hex4 = (n) => `0x${n.toString(16).toUpperCase().padStart(4, '0')}`;
function jpegMarkerName(c) {
  if (JPEG_MARKERS[c]) return JPEG_MARKERS[c];
  if (c >= 0xC0 && c <= 0xCF) return `SOF${c - 0xC0}`;
  if (c >= 0xD0 && c <= 0xD7) return `RST${c - 0xD0}`;
  if (c >= 0xE0 && c <= 0xEF) return `APP${c - 0xE0}`;
  if (c >= 0xF0 && c <= 0xFD) return `JPG${c - 0xF0}`;
  return `0xFF${c.toString(16).toUpperCase().padStart(2, '0')}`;
}
const PNG_SIGNATURE = '\x89PNG\r\n\x1A\n';
const PNG_CRITICAL = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);
// BYTE ASCII SHORT LONG RATIONAL SBYTE UNDEFINED SSHORT SLONG SRATIONAL FLOAT DOUBLE IFD
const TIFF_TYPE_SIZE = [undefined, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const EXIF_TAGS = {
  0x00FE: 'NewSubfileType', 0x0100: 'ImageWidth', 0x0101: 'ImageLength', 0x0102: 'BitsPerSample', 0x0103: 'Compression',
  0x0106: 'PhotometricInterpretation', 0x010E: 'ImageDescription', 0x010F: 'Make', 0x0110: 'Model', 0x0111: 'StripOffsets',
  0x0112: 'Orientation', 0x0115: 'SamplesPerPixel', 0x0116: 'RowsPerStrip', 0x0117: 'StripByteCounts', 0x011A: 'XResolution',
  0x011B: 'YResolution', 0x011C: 'PlanarConfiguration', 0x0128: 'ResolutionUnit', 0x0131: 'Software', 0x0132: 'DateTime',
  0x013B: 'Artist', 0x013E: 'WhitePoint', 0x013F: 'PrimaryChromaticities', 0x0142: 'TileWidth', 0x0143: 'TileLength',
  0x0144: 'TileOffsets', 0x0145: 'TileByteCounts', 0x014A: 'SubIFDs', 0x0201: 'JPEGInterchangeFormat',
  0x0202: 'JPEGInterchangeFormatLength', 0x0211: 'YCbCrCoefficients', 0x0212: 'YCbCrSubSampling', 0x0213: 'YCbCrPositioning',
  0x0214: 'ReferenceBlackWhite', 0x02BC: 'XMP', 0x8298: 'Copyright', 0x829A: 'ExposureTime', 0x829D: 'FNumber', 0x83BB: 'IPTC',
  0x8769: 'ExifIFD', 0x8773: 'ICCProfile', 0x8822: 'ExposureProgram', 0x8825: 'GPSInfo', 0x8827: 'ISOSpeedRatings',
  0x8830: 'SensitivityType', 0x9000: 'ExifVersion', 0x9003: 'DateTimeOriginal', 0x9004: 'DateTimeDigitized',
  0x9010: 'OffsetTime', 0x9011: 'OffsetTimeOriginal', 0x9012: 'OffsetTimeDigitized', 0x9101: 'ComponentsConfiguration',
  0x9102: 'CompressedBitsPerPixel', 0x9201: 'ShutterSpeedValue', 0x9202: 'ApertureValue', 0x9203: 'BrightnessValue',
  0x9204: 'ExposureBiasValue', 0x9205: 'MaxApertureValue', 0x9206: 'SubjectDistance', 0x9207: 'MeteringMode',
  0x9208: 'LightSource', 0x9209: 'Flash', 0x920A: 'FocalLength', 0x9214: 'SubjectArea', 0x927C: 'MakerNote',
  0x9286: 'UserComment', 0x9290: 'SubSecTime', 0x9291: 'SubSecTimeOriginal', 0x9292: 'SubSecTimeDigitized',
  0xA000: 'FlashpixVersion', 0xA001: 'ColorSpace', 0xA002: 'PixelXDimension', 0xA003: 'PixelYDimension',
  0xA004: 'RelatedSoundFile', 0xA005: 'InteropIFD', 0xA20E: 'FocalPlaneXResolution', 0xA20F: 'FocalPlaneYResolution',
  0xA210: 'FocalPlaneResolutionUnit', 0xA217: 'SensingMethod', 0xA300: 'FileSource', 0xA301: 'SceneType',
  0xA401: 'CustomRendered', 0xA402: 'ExposureMode', 0xA403: 'WhiteBalance', 0xA404: 'DigitalZoomRatio',
  0xA405: 'FocalLengthIn35mmFilm', 0xA406: 'SceneCaptureType', 0xA407: 'GainControl', 0xA408: 'Contrast',
  0xA409: 'Saturation', 0xA40A: 'Sharpness', 0xA420: 'ImageUniqueID', 0xA430: 'CameraOwnerName',
  0xA431: 'BodySerialNumber', 0xA432: 'LensSpecification', 0xA433: 'LensMake', 0xA434: 'LensModel',
  0xC4A5: 'PrintIM', 0xC612: 'DNGVersion', 0xC614: 'UniqueCameraModel',
};
const GPS_TAGS = ['GPSVersionID', 'GPSLatitudeRef', 'GPSLatitude', 'GPSLongitudeRef', 'GPSLongitude', 'GPSAltitudeRef',
  'GPSAltitude', 'GPSTimeStamp', 'GPSSatellites', 'GPSStatus', 'GPSMeasureMode', 'GPSDOP', 'GPSSpeedRef', 'GPSSpeed',
  'GPSTrackRef', 'GPSTrack', 'GPSImgDirectionRef', 'GPSImgDirection', 'GPSMapDatum', 'GPSDestLatitudeRef',
  'GPSDestLatitude', 'GPSDestLongitudeRef', 'GPSDestLongitude', 'GPSDestBearingRef', 'GPSDestBearing',
  'GPSDestDistanceRef', 'GPSDestDistance', 'GPSProcessingMethod', 'GPSAreaInformation', 'GPSDateStamp', 'GPSDifferential',
  'GPSHPositioningError'];
const INTEROP_TAGS = { 1: 'InteroperabilityIndex', 2: 'InteroperabilityVersion' };
function exifTagName(tag, ifd) {
  const name = ifd === 'GPS' ? GPS_TAGS[tag] : ifd === 'Interop' ? INTEROP_TAGS[tag] : EXIF_TAGS[tag];
  return name ?? hex4(tag);
}

// ── language dispatch (shared by tdump / tfind / tfreq) ─────────────────────
const LANGS = ['js', 'xml', 'html', 'rust', 'sql', 'py', 'yaml', 'json5', 'qmd', 'ics', 'eml', 'zip', 'jpeg', 'tiff', 'png'];
const EXT_LANG = {
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js',
  '.xml': 'xml', '.svg': 'xml',
  '.html': 'html', '.htm': 'html',
  '.rs': 'rust',
  '.sql': 'sql', '.pks': 'sql', '.pkb': 'sql', '.plsql': 'sql',
  '.py': 'py',
  '.yaml': 'yaml', '.yml': 'yaml',
  '.json': 'json5', '.json5': 'json5', '.jsonc': 'json5',
  '.qmd': 'qmd',
  '.ics': 'ics', '.vcf': 'ics',
  '.eml': 'eml', '.mht': 'eml', '.mhtml': 'eml',
  '.zip': 'zip', '.jar': 'zip', '.docx': 'zip', '.xlsx': 'zip', '.pptx': 'zip',
  '.odt': 'zip', '.ods': 'zip', '.odp': 'zip', '.epub': 'zip',
  '.jpg': 'jpeg', '.jpeg': 'jpeg', '.jpe': 'jpeg', '.jfif': 'jpeg',
  '.tif': 'tiff', '.tiff': 'tiff', '.dng': 'tiff', '.nef': 'tiff', '.cr2': 'tiff', '.arw': 'tiff',
  '.rw2': 'tiff', '.orf': 'tiff', '.pef': 'tiff',
  '.png': 'png', '.apng': 'png',
};

// Language for a file path by extension, or null when unknown.
function langOfPath(path) {
  const m = /\.[^./\\]+$/.exec(String(path));
  return m ? EXT_LANG[m[0].toLowerCase()] ?? null : null;
}

// How to read a file of this language: binary formats as latin1 (one char
// per byte, offsets are byte offsets), text as UTF-8.
const BINARY = new Set(['zip', 'jpeg', 'tiff', 'png']);
function sourceEncoding(lang) { return BINARY.has(lang) ? 'latin1' : 'utf8'; }

// Tokenize src as one of LANGS (anything else: JS).
function tokenizeAs(src, lang) {
  const u = new UniLexer();
  switch (lang) {
    case 'xml':   return u.tokenizeXml(src);
    case 'html':  return u.tokenizeHtml(src);
    case 'rust':  return u.tokenizeRust(src);
    case 'sql':   return u.tokenizeSql(src);
    case 'py':    return u.tokenizePy(src);
    case 'yaml':  return u.tokenizeYaml(src);
    case 'json5': return u.tokenizeJson5(src);
    case 'qmd':   return u.tokenizeQmd(src);
    case 'ics':   return u.tokenizeIcs(src);
    case 'eml':   return u.tokenizeEml(src);
    case 'zip':   return u.tokenizeZip(src);
    case 'jpeg':  return u.tokenizeJpeg(src);
    case 'tiff':  return u.tokenizeTiff(src);
    case 'png':   return u.tokenizePng(src);
    default:    return u.tokenize(src);
  }
}

export { UniLexer, KLASS, KLASS_NAME, TAG_CLASS, INTERNED, LANGS, EXT_LANG, langOfPath, tokenizeAs, sourceEncoding };
