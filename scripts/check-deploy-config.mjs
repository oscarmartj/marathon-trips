#!/usr/bin/env node
// Checks deploy/docker-compose.prod.yml and deploy/Caddyfile against the rules of docs/done/0.3.md (task 8.7):
// only Caddy publishes ports (never the API on 4000), the API trusts exactly the proxy in front of it
// (TRUST_PROXY), the web app trusts the hosting proxy (WEB_TRUSTED_PROXY_HOPS >= 1), production mode, Secure cookies,
// no development passwords and no floating image tags. No dependencies: `node scripts/check-deploy-config.mjs`.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Splits the text under "services:" into { name: block text } by two-space indentation. */
function serviceBlocks(compose) {
  const blocks = {};
  let inServices = false;
  let current = null;
  for (const line of compose.split('\n')) {
    if (/^\S/.test(line)) { inServices = /^services:\s*$/.test(line); current = null; continue; }
    if (!inServices) continue;
    const m = /^ {2}([\w-]+):\s*$/.exec(line);
    if (m) { current = m[1]; blocks[current] = ''; continue; }
    if (current) blocks[current] += `${line}\n`;
  }
  return blocks;
}

const value = (block, key) => {
  const m = new RegExp(`^\\s+${key}:\\s*"?([^"\\n#]*)"?\\s*(#.*)?$`, 'm').exec(block);
  return m ? m[1].trim() : null;
};

