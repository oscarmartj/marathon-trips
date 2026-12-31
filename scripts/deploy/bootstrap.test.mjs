// Tests for scripts/deploy/bootstrap.sh (task 14.1). No real docker: a fake `docker` on PATH records what it is asked and fails the
// test when it is called in a dry run. Run with `node --test scripts/deploy/bootstrap.test.mjs` (part of `pnpm lint`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = join(repo, 'scripts/deploy/bootstrap.sh');
const SECRET_KEYS = ['POSTGRES_ADMIN_PASSWORD', 'MT_OWNER_PASSWORD', 'MT_APP_PASSWORD', 'EMAIL_HASH_KEY', 'FILE_SIGNING_KEY', 'AUTH_HMAC_KEY', 'APP_ENCRYPTION_KEY'];

/** A scratch "repository" with the deploy files and a fake docker. */
function sandbox({ dockerFails = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mt-bootstrap-'));
  mkdirSync(join(root, 'deploy'));
  for (const f of readdirSync(join(repo, 'deploy'))) cpSync(join(repo, 'deploy', f), join(root, 'deploy', f));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const log = join(root, 'docker.log');
  writeFileSync(log, '');
  // Records the arguments and whether the two role passwords were handed over through the environment (never their values).
  writeFileSync(join(bin, 'docker'), `#!/usr/bin/env bash
if [ "${dockerFails ? '1' : '0'}" = 1 ]; then echo "docker was called" >> "${join(root, 'CALLED')}"; exit 1; fi
echo "$*" >> "${log}"
if [ "$1 $2" = "compose version" ] || [ "$1" = info ]; then exit 0; fi
case "$*" in
  *" ps --format"*) printf 'db=running/healthy\\napi=running/healthy\\nweb=running/healthy\\ncaddy=running/\\n' ;;
  *"psql"*) echo "psql-env owner_len=\${#MT_OWNER_PASSWORD} app_len=\${#MT_APP_PASSWORD}" >> "${log}" ;;
esac
exit 0
`);
  chmodSync(join(bin, 'docker'), 0o755);
  return { root, log, called: join(root, 'CALLED') };
}

function run(sb, args) {
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${join(sb.root, 'bin')}:${process.env.PATH}`, BOOTSTRAP_REPO_ROOT: sb.root, BOOTSTRAP_WAIT_SECONDS: '10' } });
  return { ...r, all: `${r.stdout}\n${r.stderr}` };
}
const parse = (file) => Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const mode = (file) => (statSync(file).mode & 0o777).toString(8);

test('dry run prints the steps, runs no docker and writes no file', () => {
  const sb = sandbox({ dockerFails: true });
  const r = run(sb, ['--domain', '203-0-113-10.sslip.io', '--env', 'staging', '--dry-run']);
  assert.equal(r.status, 0, r.all);
  assert.match(r.stdout, /DRY RUN/);
  assert.match(r.stdout, /deploy\/staging\.env/);
  assert.match(r.stdout, /docker-compose\.staging\.yml/);
  assert.match(r.stdout, /https:\/\/203-0-113-10\.sslip\.io/);
  assert.ok(!existsSync(join(sb.root, 'deploy/staging.env')), 'dry run must not create the env file');
  assert.ok(!existsSync(sb.called), 'dry run must not call docker');
});

test('dry run of production with the flag uses only the production compose and warns that there is no live mode', () => {
  const sb = sandbox({ dockerFails: true });
  const r = run(sb, ['--domain', 'www.example.com.au', '--env', 'production', '--i-understand-production', '--dry-run']);
  assert.equal(r.status, 0, r.all);
  assert.doesNotMatch(r.stdout, /docker-compose\.staging\.yml/);
  assert.match(r.stdout, /no live payment mode/);
  assert.ok(!existsSync(join(sb.root, 'deploy/production.env')));
});

test('refusals: localhost, IP addresses, http and other things that are not a public host name', () => {
  const sb = sandbox({ dockerFails: true });
  const bad = ['localhost', 'app.localhost', '127.0.0.1', '203.0.113.10', '::1', 'http://example.com.au', 'https://example.com.au', 'example.com.au:8080', 'example.com.au/path', 'a b.example.com', 'host.local', 'x.test', 'nodots', '-bad.example.com', ''];
  for (const domain of bad) {
    for (const flags of [[], ['--dry-run']]) {
      const r = run(sb, ['--domain', domain, '--env', 'staging', ...flags]);
      assert.equal(r.status, 2, `${JSON.stringify(domain)} ${flags}: ${r.all}`);
      assert.match(r.stderr, /bootstrap:/, domain);
    }
  }
  assert.ok(!existsSync(join(sb.root, 'deploy/staging.env')));
  assert.ok(!existsSync(sb.called));
  assert.match(run(sb, ['--domain', '203.0.113.10', '--env', 'staging']).stderr, /sslip\.io/);
});

test('refusals: missing or unknown arguments, and production without --i-understand-production', () => {
  const sb = sandbox({ dockerFails: true });
  assert.equal(run(sb, ['--env', 'staging']).status, 2);
  assert.equal(run(sb, ['--domain', 'stg.example.com.au']).status, 2);
  assert.equal(run(sb, ['--domain', 'stg.example.com.au', '--env', 'development']).status, 2);
  assert.equal(run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging', '--force']).status, 2);
  for (const flags of [[], ['--dry-run']]) {
    const r = run(sb, ['--domain', 'www.example.com.au', '--env', 'production', ...flags]);
    assert.equal(r.status, 2, r.all);
    assert.match(r.stderr, /--i-understand-production/);
    assert.match(r.stderr, /--env staging/);
  }
  assert.ok(!existsSync(join(sb.root, 'deploy/production.env')));
  assert.ok(!existsSync(sb.called));
});

test('a real run creates the env file once: mode 600, strong distinct secrets, APP_ENCRYPTION_KEY is 32 bytes, nothing secret is printed', () => {
  const sb = sandbox();
  const r = run(sb, ['--domain', 'Stg.Example.com.au', '--env', 'staging']);
  assert.equal(r.status, 0, r.all);
  const file = join(sb.root, 'deploy/staging.env');
  assert.equal(mode(file), '600');
  const env = parse(file);
  assert.equal(env.SITE_ADDRESS, 'stg.example.com.au');
  assert.equal(env.WEB_ORIGIN, 'https://stg.example.com.au');
  assert.equal(Buffer.from(env.APP_ENCRYPTION_KEY, 'base64').length, 32);
  assert.equal(Buffer.from(env.APP_ENCRYPTION_KEY, 'base64').toString('base64'), env.APP_ENCRYPTION_KEY);
  const values = SECRET_KEYS.map((k) => env[k]);
  for (const k of SECRET_KEYS) assert.ok(env[k] && env[k].length >= 32, `${k} is at least 32 characters`);
  for (const k of ['POSTGRES_ADMIN_PASSWORD', 'MT_OWNER_PASSWORD', 'MT_APP_PASSWORD', 'EMAIL_HASH_KEY', 'FILE_SIGNING_KEY', 'AUTH_HMAC_KEY']) assert.match(env[k], /^[A-Za-z0-9_-]{43}$/, `${k} is URL-safe`);
  assert.equal(new Set(values).size, values.length, 'every secret is different');
  // Never printed, and never passed on a command line.
  const dockerLog = readFileSync(sb.log, 'utf8');
  for (const v of values) { assert.ok(!r.all.includes(v), 'secret in the output'); assert.ok(!dockerLog.includes(v), 'secret in a docker command line'); }
  assert.ok(!r.all.includes(env.APP_ENCRYPTION_KEY.slice(0, 20)));
  assert.equal(readdirSync(join(sb.root, 'deploy')).filter((f) => f.includes('.tmp')).length, 0, 'no temporary file is left behind');
  // Compose: both files for staging, database first, roles created with the passwords from the environment, then build.
  assert.match(dockerLog, /--env-file deploy\/staging\.env -f deploy\/docker-compose\.prod\.yml -f deploy\/docker-compose\.staging\.yml up -d db/);
  assert.match(dockerLog, /exec -T -e MT_OWNER_PASSWORD -e MT_APP_PASSWORD db psql -q -U postgres -v ON_ERROR_STOP=1 -d postgres -f \/db-init-prod\.sql/);
  assert.match(dockerLog, /psql-env owner_len=43 app_len=43/);
  assert.match(dockerLog, /up -d --build/);
  // Next steps.
  assert.match(r.stdout, /staff:create --email <your email> --owner/);
  assert.match(r.stdout, /https:\/\/stg\.example\.com\.au\//);
  assert.match(r.stdout, /OUTSIDE THE SERVER/);
  // Task 24.5: the first owner's authenticator is already encrypted with these keys, so the copy comes first.
  assert.ok(r.stdout.indexOf('OUTSIDE THE SERVER') < r.stdout.indexOf('staff:create'), 'saving the env file comes before the first owner');
  assert.match(r.stdout, /APP_ENCRYPTION_KEY/);
});

test('running again never overwrites the env file and never prints it', () => {
  const sb = sandbox();
  assert.equal(run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging']).status, 0);
  const file = join(sb.root, 'deploy/staging.env');
  const before = readFileSync(file, 'utf8');
  const again = run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging']);
  assert.equal(again.status, 0, again.all);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.match(again.stdout, /already exists/);
  for (const v of SECRET_KEYS.map((k) => parse(file)[k])) assert.ok(!again.all.includes(v));
  // A dry run says the same and also leaves it alone.
  const dry = run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging', '--dry-run']);
  assert.match(dry.stdout, /never overwritten/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('an existing env file for another domain, with an empty secret or a bad encryption key is refused and left untouched', () => {
  const sb = sandbox();
  assert.equal(run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging']).status, 0);
  const file = join(sb.root, 'deploy/staging.env');
  const good = readFileSync(file, 'utf8');
  const r1 = run(sb, ['--domain', 'other.example.com.au', '--env', 'staging']);
  assert.equal(r1.status, 2, r1.all);
  assert.match(r1.stderr, /never overwritten/);
  const emptied = good.replace(/^MT_APP_PASSWORD=.*$/m, 'MT_APP_PASSWORD=');
  writeFileSync(file, emptied);
  const r2 = run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging']);
  assert.equal(r2.status, 2, r2.all);
  assert.match(r2.stderr, /empty MT_APP_PASSWORD/);
  writeFileSync(file, good.replace(/^APP_ENCRYPTION_KEY=.*$/m, 'APP_ENCRYPTION_KEY=c2hvcnQ='));
  const r3 = run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging']);
  assert.equal(r3.status, 2, r3.all);
  assert.match(r3.stderr, /32 bytes/);
  assert.ok(!r3.all.includes('c2hvcnQ='));
});

test('production with the flag uses only the production compose and its own example', () => {
  const sb = sandbox();
  const r = run(sb, ['--domain', 'www.example.com.au', '--env', 'production', '--i-understand-production']);
  assert.equal(r.status, 0, r.all);
  const dockerLog = readFileSync(sb.log, 'utf8');
  assert.match(dockerLog, /--env-file deploy\/production\.env -f deploy\/docker-compose\.prod\.yml up -d db/);
  assert.doesNotMatch(dockerLog, /docker-compose\.staging/);
  assert.equal(mode(join(sb.root, 'deploy/production.env')), '600');
  assert.match(parse(join(sb.root, 'deploy/production.env')).MAIL_MODE, /^catch$/);
});

test('a missing docker or an unhealthy stack fails with a message and a non-zero status', () => {
  const sb = sandbox();
  writeFileSync(join(sb.root, 'bin/docker'), '#!/usr/bin/env bash\nif [ "$1 $2" = "compose version" ] || [ "$1" = info ]; then exit 0; fi\ncase "$*" in *" ps --format"*) printf "db=running/healthy\\napi=running/starting\\n";; esac\nexit 0\n');
  const r = run(sb, ['--domain', 'stg.example.com.au', '--env', 'staging']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Not healthy/);
  const none = sandbox();
  writeFileSync(join(none.root, 'bin/docker'), '#!/usr/bin/env bash\nexit 127\n');
  const r2 = run(none, ['--domain', 'stg.example.com.au', '--env', 'staging']);
  assert.equal(r2.status, 2, r2.all);
  assert.match(r2.stderr, /compose plugin|docker/);
  assert.ok(!existsSync(join(none.root, 'deploy/staging.env')), 'no secrets are created before docker is known to work');
});
