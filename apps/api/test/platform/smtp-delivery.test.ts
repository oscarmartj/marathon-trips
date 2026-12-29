import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../src/app.module';
import { MAIL_SENDER, MailSender } from '../../src/platform/mail/mail-sender';
import { MailService } from '../../src/platform/mail/mail.service';
import { SmtpMailSender, SmtpSecurity } from '../../src/platform/mail/smtp-mail-sender';
import { MailTemplateRegistry } from '../../src/platform/mail/templates';
import { FakeSmtp, FakeSmtpOptions, TestCertificate, makeTestCertificate, startFakeSmtp } from '../support/fake-smtp';
import { Platform, makePlatform, newId } from '../support/platform';

const AUTH = { user: 'mailer@example.test', password: 'correct-horse-battery-staple' };
const message = { from: 'Tabiso Run <no-reply@example.test>', to: 'guest@example.test', subject: 'Hi', text: 'Body text' };

let certificate: TestCertificate;
let server: FakeSmtp | undefined;
let sender: SmtpMailSender | undefined;
beforeAll(() => { certificate = makeTestCertificate(); });
afterEach(async () => {
  sender?.close();
  await server?.close();
  sender = undefined;
  server = undefined;
  vi.unstubAllEnvs();
});

/** A strict provider: TLS in the given mode and a password. The sender trusts the test certificate unless told not to. */
async function start(mode: 'starttls' | 'implicit', security: Partial<SmtpSecurity> = {}, options: FakeSmtpOptions = {}) {
  server = await startFakeSmtp({ tls: { mode, certificate }, auth: AUTH, ...options });
  sender = new SmtpMailSender('127.0.0.1', server.port, { tls: mode, ...AUTH, ca: certificate.cert, ...security });
  return { server, sender };
}
const sendError = (s: MailSender) => s.send(message).then(() => null, (e: unknown) => e as Error & { code?: string });
const verbs = (s: FakeSmtp) => s.commands.map((c) => c.line.split(' ')[0]!.toUpperCase());

describe('SMTP delivery to a server that requires TLS and a password (task 21.2)', () => {
  it.each(['starttls', 'implicit'] as const)('%s: correct credentials deliver, over TLS and signed in', async (mode) => {
    const t = await start(mode);
    await t.sender.send(message);
    expect(t.server.received).toHaveLength(1);
    expect(t.server.received[0]).toMatchObject({ encrypted: true, user: AUTH.user });
    // Nothing but the greeting and the upgrade request travels in plain text.
    expect(t.server.commands.filter((c) => !c.encrypted).map((c) => c.line.split(' ')[0])).toEqual(mode === 'starttls' ? ['EHLO', 'STARTTLS'] : []);
  });

  it.each(['starttls', 'implicit'] as const)('%s: a wrong password fails with a fixed code that quotes neither it nor the recipient', async (mode) => {
    const t = await start(mode, { password: 'not-the-password' });
    const err = await sendError(t.sender);
    expect(err).toMatchObject({ code: 'smtp_send_failed' });
    expect(`${err!.message} ${err!.stack} ${JSON.stringify(err)}`).not.toMatch(/not-the-password|guest@/);
    expect(verbs(t.server)).toContain('AUTH');
    expect(t.server.received).toHaveLength(0);
  });

  it('starttls required: a server that does not offer it gets neither the password nor the message', async () => {
    server = await startFakeSmtp({ auth: AUTH });
    sender = new SmtpMailSender('127.0.0.1', server.port, { tls: 'starttls', ...AUTH });
    expect(await sendError(sender)).toMatchObject({ code: 'smtp_send_failed' });
    expect(verbs(server)).not.toContain('AUTH');
    expect(verbs(server)).not.toContain('MAIL');
    expect(server.received).toHaveLength(0);
  });

  it('starttls required: the same holds without credentials, against a server that would take plain mail', async () => {
    server = await startFakeSmtp();
    sender = new SmtpMailSender('127.0.0.1', server.port, { tls: 'starttls' });
    expect(await sendError(sender)).toMatchObject({ code: 'smtp_send_failed' });
    expect(verbs(server)).not.toContain('MAIL');
  });

  it.each(['starttls', 'implicit'] as const)('%s: an untrusted certificate is refused, even with NODE_TLS_REJECT_UNAUTHORIZED=0', async (mode) => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    const t = await start(mode, { ca: undefined });
    expect(await sendError(t.sender)).toMatchObject({ code: 'smtp_send_failed' });
    expect(verbs(t.server)).not.toContain('AUTH');
    expect(t.server.received).toHaveLength(0);
  });

  it('with a password set, a server that offers no sign-in gets no unauthenticated mail', async () => {
    const t = await start('implicit', {}, { auth: undefined });
    expect(await sendError(t.sender)).toMatchObject({ code: 'smtp_send_failed' });
    expect(t.server.received).toHaveLength(0);
  });

  it('plain mode still delivers to the development mail catcher', async () => {
    server = await startFakeSmtp();
    sender = new SmtpMailSender('127.0.0.1', server.port, { tls: 'none' });
    await sender.send(message);
    expect(server.received[0]).toMatchObject({ encrypted: false, user: null });
  });

  it('the sender the API builds takes its TLS mode from the environment', async () => {
    server = await startFakeSmtp();
    vi.stubEnv('SMTP_HOST', '127.0.0.1');
    vi.stubEnv('SMTP_PORT', String(server.port));
    vi.stubEnv('SMTP_TLS', 'starttls');
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    try {
      expect(await sendError(mod.get<MailSender>(MAIL_SENDER))).toMatchObject({ code: 'smtp_send_failed' });
      expect(server.received).toHaveLength(0);
    } finally {
      await mod.close();
    }
  }, 60_000);
});

