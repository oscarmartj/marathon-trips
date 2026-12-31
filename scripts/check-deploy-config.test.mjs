import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEYS_HEADING, NOT_CONFIGURABLE, checkApiEntrypoint, checkKeysTable, secretVariables, checkConfigVariables, checkDeployConfig, checkDevCompose, checkDockerignore, checkLogging, checkStagingConfig, configVariables, inBuildContext } from './check-deploy-config.mjs';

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

// Task 15.2a (plan 15.2, test 28): body limits per handle, /media from a read-only volume, in both Caddyfiles.
const both = [['Caddyfile', caddy, (f) => problems(compose, f)], ['Caddyfile.staging', stagingCaddy, (f) => stagingProblems(stagingCompose, f)]];

for (const [name, file, check] of both) {
  test(`task 15.2a: ${name} keeps 1 MB by default and 21 MB only for the upload handle`, () => {
    assert.equal(check(file), '');
    // A site-level limit again (it would chain with the handle limits).
    assert.match(check(file.replace('\tencode zstd gzip\n', '\tencode zstd gzip\n\trequest_body {\n\t\tmax_size 1MB\n\t}\n')), /not at site level/);
    // The default handle without its 1 MB limit, or with a bigger one.
    const def = '\thandle {\n\t\trequest_body {\n\t\t\tmax_size 1MB\n\t\t}\n';
    assert.ok(file.includes(def));
    assert.match(check(file.replace(def, '\thandle {\n')), /default handle .* max_size 1MB/);
    assert.match(check(file.replace(def, def.replace('1MB', '21MB'))), /only it/);
    assert.match(check(file.replace(def, def.replace('1MB', '50MB'))), /max_size 50MB is not allowed/);
    // The upload limit moved to a broader matcher, or the upload handle widened to every POST.
    const up = 'path_regexp ^/api/admin/catalogue/races/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/media/images$';
    assert.ok(file.includes(up));
    assert.match(check(file.replace(up, 'path_regexp ^/api/.*$')), /21MB request_body max_size must be in a handle matched/);
    assert.match(check(file.replace('\t\tmethod POST\n', '')), /21MB request_body max_size must be in a handle matched/);
    assert.match(check(file.replace(/(@upload \{[\s\S]*?max_size )21MB/, '$11MB')), /upload handle must set request_body max_size 21MB/);
    // The upload handle sent straight to the API (skipping the web proxy's checks).
    assert.match(check(file.replace(/(max_size 21MB\n\t\t\}\n\t\treverse_proxy )web:3000/, '$1api:4000')), /upload handle must reverse_proxy web:3000|API/);
  });

  test(`task 15.2a: ${name} serves only generated image names from /srv/public, with the media headers`, () => {
    const media = 'path_regexp ^/media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{32}-(full|hero|card|og)-[0-9]{1,5}\\.(webp|jpg)$';
    assert.ok(file.includes(media));
    assert.match(check(file.replace(media, 'path /media/*')), /\/media handle must match/);
    assert.match(check(file.replace('(webp|jpg)$', '(webp|jpg|svg|html)$')), /\/media handle must match/);
    assert.match(check(file.replace('root * /srv/public', 'root * /data/files')), /root \* \/srv\/public/);
    assert.match(check(file.replace('\t\tfile_server\n', '\t\tfile_server browse\n')), /must not browse/);
    for (const header of ['X-Content-Type-Options "nosniff"', 'Cross-Origin-Resource-Policy "same-site"', '-Set-Cookie']) {
      assert.match(check(file.replace(`\t\t\t${header}\n`, '')), /the \/media handle must set/, header);
    }
    assert.match(check(file.replace('\t\trespond 404\n', '\t\treverse_proxy web:3000\n')), /must answer 404|proxies without/);
  });
}

test('task 15.2a: caddy mounts publicmedia read-only and never filedata; the api writes publicmedia', () => {
  const ro = '      - publicmedia:/srv/public:ro\n';
  assert.ok(compose.includes(ro));
  assert.match(problems(compose.replace(ro, '      - publicmedia:/srv/public\n')), /caddy must mount publicmedia read-only/);
  assert.match(problems(compose.replace(ro, '')), /caddy must mount publicmedia read-only/);
  assert.match(problems(compose.replace(ro, `${ro}      - filedata:/srv/files:ro\n`)), /never mount filedata/);
  assert.match(problems(compose.replace('      - publicmedia:/data/public-media\n', '      - publicmedia:/data/public-media:ro\n')), /api must mount publicmedia writable/);
  assert.match(problems(compose.replace('PUBLIC_MEDIA_DIR: /data/public-media', 'PUBLIC_MEDIA_DIR: /data/files/public')), /PUBLIC_MEDIA_DIR/);
  assert.match(problems(compose.replace(/\n {2}publicmedia:\n/, '\n')), /publicmedia volume must be declared/);
  // The staging override may not widen what Caddy sees.
  const at = '      - ../deploy/Caddyfile.staging:/etc/caddy/Caddyfile:ro\n';
  assert.ok(stagingCompose.includes(at));
  assert.match(stagingProblems(stagingCompose.replace(at, `${at}      - filedata:/srv/files:ro\n`)), /staging caddy must not mount/);
  assert.match(stagingProblems(stagingCompose.replace(at, `${at}      - publicmedia:/srv/public\n`)), /staging caddy must not mount/);
});

// Task 21.2: the SMTP settings reach production from the env file, production never has a capture mailbox, and staging
// reads its mail in an internal one that nothing outside can reach.
const changed = (from, to, source) => {
  assert.ok(source.includes(from), `the file no longer contains ${from}`);
  return source.replace(from, to);
};

test('task 21.2: production passes the SMTP variables from the env file, with no fallback host or credentials', () => {
  for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_TLS']) {
    assert.match(problems(compose.replace(new RegExp(` {6}${key}: .*\n`), '')), new RegExp(key), `${key} removed`);
  }
  assert.match(problems(changed('SMTP_HOST: ${SMTP_HOST:-}', 'SMTP_HOST: ${SMTP_HOST:-localhost}', compose)), /SMTP_HOST/);
  assert.match(problems(changed('SMTP_PASSWORD: ${SMTP_PASSWORD:-}', 'SMTP_PASSWORD: hunter2', compose)), /SMTP_PASSWORD/);
  assert.match(problems(changed('SMTP_TLS: ${SMTP_TLS:-starttls}', 'SMTP_TLS: ${SMTP_TLS:-none}', compose)), /SMTP_TLS/);
});

