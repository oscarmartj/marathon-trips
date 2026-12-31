// Task 24.2: an outage of the mail provider must not lose emails. Real API flows, the real mail service and the real SMTP
// sender, against a fake SMTP server that can be told to fail. Workers are off: the send step is run by hand.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { reminderDelivery } from '../../src/modules/payments/mail-delivery';
import { ErasureService, erasureHooks } from '../../src/modules/privacy/erasure.service';
import { runCli } from '../../src/cli';
import { DISCARDED_AFTER_RESTORE, discardQueuedMail } from '../../src/restore/discard-mail';
import { AuditService, SYSTEM_ACTOR } from '../../src/platform/audit/audit.service';
import { tokenHash } from '../../src/platform/auth/tokens';
import { TasksService } from '../../src/platform/common/tasks/tasks.service';
import { ConsentService } from '../../src/modules/privacy/consent.service';
import { TRANSACTION_RETRIES } from '../../src/platform/database/transaction';
import { PrismaService } from '../../src/platform/database/prisma.service';
import { EventsService } from '../../src/platform/events/events.service';
import type { MailMessage } from '../../src/platform/mail/mail-sender';
import { MailService } from '../../src/platform/mail/mail.service';
import { SmtpMailSender, classifySmtpError } from '../../src/platform/mail/smtp-mail-sender';
import { MailTemplateRegistry } from '../../src/platform/mail/templates';
import { SystemMonitorService } from '../../src/platform/monitor/system-monitor.service';
import { STATE_HEADERS, TestApp, makeApp, uniqueEmail } from '../support/auth';
import { cleanBookingEvents, customerClient, requestBody } from '../support/bookings';
import { buildWorld, closeCatalogue, staffClient } from '../support/catalogue';
import { crmStaff, linkedCustomer, makeQuote, sendQuote } from '../support/crm';
import { FakeSmtp, startFakeSmtp } from '../support/fake-smtp';
import { approvedBooking, cleanPayments, ensureTerms, onlyAccount, payingCustomer, paymentsStaff, simulatorAccount } from '../support/payments';
import { pricedWorld } from '../support/pricing';
import { cancelHolder, joinList, soldOutWorld } from '../support/waitlist';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const PERMISSION = 'platform.mail.resend';
let smtp: FakeSmtp;
let sender: SmtpMailSender;
/** Gives up on a silent server after two seconds, for a server that accepts too late. */
let impatient: SmtpMailSender;
let live: SmtpMailSender;
/** Every message handed to the SMTP sender, whatever came of it. */
const attempted: MailMessage[] = [];
let t: TestApp;
let admin: Awaited<ReturnType<typeof crmStaff>>;
let mailStaff: Awaited<ReturnType<typeof staffClient>>;

beforeAll(async () => {
  smtp = await startFakeSmtp();
  sender = new SmtpMailSender('127.0.0.1', smtp.port);
  impatient = new SmtpMailSender('127.0.0.1', smtp.port, { tls: 'none', timeoutMs: 2000 });
  live = sender;
  // The sign-in helpers read the captured messages, so what the SMTP server took is kept there too.
  t = await makeApp({}, {
    sender: {
      send: async (m) => {
        attempted.push(m);
        const taken = await live.send(m);
        t.mail.sent.push(m);
        return taken;
      },
    },
  });
  admin = await crmStaff(t);
  mailStaff = await staffClient(t, [PERMISSION]);
});
afterAll(async () => {
  await cleanPayments(t);
  await cleanBookingEvents(t);
  await closeCatalogue(t);
  await t.close();
  sender.close();
  impatient.close();
  await smtp.close();
});
beforeEach(() => {
  smtp.behaviour.down = false;
  delete smtp.behaviour.refuse;
  delete smtp.behaviour.acceptDelayMs;
  delete smtp.behaviour.finalReply;
  live = sender;
});

/** Runs `what` with the clock past every deadline (the stored deadlines themselves cannot be edited). */
async function monthsLater<T>(what: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 100 * 86_400_000 });
  try {
    return await what();
  } finally {
    vi.useRealTimers();
  }
}
const mail = () => t.app.get(MailService);
/** One run of the send step, as the worker does it. */
const attempt = (id: string) => mail().processSend(id).catch(() => 'threw' as const);
const row = (id: string) => t.prisma.outboundEmail.findUniqueOrThrow({ where: { id } });
const receivedBy = (to: string) => smtp.received.filter((m) => m.to.join().includes(to));
const jobsOf = (id: string) => t.prisma.$queryRawUnsafe<Array<{ startAfter: Date }>>(
  `SELECT start_after AS "startAfter" FROM pgboss.job WHERE name = 'mail.send' AND singleton_key = $1 AND state = 'created' ORDER BY start_after`, id);
const dropJobs = (id: string) => t.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send' AND singleton_key = $1`, id);

/** A customer asks for a sign-in link; returns the queued email. */
async function signInLink() {
  const to = uniqueEmail('link');
  const res = await t.http().post('/auth/customer/magic-link').set(STATE_HEADERS).send({ email: to });
  expect(res.status).toBeLessThan(300);
  const email = await t.prisma.outboundEmail.findFirstOrThrow({ where: { to, templateKey: 'auth.magic_link' } });
  return { to, id: email.id };
}
const lapseToken = async (id: string) => {
  const e = await row(id);
  await t.prisma.loginToken.update({ where: { id: e.relatedEntityId! }, data: { expiresAt: new Date(Date.now() - 1000) } });
};
/** Delivers recorded events to the booking email consumer; returns the queued email of that template for the booking. */
async function bookingEmail(reference: string, templateKey: string) {
  await t.app.get(EventsService).dispatchPending(1000);
  const pending = await t.prisma.eventDelivery.findMany({ where: { consumer: 'crm.booking_emails', status: 'pending' }, select: { id: true } });
  for (const d of pending) await t.app.get(EventsService).processDelivery(d.id);
  const b = await t.prisma.booking.findUniqueOrThrow({ where: { reference }, select: { id: true } });
  return t.prisma.outboundEmail.findFirstOrThrow({ where: { relatedEntityId: b.id, templateKey } });
}
async function requested() {
  const w = await pricedWorld(admin);
  const c = await customerClient(t);
  const res = await c.request(requestBody(w));
  expect(res.status).toBe(201);
  return { reference: res.body.reference as string, to: c.email };
}
/** A refused, therefore failed, booking acknowledgement. */
async function refused() {
  const b = await requested();
  const email = await bookingEmail(b.reference, 'crm.booking_requested');
  smtp.behaviour.refuse = { command: 'RCPT TO', reply: `550 5.1.1 <${b.to}> unknown user` };
  expect(await attempt(email.id)).toBe('failed');
  delete smtp.behaviour.refuse;
  return { ...b, id: email.id };
}

describe('a provider outage', () => {
  it('down then up: the email arrives once, later', async () => {
    const { id, to } = await signInLink();
    await dropJobs(id);
    smtp.behaviour.down = true;
    await attempt(id);
    expect(await row(id)).toMatchObject({ status: 'queued', attempts: 1, failureReason: 'smtp_unreachable' });
    const [next] = await jobsOf(id);
    expect(next!.startAfter.getTime() - Date.now()).toBeGreaterThan(20_000);
    smtp.behaviour.down = false;
    expect(await attempt(id)).toBe('sent');
    expect(await attempt(id)).toBe('noop');
    expect(receivedBy(to)).toHaveLength(1);
    expect(await row(id)).toMatchObject({ status: 'sent', failureReason: null });
  });

  it('a temporary reply is retried with growing waits for about twelve hours, then fails', async () => {
    const b = await requested();
    const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: `451 4.3.0 try ${b.to} later` };
    const waits: number[] = [];
    let outcome: string = 'threw';
    for (let i = 0; i < 30 && outcome === 'threw'; i += 1) {
      await dropJobs(id);
      outcome = await attempt(id);
      const [next] = await jobsOf(id);
      if (next) waits.push((next.startAfter.getTime() - Date.now()) / 1000);
    }
    expect(outcome).toBe('failed');
    const stored = await row(id);
    expect(stored).toMatchObject({ status: 'failed', attempts: 14, failureReason: 'smtp_temporary' });
    expect(JSON.stringify([stored.error, stored.failureReason])).not.toContain('@');
    expect(waits).toHaveLength(13);
    for (let i = 1; i < waits.length; i += 1) expect(waits[i]!).toBeGreaterThan(waits[i - 1]! - 5);
    const hours = waits.reduce((a, s) => a + s, 0) / 3600;
    expect(hours).toBeGreaterThan(11);
    expect(hours).toBeLessThan(13);
  });

  it('a server slower than the database transaction default still gets exactly one message', async () => {
    const b = await requested();
    const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
    smtp.behaviour.acceptDelayMs = 7000;
    const had = receivedBy(b.to).length;
    expect(await attempt(id)).toBe('sent');
    expect((await row(id)).status).toBe('sent');
    expect(receivedBy(b.to)).toHaveLength(had + 1);
  });

  it('the worker step does not ask pg-boss for a second retry of an email it has rescheduled', async () => {
    const { id } = await signInLink();
    await dropJobs(id);
    smtp.behaviour.down = true;
    await expect(mail().runJob(id)).resolves.toBeUndefined();
    expect(await jobsOf(id)).toHaveLength(1);
  });
});

