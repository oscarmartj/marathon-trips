import { NestFactory } from '@nestjs/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../src/cli';
import { COMPLAINTS_PERMISSIONS, ComplaintService } from '../../src/modules/complaints';
import { traces } from '../../src/platform/errors/error-trace';
import { AppError } from '../../src/platform/errors/safe-error';
import { notFound } from '../../src/platform/http/api-error';
import { MailService } from '../../src/platform/mail/mail.service';
import { JobsService } from '../../src/platform/jobs/jobs.service';
import { QUEUES } from '../../src/platform/jobs/queues';
import { StoredFileService } from '../../src/platform/storage/stored-file.service';
import { STATE_HEADERS, TestApp, createStaff, makeApp, signInStaff, uniqueEmail } from '../support/auth';
import { newId, testConfig } from '../support/platform';

/**
 * Task 24.11: a plain `AppError` (one that is not an `ApiError`) that reaches a route, a job or a console command leaves
 * one line to investigate with, and no personal value in it.
 */
const PLANTED = {
  email: 'john.sample@example.com',
  name: 'John Sample',
  token: 'r8Yl4wUx0MsQ3nOc9QdZ6tIe2HgK7bRf1VjPyLzSxEm',
  query: 'planted-query-value',
} as const;
const ALL = Object.values(PLANTED).join(' | ');

let t: TestApp;
let cookie: string;
let written: string[] = [];
const output = () => written.join('');
/** The JSON part of the lines that start with a label. */
const entries = (label: string): Array<Record<string, unknown>> =>
  output().split('\n').filter((l) => l.includes(`${label} {`)).map((l) => JSON.parse(l.slice(l.indexOf('{'), l.lastIndexOf('}') + 1)) as Record<string, unknown>);
/** Every line the process wrote, so that "one line" means one line. */
const lines = () => output().split('\n').filter((l) => l.trim() !== '');

function expectNoValue(text: string): void {
  for (const [kind, value] of Object.entries(PLANTED)) expect(text, kind).not.toContain(value);
  for (const part of ['john', 'sample', 'example.com', 'example.test', 'bearer']) expect(text.toLowerCase(), part).not.toContain(part);
}

beforeAll(async () => {
  t = await makeApp();
  cookie = await signInStaff(t, await createStaff(t, { permissions: [COMPLAINTS_PERMISSIONS.read, COMPLAINTS_PERMISSIONS.manage] }));
}, 60_000);
afterAll(() => t.close(), 60_000);

beforeEach(() => {
  written = [];
  traces.reset();
  const capture = ((chunk: unknown) => (written.push(String(chunk)), true)) as typeof process.stdout.write;
  vi.spyOn(process.stdout, 'write').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture);
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void written.push(`${a.map(String).join(' ')}\n`));
});
afterEach(() => vi.restoreAllMocks());

/** An `AppError` raised by real code: there is no stored file with this id. */
const realAppError = () => t.app.get(StoredFileService).read(newId());

describe('an AppError that escapes a module route', () => {
  const body = { complainantEmail: PLANTED.email, complainantName: PLANTED.name, channel: 'email', category: 'other', summary: PLANTED.token, description: ALL };
  const post = () => t.http().post(`/admin/complaints?q=${PLANTED.query}`).set(STATE_HEADERS).set('Cookie', cookie).set('X-Authorization', `Bearer ${PLANTED.token}`).send(body);

  it.each([
    ['raised by real code', 'file_not_found', () => realAppError()],
    ['with a message built from user data', 'guard_code', async () => { throw new AppError('guard_code', `No account for ${ALL}`); }],
  ] as const)('%s: the public body and exactly one line', async (_name, code, fail) => {
    const create = vi.spyOn(t.app.get(ComplaintService), 'create').mockImplementation(fail as never);
    const res = await post();
    expect(create).toHaveBeenCalledTimes(1); // the body passed validation and reached the module
    const id = res.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect([res.status, res.body]).toEqual([500, { code: 'unexpected_error', message: 'An unexpected error occurred', requestId: id }]);
    expect(lines()).toHaveLength(1);
    expect(entries('unhandled error')).toEqual([{ status: 500, requestId: id, method: 'POST', route: '/admin/complaints', actor: 'staff', error: 'AppError', code, stack: expect.any(Array) }]);
    const stack = entries('unhandled error')[0]!.stack as string[];
    expect(stack.length).toBeGreaterThan(0);
    for (const frame of stack) expect(frame).toMatch(/^(apps|node_modules|packages)\/[^\s()]+\.[cm]?[jt]sx?:\d+:\d+$/);
    expectNoValue(output());
  });
});

