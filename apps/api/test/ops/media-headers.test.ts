import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEDIA_HEADERS } from '../../src/platform/media/media-headers';

// Task 15.2a (plan 15.2, test 22): Caddy (production and staging) answers /media with exactly the header table the API's
// development route uses. scripts/check-deploy-config.mjs checks the rest of the Caddyfile rules.
const root = join(__dirname, '../../../..');

/** The header lines inside `handle @media { header { ... } }`. */
function mediaHeaders(file: string): Record<string, string> {
  const text = readFileSync(join(root, 'deploy', file), 'utf8');
  const block = /handle @media \{\n([\s\S]*?)\n\t\}/.exec(text)?.[1] ?? '';
  const headers = /header \{\n([\s\S]*?)\n\t\t\}/.exec(block)?.[1] ?? '';
  const out: Record<string, string> = {};
  for (const line of headers.split('\n').map((l) => l.trim())) {
    const m = /^([A-Za-z-]+) "(.*)"$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

describe('media response headers', () => {
  it.each(['Caddyfile', 'Caddyfile.staging'])('%s sets exactly MEDIA_HEADERS on /media and removes Set-Cookie', (file) => {
    expect(mediaHeaders(file)).toEqual(MEDIA_HEADERS);
    expect(readFileSync(join(root, 'deploy', file), 'utf8')).toMatch(/handle @media \{[\s\S]*?-Set-Cookie[\s\S]*?file_server/);
  });
});
