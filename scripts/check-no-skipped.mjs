#!/usr/bin/env node
// Fails if any Vitest JSON report shows skipped, todo, pending or failed tests, or if none exist.
//
// Local mode (no arguments): reads <package>/test-results/vitest.json of every package, as `pnpm test` writes them.
//
// CI mode (`--dir <dir> --expect api=4,web=1,shared=1`): reads the reports that the split CI jobs upload, named
//   <package>.json                      (one report for the package), or
//   <package>-shard-<i>-of-<n>.json     (one report per Vitest shard).
// It fails closed: every expected report must exist (all shards of each package), and the test files that the
// reports cover must be exactly the test files in the repository for that package, each in exactly one report.
// So a shard that did not run, ran twice or silently dropped a file cannot pass.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const root = opt('--root') ? resolve(opt('--root')) : join(dirname(fileURLToPath(import.meta.url)), '..');
const dirArg = opt('--dir');
const expectArg = opt('--expect');
let bad = false;
const fail = (msg) => {
  console.error(msg);
  bad = true;
};

function checkReport(label, r) {
  const skipped = (r.numPendingTests ?? 0) + (r.numTodoTests ?? 0);
  if (skipped > 0 || r.numFailedTests > 0 || r.numFailedTestSuites > 0) {
    fail(`${label}: ${skipped} skipped/todo, ${r.numFailedTests} failed tests, ${r.numFailedTestSuites ?? 0} failed suites`);
  }
  // Second line of defence: Vitest sets success=false on an unhandled error outside any test.
  if (r.success === false) fail(`${label}: the run is marked unsuccessful (success=false)`);
}

if (dirArg === undefined) {
  const reports = [];
  for (const group of ['apps', 'packages']) {
    for (const pkg of readdirSync(join(root, group))) {
      const file = join(root, group, pkg, 'test-results/vitest.json');
      if (existsSync(file)) reports.push(file);
    }
  }
  if (reports.length === 0) {
    console.error('No test reports found: run the tests first.');
    process.exit(1);
  }
  for (const file of reports) checkReport(file, JSON.parse(readFileSync(file, 'utf8')));
  if (bad) process.exit(1);
  console.log(`OK: ${reports.length} reports, no skipped or todo tests`);
  process.exit(0);
}

// CI mode.
const PACKAGES = { api: 'apps/api', web: 'apps/web', shared: 'packages/shared' };
const expected = new Map();
for (const part of (expectArg ?? '').split(',').filter(Boolean)) {
  const [pkg, n] = part.split('=');
  if (!(pkg in PACKAGES) || !/^[1-9]\d*$/.test(n ?? '')) {
    console.error(`Bad --expect entry "${part}" (use api=4,web=1,shared=1)`);
    process.exit(1);
  }
  expected.set(pkg, Number(n));
}
if (expected.size === 0) {
  console.error('CI mode needs --expect, for example --expect api=4,web=1,shared=1');
  process.exit(1);
}
// Fail closed on packages: every apps/* and packages/* with a test script or test files must be in --expect, so a new
// package with tests cannot be left out of CI (before the split, `turbo run test` ran them all).
const known = new Set(Object.values(PACKAGES));
for (const group of ['apps', 'packages']) {
  if (!existsSync(join(root, group))) continue;
  for (const name of readdirSync(join(root, group))) {
    const pkgDir = `${group}/${name}`;
    if (known.has(pkgDir) || !statSync(join(root, pkgDir)).isDirectory()) continue;
    let hasTestScript = false;
    try {
      hasTestScript = Boolean(JSON.parse(readFileSync(join(root, pkgDir, 'package.json'), 'utf8')).scripts?.test);
    } catch {
      /* no package.json */
    }
    if (hasTestScript || testFilesOnDisk(pkgDir).length > 0) {
      fail(`${pkgDir} has tests but is not covered by scripts/check-no-skipped.mjs and the CI jobs: add it to PACKAGES, the workflow and --expect`);
    }
  }
}
const dir = resolve(dirArg);
const present = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];

function testFilesOnDisk(pkgDir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.next' || e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.tsx?$/.test(e.name)) out.push(relative(root, p).split('\\').join('/'));
    }
  };
  for (const sub of ['src', 'test']) if (existsSync(join(root, pkgDir, sub))) walk(join(root, pkgDir, sub));
  return out;
}

let totalTests = 0;
const allNames = [];
for (const [pkg, count] of expected) {
  const pkgDir = PACKAGES[pkg];
  const names = [];
  if (count === 1) names.push(`${pkg}.json`);
  else for (let i = 1; i <= count; i++) names.push(`${pkg}-shard-${i}-of-${count}.json`);
  allNames.push(...names);
  const covered = new Map(); // test file -> report name
  let tests = 0;
  for (const name of names) {
    if (!present.includes(name)) {
      fail(`${pkg}: missing report ${name}`);
      continue;
    }
    let r;
    try {
      r = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      fail(`${name}: not valid JSON`);
      continue;
    }
    checkReport(name, r);
    if (!(r.numTotalTests > 0)) fail(`${name}: no tests ran`);
    tests += r.numTotalTests ?? 0;
    for (const t of r.testResults ?? []) {
      const norm = String(t.name).split('\\').join('/');
      const at = norm.indexOf(`${pkgDir}/`);
      const rel = at === -1 ? norm : norm.slice(at);
      if (covered.has(rel)) fail(`${pkg}: ${rel} ran in both ${covered.get(rel)} and ${name}`);
      covered.set(rel, name);
    }
  }
  const onDisk = testFilesOnDisk(pkgDir);
  const missing = onDisk.filter((f) => !covered.has(f));
  const unknown = [...covered.keys()].filter((f) => !onDisk.includes(f));
  if (missing.length) fail(`${pkg}: ${missing.length} test files in no report, for example ${missing.slice(0, 3).join(', ')}`);
  if (unknown.length) fail(`${pkg}: ${unknown.length} reported files not found on disk, for example ${unknown.slice(0, 3).join(', ')}`);
  console.log(`${pkg}: ${names.length} report(s), ${covered.size} test files, ${tests} tests`);
  totalTests += tests;
}
const stray = present.filter((f) => !allNames.includes(f));
if (stray.length) fail(`unexpected report files ${stray.join(', ')}`);
if (bad) process.exit(1);
console.log(`OK: no skipped, todo or failed tests; every test file ran exactly once; ${totalTests} tests in total`);