describe('a refused message', () => {
  it('is not retried and staff see it, without the address', async () => {
    const b = await requested();
    const email = await bookingEmail(b.reference, 'crm.booking_requested');
    await dropJobs(email.id);
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: `550 5.1.1 <${b.to}> unknown user` };
    expect(await attempt(email.id)).toBe('failed');
    expect(await row(email.id)).toMatchObject({ status: 'failed', attempts: 1, failureReason: 'smtp_refused' });
    expect(await jobsOf(email.id)).toHaveLength(0);
    const list = await mailStaff.get('/admin/mail/failed');
    expect(list.status).toBe(200);
    const item = list.body.items.find((i: { id: string }) => i.id === email.id);
    expect(item).toMatchObject({ templateKey: 'crm.booking_requested', reason: 'smtp_refused', status: 'failed', reference: b.reference });
    expect(JSON.stringify(list.body)).not.toContain(b.to);
  });
});

describe('what is checked again before a late send', () => {
  it('a recipient suppressed in the meantime is not sent to', async () => {
    const to = uniqueEmail('news');
    const { id } = await mail().enqueue({ to, templateKey: 'alerts.confirm', templateVersion: 1, locale: 'en-AU', category: 'marketing', dedupeKey: `test:24.2:${to}` });
    smtp.behaviour.down = true;
    await attempt(id);
    smtp.behaviour.down = false;
    await mail().addSuppression(to, 'unsubscribed', 'marketing');
    expect(await attempt(id)).toBe('suppressed');
    expect(receivedBy(to)).toHaveLength(0);
  });

  it('an expired sign-in link is never sent, and "send again" does not send it either', async () => {
    const { id, to } = await signInLink();
    smtp.behaviour.down = true;
    await attempt(id);
    await lapseToken(id);
    smtp.behaviour.down = false;
    expect(await attempt(id)).toBe('expired');
    expect(await row(id)).toMatchObject({ status: 'expired', failureReason: 'smtp_unreachable' });
    // The same for one that had already failed.
    const second = await signInLink();
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: '550 5.1.1 no' };
    await attempt(second.id);
    delete smtp.behaviour.refuse;
    await lapseToken(second.id);
    const res = await mailStaff.post(`/admin/mail/${second.id}/resend`, {});
    expect([res.status, res.body.result]).toEqual([200, 'expired']);
    expect((await row(second.id)).status).toBe('expired');
    expect([...receivedBy(to), ...receivedBy(second.to)]).toHaveLength(0);
  });

  it('a quote past its deadline is not sent', async () => {
    const a = await linkedCustomer(t);
    const q = await sendQuote(admin, await makeQuote(admin, a.customerId, await pricedWorld(admin)));
    const email = await t.prisma.outboundEmail.findFirstOrThrow({ where: { relatedEntityId: q.id, templateKey: 'crm.quote_sent' } });
    const had = receivedBy(a.client.email).length;
    expect(await monthsLater(() => attempt(email.id))).toBe('expired');
    expect(receivedBy(a.client.email)).toHaveLength(had);
  });

  it('a waitlist offer past its deadline is not sent', async () => {
    const s = await soldOutWorld(t, admin);
    const c = await customerClient(t);
    const entry = await joinList(t, c, s.w);
    await cancelHolder(t, s);
    const email = await t.prisma.outboundEmail.findFirstOrThrow({ where: { dedupeKey: `waitlist:offer:${entry}` } });
    const had = receivedBy(c.email).length;
    expect(await monthsLater(() => attempt(email.id))).toBe('expired');
    expect(receivedBy(c.email)).toHaveLength(had);
  });

  it('a payment link past its deadline is not sent', async () => {
    const payAdmin = await paymentsStaff(t);
    await onlyAccount(t, (await simulatorAccount(t)).id);
    const c = await payingCustomer(t);
    await ensureTerms(t);
    const b = await approvedBooking(t, payAdmin, await pricedWorld(payAdmin), c);
    const link = await payAdmin.post(`/admin/payments/bookings/${b.bookingId}/payment-links`, {});
    const email = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${link.body.id}` } });
    const had = receivedBy(c.email).length;
    expect(await monthsLater(() => attempt(email.id))).toBe('expired');
    expect(receivedBy(c.email)).toHaveLength(had);
  });

  it('an approval notice sent late goes out, and the staff get a task', async () => {
    const b = await requested();
    const before = await t.prisma.booking.findUniqueOrThrow({ where: { reference: b.reference } });
    expect((await admin.post(`/admin/bookings/${before.id}/approve`, { version: before.version })).status).toBe(200);
    const email = await bookingEmail(b.reference, 'crm.booking_approved');
    smtp.behaviour.down = true;
    await attempt(email.id);
    // Two hours of outage.
    await t.prisma.$executeRawUnsafe(`UPDATE outbound_emails SET "createdAt" = "createdAt" - interval '2 hours' WHERE id = $1::uuid`, email.id);
    smtp.behaviour.down = false;
    expect(await attempt(email.id)).toBe('sent');
    const tasks = await t.prisma.task.findMany({ where: { sourceRef: `mail:late_approval:${before.id}` } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ entityType: 'Booking', entityId: before.id, status: 'open' });
    expect(tasks[0]!.title).toContain(b.reference);
  });
});

describe('send again', () => {
  it('two at once send one email, and it is audited', async () => {
    const f = await refused();
    const [a, b] = await Promise.all([mailStaff.post(`/admin/mail/${f.id}/resend`, {}), mailStaff.post(`/admin/mail/${f.id}/resend`, {})]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.result, b.body.result].sort()).toEqual(['not_failed', 'queued']);
    const had = receivedBy(f.to).length;
    await attempt(f.id);
    await attempt(f.id);
    expect(receivedBy(f.to)).toHaveLength(had + 1);
    expect(await t.prisma.auditLog.count({ where: { action: 'platform.mail.resent', entityId: f.id } })).toBe(1);
  });

  it('needs its permission', async () => {
    const f = await refused();
    const other = await staffClient(t, ['platform.system.read']);
    expect((await other.get('/admin/mail/failed')).status).toBe(403);
    expect((await other.post(`/admin/mail/${f.id}/resend`, {})).status).toBe(403);
    expect((await row(f.id)).status).toBe('failed');
    expect((await mailStaff.post('/admin/mail/00000000-0000-4000-8000-000000000000/resend', {})).status).toBe(404);
  });
});

const run = async (args: string[]) => {
  const lines: string[] = [];
  const code = await runCli(['mail:retry-failed', ...args], (l) => lines.push(l));
  return { code, out: lines.join('\n') };
};
const since = () => new Date(Date.now() - 3_600_000).toISOString();

describe('mail:retry-failed', () => {

  it('a dry run changes nothing; the real run queues what still may go, audited as system', async () => {
    await t.prisma.outboundEmail.deleteMany({ where: { status: 'failed' } });
    const good = await requested();
    const { id } = await bookingEmail(good.reference, 'crm.booking_requested');
    await t.prisma.outboundEmail.update({ where: { id }, data: { status: 'failed', failureReason: 'smtp_unreachable', attempts: 14 } });
    const no = await refused();
    const snapshot = () => t.prisma.outboundEmail.findMany({ where: { id: { in: [id, no.id] } }, orderBy: { id: 'asc' } });
    const before = await snapshot();

    const dry = await run(['--since', since(), '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('crm.booking_requested smtp_unreachable would_queue: 1');
    expect(dry.out).toContain('crm.booking_requested smtp_refused skipped_refused: 1');
    expect(dry.out).not.toContain('@');
    expect(await snapshot()).toEqual(before);
    expect(await t.prisma.auditLog.count({ where: { action: 'platform.mail.resent', entityId: id } })).toBe(0);

    const real = await run(['--since', since()]);
    expect(real.code).toBe(0);
    expect(real.out).toContain('crm.booking_requested smtp_unreachable queued: 1');
    expect(await row(id)).toMatchObject({ status: 'queued', attempts: 0, failureReason: null });
    expect((await row(no.id)).status).toBe('failed');
    expect(await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'platform.mail.resent', entityId: id } })).toMatchObject({ actorType: 'system' });
    const had = receivedBy(good.to).length;
    expect(await attempt(id)).toBe('sent');
    expect(receivedBy(good.to)).toHaveLength(had + 1);
  });

  it('refuses without a usable date', async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(['--since', 'yesterday'])).code).toBe(2);
  });
});

/** The server takes the message and answers only after the sender has stopped waiting. */
async function acceptedTooLate<T>(what: () => Promise<T>): Promise<T> {
  live = impatient;
  smtp.behaviour.acceptDelayMs = 5000;
  try {
    return await what();
  } finally {
    live = sender;
    delete smtp.behaviour.acceptDelayMs;
  }
}
const tokenOf = (text: string) => /#token=([A-Za-z0-9_-]{43})/.exec(text)![1]!;
const lastAttempted = (to: string) => attempted.filter((m) => m.to === to).at(-1)!;
/** A payment link sent by staff; returns its queued email. */
async function paymentLinkEmail() {
  const payAdmin = await paymentsStaff(t);
  await onlyAccount(t, (await simulatorAccount(t)).id);
  const c = await payingCustomer(t);
  await ensureTerms(t);
  const b = await approvedBooking(t, payAdmin, await pricedWorld(payAdmin), c);
  const link = await payAdmin.post(`/admin/payments/bookings/${b.bookingId}/payment-links`, {});
  const email = await t.prisma.outboundEmail.findUniqueOrThrow({ where: { dedupeKey: `payment-link:${link.body.id}` } });
  return { id: email.id, linkId: link.body.id as string, bookingId: b.bookingId as string, to: c.email };
}
/** An automation notice about a booking, in wording staff have put into use. */
async function automationNotice() {
  const key = 'automations.customer_notice_1';
  if (!(await t.prisma.messageTemplate.findFirst({ where: { channel: 'email', key, status: 'active' } }))) {
    await t.prisma.messageTemplate.create({ data: { channel: 'email', key, locale: 'en-AU', revision: 9001, status: 'active', subject: 'News', body: 'Hi {{givenName}}, about {{reference}}.' } });
  }
  const b = await requested();
  const booking = await t.prisma.booking.findUniqueOrThrow({ where: { reference: b.reference }, select: { id: true, customerId: true } });
  const { id } = await mail().enqueue({
    to: b.to, templateKey: key, templateVersion: 1, locale: 'en-AU', dedupeKey: `test:24.2:${booking.id}`,
    customerId: booking.customerId, relatedEntityType: 'Booking', relatedEntityId: booking.id,
  });
  return { id, to: b.to };
}

describe('a server that accepts after the sender stopped waiting', () => {
  it('is not sent a second copy, and the sign-in link in the first one works', async () => {
    const { id, to } = await signInLink();
    await dropJobs(id);
    expect(await acceptedTooLate(() => attempt(id))).toBe('failed');
    expect(await row(id)).toMatchObject({ status: 'failed', attempts: 1, failureReason: 'smtp_unconfirmed' });
    expect(await jobsOf(id)).toHaveLength(0);
    expect(receivedBy(to)).toHaveLength(1);
    const token = await t.prisma.loginToken.findUniqueOrThrow({ where: { id: (await row(id)).relatedEntityId! } });
    expect(token.tokenHash).toBe(tokenHash(tokenOf(lastAttempted(to).text)));
  });

  it('keeps the payment link usable, and "send again" says a new link is needed', async () => {
    const p = await paymentLinkEmail();
    expect(await acceptedTooLate(() => attempt(p.id))).toBe('failed');
    const link = await t.prisma.paymentLink.findUniqueOrThrow({ where: { id: p.linkId } });
    expect(link.tokenHash).toBe(tokenHash(tokenOf(lastAttempted(p.to).text)));
    const res = await mailStaff.post(`/admin/mail/${p.id}/resend`, {});
    expect(res.body.result).toBe('link_issued');
    expect((await row(p.id)).status).toBe('failed');
  });

  it('is left alone by the console order', async () => {
    await t.prisma.outboundEmail.deleteMany({ where: { status: 'failed' } });
    const { id } = await signInLink();
    await acceptedTooLate(() => attempt(id));
    const res = await run(['--since', since()]);
    expect(res.out).toContain('auth.magic_link smtp_unconfirmed skipped_unconfirmed: 1');
    expect((await row(id)).status).toBe('failed');
  });
});

describe('a kind nobody can classify', () => {
  it('keeps the quick retries it had, and no hours-long schedule', async () => {
    const { id, to } = await automationNotice();
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: '451 4.3.0 later' };
    const waits: number[] = [];
    let outcome: string = 'threw';
    for (let i = 0; i < 20 && outcome === 'threw'; i += 1) {
      await dropJobs(id);
      outcome = await attempt(id);
      const [next] = await jobsOf(id);
      if (next) waits.push((next.startAfter.getTime() - Date.now()) / 1000);
    }
    expect(outcome).toBe('failed');
    expect(await row(id)).toMatchObject({ status: 'failed', attempts: 5, failureReason: 'smtp_temporary' });
    expect(waits).toHaveLength(4);
    expect(waits.reduce((a, s) => a + s, 0)).toBeLessThan(600);
    expect(receivedBy(to).filter((m) => m.data.includes('News'))).toHaveLength(0);
  });

  it('is left to staff by the console order unless its kind is named', async () => {
    await t.prisma.outboundEmail.deleteMany({ where: { status: 'failed' } });
    const { id } = await automationNotice();
    await t.prisma.outboundEmail.update({ where: { id }, data: { status: 'failed', failureReason: 'smtp_unreachable' } });
    const dry = await run(['--since', since(), '--dry-run']);
    expect(dry.out).toContain('automations.customer_notice_1 smtp_unreachable skipped_staff_decides: 1');
    expect(dry.out).toContain('--kind');
    await run(['--since', since()]);
    expect((await row(id)).status).toBe('failed');
    const named = await run(['--since', since(), '--kind', 'crm.booking_requested', '--kind', 'automations.customer_notice_1']);
    expect(named.out).toContain('automations.customer_notice_1 smtp_unreachable queued: 1');
    expect((await row(id)).status).toBe('queued');
  });
});

describe('a refusal of our account', () => {
  it('at MAIL FROM is a set-up failure: retried, and included by the console order', async () => {
    const b = await requested();
    const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
    await dropJobs(id);
    smtp.behaviour.refuse = { command: 'MAIL FROM', reply: '550 5.7.1 sender domain not verified' };
    await attempt(id);
    expect(await row(id)).toMatchObject({ status: 'queued', failureReason: 'smtp_setup' });
    expect(await jobsOf(id)).toHaveLength(1);
    await t.prisma.outboundEmail.update({ where: { id }, data: { status: 'failed' } });
    expect((await run(['--since', since(), '--dry-run'])).out).toContain('crm.booking_requested smtp_setup would_queue');
  });

  it.each([['the DATA command', { refuse: { command: 'DATA' as const, reply: '554 5.6.0 no' } }], ['the end of the message', { finalReply: '554 5.6.0 no' }]])(
    'while a 5xx on %s refuses that message only', async (_name, behaviour) => {
      const b = await requested();
      const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
      Object.assign(smtp.behaviour, behaviour);
      expect(await attempt(id)).toBe('failed');
      expect(await row(id)).toMatchObject({ status: 'failed', attempts: 1, failureReason: 'smtp_refused' });
    });

  it('the staff list can be narrowed to one reason and paged', async () => {
    await t.prisma.outboundEmail.deleteMany({ where: { status: { in: ['failed', 'expired'] } } });
    await t.prisma.outboundEmail.createMany({
      data: Array.from({ length: 52 }, (_, i) => ({
        to: uniqueEmail('list'), templateKey: 'crm.booking_requested', templateVersion: 1, locale: 'en-AU', dedupeKey: `test:24.2:list:${Date.now()}:${i}`,
        status: 'failed' as const, failureReason: i === 0 ? 'smtp_refused' : 'smtp_setup',
      })),
    });
    const all = await mailStaff.get('/admin/mail/failed');
    expect([all.body.total, all.body.items.length, all.body.pageSize]).toEqual([52, 50, 50]);
    const second = await mailStaff.get('/admin/mail/failed?page=2');
    expect([second.body.page, second.body.items.length]).toEqual([2, 2]);
    const one = await mailStaff.get('/admin/mail/failed?reason=smtp_refused');
    expect([one.body.total, one.body.items[0].reason]).toEqual([1, 'smtp_refused']);
    expect((await mailStaff.get('/admin/mail/failed?reason=anything')).status).toBe(422);
  });
});

describe('while the mail server is being talked to', () => {
  it('nobody waits for the booking, and the email is not sent twice', async () => {
    const p = await paymentLinkEmail();
    smtp.behaviour.acceptDelayMs = 4000;
    const sending = attempt(p.id);
    await vi.waitFor(() => expect(receivedBy(p.to).some((m) => m.data.includes('pay'))).toBe(true), { timeout: 15_000, interval: 50 });
    await t.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM bookings WHERE id = $1::uuid FOR UPDATE NOWAIT`, p.bookingId);
      await tx.$queryRawUnsafe(`SELECT id FROM payment_links WHERE id = $1::uuid FOR UPDATE NOWAIT`, p.linkId);
      await tx.$queryRawUnsafe(`SELECT id FROM outbound_emails WHERE id = $1::uuid FOR UPDATE NOWAIT`, p.id);
    });
    // A second run of the same job meanwhile sends nothing.
    const had = receivedBy(p.to).length;
    expect(await attempt(p.id)).toBe('noop');
    expect(await sending).toBe('sent');
    expect(receivedBy(p.to)).toHaveLength(had);
    expect((await t.prisma.paymentLink.findUniqueOrThrow({ where: { id: p.linkId } })).tokenHash).toBe(tokenHash(tokenOf(lastAttempted(p.to).text)));
  });

  it('an email whose worker died while sending is taken up again once its claim has lapsed', async () => {
    const { id } = await signInLink();
    await dropJobs(id);
    await t.prisma.outboundEmail.update({ where: { id }, data: { claimedUntil: new Date(Date.now() + 60_000) } });
    expect(await attempt(id)).toBe('noop');
    expect(await jobsOf(id)).toHaveLength(1);
    await t.prisma.outboundEmail.update({ where: { id }, data: { claimedUntil: new Date(Date.now() - 1000) } });
    expect(await attempt(id)).toBe('sent');
  });
});

