import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkAudit, checkExceptions, isoDay } from './check-audit.mjs';

const TODAY = isoDay(new Date());
const day = (offset) => isoDay(new Date(Date.now() + offset * 86_400_000));
const advisory = (severity, name = 'left-pad', id = 'GHSA-aaaa-bbbb-cccc') => ({ severity, module_name: name, github_advisory_id: id, title: 'x', findings: [{ version: '1.0.0', paths: ['a>b'] }] });
const report = (...list) => JSON.stringify({ advisories: Object.fromEntries(list.map((a, i) => [i, a])), metadata: { vulnerabilities: {} } });
const exception = (over = {}) => ({ package: 'left-pad', advisory: 'GHSA-aaaa-bbbb-cccc', reason: 'not reachable', reviewBy: day(30), ...over });
const run = (out, exceptions = []) => checkAudit(out, exceptions, TODAY).errors.join('|');

test('high and critical fail; moderate and low do not', () => {
  assert.equal(run(report()), '');
  assert.equal(run(report(advisory('low'), advisory('moderate'))), '');
  for (const severity of ['high', 'critical']) assert.match(run(report(advisory(severity))), /left-pad.*GHSA-aaaa-bbbb-cccc/, severity);
  // A severity this script does not know is not waved through.
  assert.match(run(report(advisory('severe'))), /left-pad/);
});

test('an exception covers only its own package and advisory', () => {
  assert.equal(run(report(advisory('high')), [exception()]), '');
  assert.match(run(report(advisory('high')), [exception({ package: 'other' })]), /left-pad/);
  assert.match(run(report(advisory('high')), [exception({ advisory: 'GHSA-zzzz-zzzz-zzzz' })]), /left-pad/);
});

test('an exception expires after its review-by date, even when the advisory is gone', () => {
  assert.equal(run(report(advisory('high')), [exception({ reviewBy: TODAY })]), '');
  assert.match(run(report(advisory('high')), [exception({ reviewBy: day(-1) })]), /expired/);
  assert.match(run(report(), [exception({ reviewBy: day(-1) })]), /expired/);
});

test('an exception needs every field and a real date', () => {
  for (const key of ['package', 'advisory', 'reason', 'reviewBy']) assert.match(checkExceptions([exception({ [key]: '' })], TODAY).join(), new RegExp(key), key);
  for (const bad of ['soon', `${day(30)}x`, '2999-13-45', '2999-02-30']) assert.match(checkExceptions([exception({ reviewBy: bad })], TODAY).join(), /reviewBy/, bad);
  assert.match(checkExceptions({}, TODAY).join(), /list/);
});

test('an unused exception is reported and does not fail', () => {
  const result = checkAudit(report(), [exception()], TODAY);
  assert.deepEqual(result.errors, []);
  assert.match(result.notes.join(), /no longer reported/);
});

test('output that is not an audit report is a failure, never a clean result', () => {
  for (const out of ['', 'ENOTFOUND registry', '{}', '{"error":{"code":"ERR_PNPM_AUDIT_BAD_RESPONSE"}}', '{"advisories":{}}', 'null']) {
    assert.match(run(out), /could not be read/, out);
  }
});

test('the committed exceptions are well formed and in date', () => {
  const list = JSON.parse(readFileSync(new URL('./audit-exceptions.json', import.meta.url), 'utf8'));
  assert.deepEqual(checkExceptions(list, TODAY), []);
});

test('CI runs the audit in the static job, with nothing that lets it fail quietly', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = ci.slice(ci.indexOf('\n  static:'), ci.indexOf('\n  test-api:'));
  const step = job.split(/\n {6}- /).find((s) => s.includes('scripts/check-audit.mjs'));
  assert.ok(step, 'no audit step');
  assert.match(step, /run: node scripts\/check-audit\.mjs(\n|$)/);
  assert.doesNotMatch(step, /continue-on-error|\bif:/);
});

test('Dependabot opens security updates only, weekly and grouped, for npm, actions and docker', () => {
  const config = readFileSync(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  const updates = config.split(/\n {2}- /).slice(1);
  assert.deepEqual(updates.map((u) => /package-ecosystem: (\S+)/.exec(u)?.[1]).sort(), ['docker', 'github-actions', 'npm']);
  for (const u of updates) {
    assert.match(u, /open-pull-requests-limit: 0\b/);
    assert.match(u, /interval: weekly/);
    assert.match(u, /applies-to: security-updates/);
  }
  assert.doesNotMatch(config, /auto-?merge/i);
});
