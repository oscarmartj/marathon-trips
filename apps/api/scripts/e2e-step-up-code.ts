import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { stepUpCodeHash } from '../src/platform/auth/customer-security-mail';
import { loadConfig } from '../src/platform/config/config';

/**
 * Task 10.3: an end-to-end test cannot read the mailbox, so this sets a known code on the latest pending step-up code
 * of an address made by e2e-customer.ts, after making sure its email will not be rendered later (which would mint
 * another code). Prints the code. Not an HTTP route; refuses to run outside test and ci.
 * `--age-step-ups` instead makes the step-ups of that address's sessions 20 minutes old, so a test can see the prompt again.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (config.APP_ENV !== 'test' && config.APP_ENV !== 'ci') throw new Error('e2e-step-up-code runs only with APP_ENV=test or ci');
  const i = process.argv.indexOf('--email');
  const email = i >= 0 ? process.argv[i + 1] : undefined;
  if (!email || !/^e2e-customer-[a-z0-9-]+@example\.test$/.test(email)) throw new Error('--email takes an address e2e-customer.ts made');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
  try {
    if (process.argv.includes('--age-step-ups')) {
      const user = await prisma.user.findUniqueOrThrow({ where: { kind_email: { kind: 'customer', email } }, select: { id: true } });
      const old = new Date(Date.now() - 20 * 60_000);
      const r = await prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { mfaVerifiedAt: old, emailStepUpAt: old } });
      process.stdout.write(JSON.stringify({ aged: String(r.count) }));
      return;
    }
    const token = await prisma.loginToken.findFirst({ where: { email, purpose: 'customer_step_up', consumedAt: null }, orderBy: { createdAt: 'desc' }, select: { id: true } });
    if (!token) throw new Error('no pending step-up code for that address');
    // Waits for a send in progress (row lock), then keeps a queued email from ever rendering.
    await prisma.$executeRaw`UPDATE outbound_emails SET status = 'suppressed', error = 'e2e' WHERE "relatedEntityId" = ${token.id}::uuid AND status = 'queued'`;
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await prisma.loginToken.update({ where: { id: token.id }, data: { tokenHash: stepUpCodeHash(config.AUTH_HMAC_KEY, token.id, code), expiresAt: new Date(Date.now() + 10 * 60_000) } });
    process.stdout.write(JSON.stringify({ code }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'e2e-step-up-code failed');
  process.exit(1);
});