describe('after a late email has gone', () => {
  it('a failure to create the staff task does not send it again', async () => {
    const b = await requested();
    const before = await t.prisma.booking.findUniqueOrThrow({ where: { reference: b.reference } });
    await admin.post(`/admin/bookings/${before.id}/approve`, { version: before.version });
    const { id } = await bookingEmail(b.reference, 'crm.booking_approved');
    await t.prisma.$executeRawUnsafe(`UPDATE outbound_emails SET "createdAt" = "createdAt" - interval '2 hours' WHERE id = $1::uuid`, id);
    const broken = vi.spyOn(t.app.get(TasksService), 'createSystemIn').mockRejectedValue(new Error('boom'));
    try {
      const had = receivedBy(b.to).length;
      expect(await attempt(id)).toBe('sent');
      expect((await row(id)).status).toBe('sent');
      expect(await attempt(id)).toBe('noop');
      expect(receivedBy(b.to)).toHaveLength(had + 1);
    } finally {
      broken.mockRestore();
    }
  });

  it('an error of our own does not share the count of the mail server failures', async () => {
    const { id } = await signInLink();
    smtp.behaviour.down = true;
    for (let i = 0; i < 4; i += 1) await attempt(id);
    smtp.behaviour.down = false;
    const registry = t.app.get(MailTemplateRegistry);
    const template = registry.get('auth.magic_link', 1)!;
    const broken = vi.spyOn(template, 'render').mockRejectedValueOnce(new Error('boom'));
    try {
      await attempt(id);
      expect(await row(id)).toMatchObject({ status: 'queued', attempts: 5, failureReason: 'send_error' });
      expect(await attempt(id)).toBe('sent');
    } finally {
      broken.mockRestore();
    }
  });
});

