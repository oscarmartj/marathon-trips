import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/platform/config/config';
import { emailHash } from '../src/platform/crypto/hmac';
import { PrismaService } from '../src/platform/database/prisma.service';
import { MailService } from '../src/platform/mail/mail.service';
import { MAIL_SENDER, type MailMessage, type MailSender } from '../src/platform/mail/mail-sender';
import { MailTemplateRegistry } from '../src/platform/mail/templates';

/**
 * Task 24.7. With no argument: sends one marketing email through the mail service to a fresh example.test address, with a
 * sender that only records it, and prints { email, headers }. With `--state <email>`: prints { scope } of that address in
 * the suppression list. Refuses to run outside test and ci.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (config.APP_ENV !== 'test' && config.APP_ENV !== 'ci') throw new Error('e2e-marketing-mail runs only with APP_ENV=test or ci');
  process.env.JOBS_WORKERS = 'off';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const prisma = app.get(PrismaService);
    const i = process.argv.indexOf('--state');
    if (i >= 0) {
      const row = await prisma.emailSuppression.findUnique({ where: { emailHash: emailHash(config.EMAIL_HASH_KEY, process.argv[i + 1]!) } });
      process.stdout.write(JSON.stringify({ scope: row?.scope ?? null }));
      return;
    }
    const sent: MailMessage[] = [];
    const sender = app.get<MailSender>(MAIL_SENDER);
    sender.send = async (m) => {
      sent.push(m);
      return { providerMessageId: 'e2e' };
    };
    app.get(MailTemplateRegistry).register({ key: 'e2e.one_click', version: 1, render: async () => ({ subject: 'e2e', text: 'e2e' }) });
    const mail = app.get(MailService);
    const email = `e2e-unsubscribe-${randomUUID()}@example.test`;
    const queued = await prisma.$transaction((tx) => mail.enqueue({ to: email, templateKey: 'e2e.one_click', templateVersion: 1, locale: 'en-AU', dedupeKey: `e2e:${randomUUID()}`, category: 'marketing' }, tx));
    if ((await mail.processSend(queued.id)) !== 'sent') throw new Error('the email was not sent');
    process.stdout.write(JSON.stringify({ email, headers: sent[0]!.headers }));
  } finally {
    await app.close();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'e2e-marketing-mail failed');
  process.exit(1);
});