test('task 21.2: a capture mailbox in the production compose fails', () => {
  for (const service of ['  mail:\n    image: axllent/mailpit:v1.34.0\n', '  inbox:\n    image: mailhog/mailhog:v1.0.1\n', '  mailbox:\n    image: maildev/maildev:2.1.0\n']) {
    assert.match(problems(changed('services:\n', `services:\n${service}`, compose)), /mailbox/, service);
  }
});

test('task 21.2: staging needs its internal mailbox, pinned, unpublished and on its own network', () => {
  const s = (from, to) => stagingProblems(changed(from, to, stagingCompose));
  assert.match(stagingProblems(stagingCompose.replace(/ {2}mail:\n[\s\S]*?(?= {2}caddy:)/, '')), /mail service/);
  assert.match(s('axllent/mailpit:v1.34.0', 'axllent/mailpit:latest'), /pinned/);
  assert.match(s('axllent/mailpit:v1.34.0', 'axllent/mailpit'), /pinned/);
  assert.match(s('  mail:\n', '  mail:\n    ports: ["8025:8025"]\n'), /publish ports/);
  assert.match(s('  mail:\n', '  mail:\n    ports:\n      - "127.0.0.1:8025:8025"\n'), /publish ports/);
  assert.match(s('  mail:\n', '  mail:\n    network_mode: host\n'), /network_mode/);
  assert.match(s('    networks: [mailbox]\n', '    networks: [default, mailbox]\n'), /only on the mailbox network/);
  assert.match(s('    networks: [mailbox]\n', ''), /only on the mailbox network/);
  assert.match(s('    networks: [default, mailbox]\n', '    networks: [mailbox]\n'), /api .*networks/);
  assert.match(s('  caddy:\n', '  caddy:\n    networks: [default, mailbox]\n'), /caddy .*mailbox/);
});

test('task 21.2: the staging API sends only to the internal mailbox, whatever the env file says', () => {
  for (const [from, to] of [
    ['SMTP_HOST: mail', 'SMTP_HOST: ${SMTP_HOST:-mail}'],
    ['SMTP_PORT: "1025"', 'SMTP_PORT: ${SMTP_PORT:-1025}'],
    ['SMTP_TLS: none', 'SMTP_TLS: ${SMTP_TLS:-none}'],
    ['SMTP_USER: ""', 'SMTP_USER: ${SMTP_USER:-}'],
    ['SMTP_PASSWORD: ""', 'SMTP_PASSWORD: ${SMTP_PASSWORD:-}'],
  ]) {
    assert.match(stagingProblems(changed(from, to, stagingCompose)), new RegExp(from.split(':')[0]), from);
    assert.match(stagingProblems(changed(`      ${from}\n`, '', stagingCompose)), new RegExp(from.split(':')[0]), `${from} removed`);
  }
});

test('task 21.2: neither Caddyfile proxies to the mailbox', () => {
  const route = '\nx.example {\n\treverse_proxy mail:8025\n}\n';
  assert.match(stagingProblems(stagingCompose, stagingCaddy + route), /mailbox/);
  assert.match(problems(compose, caddy + route), /mailbox/);
});

const inMail = (lines) => stagingProblems(changed('  mail:\n', `  mail:\n${lines}`, stagingCompose));

test('task 21.2: the staging mailbox takes no Mailpit setting that could relay or forward mail', () => {
  for (const name of ['MP_SMTP_RELAY_HOST', 'MP_SMTP_RELAY_ALL', 'MP_SMTP_RELAY_CONFIG', 'MP_SMTP_FORWARD_TO', 'MP_WEBHOOK_URL']) {
    assert.match(stagingProblems(changed('      MP_MAX_MESSAGES: "200"\n', `      MP_MAX_MESSAGES: "200"\n      ${name}: x\n`, stagingCompose)), /mailbox may only set/, name);
  }
  assert.match(inMail('    environment: ["MP_SMTP_RELAY_HOST=smtp.example.com"]\n'), /mailbox may only set/);
});

test('task 21.2: the staging mailbox reads no env file and changes no command', () => {
  for (const line of ['    env_file: staging.env\n', '    "env_file": [staging.env]\n', '    command: ["--smtp-relay-all"]\n', '    entrypoint: /x\n', '    extends: { file: x.yml, service: y }\n']) {
    assert.match(inMail(line), /mailbox must not use/, line);
  }
});

test('task 21.2: web and caddy never join the mailbox network in staging', () => {
  for (const service of ['web', 'caddy']) {
    const bad = `${stagingCompose}  ${service}:\n    networks:\n      - default\n      - mailbox\n`;
    assert.match(stagingProblems(bad), /must not join the mailbox network/, service);
  }
});

test('task 21.2: the production compose has no mailbox network, joined or declared', () => {
  const join = (service) => changed(`\n  ${service}:\n`, `\n  ${service}:\n    networks: [default, mailbox]\n`, compose);
  for (const service of ['web', 'caddy']) assert.match(problems(join(service)), /mailbox network/, service);
  assert.match(problems(`${compose}networks:\n  mailbox:\n`), /mailbox network/);
});

test('task 21.2: the mailbox network cannot be external', () => {
  assert.match(stagingProblems(changed('  mailbox:\n', '  mailbox:\n    external: true\n', stagingCompose)), /mailbox network must be declared empty/);
});

test('task 21.2: the mailbox network cannot be aliased to the default network', () => {
  assert.match(stagingProblems(changed('  mailbox:\n', '  mailbox:\n    name: marathon-trips-staging_default\n', stagingCompose)), /mailbox network must be declared empty/);
  assert.match(stagingProblems(changed('  mailbox:\n', '  mailbox:\n  default:\n    name: marathon-trips-staging_mailbox\n', stagingCompose)), /mailbox network must be declared empty/);
  assert.match(stagingProblems(changed('  mailbox:\n', '  mailbox: { external: true }\n', stagingCompose)), /mailbox network must be declared empty/);
});