describe('each rule of what is too late', () => {
  /** One failed try (so the next one is late), with the server back up afterwards. */
  async function oneOutage(id: string) {
    smtp.behaviour.down = true;
    await attempt(id);
    smtp.behaviour.down = false;
  }

  it('an approval past its deadline does not go out, even before the sweep', async () => {
    const b = await requested();
    const before = await t.prisma.booking.findUniqueOrThrow({ where: { reference: b.reference } });
    await admin.post(`/admin/bookings/${before.id}/approve`, { version: before.version });
    const { id } = await bookingEmail(b.reference, 'crm.booking_approved');
    const had = receivedBy(b.to).length;
    expect(await monthsLater(() => attempt(id))).toBe('expired');
    expect(receivedBy(b.to)).toHaveLength(had);
  });

  it('news of a booking that has moved on is dropped', async () => {
    const b = await requested();
    const before = await t.prisma.booking.findUniqueOrThrow({ where: { reference: b.reference } });
    const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
    await oneOutage(id);
    await admin.post(`/admin/bookings/${before.id}/approve`, { version: before.version });
    expect(await attempt(id)).toBe('expired');
  });

  it('a late balance reminder is dropped once its due day has passed', async () => {
    const ago = new Date(Date.now() - 3 * 86_400_000);
    const tx = { paymentLink: { findUnique: async () => ({ expiresAt: new Date(Date.now() + 86_400_000), bookingId: 'b', targetScheduleItem: { dueDate: ago } }) } };
    const email = { id: 'e', templateKey: 'payments.balance_reminder', relatedEntityType: 'PaymentLink', relatedEntityId: 'l', createdAt: ago };
    const ask = (late: boolean) => reminderDelivery.isStale({ tx: tx as never, email, now: new Date(), late });
    expect([await ask(true), await ask(false)]).toEqual([true, false]);
  });

  it('an opening alert for a package that is not open is dropped', async () => {
    const w = await buildWorld(admin);
    const to = uniqueEmail('alert');
    const { id } = await mail().enqueue({ to, templateKey: 'alerts.package_open', templateVersion: 1, locale: 'en-AU', category: 'marketing', dedupeKey: `alerts:open:${w.pkg.id}:${to}` });
    expect(await attempt(id)).toBe('expired');
  });

  it('a late notice of a scheduled second-factor removal goes only while it still will happen', async () => {
    const queue = async () => {
      const c = await customerClient(t);
      const user = await t.prisma.user.findUniqueOrThrow({ where: { kind_email: { kind: 'customer', email: c.email } }, select: { id: true } });
      const { id } = await mail().enqueue({ to: c.email, templateKey: 'auth.customer_two_factor_reset_scheduled', templateVersion: 1, locale: 'en-AU', dedupeKey: `test:24.2:2fa:${user.id}`, relatedEntityType: 'User', relatedEntityId: user.id });
      await oneOutage(id);
      return { id, userId: user.id };
    };
    const gone = await queue();
    expect(await attempt(gone.id)).toBe('expired');
    const due = await queue();
    await t.prisma.user.update({ where: { id: due.userId }, data: { totpSecretCiphertext: 'test', totpKeyVersion: 1, totpEnabledAt: new Date(), totpResetDueAt: new Date(Date.now() + 86_400_000) } });
    expect(await attempt(due.id)).toBe('sent');
    // Put back: the maintenance run of other tests would otherwise count this scheduled removal.
    await t.prisma.user.update({ where: { id: due.userId }, data: { totpSecretCiphertext: null, totpKeyVersion: null, totpEnabledAt: null, totpResetDueAt: null } });
  });

  describe.each(['an automatic retry', 'send again'] as const)('before %s', (path) => {
    /** A queued acknowledgement that has failed once, or for good; then `change`; then the path under test. */
    async function after(change: (bookingId: string) => Promise<unknown>) {
      const b = await requested();
      const { customerId } = await t.prisma.booking.findUniqueOrThrow({ where: { reference: b.reference }, select: { customerId: true } });
      const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
      await oneOutage(id);
      if (path === 'send again') await t.prisma.outboundEmail.update({ where: { id }, data: { status: 'failed' } });
      const had = receivedBy(b.to).length;
      await change(customerId);
      const result = path === 'send again' ? (await mailStaff.post(`/admin/mail/${id}/resend`, {})).body.result : await attempt(id);
      expect(receivedBy(b.to)).toHaveLength(had);
      return { result, stored: await row(id) };
    }

    it('an erased customer is not written to', async () => {
      const { result, stored } = await after((id) => t.prisma.customer.update({ where: { id }, data: { anonymisedAt: new Date() } }));
      expect([result, stored.status, stored.error]).toEqual(['suppressed', 'suppressed', 'recipient_erased']);
    });

    it('a change of mail mode is honoured', async () => {
      const allowed = t.config.MAIL_DEV_ALLOWLIST;
      try {
        const { result, stored } = await after(async () => { t.config.MAIL_DEV_ALLOWLIST = 'nobody.invalid'; });
        expect([result, stored.status, stored.error]).toEqual(['suppressed', 'suppressed', 'recipient_not_on_dev_allowlist']);
      } finally {
        t.config.MAIL_DEV_ALLOWLIST = allowed;
      }
    });
  });
});

