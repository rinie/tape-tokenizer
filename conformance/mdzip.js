// conformance/mdzip.js — the mdz mode against the MDZip spec's own fixtures
// (conformance/mdzip/, copied from the spec repository; see its README).
//
// The case files test the rules one at a time (formats/mdz.js): entry paths,
// whole entry sets, NFC path matching, the manifest, the entry point, link
// resolution. The archives are read the way tdump --report reads them, and
// their findings compared with what the spec's case says a consumer reports.
// Every case must pass; run() returns the failures.
//
//   node conformance/mdzip.js        (a summary and every failure)

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pathProblem, entrySetProblems, checkManifest, findEntryPoint, resolveLink } from '../formats/mdz.js';

const DIR = new URL('./mdzip/', import.meta.url);
const cases = (f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8'));
export const archivePath = (f) => fileURLToPath(new URL(f, DIR));

// the rule checks: [{ file, name, got, want }] for each case that fails,
// and how many ran
export function runRules() {
  const fails = [];
  let ran = 0;
  const check = (file, name, got, want) => {
    ran++;
    if (JSON.stringify(got) !== JSON.stringify(want)) fails.push({ file, name, got, want });
  };

  for (const c of cases('path-validation-cases.json')) {
    const code = pathProblem(c.path);
    check('path-validation', c.name, code === null ? { valid: true } : { valid: false, errorCode: code }, c.valid ? { valid: true } : { valid: false, errorCode: c.errorCode });
  }

  for (const c of cases('entry-set-cases.json').cases) {
    const errs = entrySetProblems(c.entries).filter((p) => p.code.startsWith('ERR_')).map((p) => p.code);
    check('entry-set', c.name, errs.length ? { valid: false, errorCode: errs[0] } : { valid: true }, c.valid ? { valid: true } : { valid: false, errorCode: c.errorCode });
  }

  for (const c of cases('path-matching-cases.json')) {
    // the matching the rules use: one NFC-keyed lookup, case-sensitive
    const r = resolveLink('index.md', encodeURI(c.lookup), (p) => p === c.entry.normalize('NFC'));
    check('path-matching', c.name, r.kind === 'internal', c.matches);
  }

  for (const c of cases('manifest-cases.json').cases) {
    const r = checkManifest(c.manifestJson);
    const want = { valid: c.expected.valid };
    const got = { valid: r.errors.length === 0 };
    if (!c.expected.valid) { want.errorCode = c.expected.errorCode; got.errorCode = r.errors[0]?.code; }
    if (c.expected.ignoredFields) { want.ignoredFields = c.expected.ignoredFields; got.ignoredFields = r.ignored; }
    if (c.expected.duplicateMembers) { want.duplicateMembers = true; got.duplicateMembers = r.duplicates.length > 0; }
    for (const [ptr, v] of Object.entries(c.expected.values ?? {})) {
      want[ptr] = v;
      got[ptr] = ptr.split('/').slice(1).reduce((o, k) => o?.[k], r.manifest);
    }
    check('manifest', c.name, got, want);
  }

  for (const c of cases('entrypoint-cases.json')) {
    const manifest = c.manifestJson !== undefined ? checkManifest(c.manifestJson).manifest : c.manifest;
    const files = c.files.filter((f) => !f.endsWith('/'));
    const r = findEntryPoint(files, manifest);
    const got = { entry: r.entry };
    const want = { entry: c.expectedEntryPoint };
    if (c.expectedError) { got.code = r.code; want.code = c.expectedError; }
    // a case's names may be written in another normalization form than the entry
    if (got.entry && want.entry && got.entry.normalize('NFC') === want.entry.normalize('NFC')) got.entry = want.entry;
    check('entrypoint', c.name, got, want);
  }

  // links from a document inside an archive. tape-tokenizer reads one
  // archive, with no host: a link that climbs above its root is `outside`,
  // which the spec's cases expect as a host file, another archive, or
  // unresolved for a reason only a host can give (not found there, denied,
  // no host location, unsupported). Never a target inside this archive.
  const links = cases('link-resolution-cases.json');
  const HOST_REASONS = new Set(['not-found', 'denied', 'no-host-location', 'unsupported', 'nested-archive']);
  for (const c of links.cases) {
    if (!c.from.archive) continue;
    const entries = links.host.archives[c.from.archive].entries.map((e) => e.normalize('NFC'));
    const r = resolveLink(c.from.path, c.link, (p) => entries.includes(p));
    const e = c.expected;
    if (r.kind === 'outside') {
      check('link-resolution', c.name, true, e.kind === 'host' || e.kind === 'archive' || (e.kind === 'unresolved' && HOST_REASONS.has(e.reason)));
      continue;
    }
    const want = { kind: e.kind };
    if (e.kind === 'internal') { want.entry = e.entry; if (e.fragment !== undefined) want.fragment = e.fragment; }
    if (e.kind === 'unresolved') want.reason = e.reason;
    check('link-resolution', c.name, r, want);
  }
  return { ran, fails };
}

// what each archive must report (mdz findings by kind, sorted, and the entry
// point), from archive-cases.json, resource-limit-cases.json and the
// fixtures README. Links to a symbolic link are unresolved (a link is never
// followed); hostile-content.mdz links an image it leaves out on purpose.
export const ARCHIVES = {
  'minimal.mdz': { entry: 'index.md', kinds: [] },
  'with-manifest.mdz': { entry: 'index.md', kinds: [] },
  'invalid-missing-index.mdz': { entry: null, kinds: ['mdz-entrypoint-missing'] },
  'invalid-bad-entrypoint.mdz': { entry: null, kinds: ['mdz-entrypoint-missing'] },
  'line-endings-crlf.mdz': { entry: 'index.md', kinds: [] },
  'project-mode.mdz': { entry: 'index.md', kinds: [] },
  'symlink-entries.mdz': { entry: 'index.md', kinds: ['mdz-link-unresolved', 'mdz-link-unresolved', 'mdz-link-unresolved', 'mdz-symlink', 'mdz-symlink', 'mdz-symlink'] },
  'unsupported-compression.mdz': { entry: 'index.md', kinds: ['mdz-zip-invalid'] },
  'hostile-content.mdz': { entry: 'index.md', kinds: ['mdz-link-unresolved'] },
  'limit-forged-size.mdz': { entry: 'index.md', kinds: ['size-mismatch'] },
  'limit-high-ratio.mdz': { entry: 'index.md', kinds: ['mdz-limit-exceeded'] },
  'limit-overlapping-entries.mdz': { entry: 'index.md', kinds: ['mdz-limit-exceeded'] },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ran, fails } = runRules();
  console.log(`MDZip fixtures: ${ran - fails.length} of ${ran} rule cases pass`);
  for (const f of fails) console.log(`  ${f.file}: ${f.name}\n    got  ${JSON.stringify(f.got)}\n    want ${JSON.stringify(f.want)}`);
  process.exit(fails.length ? 1 : 0);
}