test('task 21.2: a quoted ports key is still a published port', () => {
  for (const key of ['"ports"', "'ports'"]) {
    assert.match(inMail(`    ${key}: ["8025:8025"]\n`), /publish ports/, key);
    assert.match(problems(changed('\n  web:\n', `\n  web:\n    ${key}: ["3000:3000"]\n`, compose)), /publishes ports/, key);
  }
});

const site = (directive) => `\nx.example {\n\t${directive}\n}\n`;

test('task 21.2: a block-form reverse_proxy to the mailbox fails', () => {
  for (const directive of ['reverse_proxy {\n\t\tto mail:8025\n\t}', 'reverse_proxy {\n\t\tto mail\n\t}']) {
    assert.match(stagingProblems(stagingCompose, stagingCaddy + site(directive)), /proxy to (a|the) mailbox/, directive);
    assert.match(problems(compose, caddy + site(directive)), /proxy to (a|the) mailbox/, directive);
  }
});

test('task 21.2: the mailbox port fails under any upstream name', () => {
  for (const directive of ['reverse_proxy inbox:8025', 'reverse_proxy http://marathon-trips-staging-mail-1:8025', 'reverse_proxy {\n\t\tto 172.20.0.5:8025\n\t}', 'reverse_proxy {$UPSTREAM}:8025']) {
    assert.match(stagingProblems(stagingCompose, stagingCaddy + site(directive)), /proxy to (a|the) mailbox/, directive);
    assert.match(problems(compose, caddy + site(directive)), /proxy to (a|the) mailbox/, directive);
  }
});

// Task 21.1: env files with secrets never enter a Docker image (docker/Dockerfile copies the whole build context).
const ignore = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8');
const ignoreProblems = (text) => checkDockerignore(text).join('|');
const without = (line) => {
  assert.ok(ignore.split('\n').includes(line), line);
  return ignore.split('\n').filter((l) => l !== line).join('\n');
};

test('21.1: the shipped .dockerignore passes', () => {
  assert.deepEqual(checkDockerignore(ignore), []);
});

test('21.1: root, nested and deploy env files stay out of the context, the examples stay in', () => {
  const secrets = ['.env', '.env.local', 'apps/api/.env', 'apps/web/.env.production', 'apps/api/test.env', 'a/b/c/prod.env',
    'deploy/staging.env', 'deploy/production.env', 'deploy/production.env.bak', 'deploy/production.env~'];
  for (const path of secrets) assert.equal(inBuildContext(ignore, path), false, path);
  for (const path of ['.env.example', 'deploy/staging.env.example', 'deploy/production.env.example']) {
    assert.equal(inBuildContext(ignore, path), true, path);
  }
});

test('21.1: rules that only cover the root env file fail for nested and deploy env files', () => {
  const found = ignoreProblems('.git\n.env\n.env.*\n!.env.example\n');
  assert.match(found, /"deploy\/staging\.env"/);
  assert.match(found, /"deploy\/production\.env"/);
  assert.match(found, /"apps\/api\/\.env"/);
  assert.match(ignoreProblems(''), /"\.env"/);
});

test('21.1: a negation that re-includes a secret file fails, whatever its name', () => {
  for (const line of ['!deploy/production.env', '!deploy/*.env', '!**/*.env', '!deploy', '!deploy/another-name.env', '! ./apps/api/.env']) {
    assert.match(ignoreProblems(`${ignore}\n${line}\n`), /negation/, line);
  }
  assert.equal(inBuildContext(`${ignore}\n!deploy/production.env\n`, 'deploy/production.env'), true);
  assert.equal(inBuildContext(`${ignore}\n!deploy\n`, 'deploy/staging.env'), true);
});

test('21.1: dropping the example re-include fails', () => {
  assert.match(ignoreProblems(without('!**/*.env.example')), /"\.env\.example" must stay/);
});

test('21.1: dumps, passphrases, keys, git data and test reports stay out of the context', () => {
  for (const path of ['backup.dump', 'x/db.dump', 'mt-backup-20260101T000000Z.tar', 'x/mt-backup-20260101T000000Z.tar.enc',
    'backup-passphrase', 'deploy/backup-passphrase', 'deploy/rclone.conf', '.git/config', 'certs/server.key', 'server.pem',
    'deploy/tls.crt', 'apps/api/test-results/vitest.json', 'apps/web/playwright-report/index.html', 'coverage/lcov.info',
    'apps/api/var/files/passport.jpg']) {
    assert.equal(inBuildContext(ignore, path), false, path);
  }
});

test('21.1: matching follows Docker (anchored at the root, ** spans directories, the last match wins)', () => {
  assert.equal(inBuildContext('.env\n', 'apps/.env'), true);
  assert.equal(inBuildContext('*.env\n', 'deploy/a.env'), true);
  assert.equal(inBuildContext('**/*.env\n', 'a.env'), false);
  assert.equal(inBuildContext('/deploy/\n', 'deploy/a.env'), false);
  assert.equal(inBuildContext('deploy\n!deploy/keep\n', 'deploy/keep'), true);
  assert.equal(inBuildContext('!a\na\n', 'a'), false);
  assert.equal(inBuildContext('# a\n\n a?c \n', 'abc'), false);
});

test('21.1: no tracked file of the repository is left out of the context', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(tracked.includes('docker/Dockerfile'));
  assert.deepEqual(tracked.filter((path) => !inBuildContext(ignore, path)), []);
});

// Task 23.1: the switch for the background work (after restoring a backup) must reach the API, and stay on by default.
const WORKERS_LINE = '      JOBS_WORKERS: ${JOBS_WORKERS:-on}\n';

test('production must pass JOBS_WORKERS, on unless the env file says otherwise', () => {
  assert.ok(compose.includes(WORKERS_LINE));
  assert.match(problems(compose.replace(WORKERS_LINE, '')), /JOBS_WORKERS/);
  assert.match(problems(compose.replace(WORKERS_LINE, '      JOBS_WORKERS: "off"\n')), /JOBS_WORKERS/);
  assert.match(problems(compose.replace(WORKERS_LINE, '      JOBS_WORKERS: ${JOBS_WORKERS:-off}\n')), /JOBS_WORKERS/);
});

test('staging must pass JOBS_WORKERS, on unless the env file says otherwise', () => {
  assert.ok(stagingCompose.includes(WORKERS_LINE));
  assert.match(stagingProblems(stagingCompose.replace(WORKERS_LINE, '')), /JOBS_WORKERS/);
  assert.match(stagingProblems(stagingCompose.replace(WORKERS_LINE, '      JOBS_WORKERS: "off"\n')), /JOBS_WORKERS/);
});