describe('an email that expires while the mail server will not take it', () => {
  it('keeps why it never went, and the monitor counts it as mail that failed', async () => {
    await t.prisma.outboundEmail.deleteMany({ where: { status: { in: ['failed', 'expired'] } } });
    const monitor = () => t.app.get(SystemMonitorService).status();
    // Too old before anything was tried: nothing failed.
    const untried = await signInLink();
    await lapseToken(untried.id);
    expect(await attempt(untried.id)).toBe('expired');
    expect((await row(untried.id)).failureReason).toBe('stale');
    expect((await monitor()).mail.failedLast24h).toBe(0);

    const { id } = await signInLink();
    smtp.behaviour.refuse = { command: 'MAIL FROM', reply: '535 5.7.8 bad credentials' };
    await attempt(id);
    await lapseToken(id);
    expect(await attempt(id)).toBe('expired');
    expect(await row(id)).toMatchObject({ status: 'expired', failureReason: 'smtp_setup' });
    const status = await monitor();
    expect(status.mail.failedLast24h).toBe(1);
    expect(status.reasons).toContain('mail_failed');
    const list = await mailStaff.get('/admin/mail/failed?reason=smtp_setup');
    expect(list.body.items).toEqual([expect.objectContaining({ id, status: 'expired', reason: 'smtp_setup' })]);
  });
});

describe('when the result of a send cannot be recorded', () => {
  it('at most two extra copies go out, then staff are told it may have arrived (task 24.13)', async () => {
    const { id, to } = await signInLink();
    const template = t.app.get(MailTemplateRegistry).get('auth.magic_link', 1)!;
    const broken = vi.spyOn(template.delivery!, 'minted').mockResolvedValue(async () => { throw new Error('boom'); });
    try {
      for (let i = 0; i < 20; i += 1) {
        await t.prisma.outboundEmail.updateMany({ where: { id, claimedUntil: { not: null } }, data: { claimedUntil: new Date(Date.now() - 1000) } });
        await attempt(id);
        if (i === 0) expect((await row(id)).attempts).toBe(1);
      }
    } finally {
      broken.mockRestore();
    }
    expect(receivedBy(to)).toHaveLength(3);
    expect(await row(id)).toMatchObject({ status: 'failed', attempts: 3, failureReason: 'smtp_unconfirmed' });
    expect((await mailStaff.get('/admin/mail/failed?reason=smtp_unconfirmed')).body.items).toContainEqual(expect.objectContaining({ id, status: 'failed' }));
  });

  it('a failure that is recorded in between does not start the count of copies again', async () => {
    const { id, to } = await signInLink();
    await unrecorded(id);
    await lapseClaim(id);
    smtp.behaviour.down = true;
    await attempt(id);
    smtp.behaviour.down = false;
    for (let i = 0; i < 6; i += 1) await unrecorded(id);
    expect(receivedBy(to)).toHaveLength(3);
    expect(await row(id)).toMatchObject({ status: 'failed', failureReason: 'smtp_unconfirmed' });
  });

  it('a run that failed before claiming does not take another run’s claim', async () => {
    const { id, to } = await signInLink();
    const template = t.app.get(MailTemplateRegistry).get('auth.magic_link', 1)!;
    const service = mail() as unknown as { recordFailure: (...args: unknown[]) => Promise<unknown> };
    const record = service.recordFailure.bind(service);
    const render = vi.spyOn(template, 'render').mockRejectedValueOnce(new Error('boom'));
    let other: Promise<unknown> | undefined;
    const between = vi.spyOn(service, 'recordFailure').mockImplementationOnce(async (...args) => {
      // Between the first run giving up its row lock and recording that, a second run claims the email and is sending.
      smtp.behaviour.acceptDelayMs = 3000;
      other = attempt(id);
      await vi.waitFor(() => expect(receivedBy(to)).toHaveLength(1), { timeout: 15_000, interval: 50 });
      return record(...args);
    });
    try {
      await attempt(id);
      expect(await other).toBe('sent');
    } finally {
      render.mockRestore();
      between.mockRestore();
    }
    expect(await row(id)).toMatchObject({ status: 'sent', claimedUntil: null });
    expect(receivedBy(to)).toHaveLength(1);
  });
});

/** One run whose message goes and whose result is then never recorded, as when the process dies or the database is lost. */
async function unrecorded(id: string) {
  const template = t.app.get(MailTemplateRegistry).get('auth.magic_link', 1)!;
  const broken = vi.spyOn(template.delivery!, 'minted').mockResolvedValue(async () => { throw new Error('boom'); });
  try {
    await lapseClaim(id);
    await attempt(id);
  } finally {
    broken.mockRestore();
  }
}
const lapseClaim = (id: string) => t.prisma.outboundEmail.updateMany({ where: { id, claimedUntil: { not: null } }, data: { claimedUntil: new Date(Date.now() - 1000) } });

describe('an abandoned send that is then too late (task 24.13)', () => {
  const unconfirmed = { status: 'failed', failureReason: 'smtp_unconfirmed', claimedUntil: null };
  const monitorFailed = async () => (await t.app.get(SystemMonitorService).status()).mail.failedLast24h;

  it('is recorded as not confirmed, not as too late, and the monitor counts it', async () => {
    const { id, to } = await signInLink();
    const counted = await monitorFailed();
    await unrecorded(id);
    await lapseClaim(id);
    await lapseToken(id);
    expect(await attempt(id)).toBe('failed');
    expect(receivedBy(to)).toHaveLength(1);
    expect(await row(id)).toMatchObject(unconfirmed);
    expect(await monitorFailed()).toBe(counted + 1);
    // "Send again" finds it too late: it still may have arrived.
    expect((await mailStaff.post(`/admin/mail/${id}/resend`, {})).body.result).toBe('expired');
    expect(await row(id)).toMatchObject(unconfirmed);
  });

  it('stays so after a later attempt that did record its failure', async () => {
    const { id } = await signInLink();
    await unrecorded(id);
    await lapseClaim(id);
    smtp.behaviour.down = true;
    await attempt(id);
    smtp.behaviour.down = false;
    expect(await row(id)).toMatchObject({ status: 'queued', failureReason: 'smtp_unreachable' });
    await lapseToken(id);
    expect(await attempt(id)).toBe('failed');
    expect(await row(id)).toMatchObject(unconfirmed);
  });

  it('a later refusal does not hide that the first copy may have arrived', async () => {
    const { id } = await signInLink();
    await unrecorded(id);
    await lapseClaim(id);
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: '550 5.1.1 unknown user' };
    expect(await attempt(id)).toBe('failed');
    expect(await row(id)).toMatchObject(unconfirmed);
  });
});

