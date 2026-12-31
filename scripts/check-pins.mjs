#!/usr/bin/env node
// Task 24.8: what CI and the servers run is named exactly. Actions by full commit SHA; images by a tag that is not
// "latest", with a digest too in the production compose and the Dockerfiles; and no secret reaches a matrix leg that does
// not name it. Line-based and strict: a form it does not understand fails. `node scripts/check-pins.mjs`. No dependencies.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WORKFLOW = /^\.github\/(workflows|actions)\/.*\.ya?ml$/;
const COMPOSE = /(^|\/)(docker-)?compose[^/]*\.ya?ml$/;
const DOCKERFILE = /(^|\/)([^/]*\.)?Dockerfile(\.[^/]*)?$/;
const DIGEST_REQUIRED = (path) => path === 'deploy/docker-compose.prod.yml' || DOCKERFILE.test(path);
/** The one image built here, so it has no registry to pin to. */
const BUILT_HERE = ['marathon-trips-backup:local'];

const lines = (files, pattern) => Object.entries(files).filter(([path]) => pattern.test(path))
  .flatMap(([path, text]) => text.split(/\r?\n/).map((line, i) => ({ path, at: `${path}:${i + 1}`, line })).filter(({ line }) => !/^\s*#/.test(line)));
/** The text after a key, in block or flow style, quoted or not. */
const after = (line, key) => new RegExp(`(?:^|[\\s{,])["']?${key}["']?\\s*:(?:\\s+|$)(.*)$`).exec(line)?.[1].trim();

export function checkUses(files) {
  return lines(files, WORKFLOW).flatMap(({ at, line }) => {
    const ref = after(line, 'uses');
    if (ref === undefined || /^\.\/\S+$/.test(ref) || /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+#\s*v\d\S*(\s.*)?$/.test(ref)) return [];
    return [`${at}: "${ref}" must be owner/action@<40 character commit SHA> # v<version>`];
  });
}

export function imageProblem(image, needsDigest) {
  if (BUILT_HERE.includes(image)) return null;
  const [name, digest, ...rest] = image.split('@');
  if (rest.length > 0 || image.includes('$') || (digest !== undefined && !/^sha256:[0-9a-f]{64}$/.test(digest))) return 'is not a plain name, tag and sha256 digest';
  const tag = /:([\w][\w.-]*)$/.exec(name)?.[1];
  if (tag === 'latest' || tag === 'local') return `uses the tag "${tag}"`;
  if (!tag && !digest) return 'has no tag';
  return needsDigest && !digest ? 'must also be pinned by digest (@sha256:...)' : null;
}

export function checkImages(files) {
  const found = lines(files, COMPOSE).flatMap(({ path, at, line }) => {
    const image = after(line, 'image');
    return image === undefined ? [] : [{ path, at, image: image.replace(/\s+#.*$/, '').replace(/\s*\}\s*$/, '').replace(/^(["'])(.*)\1$/, '$2') }];
  });
  const stages = new Set();
  for (const { path, at, line } of lines(files, DOCKERFILE)) {
    const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (!from) continue;
    if (from[1] !== 'scratch' && !stages.has(`${path}:${from[1]}`)) found.push({ path, at, image: from[1] });
    if (from[2]) stages.add(`${path}:${from[2]}`);
  }
  // Service containers of the workflows: a tag, never latest.
  for (const { path, at, line } of lines(files, WORKFLOW)) {
    const image = after(line, 'image');
    if (image !== undefined) found.push({ path, at, image });
  }
  return found.flatMap(({ path, at, image }) => {
    const problem = imageProblem(image, DIGEST_REQUIRED(path));
    return problem ? [`${at}: image "${image}" ${problem}`] : [];
  });
}

/** The only way a matrix job may read a secret: for the one leg it names, and empty for the others. */
const ONE_LEG = /^\s+\w+:\s*\$\{\{\s*matrix\.[\w-]+ == '[\w-]+' && secrets\.[A-Z0-9_]+ \|\| ''\s*\}\}\s*$/;

export function checkSecrets(files) {
  return Object.entries(files).filter(([path]) => WORKFLOW.test(path)).flatMap(([path, text]) => {
    const all = text.split(/\r?\n/).map((line, i) => ({ at: `${path}:${i + 1}`, line: /^\s*#/.test(line) ? '' : line }));
    const jobsAt = all.findIndex(({ line }) => /^jobs:/.test(line));
    const parts = [[]];
    all.forEach((entry, i) => {
      if (jobsAt >= 0 && i > jobsAt && /^ {2}\S/.test(entry.line)) parts.push([]);
      parts.at(-1).push(entry);
    });
    const isMatrix = (part) => part.some(({ line }) => /(^|[\s{,])matrix["']?\s*:/.test(line));
    const [outside, ...jobs] = parts;
    const checked = [...jobs.filter(isMatrix), ...(jobs.some(isMatrix) ? [outside] : [])].flat();
    return checked.filter(({ line }) => /\bsecrets\s*[.[:)}]/.test(line) && !ONE_LEG.test(line))
      .map(({ at, line }) => `${at}: a matrix job may only read a secret as \${{ matrix.<key> == '<leg>' && secrets.NAME || '' }}, not "${line.trim()}"`);
  });
}

/** Tracked and new (not ignored) files that these checks read, by path. */
export function repositoryFiles(root = fileURLToPath(new URL('..', import.meta.url))) {
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0');
  return Object.fromEntries(paths.filter((p) => WORKFLOW.test(p) || COMPOSE.test(p) || DOCKERFILE.test(p))
    .filter((p) => !p.endsWith('.dockerignore')).map((p) => [p, readFileSync(`${root}/${p}`, 'utf8')]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = repositoryFiles();
  const errors = [...checkUses(files), ...checkImages(files), ...checkSecrets(files)];
  if (errors.length > 0) {
    console.error(`check-pins: ${errors.length} problem(s)\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log('check-pins: ok');
}
