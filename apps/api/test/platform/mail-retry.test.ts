// Task 24.2: an outage of the mail provider must not lose emails. Real API flows, the real mail service and the real SMTP
// sender, against a fake SMTP server that can be told to fail. Workers are off: the send step is run by hand.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../src/cli';
import { EventsService } from '../../src/platform/events/events.service';
import { MailService } from '../../src/platform/mail/mail.service';
import { SmtpMailSender } from '../../src/platform/mail/smtp-mail-sender';
import { MailTemplateRegistry } from '../../src/platform/mail/templates';
import { STATE_HEADERS, TestApp, makeApp, uniqueEmail } from '../support/auth';
import { cleanBookingEvents, customerClient, requestBody } from '../support/bookings';
import { closeCatalogue, staffClient } from '../support/catalogue';
import { crmStaff, linkedCustomer, makeQuote, sendQuote } from '../support/crm';
import { FakeSmtp, startFakeSmtp } from '../support/fake-smtp';
import { approvedBooking, cleanPayments, ensureTerms, onlyAccount, payingCustomer, paymentsStaff, simulatorAccount } from '../support/payments';
import { pricedWorld } from '../support/pricing';
import { cancelHolder, joinList, soldOutWorld } from '../support/waitlist';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const PERMISSION = 'platform.mail.resend';
let smtp: FakeSmtp;
let sender: SmtpMailSender;
let t: TestApp;
let admin: Awaited<ReturnType<typeof crmStaff>>;
let mailStaff: Awaited<ReturnType<typeof staffClient>>;

beforeAll(async () => {
  smtp = await startFakeSmtp();
  sender = new SmtpMailSender('127.0.0.1', smtp.port);
  // The sign-in helpers read the captured messages, so what the SMTP server took is kept there too.
  t = await makeApp({}, {
    sender: {
      send: async (m) => {
        const taken = await sender.send(m);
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
  await smtp.close();
});
beforeEach(() => {
  smtp.behaviour.down = false;
  delete smtp.behaviour.refuse;
  delete smtp.behaviour.acceptDelayMs;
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
    expect(await row(id)).toMatchObject({ status: 'expired', failureReason: 'stale' });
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

describe('mail:retry-failed', () => {
  const run = async (args: string[]) => {
    const lines: string[] = [];
    const code = await runCli(['mail:retry-failed', ...args], (l) => lines.push(l));
    return { code, out: lines.join('\n') };
  };
  const since = () => new Date(Date.now() - 3_600_000).toISOString();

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

it('every registered email template says what may happen to it when it cannot go out at once', () => {
  const templates = t.app.get(MailTemplateRegistry).all();
  expect(templates.length).toBeGreaterThan(20);
  expect(templates.filter((x) => !x.delivery).map((x) => x.key)).toEqual([]);
});