describe('sending again an email that may have arrived (task 24.13)', () => {
  const unconfirmed = { status: 'failed', failureReason: 'smtp_unconfirmed' };
  async function sentAgain() {
    const { id, to } = await signInLink();
    await dropJobs(id);
    await acceptedTooLate(() => attempt(id));
    expect(await row(id)).toMatchObject(unconfirmed);
    expect((await mailStaff.post(`/admin/mail/${id}/resend`, {})).body.result).toBe('queued');
    return { id, to };
  }

  it('is not later called too late when it expires before leaving', async () => {
    const { id } = await sentAgain();
    await lapseToken(id);
    expect(await attempt(id)).toBe('failed');
    expect(await row(id)).toMatchObject(unconfirmed);
  });

  it('nor after failed attempts, nor after a refusal', async () => {
    const outage = await sentAgain();
    smtp.behaviour.down = true;
    await attempt(outage.id);
    smtp.behaviour.down = false;
    await lapseToken(outage.id);
    expect(await attempt(outage.id)).toBe('failed');
    expect(await row(outage.id)).toMatchObject(unconfirmed);
    const refusal = await sentAgain();
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: '550 5.1.1 unknown user' };
    expect(await attempt(refusal.id)).toBe('failed');
    expect(await row(refusal.id)).toMatchObject(unconfirmed);
  });

  it('has its full count of copies again, and is forgotten once it is sent', async () => {
    const { id, to } = await sentAgain();
    const had = receivedBy(to).length;
    for (let i = 0; i < 6; i += 1) await unrecorded(id);
    expect(receivedBy(to)).toHaveLength(had + 3);
    expect((await mailStaff.post(`/admin/mail/${id}/resend`, {})).body.result).toBe('queued');
    expect(await attempt(id)).toBe('sent');
    expect(await row(id)).toMatchObject({ status: 'sent', error: null });
  });
});

describe('an erasure and a send meeting (task 24.13)', () => {
  const erasure = () => t.app.get(ErasureService);
  async function queued() {
    const c = await linkedCustomer(t);
    const { id } = await mail().enqueue({ to: c.client.email, templateKey: 'auth.customer_two_factor_enabled', templateVersion: 1, locale: 'en-AU', dedupeKey: `test:24.13:erase:${c.customerId}`, customerId: c.customerId });
    return { ...c, id, to: c.client.email };
  }
  const erased = async (customerId: string) => (await t.prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).anonymisedAt !== null;

  it('a send that claims between the wait and the lock is waited for too', async () => {
    const c = await queued();
    const had = receivedBy(c.to).length;
    let sending: Promise<unknown> | undefined;
    const hook = vi.spyOn(erasureHooks, 'afterLocks').mockImplementationOnce(async () => {
      smtp.behaviour.acceptDelayMs = 2000;
      sending = attempt(c.id);
      await vi.waitFor(() => expect(receivedBy(c.to)).toHaveLength(had + 1), { timeout: 4000, interval: 50 });
    });
    try {
      await erasure().erase(c.customerId, SYSTEM_ACTOR);
    } finally {
      hook.mockRestore();
    }
    expect(await sending).toBe('sent');
    expect(await erased(c.customerId)).toBe(true);
    expect((await row(c.id)).status).toBe('sent');
  });

  it('does not deadlock with a send whose message needs a row the erasure holds', async () => {
    const c = await queued();
    const template = t.app.get(MailTemplateRegistry).get('auth.customer_two_factor_enabled', 1)!;
    const render = template.render.bind(template);
    const locking = vi.spyOn(template, 'render').mockImplementationOnce(async (context) => {
      await context.tx.$queryRaw`SELECT id FROM customers WHERE id = ${c.customerId}::uuid FOR SHARE`;
      return render(context);
    });
    let sending: Promise<unknown> | undefined;
    const hook = vi.spyOn(erasureHooks, 'afterLocks').mockImplementationOnce(async () => {
      sending = attempt(c.id);
      await vi.waitFor(async () => {
        const [w] = await t.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        expect(w!.n).toBeGreaterThan(0);
      }, { timeout: 3000, interval: 50 });
    });
    const deadlocks = TRANSACTION_RETRIES.deadlock;
    try {
      await erasure().erase(c.customerId, SYSTEM_ACTOR);
      expect(await sending).toBe('sent');
    } finally {
      hook.mockRestore();
      locking.mockRestore();
    }
    expect(TRANSACTION_RETRIES.deadlock).toBe(deadlocks);
    expect(await erased(c.customerId)).toBe(true);
  });

  it('a send job that runs while an erasure holds the row is not lost when the erasure rolls back', async () => {
    const c = await queued();
    await dropJobs(c.id);
    const had = receivedBy(c.to).length;
    let meanwhile: unknown;
    const failing = vi.spyOn(t.app.get(ConsentService), 'withdrawForErasure').mockImplementationOnce(async () => {
      meanwhile = await attempt(c.id);
      throw new Error('boom');
    });
    try {
      await expect(erasure().erase(c.customerId, SYSTEM_ACTOR)).rejects.toThrow('boom');
    } finally {
      failing.mockRestore();
    }
    expect(meanwhile).toBe('noop');
    expect(await erased(c.customerId)).toBe(false);
    expect(await jobsOf(c.id)).toHaveLength(1);
    expect(await attempt(c.id)).toBe('sent');
    expect(await attempt(c.id)).toBe('noop');
    expect(receivedBy(c.to)).toHaveLength(had + 1);
  });

  it('an email that may have arrived is not recorded as never sent, after a later recorded failure either', async () => {
    const c = await queued();
    await t.prisma.outboundEmail.update({ where: { id: c.id }, data: { claimedUntil: new Date(Date.now() - 1000), attempts: 1 } });
    smtp.behaviour.down = true;
    await attempt(c.id);
    smtp.behaviour.down = false;
    await erasure().erase(c.customerId, SYSTEM_ACTOR);
    expect(await row(c.id)).toMatchObject({ status: 'failed', failureReason: 'smtp_unconfirmed' });
  });
});

