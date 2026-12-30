// Task 23.4: a transaction Prisma gives up on (no connection in time, or the time allowed ran out) is load, not a fault
// of the request: every route answers it as busy, never as a 500. The error here is Prisma's own, over real HTTP.
import { Controller, Get } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { Public } from '../../src/platform/access/access.decorators';
import { TestApp, makeApp } from '../support/auth';

let t: TestApp;

@Controller('probe-busy')
class Probe {
  static prisma: PrismaService;

  @Get() @Public('test')
  async run() {
    // The statement outlives the transaction's one millisecond, so the statement after it finds the transaction closed.
    await Probe.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_sleep(0.05)::text`;
      await tx.$queryRaw`SELECT 1`;
    }, { timeout: 1 });
    return { ok: true };
  }
}

beforeAll(async () => {
  t = await makeApp({}, { controllers: [Probe] });
  Probe.prisma = t.app.get(PrismaService);
});
afterAll(() => t.close());

describe('a transaction that could not finish', () => {
  it('answers 409 busy_try_again, not 500', async () => {
    const res = await t.http().get('/probe-busy');
    expect([res.status, res.body]).toEqual([409, { code: 'busy_try_again', message: 'Many people are doing this at once. Try again.' }]);
  });
});
