import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'check-e2e-shards.mjs');
const spec = (id, status = 'expected', extra = {}) => ({
  id,
  file: `${id}.spec.ts`,
  title: id,
  tests: [{ expectedStatus: 'passed', status, results: status === 'skipped' ? [] : [{ status: 'passed' }], ...extra }],
});
const report = (specs, stats = { expected: specs.length, unexpected: 0, flaky: 0, skipped: 0 }, errors = []) => ({
  suites: [{ title: 'f', specs: specs.slice(0, 1), suites: [{ title: 'nested', specs: specs.slice(1) }] }],
  stats,
  errors,
});
const list = (ids) => report(ids.map((id) => spec(id)));

/** Writes a fixture directory: `files` maps file name to JSON, then runs the gate and returns its exit status. */
function run(files, shards = 2) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-shards-'));
  try {
    for (const [name, json] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(json));
    const r = spawnSync('node', [script, '--dir', dir, '--shards', String(shards)], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const good = () => ({
  'e2e-list-1.json': list(['a', 'b', 'c']),
  'e2e-list-2.json': list(['a', 'b', 'c']),
  'e2e-results-1.json': report([spec('a'), spec('c')]),
  'e2e-results-2.json': report([spec('b')]),
});

test('passes when every listed test ran once and passed', () => {
  const r = run(good());
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /3 end-to-end tests/);
});
test('fails when a shard report is missing', () => {
  const f = good();
  delete f['e2e-results-2.json'];
  assert.equal(run(f).status, 1);
});
test('fails when a listed test ran in no shard', () => {
  const f = good();
  f['e2e-results-2.json'] = report([spec('x')]);
  assert.equal(run(f).status, 1);
});
test('fails when a test ran twice', () => {
  const f = good();
  f['e2e-results-2.json'] = report([spec('b'), spec('a')]);
  assert.equal(run(f).status, 1);
});
test('fails on a skipped test', () => {
  const f = good();
  f['e2e-results-2.json'] = report([spec('b', 'skipped')], { expected: 1, unexpected: 0, flaky: 0, skipped: 1 });
  assert.equal(run(f).status, 1);
});
test('fails on a flaky or failed test', () => {
  for (const status of ['flaky', 'unexpected']) {
    const f = good();
    f['e2e-results-2.json'] = report([spec('b', status)], { expected: 0, unexpected: 1, flaky: 0, skipped: 0 });
    assert.equal(run(f).status, 1, status);
  }
});
test('fails on a test annotated to fail', () => {
  const f = good();
  f['e2e-results-2.json'] = report([spec('b', 'expected', { expectedStatus: 'failed' })]);
  assert.equal(run(f).status, 1);
});
test('fails when shards list different tests', () => {
  const f = good();
  f['e2e-list-2.json'] = list(['a', 'b']);
  assert.equal(run(f).status, 1);
});
test('fails on report errors and on stray files', () => {
  const f = good();
  f['e2e-results-1.json'] = report([spec('a'), spec('c')], { expected: 2, unexpected: 0, flaky: 0, skipped: 0 }, [{ message: 'boom' }]);
  assert.equal(run(f).status, 1);
  const g = good();
  g['extra.json'] = {};
  assert.equal(run(g).status, 1);
});
test('fails when a shard list file is missing', () => {
  const f = good();
  delete f['e2e-list-2.json'];
  const r = run(f);
  assert.equal(r.status, 1);
  assert.match(r.out, /missing e2e-list-2\.json/);
});
test('fails when a shard list is empty', () => {
  const f = good();
  f['e2e-list-1.json'] = { suites: [], stats: {}, errors: [] };
  const r = run(f);
  assert.equal(r.status, 1);
  assert.match(r.out, /lists no tests/);
});
test('fails when a file is not valid JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-shards-'));
  try {
    for (const [name, json] of Object.entries(good())) writeFileSync(join(dir, name), JSON.stringify(json));
    writeFileSync(join(dir, 'e2e-results-2.json'), '{ not json');
    const r = spawnSync('node', [script, '--dir', dir, '--shards', '2'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /not valid JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('fails when a shard reports zero expected tests', () => {
  const f = good();
  f['e2e-results-2.json'] = report([spec('b')], { expected: 0, unexpected: 0, flaky: 0, skipped: 0 });
  const r = run(f);
  assert.equal(r.status, 1);
  assert.match(r.out, /ran no tests/);
});
test('fails when a stats key is missing', () => {
  for (const key of ['unexpected', 'flaky', 'skipped', 'expected']) {
    const f = good();
    const stats = { expected: 1, unexpected: 0, flaky: 0, skipped: 0 };
    delete stats[key];
    f['e2e-results-2.json'] = report([spec('b')], stats);
    assert.equal(run(f).status, 1, key);
  }
});