describe('whose refusal a permanent reply is (task 24.13)', () => {
  const reasonFor = async (stage: 'MAIL FROM' | 'RCPT TO' | 'DATA' | 'end', reply: string) => {
    if (stage === 'end') smtp.behaviour.finalReply = reply;
    else smtp.behaviour.refuse = { command: stage, reply };
    const err = await sender.send({ from: 'a@example.test', to: 'b@example.test', subject: 's', text: 't' }).then(() => null, (e: { reason?: string }) => e);
    return err?.reason;
  };

  it.each([
    ['RCPT TO', '550 5.2.1 mailbox disabled', 'smtp_refused'],
    ['RCPT TO', '550 5.1.1 unknown user', 'smtp_refused'],
    ['DATA', '554 5.6.0 bad content', 'smtp_refused'],
    ['MAIL FROM', '550 5.7.1 sender domain not verified', 'smtp_setup'],
    ['MAIL FROM', '552 5.2.2 mailbox full', 'smtp_setup'],
    ['MAIL FROM', '550 5.1.1 unknown user', 'smtp_setup'],
    ['RCPT TO', '550 5.7.26 unauthenticated', 'smtp_setup'],
    ['RCPT TO', '535 5.7.8 bad credentials', 'smtp_setup'],
    ['RCPT TO', '550 5.4.5 daily sending quota exceeded', 'smtp_setup'],
  ] as const)('%s %s', async (stage, reply, reason) => {
    expect(await reasonFor(stage, reply)).toBe(reason);
  });

  const STAGES = ['MAIL FROM', 'RCPT TO', 'DATA', 'end'] as const;
  /** The reply as it is, and as Postfix words a refusal from its recipient stage, whoever it is really about. */
  const bothWays = (reply: string) => [reply, reply.replace(/^(\d{3} \d\.\d\.\d+) ?/, '$1 <b@example.test>: Recipient address rejected: ')];
  const cases = <S extends string>(stages: readonly S[], replies: readonly string[]) => stages.flatMap((stage) => replies.flatMap(bothWays).map((reply) => [stage, reply] as const));

  // 5.7.1 is ours whatever it says: a server words our refusals too many ways to tell them from the recipient's.
  const ANY_571 = [
    'Client host rejected: Access denied', 'Client host rejected: cannot find your hostname', 'Helo command rejected', 'Host rejected',
    'Access denied', 'Unauthorized', 'Not authorised', 'Not authorized', 'Authorization required', 'Invalid credentials', 'Invalid user credentials',
    'Please log in first', 'Client does not have permissions to submit to this server', 'Trial expired', 'Subscription expired', 'Payment overdue',
    'Insufficient credits', 'Service disabled', 'Throttled', 'no reverse DNS', 'PTR record missing', 'listed in RBL', 'TLS required',
    'Message rate exceeded', 'Too many messages today', 'Maximum number of recipients per day reached', 'Daily recipients exceeded',
    'recipient not authorized', 'API user not found', 'Sender address rejected: not owned by user', 'You are not allowed to send to this recipient',
    'User not local; relaying denied', 'Relaying denied', 'Unable to relay', 'Sender domain is not verified', 'Client was not authenticated',
    'Your account is suspended', 'Daily sending limit exceeded', 'Service unavailable, client host blocked using a blocklist', 'rejected by policy',
    'Delivery not authorised, message refused', 'recipient does not accept this message', 'The mailbox does not accept this kind of message',
    'No such user here', 'user unknown', 'something nobody has seen before', 'Rejected, see https://example.test/why?s=sender@our.example.test',
  ].map((text) => `550 5.7.1 ${text}`).concat('550 5.7.1', '550 5.7.1 <host.example.test[192.0.2.1]>: Client host rejected', '550 5.7.1 <mailbox@example.test>: Sender address rejected');

  it.each(cases(STAGES, ANY_571))('ours at %s: %s', async (stage, reply) => {
    expect(await reasonFor(stage, reply)).toBe('smtp_setup');
  });

  it('ours for any text at all after 5.7.1', () => {
    const words = ['recipient', 'mailbox', 'address', 'user', 'unknown', 'rejected', 'denied', 'refused', 'full', 'quota', 'exceeded', 'delivery', 'not', 'authorised', 'message', 'policy', '<b@example.test>:', 'Recipient address rejected:', ':', '5.2.2'];
    let seed = 24_13;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let i = 0; i < 2000; i += 1) {
      const response = `550 5.7.1 ${Array.from({ length: next(8) }, () => words[next(words.length)]).join(' ')}`;
      for (const command of ['MAIL FROM', 'RCPT TO', 'DATA']) expect(classifySmtpError({ responseCode: 550, command, response }), `${command} ${response}`).toBe('smtp_setup');
    }
  });

  // 5.2.2 is the recipient's only when the whole reply is a known full-mailbox sentence.
  const THEIR_MAILBOX = [
    'mailbox full', 'Mailbox is full', 'Inbox is full', 'Mailbox over quota', 'mailbox quota exceeded', 'The mailbox has exceeded storage',
    "The recipient's mailbox has exceeded storage limit", 'The email account that you tried to reach is over quota',
    'The email account that you tried to reach is over quota. Please direct the recipient to https://support.google.com/mail/?p=OverQuotaPerm d9443c01a7336 - gsmtp',
  ].map((text) => `552 5.2.2 ${text}`);
  const NOT_SHOWN_TO_BE_THEIRS = [
    'Daily message quota exceeded', 'Your account is over its monthly quota', 'Submission quota exceeded for this account', 'Monthly quota exceeded',
    'Message quota exceeded', 'Rate limit: quota exceeded', 'Account quota exceeded', 'Too many messages, quota exceeded', 'sending quota exceeded',
    'You are over quota', 'Your quota exceeded', 'Weekly quota exceeded', 'Quota of 500 per day exceeded', 'Hourly quota exceeded',
    'Outbound quota exceeded', 'Relay quota exceeded', 'Plan quota exceeded', 'Email quota exceeded', 'Trial quota exceeded',
    'Subscription over quota', 'Credit quota exceeded', 'Sender mailbox full', 'Your mailbox is full', 'Mailbox full, daily limit reached',
    'The email account that you tried to reach is disabled', 'mailbox unavailable', 'something nobody has seen before',
    'Disk full', 'Insufficient storage, mailbox out of space', 'quota exceeded', 'Over quota', 'Quota exceeded.',
    'Mailbox quota exceeded, 500 per hour', 'Mailbox full, retry tomorrow', 'Mailbox over quota for this SMTP login',
    'Authenticated mailbox is full', 'SMTP user mailbox over quota', 'Client mailbox full', 'From mailbox full', 'API key mailbox full',
    'Domain storage full', 'Tenant storage quota exceeded', 'Organisation storage is full', 'Licence storage exceeded', 'Customer mailbox full',
  ].map((text) => `552 5.2.2 ${text}`).concat('552 5.2.2');

  it.each(cases(['RCPT TO', 'DATA', 'end'] as const, THEIR_MAILBOX))("the recipient's at %s: %s", async (stage, reply) => {
    expect(await reasonFor(stage, reply)).toBe('smtp_refused');
  });
  it.each([...cases(STAGES, NOT_SHOWN_TO_BE_THEIRS), ...cases(['MAIL FROM'] as const, THEIR_MAILBOX)])('ours at %s: %s', async (stage, reply) => {
    expect(await reasonFor(stage, reply)).toBe('smtp_setup');
  });

  it('a booking email refused with a 5.7.1 worded as the recipient\'s stays queued, with its retry stored', async () => {
    const b = await requested();
    const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
    await dropJobs(id);
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: `550 5.7.1 <${b.to}>: Recipient address rejected: Throttled` };
    await attempt(id);
    expect(await row(id)).toMatchObject({ status: 'queued', attempts: 1, failureReason: 'smtp_setup' });
    expect((await row(id)).error).not.toContain(b.to);
    expect(await jobsOf(id)).toHaveLength(1);
  });

  it('a booking email that our own host restriction turns away stays queued, to be tried again', async () => {
    const b = await requested();
    const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
    await dropJobs(id);
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: '554 5.7.1 <host.example.test[192.0.2.1]>: Client host rejected: Access denied' };
    await attempt(id);
    expect(await row(id)).toMatchObject({ status: 'queued', failureReason: 'smtp_setup' });
    expect(await jobsOf(id)).toHaveLength(1);
  });

  it.each(['552 5.2.2 mailbox full', '552 5.2.2 Recipient address rejected: mailbox full'])(
    'an email refused with %s is not retried, and nothing about the address is logged', async (reply) => {
      const b = await requested();
      const { id } = await bookingEmail(b.reference, 'crm.booking_requested');
      await dropJobs(id);
      smtp.behaviour.refuse = { command: 'RCPT TO', reply: `${reply.slice(0, 9)} <${b.to}> ${reply.slice(10)}` };
      expect(await attempt(id)).toBe('failed');
      expect(await row(id)).toMatchObject({ status: 'failed', attempts: 1, failureReason: 'smtp_refused' });
      expect((await row(id)).error).not.toContain(b.to);
      expect(await jobsOf(id)).toHaveLength(0);
    });
});