describe('an AppError in a background job', () => {
  it('writes one line and fails the job with its code, to be retried as before', async () => {
    const jobs = new JobsService(testConfig({ JOBS_WORKERS: 'on' }));
    await jobs.start();
    try {
      await jobs.work(QUEUES.mailSend, async () => { await realAppError(); }, 0.5);
      const jobId = (await jobs.send(QUEUES.mailSend, { outboundEmailId: newId() }))!;
      let row: { state: string; retry_limit: number; output: { message?: string } } | undefined;
      for (const end = Date.now() + 10_000; row?.state !== 'retry';) {
        if (Date.now() > end) throw new Error('timed out waiting');
        await new Promise((r) => setTimeout(r, 50));
        [row] = await t.prisma.$queryRawUnsafe<Array<NonNullable<typeof row>>>(`SELECT state::text AS state, retry_limit, output FROM pgboss.job WHERE id = '${jobId}'`);
      }
      expect(row.retry_limit).toBeGreaterThan(0);
      expect(row.output.message).toBe('file_not_found: The file does not exist');
      expect(entries('job failed')).toEqual([{ queue: 'mail.send', jobId, attempt: 1, error: 'AppError', code: 'file_not_found', stack: expect.any(Array) }]);
      await t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE id = '${jobId}'`);
    } finally {
      await jobs.stop();
    }
  });
});

describe('a console command', () => {
  const run = async (argv: string[]) => {
    const printed: string[] = [];
    return { code: await runCli(argv, (l) => printed.push(l)), printed };
  };

  it('an AppError of a command: the same answer on screen, and one line', async () => {
    const email = uniqueEmail('nobody');
    const { code, printed } = await run(['customer:2fa-reset', '--email', email]);
    expect([code, printed]).toEqual([1, ['No customer account has that address']]);
    expect(entries('command failed')).toEqual([{ command: 'customer:2fa-reset', error: 'AppError', code: 'customer_not_found', stack: expect.any(Array) }]);
    expect(lines()).toHaveLength(1);
    expect(output()).not.toContain(email);
  }, 60_000);

  it('an AppError that no command catches: one line and status 1, not a silent end', async () => {
    vi.spyOn(NestFactory, 'createApplicationContext').mockImplementation(async () => { throw new AppError('guard_code', ALL); });
    const { code } = await run(['media:retirements-list']);
    expect(code).toBe(1);
    expect(entries('command failed')).toEqual([{ command: 'media:retirements-list', error: 'AppError', code: 'guard_code', stack: expect.any(Array) }]);
    expect(lines()).toHaveLength(1);
    expectNoValue(output());
  });

  it('an email that mail:retry-failed could not check is counted, and leaves its line', async () => {
    const email = await t.prisma.outboundEmail.create({ data: { to: uniqueEmail('retry'), templateKey: 'test.retry_line', templateVersion: 1, locale: 'en-AU', dedupeKey: `module-errors:${newId()}`, status: 'failed' } });
    try {
      vi.spyOn(MailService.prototype, 'resend').mockImplementation(async () => { throw new AppError('guard_code', ALL); });
      written = [];
      const { code, printed } = await run(['mail:retry-failed', '--since', new Date(Date.now() - 60_000).toISOString()]);
      expect(code).toBe(1);
      expect(printed.join('\n')).toContain('test.retry_line unknown error: 1');
      expect(entries('command failed')).toContainEqual({ command: 'mail:retry-failed', error: 'AppError', code: 'guard_code', stack: expect.any(Array) });
      expectNoValue(output());
    } finally {
      await t.prisma.outboundEmail.deleteMany({ where: { id: email.id } });
    }
  }, 60_000);

  it('a start that fails at the database shows neither the user nor the password of the connection string', async () => {
    const real = process.env.DATABASE_URL!;
    const url = new URL(real);
    url.username = 'plantedusr';
    url.password = 'plantedpwd';
    process.env.DATABASE_URL = url.toString();
    const printed: string[] = [];
    try {
      expect(await runCli(['claims:report'], (l) => printed.push(l))).toBe(1);
    } finally {
      process.env.DATABASE_URL = real;
    }
    expect(printed).toEqual(['The command failed (PrismaClientKnownRequestError, prisma_P1000). See the log line above.']);
    expect(entries('command failed')).toEqual([{ command: 'claims:report', error: 'PrismaClientKnownRequestError', code: 'prisma_P1000', stack: expect.any(Array) }]);
    for (const value of ['plantedusr', 'plantedpwd']) expect(`${output()}${printed.join('')}`).not.toContain(value);
  }, 60_000);

  it('a refusal the operator is told about writes no line', async () => {
    const email = uniqueEmail('nobody');
    const { code, printed } = await run(['staff:reset', '--email', email]);
    expect([code, printed]).toEqual([1, ['No staff account with that email']]);
    expect(lines()).toEqual([]);
    vi.spyOn(NestFactory, 'createApplicationContext').mockImplementation(async () => { throw notFound('thing_not_found', 'No such thing'); });
    expect((await run(['claims:report'])).code).toBe(1);
    expect(lines()).toEqual([]);
  }, 60_000);
});
