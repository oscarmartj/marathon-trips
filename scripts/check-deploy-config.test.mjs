import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkDeployConfig, checkStagingConfig } from './check-deploy-config.mjs';

const compose = readFileSync(new URL('../deploy/docker-compose.prod.yml', import.meta.url), 'utf8');
const caddy = readFileSync(new URL('../deploy/Caddyfile', import.meta.url), 'utf8');
const dockerfile = readFileSync(new URL('../docker/Dockerfile', import.meta.url), 'utf8');
const problems = (c, f = caddy, d = dockerfile) => checkDeployConfig(c, f, d).join('|');

test('the shipped production configuration passes', () => {
  assert.deepEqual(checkDeployConfig(compose, caddy, dockerfile), []);
});

test('publishing the API port fails', () => {
  const bad = compose.replace('    # No "ports": the API is never published.', '    ports: ["4000:4000"]');
  assert.match(problems(bad), /service "api" publishes ports/);
});

test('missing or disabled TRUST_PROXY fails', () => {
  assert.match(problems(compose.replace('TRUST_PROXY: uniquelocal', 'TRUST_PROXY: "false"')), /TRUST_PROXY/);
  assert.match(problems(compose.replace('      TRUST_PROXY: uniquelocal\n', '')), /TRUST_PROXY/);
});

test('missing WEB_TRUSTED_PROXY_HOPS or zero hops fails', () => {
  assert.match(problems(compose.replace('WEB_TRUSTED_PROXY_HOPS: "1"', 'WEB_TRUSTED_PROXY_HOPS: "0"')), /WEB_TRUSTED_PROXY_HOPS/);
  assert.match(problems(compose.replace(/ {6}WEB_TRUSTED_PROXY_HOPS: "1"\n/, '')), /WEB_TRUSTED_PROXY_HOPS/);
});

test('non-production mode, insecure cookies, dev passwords and floating tags fail', () => {
  assert.match(problems(compose.replace('APP_ENV: production', 'APP_ENV: staging')), /APP_ENV/);
  assert.match(problems(compose.replace('COOKIE_SECURE: "true"', 'COOKIE_SECURE: "false"')), /COOKIE_SECURE/);
  assert.match(problems(compose.replace('${MT_APP_PASSWORD:?}', 'mt_app_dev')), /MT_APP_PASSWORD|development passwords/);
  assert.match(problems(compose.replace('caddy:2', 'caddy:latest')), /not pinned/);
});

test('Caddy proxying to the API fails', () => {
  assert.match(problems(compose, 'x {\n reverse_proxy api:4000\n}'), /Caddyfile/);
});

test('task 8.6: the backup service must be opt-in, read uploads read-only, stay encrypted and never be published', () => {
  assert.match(problems(compose.replace(/ {4}profiles: \["tools"\]\n/, '')), /"tools" profile/);
  assert.match(problems(compose.replace('filedata:/data/files:ro', 'filedata:/data/files')), /read-only/);
  assert.match(problems(compose.replace(/(backup:[\s\S]*?)APP_ENV: production/, '$1APP_ENV: staging')), /backup" APP_ENV/);
  assert.match(problems(compose.replace('BACKUP_DIR: /backups', 'BACKUP_DIR: /backups\n      BACKUP_ALLOW_LOCAL_ONLY: "yes"')), /local-only/);
  assert.match(problems(compose.replace('      BACKUP_PASSPHRASE_FILE: /run/backup-passphrase\n', '')), /BACKUP_PASSPHRASE_FILE/);
  assert.match(problems(compose.replace('    entrypoint: ["bash", "/scripts/backup/backup.sh"]', '    entrypoint: ["bash", "/scripts/backup/backup.sh"]\n    ports: ["5000:5000"]')), /publishes ports/);
  assert.match(problems(compose.replace('backups:/backups:ro', 'backups:/backups')), /backups volume read-only/);
  assert.match(problems(compose.replace(/ {2}backup:\n[\s\S]*?\nvolumes:/, 'volumes:')), /"backup" is missing/);
});

test('task 1.fix-1: WEB_ORIGIN must reach the web build and the web container, and never be local or http', () => {
  assert.match(problems(compose.replace(/target: web, args: \{[^}]*\}/, 'target: web')), /build must pass WEB_ORIGIN/);
  assert.match(problems(compose.replace('      WEB_ORIGIN: ${WEB_ORIGIN:?set the public https:// address}\n      # The web', '      # The web')), /api WEB_ORIGIN/);
  const webEnv = '      API_BASE_URL: http://api:4000\n      WEB_ORIGIN: ${WEB_ORIGIN:?set the public https:// address}\n';
  assert.ok(compose.includes(webEnv));
  assert.match(problems(compose.replace(webEnv, '      API_BASE_URL: http://api:4000\n')), /web WEB_ORIGIN must be required at run time/);
  assert.match(problems(compose.replace(webEnv, '      API_BASE_URL: http://api:4000\n      WEB_ORIGIN: http://localhost:3000\n')), /localhost or http/);
  assert.match(problems(compose.replace(webEnv, '      API_BASE_URL: http://api:4000\n      WEB_ORIGIN: http://example.com.au\n')), /localhost or http/);
});