// Task 24.3: migrations run in a one-shot service; the API has no owner credentials and waits for it.
const entrypoint = readFileSync(new URL('./api-entrypoint.sh', import.meta.url), 'utf8');
const devCompose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
const migrateService = /\n {2}migrate:\n[\s\S]*?(?=\n {2}api:\n)/;

test('task 24.3: the migrate service exists, runs once, and holds the owner address and nothing else', () => {
  assert.ok(migrateService.test(compose));
  assert.match(problems(compose.replace(migrateService, '')), /service "migrate" is missing/);
  assert.match(problems(changed('restart: "no"', 'restart: unless-stopped', compose)), /migrate restart must be "no"/);
  assert.match(problems(changed('    restart: "no"\n', '', compose)), /migrate restart must be "no"/);
  assert.match(problems(changed('["pnpm", "exec", "prisma", "migrate", "deploy"]', '["pnpm", "exec", "prisma", "migrate", "dev"]', compose)), /migrate command/);
  assert.match(problems(changed('      MIGRATION_DATABASE_URL: postgresql://mt_owner:', '      OTHER_URL: postgresql://mt_owner:', compose)), /migrate environment/);
  assert.match(problems(changed('    working_dir: /app/apps/api\n', '    working_dir: /app/apps/api\n    env_file: production.env\n', compose)), /migrate must not use env_file/);
  assert.match(problems(changed('    working_dir: /app/apps/api\n', '    working_dir: /app/apps/api\n    profiles: ["tools"]\n', compose)), /migrate must not use profiles/);
  assert.match(problems(changed('      MIGRATION_DATABASE_URL: postgresql://mt_owner:', '      AUTH_HMAC_KEY: x\n      MIGRATION_DATABASE_URL: postgresql://mt_owner:', compose)), /migrate environment/);
});

test('task 24.3: the API and the web app never get owner or administrator credentials', () => {
  for (const line of ['MIGRATION_DATABASE_URL: x', 'PGUSER: mt_owner', 'OWNER: ${MT_OWNER_PASSWORD:?}', 'ADMIN: ${POSTGRES_ADMIN_PASSWORD:?}']) {
    assert.match(problems(changed('      API_PORT: "4000"\n', `      API_PORT: "4000"\n      ${line}\n`, compose)), /api must not have owner/, line);
    assert.match(problems(changed('      API_BASE_URL: http://api:4000\n', `      API_BASE_URL: http://api:4000\n      ${line}\n`, compose)), /web must not have owner/, line);
    assert.match(stagingProblems(changed('      MAIL_MODE: catch\n', `      MAIL_MODE: catch\n      ${line}\n`, stagingCompose)), /staging api must not have owner/, line);
  }
  assert.match(problems(changed('      API_PORT: "4000"\n', '      API_PORT: "4000"\n    env_file: production.env\n', compose)), /api must not use env_file/);
});

test('task 24.3: the API waits for the migrate step to succeed, and staging cannot change either', () => {
  const wait = '      migrate: { condition: service_completed_successfully }\n';
  assert.match(problems(changed(wait, '', compose)), /api must depend on migrate/);
  assert.match(problems(changed(wait, '      migrate: { condition: service_started }\n', compose)), /api must depend on migrate/);
  assert.match(stagingProblems(changed('  api:\n', '  api:\n    depends_on: !reset []\n', stagingCompose)), /staging api must not use depends_on/);
  assert.match(stagingProblems(changed('  api:\n', '  api:\n    command: ["x"]\n', stagingCompose)), /staging api must not use command/);
  assert.match(stagingProblems(`${stagingCompose}  migrate:\n    restart: always\n`), /must not change service "migrate"/);
});

test('task 24.3: the API container does not migrate, and checks the schema before the seed', () => {
  assert.deepEqual(checkApiEntrypoint(entrypoint), []);
  assert.match(checkApiEntrypoint(changed('set -euo pipefail\n', 'set -euo pipefail\npnpm exec prisma migrate deploy\n', entrypoint)).join(), /must not migrate/);
  assert.match(checkApiEntrypoint(changed('node dist/platform/database/check-schema.js\n', '', entrypoint)).join(), /check the schema/);
});

test('task 24.3: the development compose has the same one-shot step', () => {
  assert.match(devCompose, /\n {2}migrate:\n[\s\S]*?restart: "no"[\s\S]*?MIGRATION_DATABASE_URL:/);
  assert.match(devCompose, /migrate: \{ condition: service_completed_successfully \}/);
  assert.equal(devCompose.match(/MIGRATION_DATABASE_URL/g).length, 1);
});

test('task 24.3: no anchors or merge keys, which would carry variables into a service from outside its block', () => {
  const api = '      API_PORT: "4000"\n';
  for (const line of ['      <<: *owner\n', '      SOMETHING: *owner\n', '      SOMETHING: &owner x\n']) {
    assert.match(problems(changed(api, `${api}${line}`, compose)), /anchors, aliases or merge keys/, line);
    assert.match(stagingProblems(changed('      MAIL_MODE: catch\n', `      MAIL_MODE: catch\n${line}`, stagingCompose)), /anchors, aliases or merge keys/, line);
  }
  assert.match(problems(changed('services:\n', 'x-owner: &owner\n  MIGRATION_DATABASE_URL: x\nservices:\n', compose)), /anchors, aliases or merge keys/);
  assert.match(problems(changed('    environment:\n      APP_ENV: production\n      API_PORT', '    environment: *owner\n      APP_ENV: production\n      API_PORT', compose)), /anchors, aliases or merge keys/);
});

