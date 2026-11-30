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
  // Task 11.1: ENABLED_LOCALES reaches the web build and the web container, defaults to en-AU only (es-ES stays off until
  // its native review) and the Dockerfile declares it before the web build.
  const localeRule = /\$\{ENABLED_LOCALES:-([^}]*)\}/;
  const buildLine = (/^\s+build:.*$/m.exec(s.web) ?? [''])[0];
  const buildLocales = /\bargs:\s*\{.*\bENABLED_LOCALES:\s*"?\$\{ENABLED_LOCALES:-([^}]*)\}/.exec(buildLine);
  const runLocales = localeRule.exec(s.web.replace(/^\s+build:.*$/m, ''));
  if (!buildLocales) errors.push('web build must pass ENABLED_LOCALES as a build arg (${ENABLED_LOCALES:-en-AU})');
  if (!runLocales) errors.push('web must set ENABLED_LOCALES at run time (${ENABLED_LOCALES:-en-AU})');
  for (const m of [buildLocales, runLocales]) if (m && /es-ES/.test(m[1])) errors.push('web ENABLED_LOCALES must not default to es-ES (en-AU only until the native review)');
  if (dockerfile !== null) {
    const arg = dockerfile.search(/^ARG ENABLED_LOCALES\b/m);
    const build = dockerfile.search(/^RUN .*@mt\/web build/m);
    if (arg < 0 || (build >= 0 && arg > build)) errors.push('docker/Dockerfile must declare ARG ENABLED_LOCALES before the web build');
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const errors = checkDeployConfig(
    readFileSync(join(root, 'deploy/docker-compose.prod.yml'), 'utf8'),
    readFileSync(join(root, 'deploy/Caddyfile'), 'utf8'),
    readFileSync(join(root, 'docker/Dockerfile'), 'utf8'),
  );
  if (errors.length > 0) {
    console.error(`check-deploy-config: ${errors.length} problem(s)\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log('check-deploy-config: ok');
}