test('Caddyfile without a request body limit fails (task 8.5)', () => {
  assert.match(problems(compose, caddy.replace(/request_body\s*\{[^}]*\}/, '')), /request_body max_size/);
});

test('task 12.1: production never sets ENABLED_LOCALES (languages are switched in the panel) and never switches es-ES on', () => {
  // The shipped files name it nowhere outside comments.
  assert.ok(!compose.split('\n').some((l) => !/^\s*#/.test(l) && /ENABLED_LOCALES/.test(l)));
  assert.ok(!dockerfile.split('\n').some((l) => !/^\s*#/.test(l) && /ENABLED_LOCALES/.test(l)));
  const runAt = '      API_BASE_URL: http://api:4000\n';
  assert.ok(compose.includes(runAt));
  // A run-time pin, whatever its value, makes the switch useless.
  for (const value of ['"${ENABLED_LOCALES:-en-AU}"', '"${ENABLED_LOCALES:-}"', 'en-AU']) {
    assert.match(problems(compose.replace(runAt, `${runAt}      ENABLED_LOCALES: ${value}\n`)), /must not set ENABLED_LOCALES in production/, value);
  }
  assert.match(problems(compose.replace(runAt, `${runAt}      ENABLED_LOCALES: "\${ENABLED_LOCALES:-es-ES}"\n`)), /never switch es-ES on/);
  // A build arg too.
  const buildAt = 'target: web, args: { WEB_ORIGIN: "${WEB_ORIGIN:?set the public https:// address}"';
  assert.ok(compose.includes(buildAt));
  assert.match(problems(compose.replace(buildAt, `${buildAt}, ENABLED_LOCALES: "\${ENABLED_LOCALES:-en-AU}"`)), /must not set ENABLED_LOCALES in production/);
  // The Dockerfile: an ARG or ENV pins every container built from it.
  const at = 'ARG WEB_ORIGIN\n';
  for (const line of ['ARG ENABLED_LOCALES=en-AU\n', 'ARG ENABLED_LOCALES\n', 'ENV ENABLED_LOCALES=en-AU\n']) {
    assert.match(problems(compose, caddy, dockerfile.replace(at, `${at}${line}`)), /Dockerfile must not set ENABLED_LOCALES/, line);
  }
  assert.match(problems(compose, caddy, dockerfile.replace(at, `${at}ENV ENABLED_LOCALES=es-ES\n`)), /never switch es-ES on/);
  // A comment that mentions it is fine.
  assert.deepEqual(checkDeployConfig(compose.replace(runAt, `${runAt}      # ENABLED_LOCALES is not used here\n`), caddy, dockerfile), []);
});

// Task 14.1: the staging profile (override compose + Caddyfile.staging) is as strict as production except for APP_ENV.
const stagingCompose = readFileSync(new URL('../deploy/docker-compose.staging.yml', import.meta.url), 'utf8');
const stagingCaddy = readFileSync(new URL('../deploy/Caddyfile.staging', import.meta.url), 'utf8');
const stagingProblems = (c = stagingCompose, f = stagingCaddy) => checkStagingConfig(c, f).join('|');

test('task 14.1: the shipped staging configuration passes, and the production files still pass on their own', () => {
  assert.deepEqual(checkStagingConfig(stagingCompose, stagingCaddy), []);
  assert.deepEqual(checkDeployConfig(compose, caddy, dockerfile), []);
  // The production Caddyfile still has no route to the API at all.
  assert.ok(!/api:4000|reverse_proxy\s+api/.test(caddy));
});

test('task 14.1: staging api must be APP_ENV staging, never another environment', () => {
  for (const env of ['production', 'development', 'test', 'ci']) assert.match(stagingProblems(stagingCompose.replace('APP_ENV: staging', `APP_ENV: ${env}`)), /APP_ENV must be exactly "staging"/, env);
  assert.match(stagingProblems(stagingCompose.replace('      APP_ENV: staging\n', '')), /APP_ENV must be exactly/);
});

test('task 14.1: staging mail stays in catch and is not taken from the env file', () => {
  assert.match(stagingProblems(stagingCompose.replace('MAIL_MODE: catch', 'MAIL_MODE: live')), /MAIL_MODE/);
  assert.match(stagingProblems(stagingCompose.replace('MAIL_MODE: catch', 'MAIL_MODE: ${MAIL_MODE:-catch}')), /MAIL_MODE/);
  assert.match(stagingProblems(stagingCompose.replace('      MAIL_MODE: catch\n', '')), /MAIL_MODE/);
});

test('task 14.1: staging cannot loosen cookies or proxy trust, publish ports, touch other services or use plain http', () => {
  const at = '      MAIL_MODE: catch\n';
  assert.match(stagingProblems(stagingCompose.replace(at, `${at}      COOKIE_SECURE: "false"\n`)), /COOKIE_SECURE/);
  assert.match(stagingProblems(stagingCompose.replace(at, `${at}      TRUST_PROXY: "true"\n`)), /TRUST_PROXY/);
  assert.match(stagingProblems(stagingCompose.replace('  api:\n', '  api:\n    ports: ["4000:4000"]\n')), /publish ports/);
  assert.match(stagingProblems(`${stagingCompose}  web:\n    environment:\n      WEB_TRUSTED_PROXY_HOPS: "0"\n`), /must not change/);
  assert.match(stagingProblems(stagingCompose.replace('https://${SITE_ADDRESS', 'http://${SITE_ADDRESS')), /API_BASE_URL|http:\/\//);
  assert.match(stagingProblems(stagingCompose.replace(/API_BASE_URL: .*/, 'API_BASE_URL: https://localhost/api')), /API_BASE_URL|localhost/);
  assert.match(stagingProblems(stagingCompose.replace('/api\n', '\n')), /API_BASE_URL/);
  assert.match(stagingProblems(stagingCompose.replace(/ {2}caddy:[\s\S]*$/, '')), /caddy must mount/);
});

test('task 14.1: Caddyfile.staging reaches the API only through the webhook path', () => {
  assert.match(stagingProblems(stagingCompose, stagingCaddy.replace('handle /api/payments/webhooks/*', 'handle /api/*')), /only from "handle \/api\/payments\/webhooks\/\*"/);
  assert.match(stagingProblems(stagingCompose, stagingCaddy.replace('reverse_proxy web:3000', 'reverse_proxy api:4000')), /API|web:3000/);
  assert.match(stagingProblems(stagingCompose, stagingCaddy.replace('\t\turi strip_prefix /api\n', '')), /strip the \/api prefix/);
  assert.match(stagingProblems(stagingCompose, `${stagingCaddy}\nx.example {\n\treverse_proxy api:4000\n}\n`), /anything else|once/);
  assert.match(stagingProblems(stagingCompose, stagingCaddy.replace(/request_body\s*\{[^}]*\}/, '')), /request_body/);
  assert.match(stagingProblems(stagingCompose, stagingCaddy.replace('reverse_proxy web:3000', '')), /web:3000/);
});
