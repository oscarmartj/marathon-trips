import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkImages, checkSecrets, checkUses, repositoryFiles } from './check-pins.mjs';

const SHA = 'a'.repeat(40);
const DIGEST = `sha256:${'b'.repeat(64)}`;
const workflow = (step) => ({ '.github/workflows/x.yml': `jobs:\n  a:\n    steps:\n      ${step}\n` });

test('an action must be pinned by a full commit SHA with its version in a comment', () => {
  for (const ok of [`- uses: actions/checkout@${SHA} # v4`, `- uses: github/codeql-action/init@${SHA} # v3.1.2`, '- uses: ./.github/actions/local', '# - uses: actions/checkout@v4']) {
    assert.deepEqual(checkUses(workflow(ok)), [], ok);
  }
  for (const bad of [
    '- uses: actions/checkout@v4', '- uses: actions/checkout@main', '- uses: actions/checkout', `- uses: actions/checkout@${SHA.slice(1)} # v4`,
    `- uses: actions/checkout@${SHA}`, '- "uses": actions/checkout@v4', "- 'uses' : actions/checkout@v4", '- { name: x, uses: actions/checkout@v4 }',
    '- uses: docker://alpine:3.20', '- uses: >-', 'uses: org/repo/.github/workflows/w.yml@v1',
  ]) assert.equal(checkUses(workflow(bad)).length, 1, bad);
});

const compose = (image) => ({ 'docker-compose.yml': `services:\n  a:\n    image: ${image}\n` });
const prod = (image) => ({ 'deploy/docker-compose.prod.yml': `services:\n  a:\n    image: ${image}\n` });
const dockerfile = (text) => ({ 'docker/x.Dockerfile': text });

test('an image needs a tag that is not latest, or a digest', () => {
  for (const ok of ['postgres:16', `postgres@${DIGEST}`, 'registry.example:5000/a/b:1.2.3', 'marathon-trips-backup:local']) assert.deepEqual(checkImages(compose(ok)), [], ok);
  for (const bad of ['postgres', 'postgres:latest', 'registry.example:5000/a/b', '${IMAGE}', '"caddy:latest"', 'x:local', 'postgres:16@sha256:abc']) {
    assert.equal(checkImages(compose(bad)).length, 1, bad);
  }
  assert.equal(checkImages({ 'docker-compose.yml': 'services:\n  a: { image: postgres }\n' }).length, 1);
});

test('the production compose and the Dockerfiles also need a digest', () => {
  assert.deepEqual(checkImages(prod(`caddy:2@${DIGEST}`)), []);
  assert.equal(checkImages(prod('caddy:2')).length, 1);
  assert.deepEqual(checkImages(dockerfile(`FROM node:22@${DIGEST} AS base\nFROM base AS api\nFROM scratch\n`)), []);
  for (const bad of ['FROM node:22', 'FROM node', 'from --platform=linux/amd64 node:22', `FROM node:latest@${DIGEST}`, 'FROM ${BASE}']) {
    assert.equal(checkImages(dockerfile(`${bad}\n`)).length, 1, bad);
  }
});

const matrix = (line, extra = '') => ({ '.github/workflows/x.yml': `${extra}jobs:\n  plain:\n    env:\n      A: \${{ secrets.A }}\n  legs:\n    strategy:\n      matrix:\n        adapter: [a, b]\n    env:\n      ${line}\n    steps: []\n` });

test('a matrix job gets a secret only in the leg that names it', () => {
  assert.deepEqual(checkSecrets(matrix("A: ${{ matrix.adapter == 'a' && secrets.A || '' }}")), []);
  for (const bad of ['A: ${{ secrets.A }}', "A: ${{ secrets['A'] }}", 'ALL: ${{ toJSON(secrets) }}', "A: ${{ matrix.adapter != 'a' && secrets.A || '' }}",
    "A: ${{ matrix.adapter == 'a' && secrets.A || secrets.B }}", 'secrets: inherit']) {
    assert.equal(checkSecrets(matrix(bad)).length, 1, bad);
  }
  // A workflow-level value reaches every leg too.
  assert.equal(checkSecrets(matrix('X: "1"', 'env:\n  A: ${{ secrets.A }}\n')).length, 1);
});

test('the repository passes, and the check sees its files', () => {
  const files = repositoryFiles();
  assert.ok(files['.github/workflows/ci.yml'] && files['deploy/docker-compose.prod.yml'] && files['docker/Dockerfile'] && files['docker/backup.Dockerfile']);
  assert.deepEqual([...checkUses(files), ...checkImages(files), ...checkSecrets(files)], []);
});
