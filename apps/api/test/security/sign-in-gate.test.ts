// Task 22.8: checking a password costs a core for a while, and anyone may ask for it. At most two run at once; without the
// gate this test counts as many as there are requests. Real HTTP and real hashes: the wrapper only counts.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ running: 0, most: 0, total: 0 }));
vi.mock('../../src/platform/auth/passwords', async (original) => {
  const real = await original<typeof import('../../src/platform/auth/passwords')>();
  return {
    ...real,
    verifyPassword: async (...args: Parameters<typeof real.verifyPassword>) => {
      seen.total++;
      seen.most = Math.max(seen.most, ++seen.running);
      try {
        // Long enough for every other request to arrive, however fast the machine hashes.
        await sleep(50);
        return await real.verifyPassword(...args);
      } finally {
        seen.running--;
      }
    },
  };
});

import { STATE_HEADERS, TestApp, createStaff, makeApp, uniqueEmail } from '../support/auth';

let t: TestApp;
beforeAll(async () => {
  t = await makeApp({ TRUST_PROXY: 'loopback' });
});
afterAll(async () => t.close());

it('twenty sign-ins at once: two passwords are checked at a time, and all are answered', async () => {
  const s = await createStaff(t);
  const attempt = (i: number) =>
    t.http().post('/auth/staff/sign-in').set(STATE_HEADERS).set('X-Forwarded-For', `198.51.100.${i + 1}`).send(i % 2 ? { email: s.email, password: s.password } : { email: uniqueEmail('nobody'), password: 'definitely-wrong-password' });
  const answers = await Promise.all(Array.from({ length: 20 }, async (_, i) => (await attempt(i)).status));
  expect(answers).toEqual(Array.from({ length: 20 }, (_, i) => (i % 2 ? 200 : 401)));
  expect([seen.total, seen.most, seen.running]).toEqual([20, 2, 0]);
}, 60_000);
