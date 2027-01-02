import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../src/generated/prisma/client';
import { COMPLAINTS_PERMISSIONS, ComplaintService } from '../../src/modules/complaints';
import { isTransactionTimeout } from '../../src/platform/database/transaction';
import { TRACES_PER_FAILURE, TRACES_PER_MINUTE, TraceLog, errorTrace, traces } from '../../src/platform/errors/error-trace';
import { AppError } from '../../src/platform/errors/safe-error';
import { ConsumerRegistry } from '../../src/platform/events/consumers';
import { EventsService } from '../../src/platform/events/events.service';
import { FeatureFlagService } from '../../src/platform/flags/flags.service';
import { conflict } from '../../src/platform/http/api-error';
import { JobsService } from '../../src/platform/jobs/jobs.service';
import { QUEUES } from '../../src/platform/jobs/queues';
import { MailService } from '../../src/platform/mail/mail.service';
import { TestApp, createStaff, makeApp, signInStaff } from '../support/auth';
import { newId, testConfig } from '../support/platform';

/**
 * Task 24.1: an unexpected failure leaves a line to investigate with, and no personal value in it. Nothing here calls the
 * logger by hand: errors go through a real route or a real pg-boss job and everything the process writes is captured.
 */
const PLANTED = {
  email: 'jane.citizen@example.com',
  name: 'Jane Citizen',
  token: 'q7Zk3vXw9LrT2mNb8PcY5sHd1GfJ6aQe0UiOxKtRyWl',
  card: '4111111111111111',
} as const;
const ALL = Object.values(PLANTED).join(' | ');

class PlantedError extends Error {}

let t: TestApp;
let pool: Pool;
let cookie: string;

/** Everything the process writes, whatever the logger is. */
let written: string[] = [];
const output = () => written.join('');
/** The JSON part of the lines that start with a label. */
const entries = (label: string): Array<Record<string, unknown>> =>
  output().split('\n').filter((l) => l.includes(`${label} {`)).map((l) => JSON.parse(l.slice(l.indexOf('{'), l.lastIndexOf('}') + 1)) as Record<string, unknown>);

function expectNoValue(text: string): void {
  for (const [kind, value] of Object.entries(PLANTED)) expect(text, kind).not.toContain(value);
  for (const part of ['jane', 'citizen', 'example.com', '4111']) expect(text.toLowerCase(), part).not.toContain(part);
}

beforeAll(async () => {
  t = await makeApp();
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  cookie = await signInStaff(t, await createStaff(t, { permissions: [COMPLAINTS_PERMISSIONS.read] }));
}, 60_000);
afterAll(async () => {
  await pool.end();
  await t.close();
}, 60_000);