describe('an impossible date given to the console order (task 24.13)', () => {
  const year = new Date().getFullYear() - 1;
  it.each([`${year}-02-30`, `${year}-04-31`, `${year}-02-30T00:00:00+10:00`, `${year}-06-10T24:00:00Z`, `${year}-13-01`])('refuses %s', async (since) => {
    const res = await run(['--since', since, '--dry-run']);
    expect(res.code, res.out).toBe(2);
  });
  it('takes the last day of a month, and says which zone a bare date means', async () => {
    expect((await run(['--since', `${year}-04-30`, '--dry-run'])).code).toBe(0);
    expect((await run([])).out).toContain('00:00 in Brisbane');
  });
});

describe('erasing a customer whose email is being sent', () => {
  const erasure = () => t.app.get(ErasureService);
  async function queued() {
    const c = await linkedCustomer(t);
    const { id } = await mail().enqueue({ to: c.client.email, templateKey: 'auth.customer_two_factor_enabled', templateVersion: 1, locale: 'en-AU', dedupeKey: `test:24.2:erase:${c.customerId}`, customerId: c.customerId });
    return { ...c, id, to: c.client.email };
  }

  it('waits for the send, and the record says it was sent', async () => {
    const c = await queued();
    const had = receivedBy(c.to).length;
    smtp.behaviour.acceptDelayMs = 3000;
    const sending = attempt(c.id);
    await vi.waitFor(() => expect(receivedBy(c.to)).toHaveLength(had + 1), { timeout: 15_000, interval: 50 });
    await erasure().erase(c.customerId, SYSTEM_ACTOR);
    expect(await sending).toBe('sent');
    const stored = await row(c.id);
    expect(stored.status).toBe('sent');
    expect(stored.to).toMatch(/@invalid$/);
  });

  it('gives up with a retryable error, changing nothing, when the send takes longer than it waits', async () => {
    const c = await queued();
    const patience = erasureHooks.mailWaitMs;
    erasureHooks.mailWaitMs = 100;
    try {
      const had = receivedBy(c.to).length;
      smtp.behaviour.acceptDelayMs = 3000;
      const sending = attempt(c.id);
      await vi.waitFor(() => expect(receivedBy(c.to)).toHaveLength(had + 1), { timeout: 15_000, interval: 50 });
      await expect(erasure().erase(c.customerId, SYSTEM_ACTOR)).rejects.toMatchObject({ status: 409, code: 'erasure_mail_in_flight' });
      expect((await t.prisma.customer.findUniqueOrThrow({ where: { id: c.customerId } })).anonymisedAt).toBeNull();
      expect(await sending).toBe('sent');
      expect((await row(c.id)).status).toBe('sent');
      await erasure().erase(c.customerId, SYSTEM_ACTOR);
    } finally {
      erasureHooks.mailWaitMs = patience;
    }
  });

  it('erased first, nothing is sent afterwards', async () => {
    const c = await queued();
    const had = receivedBy(c.to).length;
    await erasure().erase(c.customerId, SYSTEM_ACTOR);
    expect(await attempt(c.id)).toBe('noop');
    expect(receivedBy(c.to)).toHaveLength(had);
    expect(await row(c.id)).toMatchObject({ status: 'suppressed', error: 'recipient_erased' });
  });

  it('a claim left by a run that died is not recorded as never sent', async () => {
    const c = await queued();
    await t.prisma.outboundEmail.update({ where: { id: c.id }, data: { claimedUntil: new Date(Date.now() - 1000), attempts: 1 } });
    await erasure().erase(c.customerId, SYSTEM_ACTOR);
    expect(await row(c.id)).toMatchObject({ status: 'failed', failureReason: 'smtp_unconfirmed', claimedUntil: null });
  });
});

describe('what a 5xx on the recipient or the message is about', () => {
  const reasonFor = async (behaviour: FakeSmtp['behaviour']) => {
    Object.assign(smtp.behaviour, behaviour);
    const err = await sender.send({ from: 'a@example.test', to: 'b@example.test', subject: 's', text: 't' }).then(() => null, (e: { reason?: string }) => e);
    return err?.reason;
  };

  it.each(['550 5.7.1 sender domain not verified', '552 5.2.2 quota exceeded', '550 5.5.3 too many', '550 5.4.5 daily sending quota exceeded', '553 5.1.7 bad sender address', '550-5.7.26 unauthenticated\r\n550 5.7.26 see policy'])(
    'our account: %s', async (reply) => {
      expect(await reasonFor({ refuse: { command: 'RCPT TO', reply } })).toBe('smtp_setup');
    });
  it.each(['550 5.1.1 unknown user', '550 no such user', '554 5.6.0 bad content'])('this message: %s', async (reply) => {
    expect(await reasonFor({ refuse: { command: 'RCPT TO', reply } })).toBe('smtp_refused');
  });
  it('the same at the end of the message', async () => {
    expect(await reasonFor({ finalReply: '554 5.7.0 rejected by policy' })).toBe('smtp_setup');
  });
});

describe('a bare date given to the console order', () => {
  it('starts that day in the business time zone', async () => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date(Date.now() - 86_400_000));
    const res = await run(['--since', day, '--dry-run']);
    expect(res.code).toBe(0);
    expect(res.out).toContain(`Emails failed since ${new Date(`${day}T00:00:00+10:00`).toISOString()}`);
  });
});

it('every registered email template says what may happen to it when it cannot go out at once', () => {
  const templates = t.app.get(MailTemplateRegistry).all();
  expect(templates.length).toBeGreaterThan(20);
  expect(templates.filter((x) => !x.delivery).map((x) => x.key)).toEqual([]);
});

describe('mail discarded after a restore (task 24.4)', () => {
  const discard = () => discardQueuedMail(t.app.get(PrismaService), t.app.get(AuditService), { before: new Date(Date.now() + 1000), kinds: ['auth.magic_link'], apply: true });

  it('an email waiting for its retry is discarded, and neither the retry, "send again" nor the console order sends it', async () => {
    const { id, to } = await signInLink();
    smtp.behaviour.down = true;
    await attempt(id);
    smtp.behaviour.down = false;
    expect(await row(id)).toMatchObject({ status: 'queued', attempts: 1 });
    expect((await discard()).total).toBeGreaterThan(0);
    const discarded = { status: 'suppressed', error: DISCARDED_AFTER_RESTORE, claimedUntil: null };
    expect(await row(id)).toMatchObject(discarded);
    expect(await attempt(id)).toBe('noop');
    expect((await mailStaff.post(`/admin/mail/${id}/resend`, {})).body.result).toBe('not_failed');
    await run(['mail:retry-failed', '--since', since(), '--kind', 'auth.magic_link']);
    expect(await row(id)).toMatchObject(discarded);
    expect(receivedBy(to)).toEqual([]);
  });

  it('leaves an email with a live claim, which may be on its way out, until the claim has lapsed', async () => {
    const { id } = await signInLink();
    await t.prisma.outboundEmail.update({ where: { id }, data: { claimedUntil: new Date(Date.now() + 60_000) } });
    expect((await discard()).beingSent).toBe(1);
    expect((await row(id)).status).toBe('queued');
    await t.prisma.outboundEmail.update({ where: { id }, data: { claimedUntil: new Date(Date.now() - 1000) } });
    expect((await discard()).beingSent).toBe(0);
    expect(await row(id)).toMatchObject({ status: 'suppressed', error: DISCARDED_AFTER_RESTORE });
  });
});

describe('a database restored without restore.sh (task 24.13)', () => {
  it('takes the cut-off the discard order audited: older failed mail needs the confirmation', async () => {
    const old = await signInLink();
    smtp.behaviour.refuse = { command: 'RCPT TO', reply: '550 5.1.1 unknown user' };
    expect(await attempt(old.id)).toBe('failed');
    delete smtp.behaviour.refuse;
    await signInLink();
    const cutOff = new Date().toISOString();
    const lines: string[] = [];
    expect(await runCli(['mail:discard-queued', '--before', cutOff, '--restored-at', cutOff, '--kind', 'auth.magic_link', '--i-have-checked-the-time', '--apply'], (l) => lines.push(l))).toBe(0);
    expect((await mailStaff.post(`/admin/mail/${old.id}/resend`, {})).body.result).toBe('before_restore');
    expect((await row(old.id)).status).toBe('failed');
    expect((await mailStaff.post(`/admin/mail/${old.id}/resend`, { confirmBeforeRestore: true })).body.result).toBe('queued');
  });
});
