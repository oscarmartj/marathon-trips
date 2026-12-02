import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/platform/database/prisma.service';
import { EventsService } from '../src/platform/events/events.service';
import { AUTOMATIONS_CONSUMER } from '../src/modules/automations';
import { AutomationEngine } from '../src/modules/automations/engine';
import { MAIL_SENDER, type MailMessage, type MailSender } from '../src/platform/mail/mail-sender';
import { MailService } from '../src/platform/mail/mail.service';

/**
 * Task 5.7 (rehearsal). Lets an end-to-end test do what the background workers do when they are off, without a mailbox:
 * delivers the events recorded so far (the opening notice consumer only), then sends the queued emails of the given addresses through the
 * real mail service with a sender that only captures. Prints { sent: [{ to, subject, token? }], queued: [{ to, templateKey, status }] }
 * as JSON. `token` is the value after `#token=` in the body, so the test can open the confirm page. Nothing leaves the
 * process. Not an HTTP route; refuses to run outside test and ci. Usage: tsx scripts/e2e-mail.ts a@example.test [b@example.test ...]
 *
 * Task 12.2: `--rule <id>` also delivers the recorded events to the automations consumer and runs the pending runs of
 * that one rule (no other rule's runs), as the background workers would. `--key <custom.key>` adds `byKey`: every email
 * of that template key, whatever its address, so a test can check nobody else got one.
 */
class Capture implements MailSender {
  readonly sent: MailMessage[] = [];
  async send(m: MailMessage): Promise<{ providerMessageId: string }> {
    this.sent.push(m);
    return { providerMessageId: `e2e-${this.sent.length}` };
  }
}

async function main(): Promise<void> {
  const env = process.env.APP_ENV;
  if (env !== 'test' && env !== 'ci') throw new Error('e2e-mail runs only with APP_ENV=test or ci');
  process.env.JOBS_WORKERS = 'off';
  const args = process.argv.slice(2);
  const option = (name: string): string | undefined => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const ruleId = option('--rule');
  const key = option('--key');
  if (ruleId !== undefined && !/^[0-9a-f-]{36}$/.test(ruleId)) throw new Error('--rule takes an automation id');
  if (key !== undefined && !/^custom\.[a-z0-9_]+$/.test(key)) throw new Error('--key takes a custom template key');
  const addresses = args.map((a) => a.toLowerCase());
  if (addresses.length === 0 || addresses.some((a) => !/^[^@\s]+@example\.test$/.test(a))) throw new Error('give addresses ending in @example.test');
  const capture = new Capture();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(MAIL_SENDER).useValue(capture).compile();
  const app = mod.createNestApplication({ logger: ['error'] });
  await app.init();
  try {
    const prisma = app.get(PrismaService);
    const events = app.get(EventsService);
    await events.dispatchPending(500);
    const pending = await prisma.eventDelivery.findMany({ where: { status: 'pending', consumer: 'alerts.notify_open' }, select: { id: true } });
    for (const d of pending) await events.processDelivery(d.id);
    if (ruleId) {
      const auto = await prisma.eventDelivery.findMany({ where: { status: 'pending', consumer: AUTOMATIONS_CONSUMER }, select: { id: true } });
      for (const d of auto) await events.processDelivery(d.id);
      const engine = app.get(AutomationEngine);
      const runs = await prisma.automationRun.findMany({ where: { ruleId, status: 'pending' }, orderBy: { startedAt: 'asc' }, select: { id: true } });
      for (const r of runs) await engine.processRun(r.id);
    }
    const mail = app.get(MailService);
    const rows = await prisma.outboundEmail.findMany({ where: { to: { in: addresses } }, orderBy: { createdAt: 'asc' }, select: { id: true, to: true, templateKey: true, status: true } });
    for (const r of rows) if (r.status === 'queued') await mail.processSend(r.id);
    const after = await prisma.outboundEmail.findMany({ where: { to: { in: addresses } }, orderBy: { createdAt: 'asc' }, select: { to: true, templateKey: true, status: true } });
    const sent = capture.sent.filter((m) => addresses.includes(m.to.toLowerCase())).map((m) => ({ to: m.to, subject: m.subject, token: /#token=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1] ?? null }));
    const byKey = key ? await prisma.outboundEmail.findMany({ where: { templateKey: key }, orderBy: { createdAt: 'asc' }, select: { to: true, status: true } }) : undefined;
    process.stdout.write(JSON.stringify({ sent, queued: after, ...(byKey ? { byKey } : {}) }));
  } finally {
    await app.close();
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : 'e2e-mail failed');
    process.exit(1);
  },
);
