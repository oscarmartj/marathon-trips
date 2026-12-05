// Tests for scripts/check-no-skipped.mjs in CI mode (run by `pnpm lint`): it must fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts/check-no-skipped.mjs');

function testFiles(pkgDir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.next' || e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.tsx?$/.test(e.name)) out.push(p);
    }
  };
  for (const sub of ['src', 'test']) {
    try {
      if (statSync(join(root, pkgDir, sub)).isDirectory()) walk(join(root, pkgDir, sub));
    } catch {
      /* no such folder */
    }
  }
  return out;
}

const report = (files, extra = {}) => ({
  numTotalTests: files.length,
  numPendingTests: 0,
  numTodoTests: 0,
  numFailedTests: 0,
  numFailedTestSuites: 0,
  testResults: files.map((name) => ({ name })),
  ...extra,
});

function setup({ shards = 2, mutate = () => {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nsk-'));
  const api = testFiles('apps/api');
  const reports = { 'web.json': report(testFiles('apps/web')), 'shared.json': report(testFiles('packages/shared')) };
  for (let i = 1; i <= shards; i++) {
    reports[`api-shard-${i}-of-${shards}.json`] = report(api.filter((_, n) => n % shards === i - 1));
  }
  mutate(reports);
  mkdirSync(dir, { recursive: true });
  for (const [name, r] of Object.entries(reports)) writeFileSync(join(dir, name), JSON.stringify(r));
  return dir;
}

const run = (dir, expect = 'api=2,web=1,shared=1') =>
  spawnSync('node', [script, '--dir', dir, '--expect', expect], { encoding: 'utf8' });

test('passes when every shard ran and every test file ran once', () => {
  const r = run(setup());
  assert.equal(r.status, 0, r.stderr);
});

test('fails when a shard report is missing', () => {
  const r = run(setup({ mutate: (x) => delete x['api-shard-2-of-2.json'] }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /missing report api-shard-2-of-2\.json/);
});

test('fails when a test file is in no report', () => {
  const r = run(setup({ mutate: (x) => x['api-shard-1-of-2.json'].testResults.pop() }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /in no report/);
});

test('fails when a test file ran in two shards', () => {
  const r = run(
    setup({ mutate: (x) => x['api-shard-2-of-2.json'].testResults.push(x['api-shard-1-of-2.json'].testResults[0]) }),
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ran in both/);
});

test('fails on a skipped, todo or failed test', () => {
  for (const key of ['numPendingTests', 'numTodoTests', 'numFailedTests']) {
    const r = run(setup({ mutate: (x) => (x['web.json'][key] = 1) }));
    assert.notEqual(r.status, 0, key);
  }
});

test('fails when the shard count in the reports differs from the expected one', () => {
  const r = run(setup({ shards: 3 }));
  assert.notEqual(r.status, 0);
});

test('fails with no reports and with a bad --expect', () => {
  assert.notEqual(run(mkdtempSync(join(tmpdir(), 'nsk-'))).status, 0);
  assert.notEqual(run(setup(), 'api=0').status, 0);
  assert.notEqual(spawnSync('node', [script, '--dir', setup()], { encoding: 'utf8' }).status, 0);
});