/** Returns a list of problems (empty when the configuration is acceptable). */
export function checkDeployConfig(compose, caddyfile, dockerfile = null) {
  const errors = [];
  const s = serviceBlocks(compose);
  for (const name of ['db', 'api', 'web', 'caddy']) if (!s[name]) errors.push(`service "${name}" is missing`);
  if (errors.length > 0) return errors;

  for (const [name, block] of Object.entries(s)) {
    if (name !== 'caddy' && /^\s+ports:/m.test(block)) errors.push(`service "${name}" publishes ports; only caddy may`);
    const image = value(block, 'image');
    if (image && (!image.includes(':') || image.endsWith(':latest'))) errors.push(`service "${name}" image "${image}" is not pinned to a tag`);
  }
  if (!/80:80/.test(s.caddy) || !/443:443/.test(s.caddy)) errors.push('caddy must publish 80 and 443');
  if (/4000/.test(s.caddy)) errors.push('caddy must not reach the API directly');

  // Task 8.6: the backup service exists, is opt-in (profile), reads uploads read-only and requires encryption; the API sees the
  // backup status read-only and the backups volume is never writable from the API or published.
  if (!s.backup) errors.push('service "backup" is missing (task 8.6)');
  else {
    if (!/profiles:\s*\[\s*"tools"\s*\]/.test(s.backup)) errors.push('service "backup" must be in the "tools" profile so "up" never runs it');
    if (!/filedata:\/data\/files:ro\b/.test(s.backup)) errors.push('service "backup" must mount filedata read-only');
    if (value(s.backup, 'APP_ENV') !== 'production') errors.push('service "backup" APP_ENV must be production (production backups must be encrypted)');
    if (!/^\s+BACKUP_PASSPHRASE_FILE:\s/m.test(s.backup)) errors.push('service "backup" must set BACKUP_PASSPHRASE_FILE');
    if (value(s.backup, 'BACKUP_ALLOW_LOCAL_ONLY') || value(s.backup, 'BACKUP_ALLOW_UNENCRYPTED')) errors.push('service "backup" must not allow local-only or unencrypted backups');
  }
  if (!/backups:\/backups:ro\b/.test(s.api)) errors.push('api must mount the backups volume read-only');
  if (/filedata:\/data\/files:ro/.test(s.api)) errors.push('api must be able to write uploaded files');
  if (value(s.api, 'APP_ENV') !== 'production') errors.push('api APP_ENV must be production');
  const trust = value(s.api, 'TRUST_PROXY');
  if (!trust || trust === 'false' || trust === 'true') errors.push('api TRUST_PROXY must name the web container\'s network (not unset, false or true)');
  if (value(s.api, 'COOKIE_SECURE') !== 'true') errors.push('api COOKIE_SECURE must be "true"');
  for (const key of ['EMAIL_HASH_KEY', 'FILE_SIGNING_KEY', 'APP_ENCRYPTION_KEY', 'AUTH_HMAC_KEY', 'WEB_ORIGIN', 'MT_APP_PASSWORD', 'MT_OWNER_PASSWORD']) {
    if (!new RegExp(`\\$\\{${key}:\\?`).test(s.api.replace(/^\s+build:.*$/m, ''))) errors.push(`api ${key} must be required (\${${key}:?...})`);
  }
  // Task 1.fix-1: the web build bakes WEB_ORIGIN into static pages (canonical, Open Graph, hreflang, JSON-LD), so the
  // production compose must pass it at build time and run time, and it must never fall back to a local or http address.
  const originRule = /\$\{WEB_ORIGIN:\?/;
  if (!originRule.test(s.web.replace(/^\s+build:.*$/m, ""))) errors.push('web WEB_ORIGIN must be required at run time (${WEB_ORIGIN:?...})');
  if (!/^\s+build:.*\bargs:\s*\{[^}]*\bWEB_ORIGIN:\s*"?\$\{WEB_ORIGIN:\?/m.test(s.web)) errors.push('web build must pass WEB_ORIGIN as a required build arg (${WEB_ORIGIN:?...})');
  if (/(localhost|127\.0\.0\.1|http:\/\/)/.test(compose.split('\n').filter((l) => /WEB_ORIGIN/.test(l) && !/\$\{WEB_ORIGIN:\?/.test(l)).join('\n'))) errors.push('WEB_ORIGIN must not be set to localhost or http:// in the production compose');
  // Task 12.1 (replaces the 11.1 rule): the languages served are switched in the panel and read at run time.
  // ENABLED_LOCALES is only a pin for development, tests and e2e: production must not set it at all (a pin would make the
  // switch do nothing), and es-ES can never be on by default in the compose file or the Dockerfile.
  const composeLines = compose.split('\n').filter((l) => !/^\s*#/.test(l));
  if (/\bENABLED_LOCALES\b/.test(s.web.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n'))) errors.push('web must not set ENABLED_LOCALES in production (build or run time): languages are switched in the panel');
  if (composeLines.some((l) => /\bENABLED_LOCALES\b/.test(l) && /es-ES/.test(l))) errors.push('the production compose must never switch es-ES on by default');
  if (dockerfile !== null) {
    const live = dockerfile.split('\n').filter((l) => !/^\s*#/.test(l));
    if (live.some((l) => /^\s*(ARG|ENV)\s+ENABLED_LOCALES\b/.test(l))) errors.push('docker/Dockerfile must not set ENABLED_LOCALES (it would pin every container\'s languages)');
    if (live.some((l) => /\bENABLED_LOCALES\b/.test(l) && /es-ES/.test(l))) errors.push('docker/Dockerfile must never switch es-ES on by default');
  }
  const hops = Number(value(s.web, 'WEB_TRUSTED_PROXY_HOPS'));
  if (!Number.isInteger(hops) || hops < 1 || hops > 5) errors.push('web WEB_TRUSTED_PROXY_HOPS must be an integer from 1 to 5 (the hosting proxy count)');
  if (!/reverse_proxy\s+web:3000/.test(caddyfile)) errors.push('Caddyfile must reverse_proxy to web:3000');
  if (/reverse_proxy\s+api/.test(caddyfile)) errors.push('Caddyfile must not proxy to the API');
  // Task 8.5 (S-09): Caddy caps request bodies, so a huge upload never reaches the web app.
  if (!/request_body\s*\{[^}]*max_size\s+\d+(kB|KB|MB)/.test(caddyfile)) errors.push('Caddyfile must set request_body max_size');
  if (/_dev\b|postgres_dev/.test(compose)) errors.push('development passwords appear in the production compose file');
  return errors;
}

/**
 * Task 14.1: the staging profile (deploy/docker-compose.staging.yml, an override on top of the production compose, and
 * deploy/Caddyfile.staging). Staging is where the payment setup assistant can create sandbox accounts, so it has
 * APP_ENV=staging, but it must stay as strict as production on everything else: nothing published but Caddy, the same proxy
 * trust, Secure cookies, no real mail, no development environment, and no door to the API except signed gateway webhooks.
 */
export const STAGING_WEBHOOK_MATCHER = '/api/payments/webhooks/*';
export function checkStagingConfig(stagingCompose, stagingCaddyfile) {
  const errors = [];
  const s = serviceBlocks(stagingCompose);
  const lines = stagingCompose.split('\n').filter((l) => !/^\s*#/.test(l));
  const live = lines.join('\n');
  for (const name of Object.keys(s)) if (!['api', 'caddy'].includes(name)) errors.push(`staging override must not change service "${name}"`);
  if (!s.api) { errors.push('staging override must configure the api service'); return errors; }
  if (/^\s+ports:/m.test(live)) errors.push('staging override must not publish ports (only the production compose publishes 80 and 443, through caddy)');
  const appEnv = value(s.api, 'APP_ENV');
  if (appEnv !== 'staging') errors.push('staging api APP_ENV must be exactly "staging" (never development, test, ci or production)');
  if (value(s.api, 'MAIL_MODE') !== 'catch') errors.push('staging api MAIL_MODE must be the literal "catch" (not taken from the env file)');
  // Hardening keys may be restated, never loosened.
  const cookie = value(s.api, 'COOKIE_SECURE');
  if (cookie !== null && cookie !== 'true') errors.push('staging api COOKIE_SECURE must stay "true"');
  const trust = value(s.api, 'TRUST_PROXY');
  if (trust !== null && (!trust || trust === 'false' || trust === 'true')) errors.push('staging api TRUST_PROXY must name the web container\'s network (not false or true)');
  if (s.web !== undefined) errors.push('staging override must not change the web service');
  // A webhook URL a gateway can reach: the API's public address is the https site address plus /api.
  if (!/^https:\/\/\$\{SITE_ADDRESS:\?[^}]*\}\/api$/.test(value(s.api, 'API_BASE_URL') ?? '')) errors.push('staging api API_BASE_URL must be https://${SITE_ADDRESS:?...}/api');
  if (/(localhost|127\.0\.0\.1)/.test(live) || /http:\/\//.test(live)) errors.push('staging override must not use localhost or http:// addresses');
  if (/_dev\b|postgres_dev/.test(live)) errors.push('development passwords appear in the staging override');
  if (!s.caddy || !/\.\.\/deploy\/Caddyfile\.staging:\/etc\/caddy\/Caddyfile:ro\b/.test(s.caddy)) errors.push('staging caddy must mount deploy/Caddyfile.staging read-only over /etc/caddy/Caddyfile');

  // Caddyfile.staging: the only API route is the webhook path.
  const blocks = [...stagingCaddyfile.matchAll(/\bhandle\s+(\S+)\s*\{([^}]*)\}/g)];
  const toApi = blocks.filter((b) => /\bapi:4000\b|reverse_proxy\s+api\b/.test(b[2]));
  if (toApi.length !== 1 || toApi[0][1] !== STAGING_WEBHOOK_MATCHER) errors.push(`Caddyfile.staging may proxy to the API only from "handle ${STAGING_WEBHOOK_MATCHER}", once`);
  else if (!/uri\s+strip_prefix\s+\/api\b/.test(toApi[0][2])) errors.push('Caddyfile.staging webhook route must strip the /api prefix');
  const rest = blocks.reduce((t, b) => t.replace(b[0], ''), stagingCaddyfile);
  if (/\bapi:4000\b|reverse_proxy\s+api\b/.test(rest)) errors.push('Caddyfile.staging must not proxy anything else to the API');
  if (!/reverse_proxy\s+web:3000/.test(stagingCaddyfile)) errors.push('Caddyfile.staging must reverse_proxy to web:3000');
  if (!/request_body\s*\{[^}]*max_size\s+\d+(kB|KB|MB)/.test(stagingCaddyfile)) errors.push('Caddyfile.staging must set request_body max_size');
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const errors = checkDeployConfig(
    readFileSync(join(root, 'deploy/docker-compose.prod.yml'), 'utf8'),
    readFileSync(join(root, 'deploy/Caddyfile'), 'utf8'),
    readFileSync(join(root, 'docker/Dockerfile'), 'utf8'),
  );
  errors.push(...checkStagingConfig(
    readFileSync(join(root, 'deploy/docker-compose.staging.yml'), 'utf8'),
    readFileSync(join(root, 'deploy/Caddyfile.staging'), 'utf8'),
  ));
  if (errors.length > 0) {
    console.error(`check-deploy-config: ${errors.length} problem(s)\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log('check-deploy-config: ok');
}