test('task 24.3: no service but migrate and backup has owner credentials or an env file', () => {
  const caddyEnv = '      SITE_ADDRESS: ${SITE_ADDRESS:?set the domain name, without https://}\n';
  for (const line of ['X: ${MT_OWNER_PASSWORD:?}', 'PGUSER: mt_owner', 'MIGRATION_DATABASE_URL: x', 'ADMIN: ${POSTGRES_ADMIN_PASSWORD:?}']) {
    assert.match(problems(changed(caddyEnv, `${caddyEnv}      ${line}\n`, compose)), /caddy must not have owner/, line);
  }
  assert.match(problems(changed('      POSTGRES_PASSWORD:', '      X: ${MT_OWNER_PASSWORD:?}\n      POSTGRES_PASSWORD:', compose)), /db must not have owner/);
  const caddyFile = '      - ../deploy/Caddyfile:/etc/caddy/Caddyfile:ro\n';
  for (const mount of ['../deploy/production.env:/run/x:ro', './production.env:/run/x', '../.env:/run/x', '../deploy:/srv/deploy:ro', '..:/srv/repo']) {
    assert.match(problems(changed(caddyFile, `${caddyFile}      - ${mount}\n`, compose)), /caddy must not mount an env file/, mount);
    assert.match(problems(changed('      - filedata:/data/files\n      - publicmedia', `      - filedata:/data/files\n      - ${mount}\n      - publicmedia`, compose)), /api must not mount an env file/, mount);
  }
  assert.match(problems(changed(caddyFile, `${caddyFile}      - type: bind\n        source: ../deploy/production.env\n        target: /run/x\n`, compose)), /caddy must not mount an env file/);
  assert.match(problems(changed(caddyEnv, `${caddyEnv}    env_file: production.env\n`, compose)), /caddy must not use env_file/);
  const stagingFile = '      - ../deploy/Caddyfile.staging:/etc/caddy/Caddyfile:ro\n';
  assert.match(stagingProblems(changed(stagingFile, `${stagingFile}      - ../deploy/staging.env:/run/x:ro\n`, stagingCompose)), /caddy must not mount an env file/);
  assert.match(stagingProblems(changed(stagingFile, `${stagingFile}    environment:\n      X: \${MT_OWNER_PASSWORD:?}\n`, stagingCompose)), /caddy must not have owner/);
});

test('task 24.3: no service extends another, and no file declares secrets, configs or includes', () => {
  for (const service of ['db', 'migrate', 'api', 'web', 'caddy', 'backup']) {
    assert.match(problems(changed(`\n  ${service}:\n`, `\n  ${service}:\n    extends: { service: migrate }\n`, compose)), new RegExp(`${service} must not use extends`), service);
  }
  for (const service of ['api', 'caddy', 'mail']) {
    assert.match(stagingProblems(changed(`\n  ${service}:\n`, `\n  ${service}:\n    extends: { service: migrate }\n`, stagingCompose)), new RegExp(`${service} must not use extends`), service);
  }
  for (const key of ['secrets', 'configs', 'include']) {
    for (const top of [`${key}:\n  x:\n    file: x\n`, `"${key}":\n  - x\n`]) {
      assert.match(problems(`${compose}${top}`), new RegExp(`no top-level ${key}`), top);
      assert.match(stagingProblems(`${stagingCompose}${top}`), new RegExp(`no top-level ${key}`), top);
    }
  }
});

test('task 24.3: an anchor or alias is refused wherever a value can be written', () => {
  const api = '      API_PORT: "4000"\n';
  for (const lines of ['      X: # a note\n        *owner\n', '      X: # a note\n        &owner y\n', '      X: !!str &owner y\n', '      X: [a, *owner]\n', '      - *owner\n', '      "X": *owner\n']) {
    assert.match(problems(changed(api, `${api}${lines}`, compose)), /anchors, aliases or merge keys/, lines);
  }
  // Text that only looks like one stays accepted: comments, quoted strings and an ampersand or asterisk inside a value.
  for (const line of ['      # see *owner and &owner\n', '      X: "a: *owner && b"\n', "      X: 'a &b' # *c\n", '      X: fish & chips * 2\n']) {
    assert.deepEqual(checkDeployConfig(changed(api, `${api}${line}`, compose), caddy, dockerfile), [], line);
  }
});

// Task 24.7: the public address of the API, the variables of config.ts and the development compose.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const config = read('apps/api/src/platform/config/config.ts');
const prodExample = read('deploy/production.env.example');
const stagingExample = read('deploy/staging.env.example');
const variableProblems = (over = {}) => checkConfigVariables({ config, prod: compose, staging: stagingCompose, prodExample, stagingExample, ...over }).join('|');

const API_BASE_LINE = /^ {6}API_BASE_URL: https:\/\/\$\{SITE_ADDRESS:\?[^}]*\}\/api\n/m;

test('production must give the API its public https address', () => {
  assert.match(compose, API_BASE_LINE);
  assert.match(problems(compose.replace(API_BASE_LINE, '')), /API_BASE_URL/);
  for (const bad of ['http://localhost:4000', 'http://api:4000', 'https://${SITE_ADDRESS}/api', '${API_BASE_URL:-}']) {
    assert.match(problems(compose.replace(API_BASE_LINE, `      API_BASE_URL: ${bad}\n`)), /API_BASE_URL/, bad);
  }
});

test('every variable of config.ts is passed by the deployment or listed as not configurable', () => {
  const names = configVariables(config);
  for (const name of ['APP_ENV', 'API_BASE_URL', 'API_KEY_RATE_LIMIT_PER_MINUTE', 'EVENTS_POLL_MS']) assert.ok(names.includes(name), name);
  assert.equal(variableProblems(), '');
  const added = config.replace('  APP_ENV: appEnvSchema,', '  APP_ENV: appEnvSchema,\n  A_NEW_SETTING: z.string(),');
  assert.match(variableProblems({ config: added }), /A_NEW_SETTING/);
  for (const [name, reason] of Object.entries(NOT_CONFIGURABLE)) {
    assert.ok(names.includes(name), `${name} is listed but config.ts no longer reads it`);
    assert.ok(reason.length > 10, name);
  }
});

test('a variable both listed and passed, and a limit no longer passed, fail', () => {
  const passed = compose.replace('      API_PORT: "4000"\n', '      API_PORT: "4000"\n      EVENTS_POLL_MS: "500"\n');
  assert.match(variableProblems({ prod: passed }), /EVENTS_POLL_MS/);
  assert.match(variableProblems({ prod: compose.replace(/^ {6}API_KEY_RATE_LIMIT_PER_MINUTE: .*\n/m, '') }), /API_KEY_RATE_LIMIT_PER_MINUTE/);
});

test('every variable the deploy env examples offer reaches a container', () => {
  assert.match(variableProblems({ prodExample: `${prodExample}\nNOBODY_READS_THIS=1\n` }), /production\.env\.example offers NOBODY_READS_THIS/);
  assert.match(variableProblems({ stagingExample: `${stagingExample}\n# NOR_THIS=1\n` }), /staging\.env\.example offers NOR_THIS/);
});

