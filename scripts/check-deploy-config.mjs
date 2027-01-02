#!/usr/bin/env node
// Checks deploy/docker-compose.prod.yml and deploy/Caddyfile against the rules of docs/done/0.3.md (task 8.7):
// only Caddy publishes ports (never the API on 4000), the API trusts exactly the proxy in front of it
// (TRUST_PROXY), the web app trusts the hosting proxy (WEB_TRUSTED_PROXY_HOPS >= 1), production mode, Secure cookies,
// no development passwords and no floating image tags. No dependencies: `node scripts/check-deploy-config.mjs`.
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Splits the text under "services:" into { name: block text } by two-space indentation. */
export function serviceBlocks(compose) {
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


/**
 * Task 15.2a: a small Caddyfile reader that understands nested braces (one directive per line, "{" at the end of an
 * opening line, "}" alone on a closing line, as our files are written). Returns the handle blocks with their full bodies,
 * the named matchers, and the blocks written directly at site level. Task 24.1: the blocks of the global options (a lone "{"
 * before the site) are apart, in globalBlocks.
 */
export function parseCaddyfile(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const handles = [];
  const matchers = {};
  const siteBlocks = [];
  const globalBlocks = [];
  let inGlobal = false;
  let depth = 0;
  let current = null;
  for (const line of lines) {
    const opens = line.endsWith('{');
    const closes = line === '}';
    if (depth === 0) inGlobal = line === '{';
    const blocks = inGlobal ? globalBlocks : siteBlocks;
    if (depth === 1 && !current) {
      if (closes) { depth--; continue; }
      const h = /^handle(?:\s+(\S+))?\s*\{$/.exec(line);
      const m = /^(@\S+)\s*(.*?)\s*$/.exec(line);
      if (h) current = { kind: 'handle', matcher: h[1] ?? null, body: [] };
      else if (m && opens) current = { kind: 'matcher', name: m[1], body: [] };
      else if (m) { matchers[m[1]] = m[2]; continue; }
      else if (opens) current = { kind: 'block', name: line.replace(/\s*\{$/, ''), body: [] };
      else { blocks.push({ name: line, body: '' }); continue; }
      depth++;
      continue;
    }
    if (closes) {
      depth--;
      if (current && depth === 1) {
        const body = current.body.join('\n');
        if (current.kind === 'handle') handles.push({ matcher: current.matcher, body });
        else if (current.kind === 'matcher') matchers[current.name] = body;
        else blocks.push({ name: current.name, body });
        current = null;
      } else if (current) current.body.push(line);
      continue;
    }
    if (opens) depth++;
    if (current) current.body.push(line);
  }
  return { handles, matchers, siteBlocks, globalBlocks };
}

const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** The only request with a body over 1 MB: an image upload to one race (docs/plans/15.2-race-media.md, section 2.2). */
export const UPLOAD_PATH_REGEXP = `^/api/admin/catalogue/races/${UUID_RE}/media/images$`;
export const MEDIA_PATH_REGEXP = `^/media/${UUID_RE}/[0-9a-f]{32}-(full|hero|card|og)-[0-9]{1,5}\\.(webp|jpg)$`;
const sizesIn = (body) => [...body.matchAll(/max_size\s+(\S+)/g)].map((m) => m[1]);

/** Task 15.2a rules for a Caddyfile (production and staging alike): body limits per handle, /media, the upload route. */
export function checkCaddyMedia(caddyfile, label) {
  const errors = [];
  const { handles, matchers, siteBlocks } = parseCaddyfile(caddyfile);
  if (siteBlocks.some((b) => b.name === 'request_body')) errors.push(`${label}: request_body must be inside each handle, not at site level (two request_body max_size limits would chain)`);
  const fallback = handles.filter((h) => h.matcher === null);
  if (fallback.length !== 1 || sizesIn(fallback[0].body).join() !== '1MB' || !/reverse_proxy\s+web:3000/.test(fallback[0].body)) {
    errors.push(`${label}: the default handle (no matcher) must set request_body max_size 1MB and reverse_proxy web:3000`);
  }
  const named = (h) => (h.matcher && h.matcher.startsWith('@') ? matchers[h.matcher] ?? '' : null);
  const upload = handles.filter((h) => sizesIn(h.body).includes('21MB'));
  const allSizes = handles.flatMap((h) => sizesIn(h.body));
  if (allSizes.filter((x) => x === '21MB').length !== 1 || upload.length !== 1) errors.push(`${label}: the upload handle must set request_body max_size 21MB, and only it`);
  else {
    const def = named(upload[0]) ?? '';
    if (!/\bmethod\s+POST\s*$/m.test(def) || def.split('\n').find((l) => l.startsWith('path_regexp'))?.replace(/^path_regexp\s+/, '') !== UPLOAD_PATH_REGEXP) {
      errors.push(`${label}: the 21MB request_body max_size must be in a handle matched by "method POST" and "path_regexp ${UPLOAD_PATH_REGEXP}" only`);
    }
    if (!/reverse_proxy\s+web:3000/.test(upload[0].body) || /api:4000/.test(upload[0].body)) errors.push(`${label}: the upload handle must reverse_proxy web:3000 (the web proxy checks the session before reading)`);
  }
  for (const size of allSizes) if (!['1MB', '21MB'].includes(size)) errors.push(`${label}: request_body max_size ${size} is not allowed (1MB, or 21MB for the upload handle)`);
  for (const h of handles) {
    if (/reverse_proxy/.test(h.body) && sizesIn(h.body).length === 0) errors.push(`${label}: handle ${h.matcher ?? '(default)'} proxies without a request_body max_size`);
  }
  const media = handles.filter((h) => /\bfile_server\b/.test(h.body));
  if (media.length !== 1) errors.push(`${label}: exactly one handle may serve files (/media)`);
  else {
    const def = named(media[0]) ?? '';
    if (def.split('\n').find((l) => l.startsWith('path_regexp'))?.replace(/^path_regexp\s+/, '') !== MEDIA_PATH_REGEXP || !/\bmethod\s+GET\s+HEAD\s*$/m.test(def)) {
      errors.push(`${label}: the /media handle must match "method GET HEAD" and "path_regexp ${MEDIA_PATH_REGEXP}" only`);
    }
    if (!/^root\s+\*\s+\/srv\/public$/m.test(media[0].body)) errors.push(`${label}: the /media handle must serve root * /srv/public (the read-only public volume)`);
    if (/\bbrowse\b/.test(media[0].body) || /reverse_proxy/.test(media[0].body)) errors.push(`${label}: the /media handle must not browse or proxy`);
    for (const header of ['Cache-Control "public, max-age=31536000, immutable"', 'X-Content-Type-Options "nosniff"', 'Content-Security-Policy "default-src \'none\'; sandbox"', 'Cross-Origin-Resource-Policy "same-site"', '-Set-Cookie']) {
      if (!media[0].body.split('\n').includes(header)) errors.push(`${label}: the /media handle must set ${header}`);
    }
  }
  const other = handles.find((h) => /^respond\s+404$/m.test(h.body));
  if (!other || !/^path\s+\/media\s+\/media\/\*$/.test(matchers[other.matcher] ?? '')) errors.push(`${label}: every other /media address must answer 404 (path /media /media/* -> respond 404)`);
  return errors;
}

/**
 * Task 24.1: the filter of both Caddy logs. Written once and compared whole, so a field cannot be dropped or added by
 * accident. All headers go, both ways: deleting them by name would let the next one through (Next.js repeats the address, with
 * its query string, in headers of its own). In the address, the query string goes, and so does every segment with anything
 * but lowercase letters and hyphens: the words of our routes stay, and ids, references and tokens, of any length, do not. A
 * booking or quote reference typed in lowercase goes by its shape (BOOKING_REFERENCE_PATTERN, QUOTE_REFERENCE_PATTERN).
 */
/** Any IPv4 or IPv6 address, with its port if it has one, in the text of a network error. */
const ADDRESSES = '`\\[[0-9A-Fa-f:.]+(?:%[^\\]]*)?\\](?::\\d+)?|(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f.]{1,15}|\\d{1,3}(?:\\.\\d{1,3}){3}(?::\\d+)?`';
const LOG_FILTER = [
  'format filter {', 'wrap json', 'fields {',
  'request>headers delete', 'resp_headers delete',
  'request>uri regexp `\\?.*|[MmQq][Tt]-[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{6}\\b|[^/?]*[^a-z/?-][^/?]*` `[removed]`',
  `error regexp ${ADDRESSES} \`[address]\``, `errorVerbose regexp ${ADDRESSES} \`[address]\``,
  'request>remote_ip ip_mask {', 'ipv4 24', 'ipv6 48', '}', 'request>client_ip ip_mask {', 'ipv4 24', 'ipv6 48', '}',
  '}', '}',
].join('\n');
/** Loggers whose message is an error text with addresses in it. No filter reaches a message, so theirs is not written. */
const NO_MESSAGE = 'http.log.error http.stdlib';
const FAILURES_FILTER = LOG_FILTER.replace('wrap json\n', 'wrap json {\nmessage_key ""\n}\n');
/** The headers that are logged, one by one. Each is ours or a fixed word, never something a visitor wrote. */
const LOGGED_HEADERS = [
  'log_append request_id {http.response.header.X-Request-Id}',
  'log_append content_type {http.response.header.Content-Type}',
  'log_append page_cache {http.response.header.X-Nextjs-Cache}',
];
const ACCESS_LOG_FILE = ['output file /data/logs/access.log {', 'roll_size 20MiB', 'roll_keep 10', 'roll_keep_for 720h', '}'].join('\n');

export function checkCaddyLogs(caddyfile, label) {
  const errors = [];
  const { siteBlocks, globalBlocks } = parseCaddyfile(caddyfile);
  const isLog = (b) => /^log(\s|$)/.test(b.name);
  const access = siteBlocks.filter(isLog);
  if (access.length !== 1 || access[0].name !== 'log') errors.push(`${label}: the site must have one access log, and only one`);
  else {
    if (!access[0].body.startsWith(`${ACCESS_LOG_FILE}\n`)) errors.push(`${label}: the access log must be a file with roll_size 20MiB, roll_keep 10 and roll_keep_for 720h`);
    if (access[0].body.slice(access[0].body.indexOf('format')) !== LOG_FILTER) errors.push(`${label}: the access log must have the log filter of check-deploy-config.mjs, exactly`);
  }
  const own = globalBlocks.filter(isLog);
  if (own.map((b) => b.name).join() !== 'log default,log failures') errors.push(`${label}: the global options must set the default log and the failures log, and only them`);
  else {
    if (own[0].body !== `output stderr\nexclude ${NO_MESSAGE}\n${LOG_FILTER}`) errors.push(`${label}: the default log must go to stderr, leave out ${NO_MESSAGE} and have the log filter of check-deploy-config.mjs, exactly`);
    if (own[1].body !== `output stderr\ninclude ${NO_MESSAGE}\n${FAILURES_FILTER}`) errors.push(`${label}: the failures log must go to stderr, take ${NO_MESSAGE} and have the log filter without the message, exactly`);
  }
  const live = uncommented(caddyfile);
  const word = /^\s*(log_credentials|log_skip|skip_log|log_name|debug)\b/m.exec(live)?.[1];
  if (word) errors.push(`${label}: ${word} is not allowed (it changes what the logs hold)`);
  const appended = live.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('log_append'));
  if (appended.join('\n') !== LOGGED_HEADERS.join('\n')) errors.push(`${label}: log_append may only add the headers listed in check-deploy-config.mjs`);
  const headers = siteBlocks.filter((b) => b.name === 'header').flatMap((b) => b.body.split('\n'));
  if (!headers.includes('-X-Middleware-Rewrite')) errors.push(`${label}: the site must drop X-Middleware-Rewrite from responses (it repeats the address)`);
  return errors;
}

/** Task 24.1: json-file with a size of at most 100 MB and at most 10 files, on every service (or on those that set it). */
export function checkLogging(compose, label, inherited = []) {
  return Object.entries(serviceBlocks(compose)).flatMap(([name, block]) => {
    const lines = uncommented(block).split('\n').filter((l) => /^ {4}["']?logging["']?\s*:/.test(l));
    if (lines.length === 0 && inherited.includes(name)) return [];
    const m = /^ {4}logging: \{ driver: json-file, options: \{ max-size: "(\d+)m", max-file: "(\d+)" \} \}$/.exec(lines[0] ?? '');
    const ok = lines.length === 1 && m && Number(m[1]) >= 1 && Number(m[1]) <= 100 && Number(m[2]) >= 1 && Number(m[2]) <= 10;
    return ok ? [] : [`${label}: service "${name}" must limit its log (logging: json-file with max-size up to 100m and max-file up to 10)`];
  });
}

/** Task 15.2a: a service's volume lines ("- name:/path[:ro]"). */
const mounts = (block) => [...(block ?? '').matchAll(/^\s+-\s+([^\s:]+):([^\s:]+)(:ro)?\s*$/gm)].map((m) => ({ source: m[1], target: m[2], ro: !!m[3] }));

/** Task 21.2: the mail catchers in common use; none may be part of production. */
export const CAPTURE_MAILBOX = /mailpit|mailhog|maildev|mailcatcher/i;
/** A `ports` key, quoted or not. */
const PORTS_KEY = /^\s+["']?ports["']?\s*:/m;
const uncommented = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
/** The mailbox as an upstream (one line or a block's "to"), or its web port under any upstream name. */
const proxiesToMailbox = (caddyfile) => uncommented(caddyfile).split('\n').some((l) => /:8025\b/.test(l) || /^\s*(reverse_proxy|to)\s(.*[\s/])?(mail|mailbox|mailpit)(:\d+)?(\s|$)/.test(l));

/**
 * Task 21.1: Docker's .dockerignore matching (moby/patternmatcher). Patterns are rooted at the context ("*.env" is the root
 * only, "**\/" spans directories), "*" and "?" never cross "/", a pattern that matches a parent directory covers what is in
 * it, and the last matching line wins ("!" puts a path back).
 */
function dockerignoreRules(text) {
  const rules = [];
  for (const raw of text.replace(/^\uFEFF/, '').split('\n')) {
    if (raw.startsWith('#')) continue;
    let pattern = raw.trim();
    const negated = pattern.startsWith('!');
    if (negated) pattern = pattern.slice(1).trim();
    if (!pattern) continue;
    pattern = posix.normalize(pattern).replace(/^\/+/, '').replace(/\/+$/, '');
    let source = '';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (c === '*' && pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') i++;
        source += i === pattern.length - 1 ? '.*' : '(?:.*/)?';
      } else if (c === '*') source += '[^/]*';
      else if (c === '?') source += '[^/]';
      else if (c === '\\' && i + 1 < pattern.length) source += `\\${pattern[++i]}`;
      else source += /[.+^$(){}|]/.test(c) ? `\\${c}` : c;
    }
    rules.push({ pattern, negated, re: new RegExp(`^${source}$`) });
  }
  return rules;
}

/** Whether `docker build` would send this file (path relative to the context root) to the daemon. */
export function inBuildContext(dockerignore, path) {
  const parts = path.split('/');
  const candidates = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  let ignored = false;
  for (const { negated, re } of dockerignoreRules(dockerignore)) {
    if (negated === ignored && candidates.some((c) => re.test(c))) ignored = !negated;
  }
  return !ignored;
}

/** Paths that must never be in the context (they need not exist: they probe the rules). */
const SECRET_PROBES = [
  '.env', '.env.local', '.env.production', 'apps/api/.env', 'apps/web/.env.local', 'packages/shared/.env', 'a/b/c/d/.env',
  'app.env', 'apps/api/app.env', 'a/b/c/d/app.env', 'deploy/staging.env', 'deploy/production.env', 'deploy/staging.env.bak',
  'deploy/production.env~', 'backup.dump', 'a/db.dump', 'mt-backup-x.tar', 'a/mt-backup-x.tar.enc', 'backup-passphrase',
  'deploy/backup-passphrase', 'deploy/rclone.conf', '.git/config', 'server.key', 'deploy/tls.pem', 'deploy/tls.crt',
  'apps/api/var/files/upload.jpg', 'apps/api/test-results/vitest.json', 'apps/web/playwright-report/index.html',
];
const EXAMPLE_ENV_FILES = ['.env.example', 'deploy/staging.env.example', 'deploy/production.env.example'];

export function checkDockerignore(dockerignore) {
  const errors = [];
  for (const path of SECRET_PROBES) {
    if (inBuildContext(dockerignore, path)) errors.push(`.dockerignore lets "${path}" into the build context`);
  }
  for (const path of EXAMPLE_ENV_FILES) {
    if (!inBuildContext(dockerignore, path)) errors.push(`.dockerignore: "${path}" must stay in the build context`);
  }
  // Probes cannot guess every file name a "!" line could put back, so only example env files may be re-included.
  for (const { negated, pattern } of dockerignoreRules(dockerignore)) {
    if (negated && !/\.env\.example$/.test(pattern)) errors.push(`.dockerignore negation "!${pattern}" is not allowed (only *.env.example files may be put back)`);
  }
  return errors;
}

/** Task 23.1: the env file can switch the background work off (after a restore); left alone, it is on. */
const WORKERS_SWITCH = '${JOBS_WORKERS:-on}';

/** Task 24.7: the API's public address in production and staging. */
const PUBLIC_API_URL = /^https:\/\/\$\{SITE_ADDRESS:\?[^}]*\}\/api$/;

/** Task 24.7: what config.ts reads and the deployment deliberately does not pass to the API container, with why. */
export const NOT_CONFIGURABLE = {
  MAIL_DEV_ALLOWLIST: 'only filters mail outside production; staging keeps the default test domains on purpose',
  FILE_MAX_BYTES: 'fixed product limit, in step with the request body limits of the web proxy and Caddy',
  MEDIA_MAX_BYTES: 'fixed product limit, in step with the upload limit of the web proxy and Caddy',
  PUBLIC_MEDIA_BASE_URL: 'must stay /media, the path Caddy serves',
  MEDIA_UPLOADS_PER_10_MIN: 'built-in default',
  AUTH_RATE_LIMIT_PER_MINUTE: 'security limit kept at its tested default',
  AUTH_SIGN_IN_ATTEMPTS_PER_HOUR_PER_CLIENT: 'security limit kept at its tested default',
  WEBHOOK_DEV_ALLOWLIST: 'ignored in production; the staging override passes it',
  PAYMENT_ATTEMPTS_PER_HOUR_PER_USER: 'security limit kept at its tested default',
  PAYMENT_ATTEMPTS_PER_HOUR_PER_IP: 'security limit kept at its tested default',
  PAYMENT_WEBHOOKS_PER_MINUTE_PER_IP: 'security limit kept at its tested default',
  CARD_SUBMITS_PER_10_MIN_PER_IP: 'card testing limit kept at its tested default',
  CARD_AUTHENTICATED_PER_10_MIN_PER_IP: 'card testing limit kept at its tested default',
  CARD_DECLINES_PER_HOUR_PER_ACCOUNT: 'built-in default',
  EVENTS_POLL_MS: 'internal tuning, built-in default',
};

/** The variable names of the schema in apps/api/src/platform/config/config.ts. */
export function configVariables(source) {
  const schema = /const configSchema = z\.object\(\{\n([\s\S]*?)\n\}\);/.exec(source)?.[1] ?? '';
  return [...schema.matchAll(/^ {2}([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]);
}

const offered = (example) => [...new Set([...example.matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]))];

/**
 * Task 24.7: every variable config.ts reads is passed to the API by the deployment or listed above, and every variable an
 * env example offers is used by the compose files (so that setting it does something).
 */
export function checkConfigVariables({ config, prod, staging, prodExample, stagingExample }) {
  const errors = [];
  const names = configVariables(config);
  if (names.length === 0) return ['no variables found in the schema of config.ts'];
  const passed = new Set([...environmentKeys(serviceBlocks(prod).api), ...environmentKeys(serviceBlocks(staging).api)]);
  const inProduction = new Set(environmentKeys(serviceBlocks(prod).api));
  for (const name of names) {
    const listed = Object.hasOwn(NOT_CONFIGURABLE, name);
    if (inProduction.has(name) && listed) errors.push(`${name} is passed to the api and also listed as not configurable`);
    if (!inProduction.has(name) && !listed) errors.push(`${name} (config.ts) is neither passed to the api in production nor listed in NOT_CONFIGURABLE`);
  }
  for (const name of Object.keys(NOT_CONFIGURABLE)) if (!names.includes(name) && passed.has(name)) errors.push(`${name} is listed but not read`);
  for (const [example, text, composes] of [['production.env.example', prodExample, [prod]], ['staging.env.example', stagingExample, [prod, staging]]]) {
    const live = composes.map(uncommented).join('\n');
    for (const name of offered(text)) {
      if (!new RegExp(`\\$\\{${name}[:}?-]`).test(live)) errors.push(`${example} offers ${name}, which no compose file passes on`);
    }
  }
  return errors;
}

/** Task 24.5: the names config.ts reads that are keys or passwords. A new one needs its row in the guide's table. */
export const secretVariables = (config) => configVariables(config).filter((n) => /_(KEY|KEY_PREVIOUS|PASSWORD|SECRET|TOKEN|PASSPHRASE)$/.test(n));

export const KEYS_HEADING = '## Claves del servidor';

/** Task 24.5: the guide tells what is lost with each key: one row for each, with every cell filled in. */
export function checkKeysTable(config, guide) {
  const errors = [];
  const section = guide.split(`\n${KEYS_HEADING}`)[1]?.split('\n## ')[0];
  if (section === undefined) return [`docs/deploy/guide.md has no "${KEYS_HEADING}" section`];
  const rows = section.split('\n').filter((l) => /^\|/.test(l)).map((l) => l.trim().slice(1, -1).split('|').map((c) => c.trim()));
  const described = new Set();
  for (const cells of rows.slice(2)) {
    const names = [...cells[0].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    if (cells.length !== rows[0].length || cells.some((c) => c === '')) errors.push(`docs/deploy/guide.md: the row of ${names.join(', ') || cells[0]} has an empty or missing cell`);
    for (const name of names) described.add(name);
  }
  for (const name of secretVariables(config)) if (!described.has(name)) errors.push(`docs/deploy/guide.md: ${name} (config.ts) has no row in the table of keys`);
  return errors;
}

/** Task 24.5: how the key that encrypts stored secrets reaches the API, and nobody else. */
const KEY_CHANGE = {
  APP_ENCRYPTION_KEY_VERSION: '${APP_ENCRYPTION_KEY_VERSION:-1}',
  APP_ENCRYPTION_KEY_PREVIOUS: '${APP_ENCRYPTION_KEY_PREVIOUS:-}',
  APP_ENCRYPTION_KEY_PREVIOUS_VERSION: '${APP_ENCRYPTION_KEY_PREVIOUS_VERSION:-}',
};
const APPLICATION_KEYS = /\b(EMAIL_HASH_KEY|FILE_SIGNING_KEY|APP_ENCRYPTION_KEY\w*|AUTH_HMAC_KEY)\b/;

/** Task 24.7: the development compose (public passwords, no TLS) publishes on this machine only. */
export function checkDevCompose(compose) {
  const errors = [];
  for (const [name, block] of Object.entries(serviceBlocks(compose))) {
    const live = uncommented(block);
    if (/^\s+network_mode:\s*["']?host\b/m.test(live)) errors.push(`docker-compose.yml: service "${name}" uses the host network`);
    if (!PORTS_KEY.test(live)) continue;
    // Inline list or block list of quoted "127.0.0.1:host:container" strings; any other form is refused.
    const inline = /^ {4}ports:[ \t]*\[([^\]]*)\][ \t]*$/m.exec(live)?.[1];
    const list = /^ {4}ports:[ \t]*\n((?: {6,}.*(?:\n|$))+)/m.exec(live)?.[1];
    const entries = inline !== undefined
      ? inline.split(',').map((e) => e.trim()).filter(Boolean)
      : (list ?? '').split('\n').filter((l) => l.trim()).map((l) => l.trim().replace(/^-\s*/, ''));
    if (entries.length === 0 || !entries.every((e) => /^["']?127\.0\.0\.1:\d+:\d+(\/tcp)?["']?$/.test(e))) {
      errors.push(`docker-compose.yml: service "${name}" must publish its ports on 127.0.0.1 only`);
    }
  }
  return errors;
}

/** Task 24.3: owner and administrator credentials, in any of the spellings the compose files use. */
export const OWNER_CREDENTIALS = /MIGRATION_DATABASE_URL|\bmt_owner\b|MT_OWNER_PASSWORD|POSTGRES_ADMIN_PASSWORD/;
export const OWNER_ONLY = /MIGRATION_DATABASE_URL|\bmt_owner\b|MT_OWNER_PASSWORD/;
/** The one-shot migration step and the opt-in backup are the only services that act as the owner. */
export const OWNER_SERVICES = ['migrate', 'backup'];
/** Quoted scalars and comments, matched from left to right so that neither is read inside the other. */
const QUOTED_OR_COMMENT = /(?<=^|[\s:[{,-])(?:"(?:\\.|[^"\\\n])*"|'[^'\n]*')|(?<=^|\s)#.*/gm;
/** An anchor or alias where a YAML value can start (its own line, after "-", ":", "[", "{", "," or a tag), or a merge key. */
const YAML_REFERENCE = /<<\s*:|(?:^|(?:^|\s)[-?]\s|:\s|""\s*:|[[{,])\s*(?:!\S*\s+)?[&*][^\s,[\]{}]/m;
/** Whether the file uses a YAML anchor, alias or merge key: each brings into a service what its own block does not show. */
const hasYamlReference = (compose) => YAML_REFERENCE.test(compose.replace(QUOTED_OR_COMMENT, (m) => (m.startsWith('#') ? '' : '""')));
/** An env file, or a directory that holds them (the repository root, deploy/), as the source of a mount. */
const ENV_SOURCE = /\.env(?![\w(])|(?:^\s*-\s+|source:\s*|[[{,]\s*)["']?(?:\.|\.\.|\.\.?\/deploy)\/?["']?(?::|\s*$)/m;
const volumesOf = (block) => /^ {4}volumes:.*\n?(?:(?: {5,}.*|[ \t]*)\n?)*/m.exec(uncommented(block))?.[0] ?? '';

/**
 * Task 24.3, for the production compose and the staging override alike. The database server alone also gets the
 * administrator's password.
 */
function checkOwnerReach(compose, services, label) {
  const errors = [];
  for (const key of ['secrets', 'configs', 'include']) {
    if (new RegExp(`^["']?${key}["']?\\s*:`, 'm').test(compose)) errors.push(`${label}: no top-level ${key} (they bring files into the stack from outside it)`);
  }
  if (hasYamlReference(compose)) errors.push(`${label}: no YAML anchors, aliases or merge keys (they hide what a service receives)`);
  for (const [name, block] of Object.entries(services)) {
    if (outsideKey(block, 'extends')) errors.push(`${label}${name} must not use extends`);
    if (OWNER_SERVICES.includes(name)) continue;
    if ((name === 'db' ? OWNER_ONLY : OWNER_CREDENTIALS).test(uncommented(block))) errors.push(`${label}${name} must not have owner or administrator database credentials`);
    if (ENV_SOURCE.test(volumesOf(block))) errors.push(`${label}${name} must not mount an env file or the directory that holds it`);
    if (outsideKey(block, 'env_file')) errors.push(`${label}${name} must not use env_file`);
  }
  return errors;
}
/** Keys that could bring in variables, or replace what runs, from outside the block that is checked. */
const outsideKey = (block, keys) => new RegExp(`^ {4}["']?(${keys})["']?\\s*:`, 'm').exec(uncommented(block))?.[1];
/** The keys of a block's "environment:" map. */
export const environmentKeys = (block) => (/^ {4}environment:[ \t]*\n((?: {6}.*\n?|\s*\n)*)/m.exec(block)?.[1] ?? '')
  .split('\n').map((l) => /^ {6}([\w-]+):/.exec(l)?.[1]).filter(Boolean);

/** Task 24.3: the API container serves; it does not migrate, and it checks the schema before anything else. */
export function checkApiEntrypoint(script) {
  const errors = [];
  const live = uncommented(script);
  if (/prisma\s+(migrate|db\s+(push|execute))|db:migrate/.test(live)) errors.push('scripts/api-entrypoint.sh must not migrate (the migrate service does)');
  const check = live.indexOf('node dist/platform/database/check-schema.js');
  const serve = live.indexOf('exec node dist/main.js');
  const seed = live.indexOf('prisma/seed/seed.ts');
  if (check < 0 || check > serve || (seed >= 0 && check > seed)) errors.push('scripts/api-entrypoint.sh must check the schema before the seed and the server');
  return errors;
}

/** Returns a list of problems (empty when the configuration is acceptable). */
export function checkDeployConfig(compose, caddyfile, dockerfile = null) {
  const errors = [];
  const s = serviceBlocks(compose);
  for (const name of ['db', 'api', 'web', 'caddy']) if (!s[name]) errors.push(`service "${name}" is missing`);
  if (errors.length > 0) return errors;

  // Task 24.3: migrations are a one-shot step with the owner's address and nothing else; only it (and the opt-in backup)
  // has owner credentials, and the API starts after it has succeeded.
  if (!s.migrate) errors.push('service "migrate" is missing (task 24.3)');
  else {
    if (value(s.migrate, 'restart') !== 'no' || !/^ {4}restart: "no"\s*$/m.test(s.migrate)) errors.push('migrate restart must be "no" (one run, its failure stays visible)');
    if (!/^ {4}command: \["pnpm", "exec", "prisma", "migrate", "deploy"\]\s*$/m.test(s.migrate)) errors.push('migrate command must be exactly "pnpm exec prisma migrate deploy"');
    if (environmentKeys(s.migrate).join() !== 'MIGRATION_DATABASE_URL' || !/postgresql:\/\/mt_owner:\$\{MT_OWNER_PASSWORD:\?[^}]*\}@db:5432\/marathon_trips\s*$/m.test(s.migrate)) {
      errors.push('migrate environment must be MIGRATION_DATABASE_URL only, for mt_owner with ${MT_OWNER_PASSWORD:?}');
    }
    if (!/^ {6}db: \{ condition: service_healthy \}\s*$/m.test(s.migrate)) errors.push('migrate must wait for a healthy db');
    const key = outsideKey(s.migrate, 'env_file|entrypoint|profiles|volumes');
    if (key) errors.push(`migrate must not use ${key}`);
  }
  errors.push(...checkOwnerReach(compose, s, ''));
  for (const name of ['api', 'web']) {
    const key = outsideKey(s[name], 'env_file|entrypoint|command');
    if (key) errors.push(`${name} must not use ${key}`);
  }
  if (!/^ {6}migrate: \{ condition: service_completed_successfully \}\s*$/m.test(s.api)) errors.push('api must depend on migrate with condition service_completed_successfully');

  for (const [name, block] of Object.entries(s)) {
    if (name !== 'caddy' && PORTS_KEY.test(block)) errors.push(`service "${name}" publishes ports; only caddy may`);
    const image = value(block, 'image');
    const tagged = image?.split('@')[0]; // task 24.8: a digest after the tag does not excuse the tag
    if (image && (!tagged.includes(':') || tagged.endsWith(':latest'))) errors.push(`service "${name}" image "${image}" is not pinned to a tag`);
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
  if (!PUBLIC_API_URL.test(value(s.api, 'API_BASE_URL') ?? '')) errors.push('api API_BASE_URL must be https://${SITE_ADDRESS:?...}/api');
  if (value(s.api, 'JOBS_WORKERS') !== WORKERS_SWITCH) errors.push(`api JOBS_WORKERS must be passed as ${WORKERS_SWITCH}`);
  // Task 21.2: no capture mailbox in production (it would hold customers' sign-in links), and the SMTP settings come from
  // the env file. An unset host stays empty, so that the API can refuse live mail without one.
  const liveLines = uncommented(compose);
  if (/\bmailbox\b/.test(liveLines)) errors.push('production must not have a mailbox network or join one');
  if (CAPTURE_MAILBOX.test(liveLines) || Object.keys(s).some((name) => /^mail/i.test(name))) errors.push('production must not contain a capture mailbox');
  if (proxiesToMailbox(caddyfile)) errors.push('Caddyfile must not proxy to a mailbox');
  for (const [key, expected] of [['SMTP_HOST', /^\$\{SMTP_HOST:-\}$/], ['SMTP_USER', /^\$\{SMTP_USER:-\}$/], ['SMTP_PASSWORD', /^\$\{SMTP_PASSWORD:-\}$/], ['SMTP_TLS', /^\$\{SMTP_TLS:-(starttls|implicit)\}$/]]) {
    if (!expected.test(value(s.api, key) ?? '')) errors.push(`api ${key} must come from the env file${key === 'SMTP_TLS' ? ', encrypted by default' : ', with no default'}`);
  }
  const trust = value(s.api, 'TRUST_PROXY');
  if (!trust || trust === 'false' || trust === 'true') errors.push('api TRUST_PROXY must name the web container\'s network (not unset, false or true)');
  if (value(s.api, 'COOKIE_SECURE') !== 'true') errors.push('api COOKIE_SECURE must be "true"');
  for (const key of ['EMAIL_HASH_KEY', 'FILE_SIGNING_KEY', 'APP_ENCRYPTION_KEY', 'AUTH_HMAC_KEY', 'WEB_ORIGIN', 'MT_APP_PASSWORD']) {
    if (!new RegExp(`\\$\\{${key}:\\?`).test(s.api.replace(/^\s+build:.*$/m, ''))) errors.push(`api ${key} must be required (\${${key}:?...})`);
  }
  for (const [key, expected] of Object.entries(KEY_CHANGE)) if (value(s.api, key) !== expected) errors.push(`api ${key} must be passed as ${expected}`);
  for (const [name, block] of Object.entries(s)) {
    const key = name === 'api' ? null : APPLICATION_KEYS.exec(uncommented(block))?.[1];
    if (key) errors.push(`${name} must not have ${key}: only the api uses the application's keys`);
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
  // Task 15.2a: the public image volume. Caddy reads it (read-only) and nothing else of ours; the API writes it.
  errors.push(...checkCaddyMedia(caddyfile, 'Caddyfile'));
  errors.push(...checkCaddyLogs(caddyfile, 'Caddyfile'), ...checkLogging(compose, 'docker-compose.prod.yml'));
  const caddyMounts = mounts(s.caddy);
  const pub = caddyMounts.filter((m) => m.source === 'publicmedia');
  if (pub.length !== 1 || !pub[0].ro || pub[0].target !== '/srv/public') errors.push('caddy must mount publicmedia read-only at /srv/public');
  if (caddyMounts.some((m) => ['filedata', 'backups', 'dbdata'].includes(m.source))) errors.push('caddy must never mount filedata, backups or dbdata');
  const apiPub = mounts(s.api).filter((m) => m.source === 'publicmedia');
  if (apiPub.length !== 1 || apiPub[0].ro) errors.push('api must mount publicmedia writable (it writes approved images)');
  else if (value(s.api, 'PUBLIC_MEDIA_DIR') !== apiPub[0].target) errors.push('api PUBLIC_MEDIA_DIR must be where publicmedia is mounted');
  if (mounts(s.web).length > 0) errors.push('web must not mount volumes (it streams uploads to the API)');
  if (!/^volumes:[\s\S]*^\s{2}publicmedia:\s*$/m.test(compose)) errors.push('the publicmedia volume must be declared');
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
  for (const name of Object.keys(s)) if (!['api', 'caddy', 'mail'].includes(name)) errors.push(`staging override must not change service "${name}"`);
  if (!s.api) { errors.push('staging override must configure the api service'); return errors; }
  if (PORTS_KEY.test(live)) errors.push('staging override must not publish ports (only the production compose publishes 80 and 443, through caddy)');
  // Task 24.3: the override cannot give the API back the owner's address, or take away its wait for the migrate step.
  errors.push(...checkOwnerReach(stagingCompose, s, 'staging '));
  const replaced = outsideKey(s.api, 'env_file|entrypoint|command|depends_on');
  if (replaced) errors.push(`staging api must not use ${replaced}`);
  const appEnv = value(s.api, 'APP_ENV');
  if (appEnv !== 'staging') errors.push('staging api APP_ENV must be exactly "staging" (never development, test, ci or production)');
  if (value(s.api, 'JOBS_WORKERS') !== WORKERS_SWITCH) errors.push(`staging api JOBS_WORKERS must be passed as ${WORKERS_SWITCH}`);
  if (value(s.api, 'MAIL_MODE') !== 'catch') errors.push('staging api MAIL_MODE must be the literal "catch" (not taken from the env file)');
  // Task 21.2: staging mail goes to the internal mailbox and nowhere else, so nothing here comes from the env file.
  for (const [key, expected] of [['SMTP_HOST', 'mail'], ['SMTP_PORT', '1025'], ['SMTP_TLS', 'none'], ['SMTP_USER', ''], ['SMTP_PASSWORD', '']]) {
    if (value(s.api, key) !== expected) errors.push(`staging api ${key} must be the literal "${expected}"`);
  }
  const networks = (block) => /^ {4}networks:\s*\[([^\]]*)\]\s*$/m.exec(block ?? '')?.[1].split(',').map((n) => n.trim()).sort().join() ?? null;
  if (networks(s.api) !== 'default,mailbox') errors.push('staging api must list its networks as [default, mailbox]');
  if (/\bmailbox\b/.test(`${s.caddy ?? ''}${s.web ?? ''}`)) errors.push('staging web and caddy must not join the mailbox network');
  // The only network declared here is "mailbox", with nothing under it: not external, not another network's name.
  const declared = /^networks:[ \t]*\n((?:[ \t]+.*\n?)*)/m.exec(live)?.[1].split('\n').filter((l) => l.trim()) ?? [];
  if (declared.length !== 1 || !/^ {2}mailbox:\s*(\{\s*\})?\s*$/.test(declared[0])) errors.push('the staging mailbox network must be declared empty, and be the only network declared');
  if (!s.mail) errors.push('staging must have the internal mail service');
  else {
    if (!/^axllent\/mailpit:v\d+\.\d+\.\d+$/.test(value(s.mail, 'image') ?? '')) errors.push('staging mail image must be axllent/mailpit pinned to a version tag');
    if (networks(s.mail) !== 'mailbox') errors.push('staging mail must be only on the mailbox network');
    if (/^\s+network_mode:/m.test(s.mail)) errors.push('staging mail must not set network_mode');
    // Mailpit can relay, forward and call out: only the retention setting is allowed, and nothing that could bring others.
    const mail = uncommented(s.mail);
    if ((mail.match(/\bMP_[A-Z0-9_]+/g) ?? []).some((name) => name !== 'MP_MAX_MESSAGES')) errors.push('staging mailbox may only set MP_MAX_MESSAGES (no relay or forwarding)');
    const key = /^\s+["']?(env_file|command|entrypoint|extends)["']?\s*:/m.exec(mail)?.[1];
    if (key) errors.push(`staging mailbox must not use ${key}`);
  }
  if (proxiesToMailbox(stagingCaddyfile)) errors.push('Caddyfile.staging must not proxy to the mailbox');
  // Hardening keys may be restated, never loosened.
  const cookie = value(s.api, 'COOKIE_SECURE');
  if (cookie !== null && cookie !== 'true') errors.push('staging api COOKIE_SECURE must stay "true"');
  const trust = value(s.api, 'TRUST_PROXY');
  if (trust !== null && (!trust || trust === 'false' || trust === 'true')) errors.push('staging api TRUST_PROXY must name the web container\'s network (not false or true)');
  if (s.web !== undefined) errors.push('staging override must not change the web service');
  // A webhook URL a gateway can reach: the API's public address is the https site address plus /api.
  if (!PUBLIC_API_URL.test(value(s.api, 'API_BASE_URL') ?? '')) errors.push('staging api API_BASE_URL must be https://${SITE_ADDRESS:?...}/api');
  if (/(localhost|127\.0\.0\.1)/.test(live) || /http:\/\//.test(live)) errors.push('staging override must not use localhost or http:// addresses');
  if (/_dev\b|postgres_dev/.test(live)) errors.push('development passwords appear in the staging override');
  if (!s.caddy || !/\.\.\/deploy\/Caddyfile\.staging:\/etc\/caddy\/Caddyfile:ro\b/.test(s.caddy)) errors.push('staging caddy must mount deploy/Caddyfile.staging read-only over /etc/caddy/Caddyfile');

  // Caddyfile.staging: the only API route is the webhook path (brace-aware, so nested request_body blocks count).
  const { handles } = parseCaddyfile(stagingCaddyfile);
  const toApi = handles.filter((h) => /\bapi:4000\b|reverse_proxy\s+api\b/.test(h.body));
  if (toApi.length !== 1 || toApi[0].matcher !== STAGING_WEBHOOK_MATCHER) errors.push(`Caddyfile.staging may proxy to the API only from "handle ${STAGING_WEBHOOK_MATCHER}", once`);
  else if (!/uri\s+strip_prefix\s+\/api\b/.test(toApi[0].body)) errors.push('Caddyfile.staging webhook route must strip the /api prefix');
  const liveCaddy = stagingCaddyfile.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  if ((liveCaddy.match(/\bapi:4000\b|reverse_proxy\s+api\b/g) ?? []).length > 1) errors.push('Caddyfile.staging must not proxy anything else to the API');
  if (!/reverse_proxy\s+web:3000/.test(stagingCaddyfile)) errors.push('Caddyfile.staging must reverse_proxy to web:3000');
  if (!/request_body\s*\{[^}]*max_size\s+\d+(kB|KB|MB)/.test(stagingCaddyfile)) errors.push('Caddyfile.staging must set request_body max_size');
  // Task 15.2a: the same media and body-limit rules as production; the override never widens Caddy's volumes.
  errors.push(...checkCaddyMedia(stagingCaddyfile, 'Caddyfile.staging'));
  // Services of the production compose inherit its limits; one that only staging has needs its own.
  errors.push(...checkCaddyLogs(stagingCaddyfile, 'Caddyfile.staging'), ...checkLogging(stagingCompose, 'docker-compose.staging.yml', ['api', 'caddy']));
  if (mounts(s.caddy).some((m) => ['filedata', 'backups', 'dbdata'].includes(m.source) || (m.source === 'publicmedia' && !m.ro))) errors.push('staging caddy must not mount filedata, backups or dbdata, nor publicmedia writable');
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
  errors.push(...checkLogging(readFileSync(join(root, 'docker-compose.yml'), 'utf8'), 'docker-compose.yml'));
  errors.push(...checkApiEntrypoint(readFileSync(join(root, 'scripts/api-entrypoint.sh'), 'utf8')));
  errors.push(...checkDockerignore(readFileSync(join(root, '.dockerignore'), 'utf8')));
  const read = (path) => readFileSync(join(root, path), 'utf8');
  errors.push(...checkConfigVariables({
    config: read('apps/api/src/platform/config/config.ts'),
    prod: read('deploy/docker-compose.prod.yml'), staging: read('deploy/docker-compose.staging.yml'),
    prodExample: read('deploy/production.env.example'), stagingExample: read('deploy/staging.env.example'),
  }));
  errors.push(...checkKeysTable(read('apps/api/src/platform/config/config.ts'), read('docs/deploy/guide.md')));
  errors.push(...checkDevCompose(read('docker-compose.yml')));
  // BuildKit would read "<Dockerfile>.dockerignore" instead of .dockerignore, bypassing the rules above.
  for (const file of ['docker/Dockerfile.dockerignore', 'docker/backup.Dockerfile.dockerignore']) {
    if (existsSync(join(root, file))) errors.push(`${file} must not exist: it would replace .dockerignore`);
  }
  if (errors.length > 0) {
    console.error(`check-deploy-config: ${errors.length} problem(s)\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log('check-deploy-config: ok');
}