describe('the sender the API builds signs in with the configured credentials (task 21.2)', () => {
  // The module passes no certificate authority of its own, so the test certificate is trusted process-wide, here only.
  const trusted = getCACertificates('default');
  beforeAll(() => { setDefaultCACertificates([...trusted, certificate.cert]); });
  afterAll(() => { setDefaultCACertificates(trusted); });

  it.each(['starttls', 'implicit'] as const)('%s: SMTP_USER and SMTP_PASSWORD reach a server that requires them', async (mode) => {
    server = await startFakeSmtp({ tls: { mode, certificate }, auth: AUTH });
    for (const [name, value] of Object.entries({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.port), SMTP_TLS: mode, SMTP_USER: AUTH.user, SMTP_PASSWORD: AUTH.password })) vi.stubEnv(name, value);
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    try {
      await mod.get<MailSender>(MAIL_SENDER).send(message);
    } finally {
      await mod.close();
    }
    const signIn = server.commands.find((c) => c.line.startsWith('AUTH PLAIN '))!;
    expect(Buffer.from(signIn.line.slice(11), 'base64').toString('utf8').split('\0').slice(1)).toEqual([AUTH.user, AUTH.password]);
    expect(server.received[0]).toMatchObject({ encrypted: true, user: AUTH.user });
  }, 60_000);
});

describe('the mail row after a send through an authenticated server (task 21.2)', () => {
  let p: Platform;
  const dedupe = () => `test-smtp:${newId()}`;
  beforeAll(async () => { p = await makePlatform(); });
  afterAll(async () => {
    await p.prisma.$executeRawUnsafe(`DELETE FROM pgboss.job WHERE name = 'mail.send' AND singleton_key IN (SELECT id::text FROM outbound_emails WHERE "dedupeKey" LIKE 'test-smtp:%')`);
    await p.prisma.outboundEmail.deleteMany({ where: { dedupeKey: { startsWith: 'test-smtp:' } } });
    await p.close();
  });

  async function deliver(password: string) {
    const t = await start('starttls', { password });
    const templates = new MailTemplateRegistry();
    templates.register({ key: 'test-smtp', version: 1, render: async () => ({ subject: 'Welcome', text: 'Body' }) });
    const mail = new MailService(p.prisma, p.config, p.jobs, t.sender, templates);
    const { id } = await mail.enqueue({ to: 'guest@example.test', templateKey: 'test-smtp', templateVersion: 1, locale: 'en-AU', dedupeKey: dedupe() });
    const outcome = await mail.processSend(id).catch(() => 'retry');
    return { outcome, row: await p.prisma.outboundEmail.findUniqueOrThrow({ where: { id } }), server: t.server };
  }

  it('correct credentials: sent', async () => {
    const { outcome, row, server: smtp } = await deliver(AUTH.password);
    expect(outcome).toBe('sent');
    expect(row).toMatchObject({ status: 'sent', error: null });
    expect(smtp.received).toHaveLength(1);
  });

  it('wrong credentials: the row records the failure code and the password appears neither there nor in the log', async () => {
    const written: string[] = [];
    const spies = [process.stdout, process.stderr].map((s) => vi.spyOn(s, 'write').mockImplementation((chunk) => { written.push(String(chunk)); return true; }));
    try {
      const { outcome, row, server: smtp } = await deliver('wrong-secret-value');
      expect(outcome).toBe('retry');
      expect(verbs(smtp)).toContain('AUTH');
      expect(row).toMatchObject({ status: 'queued', attempts: 1, error: 'smtp_send_failed: The mail server could not accept the message' });
      expect(JSON.stringify(row)).not.toContain('wrong-secret-value');
      expect(smtp.received).toHaveLength(0);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(written.join('')).not.toContain('wrong-secret-value');
  });
});