test('the development compose publishes nothing on all interfaces', () => {
  assert.deepEqual(checkDevCompose(devCompose), []);
  const bad = (from, to) => checkDevCompose(devCompose.replace(from, to)).join('|');
  assert.match(bad('"127.0.0.1:5432:5432"', '"5432:5432"'), /db/);
  assert.match(bad('"127.0.0.1:3000:3000"', '"0.0.0.0:3000:3000"'), /web/);
  assert.match(bad('"127.0.0.1:8025:8025"', '8025'), /mail/);
  assert.match(bad('    ports: ["127.0.0.1:3000:3000"]\n', '    ports:\n      - "3000:3000"\n'), /web/);
  assert.match(bad('    ports: ["127.0.0.1:3000:3000"]\n', '    ports:\n      - target: 3000\n        published: 3000\n'), /web/);
  assert.match(bad('    ports: ["127.0.0.1:3000:3000"]\n', '    network_mode: host\n'), /web/);
});

test('the image processing off switch reaches the API from the env file', () => {
  assert.ok(!Object.hasOwn(NOT_CONFIGURABLE, 'MEDIA_PROCESSING'));
  assert.match(compose, /^ {6}MEDIA_PROCESSING: \$\{MEDIA_PROCESSING:-\}$/m);
  for (const example of [prodExample, stagingExample]) assert.match(example, /^# MEDIA_PROCESSING=off$/m);
});

// Task 24.1: access log and bounded logs. Neither Caddy nor Docker runs here: these rules stand in for them, and the deploy
// guide has the command that validates the Caddyfile on the server.
const stagingLogs = readFileSync(new URL('../deploy/docker-compose.staging.yml', import.meta.url), 'utf8');
const stagingCaddyLogs = readFileSync(new URL('../deploy/Caddyfile.staging', import.meta.url), 'utf8');

/** The files under a directory, relative to it. */
const walk = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), base) : [relative(base, join(dir, e.name))]));
const root = fileURLToPath(new URL('..', import.meta.url));

for (const [name, file, check] of [
  ['Caddyfile', caddy, (f) => checkDeployConfig(compose, f, dockerfile).join('|')],
  ['Caddyfile.staging', stagingCaddyLogs, (f) => checkStagingConfig(stagingLogs, f).join('|')],
]) {
  test(`task 24.1: ${name} keeps a JSON access log, rotated by size, count and age`, () => {
    assert.equal(check(file), '');
    assert.match(check(file.replace(/\n\tlog \{[\s\S]*?\n\t\}\n(?=\n\t[^\s])/, '\n')), /must have one access log/);
    for (const line of ['roll_size 20MiB', 'roll_keep 10', 'roll_keep_for 720h']) {
      assert.ok(file.includes(line), line);
      assert.match(check(file.replace(line, '')), /access log must be a file with/, line);
    }
    assert.match(check(file.replace('roll_keep_for 720h', 'roll_keep_for 87600h')), /access log must be a file with/);
    assert.match(check(file.replaceAll('wrap json', 'wrap console')), /log filter/);
  });

  test(`task 24.1: ${name} logs no request or response header, but for the listed ones, in either log`, () => {
    for (const line of ['request>headers delete', 'resp_headers delete', 'request>uri regexp', 'error regexp', 'errorVerbose regexp', 'request>remote_ip ip_mask', 'request>client_ip ip_mask']) {
      const places = [...file.matchAll(new RegExp(`^\\t+${line}`, 'gm'))].map((m) => m.index);
      assert.equal(places.length, 3, `${line}: once in each of the three logs`);
      for (const i of places) assert.match(check(`${file.slice(0, i)}# ${file.slice(i)}`), /log filter|must set the default log/, line);
    }
    // Deleting headers by name is not enough: the next header a framework adds would be logged.
    assert.match(check(file.replaceAll('resp_headers delete', 'resp_headers>Set-Cookie delete')), /log filter/);
    assert.match(check(file.replaceAll('request>headers delete', 'request>headers>Cookie delete')), /log filter/);
    assert.deepEqual([...file.matchAll(/^\tlog_append (.*)$/gm)].map((m) => m[1]), [
      'request_id {http.response.header.X-Request-Id}', 'content_type {http.response.header.Content-Type}', 'page_cache {http.response.header.X-Nextjs-Cache}',
    ]);
    for (const more of ['referer {http.request.header.Referer}', 'to {http.response.header.Location}', 'query {query}', 'uri {uri}']) {
      assert.match(check(file.replace('\tencode zstd gzip\n', `\tencode zstd gzip\n\tlog_append ${more}\n`)), /log_append/, more);
    }
    // A message is an error text in these two loggers, and can hold the visitor's address.
    assert.match(check(file.replace('message_key ""', 'message_key msg')), /failures log/);
    assert.match(check(file.replace('exclude http.log.error http.stdlib', 'exclude http.stdlib')), /default log/);
    assert.match(check(file.replace('include http.log.error http.stdlib', 'include http.stdlib')), /failures log/);
    assert.match(check(file.replace(/^\{\n[\s\S]*?\n\}\n/m, '')), /default log/);
  });

  test(`task 24.1: ${name} cannot switch the filter off elsewhere, and keeps the rewritten address from the visitor`, () => {
    assert.match(check(file.replace('\tencode zstd gzip\n', '\tencode zstd gzip\n\tlog_skip /api/*\n')), /log_skip/);
    assert.match(check(file.replace('\tencode zstd gzip\n', '\tencode zstd gzip\n\tlog other {\n\t\toutput stdout\n\t}\n')), /one access log/);
    assert.match(check(file.replace(/^\{\n/m, '{\n\tservers {\n\t\tlog_credentials\n\t}\n')), /log_credentials/);
    assert.match(check(file.replace('\t\t-X-Middleware-Rewrite\n', '')), /X-Middleware-Rewrite/);
  });
}

/**
 * Every address of the site: the API's routes from the written table (test/security/route-access.test.ts), as the browser
 * and a gateway call them, and the web's from its app directory. A new route is here without anybody remembering it.
 */
const apiRoutes = [...new Set([...readFileSync(join(root, 'apps/api/test/security/route-access.test.ts'), 'utf8').matchAll(/^ {2}'[A-Z]+ (\/[^']*)': '/gm)].map((m) => `/api${m[1]}`))];
const webRoutes = [...new Set(walk(join(root, 'apps/web/src/app')).filter((f) => /(^|\/)(page\.tsx|route\.ts|opengraph-image\.tsx)$/.test(f))
  .map((f) => `/${f.split('/').map((s) => (s === 'opengraph-image.tsx' ? 'opengraph-image' : s)).filter((s) => !/^\(.*\)$|^page\.tsx$|^route\.ts$/.test(s)).join('/')}`)
  .filter((r) => !r.includes('[...')))];
