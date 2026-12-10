// Task 17.4, code review round 2: the public race page and the public quote count per IPv4 address or IPv6 /64
// (rateLimitKey, task 8.5), so rotating addresses inside one /64 does not escape the limit. Own app, so the limiters
// start empty; TRUST_PROXY=loopback lets X-Forwarded-For choose the client address.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PUBLIC_RACE_PAGES_PER_MINUTE } from '../../../src/modules/catalogue/race-page-rate-limit.guard';
import { PUBLIC_QUOTES_PER_MINUTE } from '../../../src/modules/pricing/quote-rate-limit.guard';
import { STATE_HEADERS, TestApp, makeApp } from '../../support/auth';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let t: TestApp;
beforeAll(async () => {
  t = await makeApp({ TRUST_PROXY: 'loopback' });
});
afterAll(async () => {
  await t.close();
});

const sameSlash64 = (i: number) => `2001:db8:17:4::${(i % 2 === 0 ? 'a' : 'b')}${i.toString(16)}`;

describe('per /64, not per address', () => {
  it('race page: two addresses of one /64 share one counter; another /64 has its own', async () => {
    const path = '/catalogue/races/no-such-race-174';
    const get = (ip: string) => t.http().get(path).set('x-mt-proxied', '1').set('X-Forwarded-For', ip);
    const statuses: number[] = [];
    for (let i = 0; i < PUBLIC_RACE_PAGES_PER_MINUTE; i++) statuses.push((await get(sameSlash64(i))).status);
    expect(new Set(statuses)).toEqual(new Set([404]));
    expect((await get('2001:db8:17:4::ffff')).status).toBe(429);
    expect((await get('2001:db8:17:5::1')).status).toBe(404);
  });

  it('public quote: two addresses of one /64 share one counter; another /64 has its own', async () => {
    const post = (ip: string) => t.http().post('/pricing/quotes').set(STATE_HEADERS).set('X-Forwarded-For', ip).send({});
    const statuses: number[] = [];
    for (let i = 0; i < PUBLIC_QUOTES_PER_MINUTE; i++) statuses.push((await post(sameSlash64(i))).status);
    expect(new Set(statuses)).toEqual(new Set([422]));
    expect((await post('2001:db8:17:4::ffff')).status).toBe(429);
    expect((await post('2001:db8:17:6::1')).status).toBe(422);
  });
});
