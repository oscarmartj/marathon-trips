#!/usr/bin/env node
// Task 24.8: the rules of check-deploy-config.mjs on the production and staging configuration as Docker itself resolves it
// (`docker compose config --format json`): anchors, merges, overrides, interpolation and env files are already applied, so
// nothing is left to the YAML reader. Every variable gets a dummy value that names it ("dummy-NAME"), which shows where
// each value came from. Everything is a closed list: a service, key, variable, port or mount not written here fails.
// `node scripts/check-resolved-compose.mjs` (needs Docker; CI's compose-smoke job). No dependencies.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTURE_MAILBOX, OWNER_CREDENTIALS, OWNER_ONLY, OWNER_SERVICES } from './check-deploy-config.mjs';
import { imageProblem } from './check-pins.mjs';

export const PROD = 'deploy/docker-compose.prod.yml';
export const STAGING = 'deploy/docker-compose.staging.yml';
export const TARGETS = { production: [PROD], staging: [PROD, STAGING] };

/** The dummy value of a variable. Two are used as mount sources, which Compose reads as paths only when absolute. */
export const dummy = (name) => (['BACKUP_PASSPHRASE_FILE', 'RCLONE_CONFIG_FILE'].includes(name) ? `/dummy-env/${name}` : `dummy-${name}`);
export const dummyEnv = (composeTexts) => Object.fromEntries(composeTexts.flatMap((t) => [...t.matchAll(/\$\{([A-Za-z_]\w*)/g)].map((m) => [m[1], dummy(m[1])])));

const oneHopTo5 = (v) => /^[1-5]$/.test(v);
const from = (...names) => Object.fromEntries(names.map((n) => [n, dummy(n)]));
const PUBLIC_API = `https://${dummy('SITE_ADDRESS')}/api`;

/** service -> variable -> the only value allowed (or a test of it). */
export function allowedEnvironment(target) {
  const staging = target === 'staging';
  return {
    db: { POSTGRES_PASSWORD: dummy('POSTGRES_ADMIN_PASSWORD') },
    migrate: { MIGRATION_DATABASE_URL: `postgresql://mt_owner:${dummy('MT_OWNER_PASSWORD')}@db:5432/marathon_trips` },
    api: {
      APP_ENV: target,
      API_PORT: '4000',
      DATABASE_URL: `postgresql://mt_app:${dummy('MT_APP_PASSWORD')}@db:5432/marathon_trips`,
      TRUST_PROXY: 'uniquelocal',
      COOKIE_SECURE: 'true',
      ...from('WEB_ORIGIN', 'EMAIL_HASH_KEY', 'FILE_SIGNING_KEY', 'APP_ENCRYPTION_KEY', 'AUTH_HMAC_KEY', 'MAIL_FROM', 'JOBS_WORKERS'),
      FILE_STORAGE_DIR: '/data/files',
      PUBLIC_MEDIA_DIR: '/data/public-media',
      BACKUP_STATUS_FILE: '/backups/last-backup.json',
      ...(staging
        ? { API_BASE_URL: PUBLIC_API, MAIL_MODE: 'catch', SMTP_HOST: 'mail', SMTP_PORT: '1025', SMTP_TLS: 'none', SMTP_USER: '', SMTP_PASSWORD: '', ...from('WEBHOOK_DEV_ALLOWLIST') }
        : from('MAIL_MODE', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_USER', 'SMTP_PASSWORD')),
    },
    web: { API_BASE_URL: 'http://api:4000', WEB_ORIGIN: dummy('WEB_ORIGIN'), WEB_TRUSTED_PROXY_HOPS: oneHopTo5 },
    caddy: { SITE_ADDRESS: dummy('SITE_ADDRESS') },
    backup: {
      APP_ENV: 'production', PGHOST: 'db', PGUSER: 'mt_owner', PGPASSWORD: dummy('MT_OWNER_PASSWORD'), PGDATABASE: 'marathon_trips',
      BACKUP_DIR: '/backups', FILES_DIR: '/data/files', BACKUP_PASSPHRASE_FILE: '/run/backup-passphrase', RCLONE_CONFIG: '/run/rclone.conf',
      ...from('BACKUP_REMOTE_KIND', 'BACKUP_REMOTE_TARGET'),
    },
    ...(staging ? { mail: { MP_MAX_MESSAGES: '200' } } : {}),
  };
}

/** Variables a service may have or lack (the public address and limits that task 24.7 passes to the API). */
const OPTIONAL = {
  api: {
    API_BASE_URL: PUBLIC_API,
    ...Object.fromEntries(['API_KEY_RATE_LIMIT_PER_MINUTE', 'API_KEY_FAILED_PER_MINUTE', 'BOOKING_REQUESTS_PER_HOUR_PER_USER', 'BOOKING_REQUESTS_PER_HOUR_PER_IP', 'MEDIA_PROCESSING'].map((n) => [n, dummy(n)])),
  },
};

const volume = (source, target, readOnly = false) => ({ type: 'volume', source, target, readOnly });
const bind = (source, target) => ({ type: 'bind', source, target, readOnly: true });
function allowedMounts(target, root) {
  const file = (path) => join(root, path);
  return {
    db: [volume('dbdata', '/var/lib/postgresql/data'), bind(file('deploy/db-init-prod.sql'), '/db-init-prod.sql'), bind(file('docker/db/init/01-roles.sql'), '/01-roles.sql')],
    api: [volume('filedata', '/data/files'), volume('publicmedia', '/data/public-media'), volume('backups', '/backups', true)],
    caddy: [bind(file(target === 'staging' ? 'deploy/Caddyfile.staging' : 'deploy/Caddyfile'), '/etc/caddy/Caddyfile'), volume('publicmedia', '/srv/public', true), volume('caddydata', '/data'), volume('caddyconfig', '/config')],
    backup: [bind(file('scripts/backup'), '/scripts/backup'), volume('filedata', '/data/files', true), volume('backups', '/backups'),
      bind(dummy('BACKUP_PASSPHRASE_FILE'), '/run/backup-passphrase'), bind(dummy('RCLONE_CONFIG_FILE'), '/run/rclone.conf')],
  };
}

const SERVICE_KEYS = ['build', 'command', 'depends_on', 'entrypoint', 'environment', 'healthcheck', 'image', 'logging', 'networks', 'ports', 'profiles', 'restart', 'volumes', 'working_dir'];
const COMMAND = { migrate: ['pnpm', 'exec', 'prisma', 'migrate', 'deploy'] };
const ENTRYPOINT = { backup: ['bash', '/scripts/backup/backup.sh'] };
const BUILD = { migrate: 'api', api: 'api', web: 'web', backup: undefined };
const IMAGE = { db: /^postgres:/, caddy: /^caddy:/, backup: /^marathon-trips-backup:local$/, mail: /^axllent\/mailpit:v\d+\.\d+\.\d+$/ };
const PINNED_BY_DIGEST = ['db', 'caddy'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (object, key) => Object.hasOwn(object, key);

function checkEnvironment(name, service, target) {
  const errors = [];
  const allowed = allowedEnvironment(target)[name] ?? {};
  const optional = OPTIONAL[name] ?? {};
  const env = service.environment ?? {};
  for (const [key, value] of Object.entries(env)) {
    const expected = has(allowed, key) ? allowed[key] : has(optional, key) ? optional[key] : undefined;
    const text = String(value);
    if (expected === undefined) errors.push(`${name} has a variable that is not on its list: ${key}`);
    else if (typeof expected === 'function' ? !expected(text) : text !== expected) errors.push(`${name} ${key} is not the allowed value or does not come from its variable`);
    if (!OWNER_SERVICES.includes(name) && (name === 'db' ? OWNER_ONLY : OWNER_CREDENTIALS).test(`${key}=${text.replace(/dummy-(\w+)/g, '$1')}`)) {
      errors.push(`${name} must not have owner or administrator database credentials (${key})`);
    }
  }
  for (const key of Object.keys(allowed)) if (!has(env, key)) errors.push(`${name} is missing ${key}`);
  return errors;
}

function checkMounts(name, service, target, root) {
  const errors = [];
  const left = [...(allowedMounts(target, root)[name] ?? [])];
  for (const m of service.volumes ?? []) {
    const i = left.findIndex((a) => a.type === m.type && a.source === m.source && a.target === m.target && a.readOnly === (m.read_only === true));
    const extra = Object.keys(m).filter((k) => !['type', 'source', 'target', 'read_only', 'volume', 'bind'].includes(k));
    const options = [...Object.keys(m.volume ?? {}), ...Object.keys(m.bind ?? {}).filter((k) => k !== 'create_host_path')];
    if (i < 0 || extra.length > 0 || options.length > 0) errors.push(`${name} has a mount that is not on its list: ${JSON.stringify(m)}`);
    else left.splice(i, 1);
  }
  for (const m of left) errors.push(`${name} is missing its mount at ${m.target}${m.readOnly ? ' (read-only)' : ''}`);
  return errors;
}

function checkService(name, service, target, root) {
  const errors = [];
  for (const [key, value] of Object.entries(service)) if (value !== null && !SERVICE_KEYS.includes(key)) errors.push(`${name} must not use ${key}`);
  errors.push(...checkEnvironment(name, service, target), ...checkMounts(name, service, target, root));

  const ports = (service.ports ?? []).map((p) => `${p.host_ip ?? ''}:${p.published}:${p.target}/${p.protocol ?? 'tcp'} ${p.mode ?? 'ingress'}`).sort();
  if (name === 'caddy') {
    if (!same(ports, [':443:443/tcp ingress', ':80:80/tcp ingress'])) errors.push(`caddy must publish exactly 80 and 443, not ${JSON.stringify(ports)}`);
  } else if (ports.length > 0) errors.push(`service "${name}" publishes ports; only caddy may`);

  if (!same(service.command ?? null, COMMAND[name] ?? null)) errors.push(`${name} command is not the allowed one`);
  if (!same(service.entrypoint ?? null, ENTRYPOINT[name] ?? null)) errors.push(`${name} entrypoint is not the allowed one`);
  if ((service.working_dir ?? '') !== (name === 'migrate' ? '/app/apps/api' : '')) errors.push(`${name} working_dir is not the allowed one`);
  const restart = name === 'migrate' ? 'no' : name === 'backup' ? '' : 'unless-stopped';
  if ((service.restart ?? '') !== restart) errors.push(`${name} restart must be "${restart}"`);
  if (!same(service.profiles ?? [], name === 'backup' ? ['tools'] : [])) errors.push(`${name} profiles are not the allowed ones ("tools" for backup, none for the rest)`);
  const networks = Object.keys(service.networks ?? { default: null }).sort();
  const expected = target === 'staging' && name === 'api' ? ['default', 'mailbox'] : name === 'mail' ? ['mailbox'] : ['default'];
  if (!same(networks, expected) || Object.values(service.networks ?? {}).some((v) => v !== null && Object.keys(v).length > 0)) errors.push(`${name} must be on the networks ${expected.join(', ')} and no others`);

  if (has(IMAGE, name)) {
    const image = service.image ?? '';
    const problem = imageProblem(image, PINNED_BY_DIGEST.includes(name));
    if (!IMAGE[name].test(image.split('@')[0]) || problem) errors.push(`${name} image "${image}" ${problem ?? 'is not the allowed one'}`);
  } else if (service.image) errors.push(`${name} is built here and must not name an image`);
  if (CAPTURE_MAILBOX.test(service.image ?? '') && target !== 'staging') errors.push('production must not contain a capture mailbox');
  if (has(BUILD, name)) {
    const b = service.build ?? {};
    const dockerfile = name === 'backup' ? 'docker/backup.Dockerfile' : 'docker/Dockerfile';
    const extra = Object.keys(b).filter((k) => !['context', 'dockerfile', 'target', 'args'].includes(k));
    if (b.context !== root || b.dockerfile !== dockerfile || b.target !== BUILD[name] || extra.length > 0) errors.push(`${name} must be built from ${dockerfile} of this repository and nothing else`);
    if (!same(b.args ?? {}, name === 'backup' ? {} : { WEB_ORIGIN: dummy('WEB_ORIGIN') })) errors.push(`${name} build args may only be WEB_ORIGIN, from its variable`);
  } else if (service.build) errors.push(`${name} must not be built`);

  const { driver, options = {} } = service.logging ?? {};
  const size = /^(\d+)m$/.exec(options['max-size'] ?? '')?.[1];
  const files = /^\d+$/.test(options['max-file'] ?? '') ? Number(options['max-file']) : 0;
  if (driver !== 'json-file' || !(size >= 1 && size <= 100) || !(files >= 1 && files <= 10)) errors.push(`service "${name}" must limit its log (json-file, max-size up to 100m, max-file up to 10)`);
  return errors;
}

/** Problems in one resolved configuration; `root` is the repository directory Compose resolved paths against. */
export function checkResolved(config, target, root) {
  const errors = [];
  const project = target === 'staging' ? 'marathon-trips-staging' : 'marathon-trips-prod';
  for (const key of Object.keys(config ?? {})) if (!['name', 'services', 'volumes', 'networks'].includes(key)) errors.push(`no top-level ${key}`);
  if (config?.name !== project) errors.push(`the project name must be ${project}`);
  const services = config?.services ?? {};
  const names = ['db', 'migrate', 'api', 'web', 'caddy', 'backup', ...(target === 'staging' ? ['mail'] : [])];
  for (const name of names) if (!has(services, name)) errors.push(`service "${name}" is missing`);
  for (const [name, service] of Object.entries(services)) {
    if (!names.includes(name)) errors.push(`service "${name}" is not on the list`);
    else errors.push(...checkService(name, service, target, root));
  }
  const waits = services.api?.depends_on?.migrate?.condition;
  if (services.api && waits !== 'service_completed_successfully') errors.push('api must depend on migrate with condition service_completed_successfully');

  const volumes = ['dbdata', 'filedata', 'publicmedia', 'backups', 'caddydata', 'caddyconfig'];
  for (const [key, v] of Object.entries(config?.volumes ?? {})) {
    if (!volumes.includes(key)) errors.push(`volume "${key}" is not on the list`);
    else if (!same(v ?? {}, { name: `${project}_${key}` })) errors.push(`volume "${key}" must be a plain named volume (no driver, options, device, external or other name)`);
  }
  for (const [key, n] of Object.entries(config?.networks ?? {})) {
    const { name, ipam = {}, ...rest } = n ?? {};
    if (!['default', ...(target === 'staging' ? ['mailbox'] : [])].includes(key) || name !== `${project}_${key}` || Object.keys(ipam).length > 0 || Object.keys(rest).length > 0) {
      errors.push(`network "${key}" must be a plain network of this project`);
    }
  }
  return errors;
}

export function resolve(target, root, run = execFileSync, processEnv = process.env) {
  const files = TARGETS[target];
  const env = dummyEnv(files.map((f) => readFileSync(join(root, f), 'utf8')));
  // Nothing of the caller's environment but what Docker needs to run, and no env file: only the dummy values count.
  for (const [key, value] of Object.entries(processEnv)) if (key === 'PATH' || key === 'HOME' || key.startsWith('DOCKER_')) env[key] = value;
  const args = ['compose', '--env-file', '/dev/null', ...files.flatMap((f) => ['-f', f]), '--profile', 'tools', 'config', '--format', 'json'];
  return run('docker', args, { cwd: root, env, encoding: 'utf8' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
  let failed = false;
  for (const target of Object.keys(TARGETS)) {
    // A failure of Docker itself throws here, with its message, and fails the step.
    const output = resolve(target, root);
    const errors = checkResolved(JSON.parse(output), target, root);
    if (errors.length === 0) {
      console.log(`check-resolved-compose: ${target} ok`);
      continue;
    }
    failed = true;
    console.error(`check-resolved-compose: ${target}: ${errors.length} problem(s)\n- ${errors.join('\n- ')}`);
    // Dummy values only, so it is safe to show.
    console.error(`--- ${target} as resolved by Docker\n${output}`);
  }
  if (failed) process.exit(1);
}