beforeEach(() => {
  written = [];
  traces.reset();
  const capture = ((chunk: unknown) => (written.push(String(chunk)), true)) as typeof process.stdout.write;
  vi.spyOn(process.stdout, 'write').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture);
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void written.push(`${a.map(String).join(' ')}\n`));
});
afterEach(() => vi.restoreAllMocks());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The faults: each one carries every planted value in every place an error can carry one. */
const faults: Array<{ name: string; error: string; code: string; make: () => Promise<unknown> }> = [
  {
    name: 'a plain error with values in the message, name, cause and properties', error: 'PlantedError', code: 'unexpected_error',
    make: async () => Object.assign(new PlantedError(`cannot use ${ALL}`, { cause: new Error(ALL, { cause: ALL }) }), { name: PLANTED.name, email: PLANTED.email, detail: ALL, meta: { card: PLANTED.card }, response: { headers: { authorization: PLANTED.token } } }),
  },
  {
    name: 'a message that imitates stack frames', error: 'PlantedError', code: 'unexpected_error',
    make: async () => new PlantedError(`x\n    at Jane.Citizen (${process.cwd()}/${PLANTED.email}.ts:1:1)\n    at ${PLANTED.name} (${__filename}:4111111:1)\n    at ${PLANTED.token} (/tmp/${PLANTED.card}.js:1:1)`),
  },
  {
    name: 'a message replaced after the error was made', error: 'PlantedError', code: 'unexpected_error',
    make: async () => {
      const e = new PlantedError(`${ALL}\n    at Jane (/srv/${PLANTED.email}/a.js:1:1)\n    at Jane (${process.cwd()}/${PLANTED.email}.ts:1:1)\n    at node:${PLANTED.name}:1:1`);
      expect(e.stack).toContain(PLANTED.email); // the stack is written when first read, and keeps the first message
      e.message = 'other';
      return e;
    },
  },
  {
    name: 'a computed method name that holds a value', error: 'PlantedError', code: 'unexpected_error',
    make: async () => {
      const o = { [PLANTED.email]() { return new PlantedError('x'); } };
      return o[PLANTED.email]!();
    },
  },
  {
    name: 'a Prisma validation error, which quotes the query arguments', error: 'PrismaClientValidationError', code: 'unexpected_error',
    make: async () => {
      const e = await t.prisma.user.findFirst({ where: { nope: ALL, email: { contains: PLANTED.email } } as never }).catch((x: unknown) => x);
      expect((e as Error).message).toContain(PLANTED.email);
      return e;
    },
  },
  {
    name: 'a Prisma unique violation', error: 'PrismaClientKnownRequestError', code: 'prisma_P2002',
    make: async () => {
      await t.prisma.featureFlag.deleteMany({ where: { key: ALL } });
      await t.prisma.featureFlag.create({ data: { key: ALL } });
      const e = await t.prisma.featureFlag.create({ data: { key: ALL } }).catch((x: unknown) => x);
      await t.prisma.featureFlag.deleteMany({ where: { key: ALL } });
      return e;
    },
  },
  {
    name: 'a PostgreSQL error with a detail field', error: 'DatabaseError', code: 'pg_23505',
    make: async () => {
      const insert = () => pool.query('INSERT INTO feature_flags (id, key, "updatedAt") VALUES (gen_random_uuid(), $1, now())', [ALL]);
      await insert();
      const e = await insert().catch((x: unknown) => x);
      await pool.query('DELETE FROM feature_flags WHERE key = $1', [ALL]);
      expect((e as { detail: string }).detail).toContain(PLANTED.email);
      return e;
    },
  },
];

