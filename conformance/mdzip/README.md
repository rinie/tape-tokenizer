# MDZip conformance fixtures

These files are copied unchanged from the MDZip specification's shared
fixtures: <https://github.com/mdzip-project/mdzip-spec>, folder `fixtures/`,
commit `bd5a64848ddc95a2619c4e9aef3c1cea64aaa2c5` (spec 1.2.2,
2026-12-07). They are © 2026 MDZip contributors, licensed under
[Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).

`conformance/mdzip.js` runs them against tape-tokenizer's mdz mode
(`formats/mdz.js`, `formats/mdz.view.js`); `test.js` pins the result.

Copied: the case files for entry paths, entry sets, path matching, the
manifest, the entry point and link resolution, the archive and resource-limit
cases, and the archives those use. Not copied: the producer round-trip and
create-filter cases (tape-tokenizer writes no archives) and the rendering
checks of `hostile-content-cases.json` (it renders nothing); the
`hostile-content.mdz` archive itself is here, read like any other.
