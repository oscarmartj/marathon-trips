#!/usr/bin/env node
// Gate for the sharded Playwright job (task 18.2). Each CI shard uploads two files into --dir:
//   e2e-list-<i>.json     `playwright test --list --reporter=json` (every test, unsharded)
//   e2e-results-<i>.json  the JSON report of that shard's run (`--shard=<i>/<n>`)
// It fails closed unless: every shard's two files exist (and no others), all shards list the same tests, every listed
// test ran in exactly one shard, nothing ran that is not listed, and every test passed first time (no skipped,
// flaky, failed or expected-to-fail tests, no report-level errors). Usage: node scripts/check-e2e-shards.mjs --dir D --shards N
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const dir = opt('--dir');
const shards = Number(opt('--shards'));
if (!dir || !Number.isInteger(shards) || shards < 1) {
  console.error('Usage: node scripts/check-e2e-shards.mjs --dir <dir> --shards <n>');
  process.exit(2);
}

const problems = [];
const fail = (msg) => problems.push(msg);

const read = (name) => {
  const file = join(dir, name);
  if (!existsSync(file)) {
    fail(`missing ${name}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`${name} is not valid JSON (${e.message})`);
    return null;
  }
};

/** Every spec in a Playwright JSON report, keyed by its stable id. */
function specsOf(report) {
  const out = new Map();
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) out.set(spec.id, { label: `${spec.file} > ${spec.title}`, tests: spec.tests ?? [] });
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return out;
}

const names = existsSync(dir) ? readdirSync(dir) : [];
const wanted = new Set();
for (let i = 1; i <= shards; i++) {
  wanted.add(`e2e-list-${i}.json`);
  wanted.add(`e2e-results-${i}.json`);
}
for (const n of names) if (!wanted.has(n)) fail(`unexpected file ${n}`);

let reference = null;
const ran = new Map();
for (let i = 1; i <= shards; i++) {
  const list = read(`e2e-list-${i}.json`);
  if (list) {
    const ids = specsOf(list);
    if (ids.size === 0) fail(`e2e-list-${i}.json lists no tests`);
    if (!reference) reference = ids;
    else if (ids.size !== reference.size || [...ids.keys()].some((k) => !reference.has(k))) fail(`shard ${i} lists a different set of tests from shard 1`);
  }
  const res = read(`e2e-results-${i}.json`);
  if (!res) continue;
  if ((res.errors ?? []).length) fail(`shard ${i} reported ${res.errors.length} error(s)`);
  const st = res.stats ?? {};
  for (const k of ['unexpected', 'flaky', 'skipped']) if (st[k] !== 0) fail(`shard ${i}: stats.${k} is ${st[k]}, must be 0`);
  if (!(st.expected > 0)) fail(`shard ${i} ran no tests`);
  for (const [id, spec] of specsOf(res)) {
    if (ran.has(id)) fail(`${spec.label} ran in shard ${ran.get(id).shard} and in shard ${i}`);
    ran.set(id, { shard: i, label: spec.label });
    if (spec.tests.length === 0) fail(`${spec.label} has no test entry in shard ${i}`);
    for (const t of spec.tests) {
      if (t.expectedStatus !== 'passed') fail(`${spec.label} is annotated to ${t.expectedStatus} (fail/fixme/skip are not allowed)`);
      if (t.status !== 'expected') fail(`${spec.label} finished as "${t.status}" in shard ${i}`);
      if (!(t.results ?? []).length) fail(`${spec.label} has no result in shard ${i}`);
    }
  }
}

if (reference) {
  for (const [id, spec] of reference) if (!ran.has(id)) fail(`${spec.label} is listed but ran in no shard`);
  for (const [id, r] of ran) if (!reference.has(id)) fail(`${r.label} ran in shard ${r.shard} but is not in the full list`);
}

if (problems.length) {
  for (const p of problems) console.error(`::error::${p}`);
  process.exit(1);
}
console.log(`OK: ${ran.size} end-to-end tests ran exactly once across ${shards} shards, none skipped, flaky or failed.`);