describe('an unhandled error in a request', () => {
  const ID = '0c0d3f4e-6a51-4c4b-9d0f-24f1a2b3c4d5';
  /** Sent by the client on every call: the API must never use it. */
  const SENT_ID = '7d9b1c52-1111-4222-8333-0123456789ab';
  const failWith = (err: unknown) => vi.spyOn(t.app.get(ComplaintService), 'get').mockImplementation(async () => { throw err; });
  const call = () => t.http().get(`/admin/complaints/${ID}?email=${encodeURIComponent(PLANTED.email)}`).set('Cookie', cookie).set('X-Request-Id', SENT_ID);
  const idOf = (res: { headers: Record<string, string> }): string => {
    const id = res.headers['x-request-id']!;
    expect(id).toMatch(UUID);
    expect(id).not.toBe(SENT_ID);
    return id;
  };

  it.each(faults)('$name: route, request id, class and frames, and no value', async ({ make, error, code }) => {
    const err = await make();
    written = [];
    failWith(err);
    const res = await call();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ code: 'unexpected_error', message: 'An unexpected error occurred', requestId: idOf(res) });
    expect(entries('unhandled error')).toEqual([{
      status: 500, requestId: idOf(res), method: 'GET', route: '/admin/complaints/:id', actor: 'staff', error, code, stack: expect.any(Array),
    }]);
    const [entry] = entries('unhandled error');
    const stack = entry!.stack as string[];
    expect(stack.length).toBeGreaterThan(0);
    for (const frame of stack) expect(frame).toMatch(/^(apps|node_modules|packages)\/[^\s()]+\.[cm]?[jt]sx?:\d+:\d+$/);
    expectNoValue(output());
    expect(output()).not.toContain(ID); // the template, never the address
    expect(output()).not.toContain('?');
  });

  it('the frames point at the line that failed', async () => {
    failWith(await faults[0]!.make());
    await call();
    expect((entries('unhandled error')[0]!.stack as string[])[0]).toMatch(/^apps\/api\/test\/platform\/error-traces\.test\.ts:\d+:\d+$/);
  });

  it('a frame imitated by the message does not come out', async () => {
    failWith(await faults[1]!.make());
    await call();
    expect(output()).not.toContain(':4111111:');
  });

  it('a thrown value that is not an error is named by its type only', async () => {
    for (const [thrown, error] of [[ALL, 'string'], [{ email: PLANTED.email, stack: ALL }, 'Object'], [null, 'null'], [undefined, 'undefined']] as const) {
      written = [];
      failWith(thrown);
      expect((await call()).status).toBe(500);
      expect(entries('unhandled error')[0]).toMatchObject({ error, code: 'unexpected_error', stack: [] });
      expectNoValue(output());
    }
  });

  it('an error whose properties throw when read still gets its answer and its line', async () => {
    failWith(new Proxy(new Error('x'), { get: () => { throw new Error(ALL); } }));
    const res = await call();
    expect(res.status).toBe(500);
    expect(entries('unhandled error')[0]).toMatchObject({ route: '/admin/complaints/:id', requestId: idOf(res) });
    expectNoValue(output());
  });

  it('without a route, the address is not written', async () => {
    const res = await t.http().post(`/no-such/${encodeURIComponent(PLANTED.email)}`).set('Content-Type', 'application/json').send(`{"email":"${PLANTED.email}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expectNoValue(output());
    for (const e of entries('unhandled error')) expect(e.route).toBe('(no route)');
  });

  it('a handled error answers and logs as before: no line, no request id', async () => {
    failWith(conflict('some_conflict', 'Fixed text'));
    const handled = await call();
    expect([handled.status, handled.body]).toEqual([409, { code: 'some_conflict', message: 'Fixed text' }]);
    expect(output()).toBe('');
  });

  it('an AppError that is not an ApiError is unexpected too: its own code in the line, and a reference (task 24.11)', async () => {
    failWith(new AppError('internal_code', 'Fixed text'));
    const res = await call();
    expect([res.status, res.body]).toEqual([500, { code: 'unexpected_error', message: 'An unexpected error occurred', requestId: idOf(res) }]);
    expect(entries('unhandled error')).toEqual([expect.objectContaining({ error: 'AppError', code: 'internal_code' })]);
  });

  describe('a body the parser refuses is the caller’s mistake: its own 4xx, no line, no reference', () => {
    const post = (type: string) => t.http().post('/auth/staff/sign-in').set('Content-Type', type);
    const cases: Array<[string, () => Promise<{ status: number; body: unknown }>, number, string]> = [
      ['an unknown charset', async () => post('application/json; charset=x').send('{}'), 415, 'unsupported_media_type'],
      ['an unknown Content-Encoding', async () => post('application/json').set('Content-Encoding', 'snappy').send('{}'), 415, 'unsupported_media_type'],
      ['a broken gzip', async () => post('application/json').set('Content-Encoding', 'gzip').serialize((b) => b as string).send(Buffer.concat([gzipSync('{}').subarray(0, 12), Buffer.from('jane.citizen')]) as never), 400, 'bad_request'],
      ['a body over the limit', async () => post('application/json').send(JSON.stringify({ email: PLANTED.email.repeat(8000) })), 413, 'payload_too_large'],
      ['more than a thousand fields', async () => post('application/x-www-form-urlencoded').send(Array.from({ length: 1001 }, (_, i) => `a${i}=1`).join('&')), 413, 'payload_too_large'],
    ];
    it.each(cases)('%s', async (_name, send, status, code) => {
      const res = await send();
      expect([res.status, res.body]).toEqual([status, { code, message: expect.any(String) }]);
      expect(output()).toBe('');
    });

    it('a status an error carries inside a route does not make it the caller’s mistake', async () => {
      failWith(Object.assign(new PlantedError(ALL), { status: 404, expose: true, type: 'entity.too.large' }));
      expect((await call()).status).toBe(500);
      expect(entries('unhandled error')).toHaveLength(1);
      expectNoValue(output());
    });
  });

  it('a storm of one failure writes a few traces and leaves room for another failure', async () => {
    failWith(new PlantedError('storm'));
    for (let i = 0; i < TRACES_PER_FAILURE + 7; i++) expect((await call()).status).toBe(500);
    expect(entries('unhandled error')).toHaveLength(TRACES_PER_FAILURE);
    failWith(new TypeError('another'));
    await call();
    expect(entries('unhandled error').at(-1)).toMatchObject({ error: 'TypeError' });
    traces.flush();
    expect(entries('traces withheld')).toEqual([{ count: 7, groups: [{ where: '/admin/complaints/:id', error: 'PlantedError', code: 'unexpected_error', count: 7 }] }]);
  });

  describe('a transaction that ran out of time', () => {
    const CONFIRM = { code: 'outcome_unconfirmed', message: 'We could not confirm this. Check before trying again.' };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const failing = (fn: () => Promise<unknown>) => vi.spyOn(t.app.get(ComplaintService), 'get').mockImplementation(fn as never);

    const expectUnconfirmed = async () => {
      const res = await call();
      expect([res.status, res.body]).toEqual([503, { ...CONFIRM, requestId: idOf(res) }]);
      expect(res.headers['retry-after']).toBe('5');
      expect(entries('unhandled error')).toEqual([expect.objectContaining({ status: 503, route: '/admin/complaints/:id', error: 'PrismaClientKnownRequestError', code: 'prisma_P2028' })]);
      expect(output()).toContain('ERROR');
    };

    it('no connection in the given time: 503', async () => {
      failing(async () => {
        let free = () => {};
        const held = new Promise<void>((r) => { free = r; });
        // More transactions than the pool has connections, all waiting; the one under test then cannot start.
        const holders = Array.from({ length: 12 }, () => t.prisma.$transaction(async (tx) => { await tx.$queryRaw`SELECT 1`; await held; }, { timeout: 20_000, maxWait: 20_000 }));
        await sleep(200);
        try {
          return await t.prisma.$transaction(async (tx) => tx.user.count(), { maxWait: 50 });
        } finally {
          free();
          await Promise.all(holders);
        }
      });
      await expectUnconfirmed();
    });

    it('expired before a query: 503', async () => {
      failing(() => t.prisma.$transaction(async (tx) => { await sleep(150); return tx.user.count(); }, { timeout: 30 }));
      await expectUnconfirmed();
    });

    it('expired before the commit: 503', async () => {
      failing(() => t.prisma.$transaction(async (tx) => { await tx.user.count(); await sleep(150); }, { timeout: 30 }));
      await expectUnconfirmed();
    });

    it('a query on a committed or rolled back transaction is a fault of the program: 500', async () => {
      for (const end of [async () => undefined, async () => { throw new Error('undo'); }]) {
        written = [];
        failing(async () => {
          let used: Prisma.TransactionClient | undefined;
          await t.prisma.$transaction(async (tx) => { used = tx; await end(); }).catch(() => undefined);
          return used!.user.count();
        });
        const res = await call();
        expect([res.status, res.body.code, res.headers['retry-after']]).toEqual([500, 'unexpected_error', undefined]);
        expect(entries('unhandled error')).toEqual([expect.objectContaining({ status: 500, code: 'prisma_P2028' })]);
      }
    });

    it('the code alone, or the text alone, is not enough', () => {
      const p = (message: string, code = 'P2028') => new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'x' });
      const start = 'Transaction API error: Unable to start a transaction in the given time.';
      expect(isTransactionTimeout(p(start))).toBe(true);
      expect(isTransactionTimeout(p('Transaction API error: Transaction not found. Transaction ID is invalid'))).toBe(false);
      expect(isTransactionTimeout(p('Transaction API error: Invalid isolation level: x'))).toBe(false);
      expect(isTransactionTimeout(p(start, 'P2002'))).toBe(false);
      expect(isTransactionTimeout(new Error(start))).toBe(false);
      // The text quoted inside another failure (a query argument, a line of source) does not count.
      expect(isTransactionTimeout(p(`Invalid call "${start}"\n${start}\nTransaction API error: Transaction already closed: A query cannot be executed on a committed transaction.`))).toBe(false);
      expect(isTransactionTimeout(null)).toBe(false);
    });

    it('each sentence of the installed Prisma: every operation on an expired transaction, and no other', () => {
      const map = JSON.parse(readFileSync(join(dirname(require.resolve('@prisma/client/package.json')), 'runtime/client.js.map'), 'utf8')) as { sources: string[]; sourcesContent: string[] };
      const source = (name: string): string => map.sourcesContent[map.sources.findIndex((n) => n.endsWith(name))]!;
      const errors = source('transaction-manager-error.ts');
      expect(errors).toContain('A ${operation} cannot be executed on an expired transaction. ');
      expect(errors).toContain('Unable to start a transaction in the given time.');
      // The operations the runtime names: the literals given to the lock and to getTransaction.
      const manager = source('transaction-manager.ts');
      const named = [
        ...[...manager.matchAll(/#withActiveTransactionLock\([^,]+, '([a-z ]+)'/g)].map((m) => m[1]!),
        ...[...`${source('LocalExecutor.ts')}${source('query-interpreter.ts')}`.matchAll(/getTransaction\(([^\n]+)/g)].flatMap((m) => [...m[1]!.matchAll(/'([a-z ]+)'/g)].map((x) => x[1]!)),
      ];
      expect([...new Set(named)].sort()).toEqual(['batch query', 'commit', 'query', 'rollback', 'start']);
      const p = (text: string) => new Prisma.PrismaClientKnownRequestError(`Transaction API error: ${text}`, { code: 'P2028', clientVersion: 'x' });
      for (const operation of named) {
        expect(isTransactionTimeout(p(`A ${operation} cannot be executed on an expired transaction. The timeout for this transaction was 5 ms`)), operation).toBe(true);
        expect(isTransactionTimeout(p(`Transaction already closed: A ${operation} cannot be executed on a committed transaction.`)), operation).toBe(false);
        expect(isTransactionTimeout(p(`Transaction already closed: A ${operation} cannot be executed on a transaction that was rolled back.`)), operation).toBe(false);
      }
      expect(isTransactionTimeout(p('A teapot cannot be executed on an expired transaction. '))).toBe(false);
    });
  });
});

describe('stopping', () => {
  it('the count of traces withheld is written when the application stops before the minute ends', async () => {
    const app = await makeApp();
    for (let i = 0; i < TRACES_PER_FAILURE + 3; i++) traces.write((line) => console.error(line), 'job failed', { queue: 'q' }, new Error('x'));
    expect(entries('traces withheld')).toEqual([]);
    await app.close();
    expect(entries('traces withheld')).toEqual([expect.objectContaining({ count: 3 })]);
  });
});

describe('a failed background job', () => {
  let jobs: JobsService;
  let next: () => Promise<void>;
  beforeAll(async () => {
    jobs = new JobsService(testConfig({ JOBS_WORKERS: 'on' }));
    await jobs.start();
    await jobs.work(QUEUES.mailSend, () => next(), 0.5);
  });
  afterAll(async () => {
    await jobs.stop();
    await pool.query(`DELETE FROM pgboss.job WHERE name = 'mail.send'`);
  });
  const waitFor = async (n: number) => {
    for (const end = Date.now() + 10_000; entries('job failed').length < n;) {
      if (Date.now() > end) throw new Error('timed out waiting');
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  it.each(faults)('$name: queue, job, attempt, class and frames, and no value', async ({ make, error, code }) => {
    const err = await make();
    written = [];
    next = async () => { throw err; };
    const outboundEmailId = newId();
    const jobId = await jobs.send(QUEUES.mailSend, { outboundEmailId });
    await waitFor(1);
    const [entry] = entries('job failed');
    expect(entry).toEqual({ queue: 'mail.send', jobId, attempt: 1, error, code, stack: expect.any(Array) });
    expect((entry!.stack as string[]).length).toBeGreaterThan(0);
    expectNoValue(output());
    expect(output()).not.toContain(outboundEmailId); // never the payload
    await pool.query('DELETE FROM pgboss.job WHERE id = $1', [jobId]);
  });

  it('counts the attempt, and a failure with a known code is written too', async () => {
    next = async () => { throw new AppError('mail_down', 'Fixed text'); };
    const jobId = await jobs.send(QUEUES.mailSend, { outboundEmailId: newId() });
    await waitFor(1);
    for (const end = Date.now() + 10_000; Date.now() < end;) {
      const { rowCount } = await pool.query(`UPDATE pgboss.job SET start_after = now() WHERE id = $1 AND state = 'retry'`, [jobId]);
      if (rowCount) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await waitFor(2);
    expect(entries('job failed').slice(0, 2)).toEqual([1, 2].map((attempt) => expect.objectContaining({ jobId, attempt, error: 'AppError', code: 'mail_down' })));
    await pool.query('DELETE FROM pgboss.job WHERE id = $1', [jobId]);
  });

  it('an event delivery that used up its attempts, which ends its job without failing it, is traced', async () => {
    const registry = new ConsumerRegistry();
    registry.register({ name: 'test-traces', module: 'platform', events: ['testing.traced'], whenDisabled: 'hold', maxAttempts: 1, handle: async () => { throw await faults[0]!.make(); } });
    const events = new EventsService(t.prisma, registry, jobs, t.app.get(FeatureFlagService));
    const event = await t.prisma.outboxEvent.create({ data: { type: 'testing.traced', aggregateType: 'Test', aggregateId: newId(), payload: {}, actorType: 'system' } });
    const delivery = await t.prisma.eventDelivery.create({ data: { eventId: event.id, consumer: 'test-traces' } });
    try {
      expect(await events.processDelivery(delivery.id)).toBe('failed');
      expect(entries('delivery failed')).toEqual([{ deliveryId: delivery.id, consumer: 'test-traces', attempt: 1, error: 'PlantedError', code: 'unexpected_error', stack: expect.any(Array) }]);
      expectNoValue(output());
    } finally {
      await t.prisma.eventDelivery.deleteMany({ where: { id: delivery.id } });
      await t.prisma.outboxEvent.deleteMany({ where: { id: event.id } });
    }
  });

  it('an email that cannot be sent is traced, without its address', async () => {
    const email = await t.prisma.outboundEmail.create({ data: { to: PLANTED.email, templateKey: 'test.unregistered', templateVersion: 1, locale: 'en-AU', dedupeKey: `test-traces:${newId()}` } });
    try {
      const outcome = await t.app.get(MailService).processSend(email.id);
      expect(outcome).toBe('failed');
      expect(entries('email failed')).toEqual([expect.objectContaining({ emailId: email.id, attempt: 1, error: 'AppError', code: 'mail_template_not_registered' })]);
      expectNoValue(output());
    } finally {
      await t.prisma.outboundEmail.deleteMany({ where: { id: email.id } });
    }
  });
});

describe('errorTrace', () => {
  it('gives at most thirty frames', () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 100;
    const deep = (n: number): Error => (n === 0 ? new Error(ALL) : deep(n - 1));
    const trace = errorTrace(deep(80));
    Error.stackTraceLimit = limit;
    expect(trace.stack).toHaveLength(30);
  });

  it('a class name or a code that is not of ours is replaced by a fixed word', () => {
    const named = (name: string) => Object.defineProperty(class extends Error {}, 'name', { value: name });
    for (const name of ['JaneCitizen', 'Jane Citizen', PLANTED.email, PLANTED.token, `${'x'.repeat(80)}Error`, '']) expect(errorTrace(new (named(name))('x')).error, name).toBe('other');
    for (const name of ['TypeError', 'DatabaseError', 'PrismaClientKnownRequestError', 'BadRequestException']) expect(errorTrace(new (named(name))('x')).error).toBe(name);
    for (const code of ['MARIA', 'SMITH', PLANTED.card, ALL, 'EPIPE']) expect(errorTrace(Object.assign(new Error('x'), { code })).code, code).toBe('unexpected_error');
    for (const code of [ALL, PLANTED.name, 'Jane']) {
      expect(errorTrace(new AppError(code, 'x')).code, code).toBe('unexpected_error');
      expect(errorTrace(new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'x' })).code, code).toBe('unexpected_error');
    }
    expect(errorTrace(Object.assign(new Error('x'), { code: '40P01' })).code).toBe('pg_40P01');
    expect(errorTrace(new AppError('mail_down', 'x')).code).toBe('mail_down');
  });
});

describe('the bound on traces', () => {
  const lines: string[] = [];
  const log = (l: string) => void lines.push(l);
  beforeEach(() => {
    lines.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => void vi.useRealTimers());

  it('writes at most so many a minute whatever the failures are, then one counted line, and starts again', () => {
    const t = new TraceLog();
    for (let i = 0; i < TRACES_PER_MINUTE + 40; i++) t.write(log, 'job failed', { queue: `q${i}` }, new Error(ALL));
    expect(lines).toHaveLength(TRACES_PER_MINUTE);
    vi.advanceTimersByTime(60_000); // by itself: no later failure is needed
    expect(lines).toHaveLength(TRACES_PER_MINUTE + 1);
    const summary = JSON.parse(lines.at(-1)!.replace('traces withheld ', '')) as { count: number; groups: unknown[] };
    expect(summary.count).toBe(40);
    expect(summary.groups).toHaveLength(10);
    expectNoValue(lines.join(''));
    t.write(log, 'job failed', { queue: 'q0' }, new Error('x'));
    expect(lines).toHaveLength(TRACES_PER_MINUTE + 2);
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(TRACES_PER_MINUTE + 2); // nothing withheld, nothing said
  });
});
