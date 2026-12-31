import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { environmentKeys, serviceBlocks } from './check-deploy-config.mjs';
import { PROD, STAGING, allowedEnvironment, checkResolved, resolve } from './check-resolved-compose.mjs';

// Hand-written in the shape of `docker compose config --format json`; Docker is not needed here.
const ROOT = '/repo';
const DIGEST = `sha256:${'a'.repeat(64)}`;
const d = (name) => `dummy-${name}`;
const logging = { driver: 'json-file', options: { 'max-size': '20m', 'max-file': '5' } };
const vol = (source, target, more = {}) => ({ type: 'volume', source, target, ...more, volume: {} });
const bind = (source, target) => ({ type: 'bind', source, target, read_only: true, bind: { create_host_path: true } });
const base = { command: null, entrypoint: null, logging, networks: { default: null } };
const built = (target) => ({ context: ROOT, dockerfile: 'docker/Dockerfile', target, args: { WEB_ORIGIN: d('WEB_ORIGIN') } });
const same = (...names) => Object.fromEntries(names.map((n) => [n, d(n)]));

const LIMITS = ['API_KEY_RATE_LIMIT_PER_MINUTE', 'API_KEY_FAILED_PER_MINUTE', 'BOOKING_REQUESTS_PER_HOUR_PER_USER', 'BOOKING_REQUESTS_PER_HOUR_PER_IP', 'MEDIA_PROCESSING'];