const isParam = (segment) => /^:|^\[/.test(segment);
const paramName = (segment) => segment.replace(/^:|^\[|\]$/g, '');

/** Values that say nothing about a person and give no access: they may be read in the log when they are plain words. */
const PUBLIC_WORDS = new Set(['slug', 'raceSlug', 'packageSlug', 'kind', 'locale', 'adapterKey', 'key', 'entityType', 'method', 'channel']);
/** What the other parameters look like, in every form the code makes them. None may be read in the log. */
const PRIVATE_VALUES = [
  '0c0d3f4e-6a51-4c4b-9d0f-24f1a2b3c4d5', // an id
  'MT-ABC123', 'MT-R-104', 'QT-7K2M9P', // booking, receipt and quote references
  'mt-abc123', 'mt-abcdef', 'qt-hjkmnp', 'Mt-abcdef', // typed in lowercase, with no digit too
  `cs_${'0123456789abcdef'.repeat(2)}`, // a card session: 35 characters, a bearer value
  'aB3_-'.repeat(8) + 'xyz', // 32 random bytes: webhook addresses, checkout tokens
  `0c0d3f4e-6a51-4c4b-9d0f-24f1a2b3c4d5.${'aB3_-'.repeat(8)}xyz`, // an unsubscribe link
  'aB3xyz', 'x7', '1', 'jane%40example.com', 'jane.citizen@example.com', '4111111111111111',
];

test('task 24.1: the logged address keeps the words of the route and none of the values in it, for every route', () => {
  const [, source, by] = /request>uri regexp `([^`]+)` `([^`]+)`/.exec(caddy);
  const shown = (uri) => uri.replace(new RegExp(source, 'g'), by);
  assert.ok(apiRoutes.length > 250 && webRoutes.length > 70, `${apiRoutes.length} API and ${webRoutes.length} web routes`);
  let withValues = 0;
  for (const route of [...apiRoutes, ...webRoutes]) {
    const segments = route.split('/');
    const secret = segments.filter((s) => isParam(s) && !PUBLIC_WORDS.has(paramName(s)));
    for (const value of PRIVATE_VALUES) {
      const uri = segments.map((s) => (isParam(s) ? value : s)).join('/');
      for (const line of [shown(uri), shown(`${uri}?email=${value}&token=${value}`)]) assert.ok(!line.includes(value), `${route} with ${value}: ${line}`);
      withValues += secret.length > 0 ? 1 : 0;
    }
    // The words stay, so the line still says which route it was.
    const words = segments.filter((s) => /^[a-z-]+$/.test(s));
    const line = shown(segments.map((s) => (isParam(s) ? PRIVATE_VALUES[0] : s)).join('/'));
    assert.deepEqual(line.split('/').filter((s) => /^[a-z-]+$/.test(s)), words, route);
  }
  assert.ok(withValues > 1000);
  // Named here because each one gives access to something.
  for (const route of ['/api/payments/webhooks/:pathToken', '/api/payments/card-sessions/:ref/authenticated', '/[locale]/pay/card/[ref]', '/[locale]/pay/secure-fields/[ref]']) assert.ok([...apiRoutes, ...webRoutes].includes(route), route);
  assert.equal(shown('/payments/return?ref=MT-ABC123&token=x&PayerID=y'), `/payments/return${by}`);
  for (const uri of ['/', '/races/gold-coast-marathon', '/api/admin/bookings', '/account/sign-in/verify']) assert.equal(shown(uri), uri);
});

test('task 24.1: the references the log hides have the shape the API gives them', () => {
  const alphabet = '0-9A-HJKMNP-TV-Z';
  assert.ok(readFileSync(join(root, 'packages/shared/src/schemas/bookings.ts'), 'utf8').includes(`BOOKING_REFERENCE_PATTERN = /^MT-[${alphabet}]{6}$/`));
  assert.ok(readFileSync(join(root, 'packages/shared/src/schemas/crm.ts'), 'utf8').includes(`QUOTE_REFERENCE_PATTERN = /^QT-[${alphabet}]{6}$/`));
  assert.ok(caddy.includes(`[MmQq][Tt]-[${alphabet}a-hjkmnp-tv-z]{6}`));
});

test('task 24.1: no address is left in the text of a network error', () => {
  const [, source, by] = /\berror regexp `([^`]+)` `([^`]+)`/.exec(caddy);
  const shown = (text) => text.replace(new RegExp(source, 'g'), by);
  for (const visitor of ['203.0.113.77:51234', '203.0.113.77', '[2001:db8:1:2:3:4:5:77]:51234', '[2001:db8::77]:443', '[::ffff:203.0.113.77]:80', '[fe80::77%eth0]:80', '2001:db8::77', '::ffff:203.0.113.77', '2001:db8:1:2:3:4:5:77']) {
    assert.equal(shown(`read tcp 172.18.0.5:8080->${visitor}: read: connection reset by peer`), `read tcp ${by}->${by}: read: connection reset by peer`, visitor);
  }
  for (const text of ['context canceled', 'dial tcp: lookup web on 127.0.0.11: no such host'.replace(' on 127.0.0.11', ''), 'write: broken pipe', 'HTTP/1.1 502']) assert.equal(shown(text), text);
});

test('task 24.1: a route parameter that may be read in the log is one this file names', () => {
  const names = new Set([...apiRoutes, ...webRoutes].flatMap((r) => r.split('/').filter(isParam).map(paramName)));
  // Every other parameter: made by us with a digit, a capital or a sign in it (ids, references, tokens), so it is replaced.
  assert.deepEqual([...names].filter((n) => !PUBLIC_WORDS.has(n)).sort(), [
    'assetId', 'entryId', 'extraId', 'file', 'id', 'imageId', 'itemId', 'noteId', 'number', 'packageHotelId', 'packageId', 'pathToken', 'paymentId',
    'raceId', 'ref', 'reference', 'roomId', 'sessionId', 'slot', 'token', 'versionId', 'viewId', 'year',
  ]);
});

test('task 24.1: CI validates both Caddyfiles with the image production runs, and reads what they log', () => {
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const job = ci.slice(ci.indexOf('\n  compose-smoke:'));
  assert.match(job, /run: bash scripts\/check-caddy\.sh\n/);
  assert.doesNotMatch(job.slice(0, job.indexOf('check-caddy.sh')).split('- name:').at(-1), /continue-on-error|\bif:/);
  const script = readFileSync(join(root, 'scripts/check-caddy.sh'), 'utf8');
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /deploy\/docker-compose\.prod\.yml/); // the image tag is read from there, not written twice
  assert.match(script, /for file in Caddyfile Caddyfile\.staging; do/);
  assert.match(script, /caddy validate --config/);
});

