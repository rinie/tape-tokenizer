// entities.js — character references, decoded for display (tdump --clike)
// and for reading HTML out of a MIME part (formats/eml.parts.js).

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

export { decodeEntities };