function production() {
  return structuredClone({
    name: 'marathon-trips-prod',
    services: {
      db: { ...base, image: `postgres:16@${DIGEST}`, restart: 'unless-stopped', environment: { POSTGRES_PASSWORD: d('POSTGRES_ADMIN_PASSWORD') },
        volumes: [vol('dbdata', '/var/lib/postgresql/data'), bind('/repo/deploy/db-init-prod.sql', '/db-init-prod.sql'), bind('/repo/docker/db/init/01-roles.sql', '/01-roles.sql')] },
      migrate: { ...base, build: built('api'), restart: 'no', working_dir: '/app/apps/api', command: ['pnpm', 'exec', 'prisma', 'migrate', 'deploy'],
        environment: { MIGRATION_DATABASE_URL: `postgresql://mt_owner:${d('MT_OWNER_PASSWORD')}@db:5432/marathon_trips` } },
      api: { ...base, build: built('api'), restart: 'unless-stopped', depends_on: { migrate: { condition: 'service_completed_successfully', required: true } },
        environment: {
          APP_ENV: 'production', API_PORT: '4000', DATABASE_URL: `postgresql://mt_app:${d('MT_APP_PASSWORD')}@db:5432/marathon_trips`,
          TRUST_PROXY: 'uniquelocal', COOKIE_SECURE: 'true', FILE_STORAGE_DIR: '/data/files', PUBLIC_MEDIA_DIR: '/data/public-media', BACKUP_STATUS_FILE: '/backups/last-backup.json',
          API_BASE_URL: `https://${d('SITE_ADDRESS')}/api`,
          ...same(...LIMITS),
          ...same('WEB_ORIGIN', 'EMAIL_HASH_KEY', 'FILE_SIGNING_KEY', 'APP_ENCRYPTION_KEY', 'APP_ENCRYPTION_KEY_VERSION', 'APP_ENCRYPTION_KEY_PREVIOUS', 'APP_ENCRYPTION_KEY_PREVIOUS_VERSION', 'AUTH_HMAC_KEY', 'MAIL_MODE', 'MAIL_FROM', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_USER', 'SMTP_PASSWORD', 'JOBS_WORKERS'),
        },
        volumes: [vol('filedata', '/data/files'), vol('publicmedia', '/data/public-media'), vol('backups', '/backups', { read_only: true })] },
      web: { ...base, build: built('web'), restart: 'unless-stopped', environment: { API_BASE_URL: 'http://api:4000', WEB_ORIGIN: d('WEB_ORIGIN'), WEB_TRUSTED_PROXY_HOPS: '1' } },
      caddy: { ...base, image: `caddy:2@${DIGEST}`, restart: 'unless-stopped', environment: { SITE_ADDRESS: d('SITE_ADDRESS') },
        ports: [{ mode: 'ingress', target: 80, published: '80', protocol: 'tcp' }, { mode: 'ingress', target: 443, published: '443', protocol: 'tcp' }],
        volumes: [bind('/repo/deploy/Caddyfile', '/etc/caddy/Caddyfile'), vol('publicmedia', '/srv/public', { read_only: true }), vol('caddydata', '/data'), vol('caddyconfig', '/config')] },
      backup: { ...base, image: 'marathon-trips-backup:local', build: { context: ROOT, dockerfile: 'docker/backup.Dockerfile' }, profiles: ['tools'],
        entrypoint: ['bash', '/scripts/backup/backup.sh'],
        environment: { APP_ENV: 'production', PGHOST: 'db', PGUSER: 'mt_owner', PGPASSWORD: d('MT_OWNER_PASSWORD'), PGDATABASE: 'marathon_trips', BACKUP_DIR: '/backups', FILES_DIR: '/data/files',
          BACKUP_PASSPHRASE_FILE: '/run/backup-passphrase', RCLONE_CONFIG: '/run/rclone.conf', ...same('BACKUP_REMOTE_KIND', 'BACKUP_REMOTE_TARGET') },
        volumes: [bind('/repo/scripts/backup', '/scripts/backup'), vol('filedata', '/data/files', { read_only: true }), vol('backups', '/backups'),
          bind('/dummy-env/BACKUP_PASSPHRASE_FILE', '/run/backup-passphrase'), bind('/dummy-env/RCLONE_CONFIG_FILE', '/run/rclone.conf')] },
    },
    volumes: Object.fromEntries(['dbdata', 'filedata', 'publicmedia', 'backups', 'caddydata', 'caddyconfig'].map((k) => [k, { name: `marathon-trips-prod_${k}` }])),
    networks: { default: { name: 'marathon-trips-prod_default', ipam: {} } },
  });
}

function staging() {
  const c = JSON.parse(JSON.stringify(production()).replaceAll('marathon-trips-prod', 'marathon-trips-staging'));
  Object.assign(c.services.api.environment, { APP_ENV: 'staging', MAIL_MODE: 'catch', SMTP_HOST: 'mail', SMTP_PORT: '1025', SMTP_TLS: 'none', SMTP_USER: '', SMTP_PASSWORD: '', WEBHOOK_DEV_ALLOWLIST: d('WEBHOOK_DEV_ALLOWLIST') });
  c.services.api.networks = { default: null, mailbox: null };
  c.services.caddy.volumes[0] = bind('/repo/deploy/Caddyfile.staging', '/etc/caddy/Caddyfile');
  c.services.mail = { ...base, image: 'axllent/mailpit:v1.34.0', restart: 'unless-stopped', environment: { MP_MAX_MESSAGES: '200' }, networks: { mailbox: null } };
  c.networks.mailbox = { name: 'marathon-trips-staging_mailbox', ipam: {} };
  return c;
}

/** The problems after one change to a good configuration. */
const after = (change, target = 'production') => {
  const c = target === 'production' ? production() : staging();
  change(c.services, c);
  return checkResolved(c, target, ROOT).join('|');
};

test('the resolved production and staging configurations pass', () => {
  assert.deepEqual(checkResolved(production(), 'production', ROOT), []);
  assert.deepEqual(checkResolved(staging(), 'staging', ROOT), []);
});

test('api and web never get the owner or administrator credentials, under any name', () => {
  // What an anchor or a merge key would bring in, already expanded by Compose.
  assert.match(after((s) => Object.assign(s.api.environment, s.migrate.environment)), /api must not have owner.*MIGRATION_DATABASE_URL/);
  assert.match(after((s) => (s.api.environment.DATABASE_URL = s.migrate.environment.MIGRATION_DATABASE_URL)), /api DATABASE_URL/);
  assert.match(after((s) => (s.api.environment.MAIL_FROM = d('MT_OWNER_PASSWORD'))), /api must not have owner/);
  assert.match(after((s) => (s.web.environment.WEB_ORIGIN = d('POSTGRES_ADMIN_PASSWORD'))), /web must not have owner/);
});

test('an environment holds its listed variables, from their listed sources, and nothing else', () => {
  // An env_file (given by any path) shows up only as extra or replaced variables.
  assert.match(after((s) => (s.api.environment.BACKUP_PASSPHRASE = 'x')), /api has a variable that is not on its list: BACKUP_PASSPHRASE/);
  assert.match(after((s) => (s.web.environment.DATABASE_URL = 'x')), /web has a variable that is not on its list/);
  assert.match(after((s) => (s.api.env_file = ['/etc/secrets/all.env'])), /api must not use env_file/);
  assert.match(after((s) => (s.api.environment.AUTH_HMAC_KEY = 'a-written-down-key')), /api AUTH_HMAC_KEY/);
  assert.match(after((s) => (s.api.environment.COOKIE_SECURE = 'false')), /COOKIE_SECURE/);
  assert.match(after((s) => delete s.api.environment.TRUST_PROXY), /api is missing TRUST_PROXY/);
  assert.match(after((s) => (s.web.environment.ENABLED_LOCALES = 'en-AU')), /ENABLED_LOCALES/);
  assert.match(after((s) => (s.api.environment.SMTP_HOST = d('SMTP_HOST')), 'staging'), /api SMTP_HOST/);
  assert.match(after((s) => (s.web.environment.WEB_TRUSTED_PROXY_HOPS = '0')), /HOPS/);
});

test('the public address and the settings of task 24.7 are required, each from its own source', () => {
  for (const target of ['production', 'staging']) {
    for (const name of ['API_BASE_URL', ...LIMITS]) {
      assert.match(after((s) => delete s.api.environment[name], target), new RegExp(`api is missing ${name}`), `${target} ${name}`);
      assert.match(after((s) => (s.api.environment[name] = 'written-down'), target), new RegExp(`api ${name} is not the allowed value`), `${target} ${name}`);
    }
  }
  assert.match(after((s) => (s.api.environment.API_BASE_URL = 'http://localhost/api')), /api API_BASE_URL/);
});

test('only caddy publishes, only 80 and 443, with no other address, host network or privilege', () => {
  const port = { mode: 'ingress', target: 4000, published: '4000', protocol: 'tcp' };
  assert.match(after((s) => (s.api.ports = [port])), /"api" publishes ports/);
  assert.match(after((s) => s.caddy.ports.push(port)), /exactly 80 and 443/);
  assert.match(after((s) => (s.caddy.ports[0].host_ip = '10.0.0.5')), /exactly 80 and 443/);
  assert.match(after((s) => (s.caddy.ports[0].mode = 'host')), /exactly 80 and 443/);
  for (const [key, value] of [['network_mode', 'host'], ['privileged', true], ['extends', {}], ['volumes_from', ['api']], ['pid', 'host'], ['cap_add', ['SYS_ADMIN']]]) {
    assert.match(after((s) => (s.web[key] = value)), new RegExp(`web must not use ${key}`), key);
  }
  assert.match(after((s) => (s.web.networks = { default: null, mailbox: null })), /web must be on the networks/);
  assert.match(after((s) => (s.debug = { ...base, image: 'busybox:1' })), /"debug" is not on the list/);
});

test('images are the listed ones, never latest, pinned by digest where they are pulled for production', () => {
  assert.match(after((s) => (s.caddy.image = 'caddy:latest')), /caddy image/);
  assert.match(after((s) => (s.db.image = 'postgres:16')), /digest/);
  assert.match(after((s) => (s.db.image = `evil/postgres:16@${DIGEST}`)), /db image/);
  assert.match(after((s) => (s.api.image = 'x:1')), /api is built here/);
  assert.match(after((s) => (s.api.build.context = '/elsewhere')), /api must be built from/);
  assert.match(after((s) => (s.mail.image = 'axllent/mailpit:latest'), 'staging'), /mail image/);
});

test('volumes and mounts are plain and listed: no device, driver, external volume or extra mount', () => {
  const device = { driver: 'local', driver_opts: { type: 'none', o: 'bind', device: '/' } };
  assert.match(after((s, c) => Object.assign(c.volumes.publicmedia, device)), /volume "publicmedia" must be a plain named volume/);
  assert.match(after((s, c) => (c.volumes.filedata.external = true)), /volume "filedata"/);
  assert.match(after((s, c) => (c.volumes.backups.name = 'marathon-trips-prod_filedata')), /volume "backups"/);
  assert.match(after((s, c) => (c.volumes.extra = { name: 'marathon-trips-prod_extra' })), /volume "extra" is not on the list/);
  assert.match(after((s) => s.caddy.volumes.push(vol('filedata', '/srv/files', { read_only: true }))), /caddy has a mount/);
  assert.match(after((s) => s.web.volumes = [bind('/repo/deploy/production.env', '/x')]), /web has a mount/);
  assert.match(after((s) => delete s.caddy.volumes[1].read_only), /caddy has a mount/);
  assert.match(after((s, c) => (c.secrets = { a: { file: '/x' } })), /no top-level secrets/);
  assert.match(after((s, c) => (c.networks.default.external = true)), /network "default"/);
});

test('the other rules of the file checks hold on the resolved form', () => {
  assert.match(after((s) => delete s.api.depends_on), /api must depend on migrate/);
  assert.match(after((s) => (s.api.command = ['sh'])), /api command/);
  assert.match(after((s) => (s.migrate.restart = 'always')), /migrate restart/);
  assert.match(after((s) => delete s.backup.profiles), /backup profiles/);
  assert.match(after((s) => delete s.web.logging), /"web" must limit its log/);
  assert.match(after((s) => delete s.backup), /"backup" is missing/);
});

test('Docker is asked for the resolved files with dummy values only and no env file', () => {
  const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
  let seen;
  resolve('staging', root, (command, args, options) => ((seen = { command, args, options }), '{}'), { PATH: '/bin', HOME: '/h', AUTH_HMAC_KEY: 'real', DOCKER_HOST: 'x' });
  assert.deepEqual([seen.command, ...seen.args], ['docker', 'compose', '--env-file', '/dev/null', '-f', PROD, '-f', STAGING, '--profile', 'tools', 'config', '--format', 'json']);
  assert.equal(seen.options.env.AUTH_HMAC_KEY, d('AUTH_HMAC_KEY'));
  assert.equal(seen.options.env.DOCKER_HOST, 'x');
  assert.equal(seen.options.env.PATH, '/bin');
});

test('the list of variables matches the compose files, so a new one is noticed here before CI', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const [prod, over] = [serviceBlocks(read(PROD)), serviceBlocks(read(STAGING))];
  for (const [target, blocks] of [['production', [prod]], ['staging', [prod, over]]]) {
    for (const [name, listed] of Object.entries(allowedEnvironment(target))) {
      const written = [...new Set(blocks.flatMap((b) => environmentKeys(b[name] ?? '')))];
      for (const key of Object.keys(listed)) assert.ok(written.includes(key), `${target} ${name}: ${key} is listed and not in the compose files`);
      for (const key of written) assert.ok(key in listed, `${target} ${name}: ${key} is in the compose files and not listed`);
    }
  }
});

test('CI resolves the configuration with Docker in compose-smoke, with nothing that lets it fail quietly', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = ci.slice(ci.indexOf('\n  compose-smoke:'));
  const step = job.split(/\n {6}- /).find((s) => s.includes('scripts/check-resolved-compose.mjs'));
  assert.ok(step, 'no step');
  assert.match(step, /run: docker compose version && node scripts\/check-resolved-compose\.mjs(\n|$)/);
  assert.doesNotMatch(step, /continue-on-error|\bif:/);
});

test('task 24.5: only the API gets the encryption key, its number and the key being replaced, each from its variable', () => {
  for (const name of ['APP_ENCRYPTION_KEY_VERSION', 'APP_ENCRYPTION_KEY_PREVIOUS', 'APP_ENCRYPTION_KEY_PREVIOUS_VERSION']) {
    assert.match(after((s) => delete s.api.environment[name]), new RegExp(`api is missing ${name}`));
    assert.match(after((s) => (s.api.environment[name] = '1')), new RegExp(`api ${name} is not the allowed value`));
    for (const other of ['migrate', 'web', 'caddy', 'backup', 'db']) assert.match(after((s) => (s[other].environment[name] = d(name))), new RegExp(`${other} has a variable that is not on its list: ${name}`));
  }
});
