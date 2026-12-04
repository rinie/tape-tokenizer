// tape-defs.js — the tape's shared vocabulary: the coarse classes, the
// structural tag bytes, and the tag byte → class tables. unilexer.js and
// every format module in formats/ build their tapes from these.

import { T, KEYWORDS, OPS, OP_CONCAT } from './token-tags.js';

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

// pdf rides the XML table too — objects, dicts, streams and xref sections
// are elements ({ } ~ with their name), arrays brackets — plus the token
// language inside objects: names (I), integers (N), reals (D), strings
// literal and hex ("), keywords (k: true, null, R, trailer, %%EOF, …)
const TAG_CLASS_PDF = TAG_CLASS_XML.slice();
TAG_CLASS_PDF[0x5B] = KLASS.BRACKET;
TAG_CLASS_PDF[0x5D] = KLASS.BRACKET;
TAG_CLASS_PDF[T.NUMBER] = KLASS.NUMBER;
TAG_CLASS_PDF[T.DOUBLE] = KLASS.NUMBER;
TAG_CLASS_PDF[0x6B] = KLASS.KEYWORD;

export { TAG_IMPLIED, KLASS, KLASS_NAME, TAG_WS, TAG_NL, TAG_INDENT, TAG_DEDENT, TAG_COMMENT, TAG_COMMENT_ML, T_EXTKW, TAG_CLASS, INTERNED, TAG_CLASS_XML, TAG_CLASS_QMD, TAG_CLASS_PDF };