test('task 24.1: every service of every compose file has a bounded log', () => {
  const line = /^ {4}logging: .*\n/m;
  for (const [label, file, check] of [
    ['production', compose, (c) => problems(c)],
    ['staging', stagingLogs, (c) => checkStagingConfig(c, stagingCaddyLogs).join('|')],
    ['development', devCompose, (c) => checkLogging(c, 'docker-compose.yml').join('|')],
  ]) {
    assert.equal(check(file), '', label);
    assert.match(check(file.replace(line, '')), /must limit its log/, label);
    assert.match(check(file.replace(/max-size: "\w+"/, 'max-size: "10g"')), /must limit its log/, label);
    assert.match(check(file.replace(/, max-file: "\d+"/, '')), /must limit its log/, label);
    assert.match(check(file.replace('driver: json-file', 'driver: none')), /must limit its log/, label);
  }
  // Each service, not only the first.
  const services = [...compose.matchAll(/^ {4}logging: .*\n/gm)];
  assert.equal(services.length, 6);
  for (const m of services) assert.match(problems(compose.slice(0, m.index) + compose.slice(m.index + m[0].length)), /must limit its log/);
});

// Task 24.5: what is lost with each key is written down for every key, and a change of the encryption key reaches the API only.
const guide = readFileSync(new URL('../docs/deploy/guide.md', import.meta.url), 'utf8');

test('task 24.5: every key config.ts reads has a complete row in the guide', () => {
  assert.deepEqual(checkKeysTable(config, guide), []);
  assert.deepEqual(secretVariables(config).sort(), ['APP_ENCRYPTION_KEY', 'APP_ENCRYPTION_KEY_PREVIOUS', 'AUTH_HMAC_KEY', 'EMAIL_HASH_KEY', 'FILE_SIGNING_KEY', 'SMTP_PASSWORD']);
  const added = config.replace('  APP_ENV: appEnvSchema,', '  APP_ENV: appEnvSchema,\n  A_NEW_SIGNING_KEY: z.string(),');
  assert.match(checkKeysTable(added, guide).join('|'), /A_NEW_SIGNING_KEY .*no row/);
  assert.match(checkKeysTable(config, guide.replace(/^\| `AUTH_HMAC_KEY` .*\n/m, '')).join('|'), /AUTH_HMAC_KEY .*no row/);
  assert.match(checkKeysTable(config, guide.replace(/^(\| `EMAIL_HASH_KEY` \|)[^|]*\|/m, '$1 |')).join('|'), /EMAIL_HASH_KEY has an empty/);
  assert.match(checkKeysTable(config, guide.replace(KEYS_HEADING, '## Otra cosa')).join('|'), /no "## Claves del servidor"/);
});

test('task 24.5: the guide has the env file saved before the first owner and before the database', () => {
  const quick = guide.slice(guide.indexOf('## Arranque rápido'), guide.indexOf('## Entorno de pruebas'));
  assert.ok(quick.indexOf('fuera del servidor y compruébalo') > 0 && quick.indexOf('fuera del servidor y compruébalo') < quick.indexOf('staff:create'));
  const steps = guide.slice(guide.indexOf('\n## Pasos'), guide.indexOf('\n## Claves del servidor'));
  assert.ok(steps.indexOf('fuera del servidor y compruébalo') > 0 && steps.indexOf('fuera del servidor y compruébalo') < steps.indexOf('up -d --wait db'));
});

test('task 24.5: production passes the number of the encryption key and the key being replaced to the API, and to nobody else', () => {
  for (const name of ['APP_ENCRYPTION_KEY_VERSION', 'APP_ENCRYPTION_KEY_PREVIOUS', 'APP_ENCRYPTION_KEY_PREVIOUS_VERSION']) {
    const line = new RegExp(`^ {6}${name}: .*\\n`, 'm');
    assert.match(compose, line);
    assert.match(problems(compose.replace(line, '')), new RegExp(`api ${name} must be passed`));
    assert.match(problems(compose.replace(line, `      ${name}: "7"\n`)), new RegExp(`api ${name} must be passed`));
  }
  assert.match(problems(compose.replace('      MIGRATION_DATABASE_URL:', '      APP_ENCRYPTION_KEY_PREVIOUS: ${APP_ENCRYPTION_KEY_PREVIOUS:-}\n      MIGRATION_DATABASE_URL:')), /migrate must not have APP_ENCRYPTION_KEY_PREVIOUS/);
  assert.match(problems(compose.replace('      API_BASE_URL: http://api:4000', '      AUTH_HMAC_KEY: ${AUTH_HMAC_KEY:?}\n      API_BASE_URL: http://api:4000')), /web must not have AUTH_HMAC_KEY/);
});

test('task 24.5: every code the monitor can give, and its email points to, has a row in the guide', () => {
  const monitor = readFileSync(new URL('../apps/api/src/platform/monitor/system-monitor.service.ts', import.meta.url), 'utf8');
  const codes = [...monitor.matchAll(/reasons\.push\(['`]([a-z_]+)/g)].map((m) => m[1]);
  assert.ok(codes.length > 15 && codes.includes('secrets_unreadable'));
  for (const code of codes) assert.match(guide, new RegExp(`^\\| \`${code}[\`:]`, 'm'), code);
});
