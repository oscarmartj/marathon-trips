// Task 24.17: the assertions of check-caddy.sh on captured logs, without Docker. A log of thousands of lines must give the
// same verdict as a short one: with `pipefail`, a reader that stops at its first match fails the writer of the pipe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('.', import.meta.url));
const visitor = '172.19.0.3';

const line = (logger, more) => `{"level":"error","ts":1798761600.1,"logger":"${logger}",${more}}`;
const request = (method) => `"request":{"method":"${method}","uri":"/account[removed]","headers":{}}`;
const failure = (method, status) => line('http.log.error.log0', `${request(method)},"duration":0.01,"status":${status},"err_id":"abc","err_trace":"reverseproxy (reverseproxy.go:1)"`);
const aborted = line('http.handlers.reverse_proxy', `"msg":"aborting with incomplete response",${request('GET')},"error":"read tcp [address]->[address]: connection reset by peer"`);
const many = (text) => Array.from({ length: 5000 }, () => text);
const healthy = [failure('POST', 502), aborted, ...many(failure('POST', 502)), ...many(aborted)];

/** Calls one function of check-caddy.sh with $own, $log and $visitor set. SIGPIPE is ignored, as in a GitHub Actions step. */
function run(call, { own, log = [], stderr = 'pipe' }) {
  const dir = mkdtempSync(join(tmpdir(), 'check-caddy-test-'));
  try {
    writeFileSync(join(dir, 'own'), own.join('\n'));
    writeFileSync(join(dir, 'log'), log.join('\n'));
    const bash = `trap '' PIPE; dir=$1; source "$2"; own=$(cat "$dir/own"); log=$(cat "$dir/log"); visitor=${visitor}; ${call}`;
    return spawnSync('bash', ['-c', bash, 'test', dir, join(scripts, 'check-caddy.sh')], { encoding: 'utf8', stdio: ['ignore', 'pipe', stderr], maxBuffer: 64 * 1024 * 1024 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const passes = (result) => assert.equal(result.status, 0, result.stderr?.slice(-600));
const fails = (result, message) => {
  assert.equal(result.status, 1, result.stderr?.slice(-600));
  assert.match(result.stderr, message);
};
const broken = 'check_broken Caddyfile.staging';

test('task 24.17: a large log that holds what is wanted passes', () => {
  passes(run(broken, { own: healthy }));
  const statusFirst = '{"status":502,"logger":"http.log.error.log0","request":{"method":"POST"}}';
  passes(run(broken, { own: [statusFirst, aborted, ...many(aborted)] }));
});

test('task 24.17: the broken request must be in Caddy\'s own log, logger and status on one line', () => {
  const own = [aborted, line('http.log.error.log0', '"status":499'), line('http.handlers.reverse_proxy', '"status":502'), ...many(aborted)];
  fails(run(broken, { own }), /the broken request is not in Caddy's own log/);
});

test('task 24.17: a failure written with its message is found, also when nobody reads what is printed', () => {
  for (const logger of ['http.log.error.log0', 'http.stdlib']) {
    const withMessage = line(logger, '"msg":"dial tcp: refused"');
    for (const bad of [withMessage, `{"msg":"x","logger":"${logger}"}`]) {
      const own = [bad, ...healthy, ...many(bad)];
      fails(run(broken, { own }), /a failure is written with its message/);
      // GNU grep writing to /dev/null stops at the first match too.
      assert.equal(run(broken, { own, stderr: 'ignore' }).status, 1);
    }
  }
});

test('task 24.17: the address in either log, or no error with the address removed, fails', () => {
  fails(run(broken, { own: [...healthy, `{"error":"${visitor}"}`] }), /a log holds the visitor's address/);
  fails(run(broken, { own: healthy, log: [...many('{}'), `{"remote_ip":"${visitor}"}`] }), /a log holds the visitor's address/);
  fails(run(broken, { own: many(failure('POST', 502)) }), /no error text with its address removed/);
});

test('task 24.17: the control run must show the address in the message and in the error', () => {
  const msg = `{"msg":"read ${visitor}"}`;
  const error = `{"error":"read ${visitor}"}`;
  passes(run('check_control', { own: [msg, error, ...many(msg), ...many(error)] }));
  fails(run('check_control', { own: many(error) }), /do not bring the address out in "msg"/);
  fails(run('check_control', { own: many(msg) }), /do not bring the address out in "error"/);
});

test('task 24.17: a value of the visitor anywhere in a large log fails', () => {
  passes(run('clean "the log" "$own"', { own: healthy }));
  fails(run('clean "the log" "$own"', { own: ['{"h":"jane"}', ...healthy, ...many('{"h":"jane"}')] }), /the log holds "jane"/);
});

test('task 24.17: no script with pipefail pipes into a reader that stops early', () => {
  const found = [];
  for (const file of readdirSync(scripts, { recursive: true }).filter((f) => f.endsWith('.sh'))) {
    const text = readFileSync(join(scripts, file), 'utf8').replace(/\\\n/g, ' ');
    if (!text.includes('pipefail')) continue;
    for (const l of text.split('\n')) if (/(?<!\|)\|(?!\|)\s*(grep\s[^|]*-[a-zA-Z]*q|head\b|sed\s[^|]*\bq\b)/.test(l)) found.push(`${file}: ${l.trim()}`);
  }
  assert.deepEqual(found, []);
});
