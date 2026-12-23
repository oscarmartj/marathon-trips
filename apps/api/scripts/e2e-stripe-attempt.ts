import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { loadConfig } from '../src/platform/config/config';

/**
 * Task 20.3 (plan docs/plans/20.3-stripe-embedded.md, section 16, point 8): the end-to-end test of Stripe's embedded page
 * needs a live card attempt of a Stripe account that asked to be embedded, but the API must never reach Stripe (no keys,
 * no network to it in a test). So this makes, for one approved booking:
 *   - a Stripe account row that can never call Stripe: paused (routing never picks it), its switch on, and credentials
 *     that do not decrypt (any call through the gateway fails before the network);
 *   - a live attempt `created` with presentation `embedded`, as checkout would have made it.
 * The page's server render reads the payment plan from the API as usual; the test replaces Stripe.js and the browser's
 * read of the mount (page.route), so nothing of Stripe is ever asked. Prints { paymentId, accountId }. Not an HTTP route;
 * refuses to run outside test and ci.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (config.APP_ENV !== 'test' && config.APP_ENV !== 'ci') throw new Error('e2e-stripe-attempt runs only with APP_ENV=test or ci');
  const i = process.argv.indexOf('--reference');
  const reference = i >= 0 ? process.argv[i + 1] : undefined;
  if (!reference || !/^MT-[0-9A-Z]{6}$/.test(reference)) throw new Error('--reference MT-XXXXXX is required');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
  try {
    const booking = await prisma.booking.findUniqueOrThrow({ where: { reference }, select: { id: true, status: true, currency: true, customerId: true } });
    if (booking.status !== 'approved') throw new Error('the booking must be approved');
    const item = await prisma.paymentScheduleItem.findFirstOrThrow({ where: { bookingId: booking.id, state: 'active' }, orderBy: { sequence: 'asc' }, select: { id: true, amountMinor: true } });
    const result = await prisma.$transaction(async (tx) => {
      const account = await tx.providerAccount.create({
        data: {
          adapterKey: 'stripe', displayName: `E2E Stripe embedded ${reference}`, mode: 'test', status: 'paused', pauseReasonCode: 'staff', embeddedCheckout: true,
          credentialsCiphertext: 'e2e-not-decryptable', credentialsKeyVersion: 1, webhookSecretCiphertext: null, webhookKeyVersion: null,
          webhookPathTokenHash: randomBytes(32).toString('hex'), lastConnectionTestResult: 'ok', lastConnectionTestAt: new Date(),
        },
        select: { id: true },
      });
      const payment = await tx.payment.create({
        data: {
          bookingId: booking.id, currency: booking.currency, origin: 'collection', attemptNumber: 1, targetScheduleItemId: item.id, payerCustomerId: booking.customerId,
          providerAccountId: account.id, mode: 'test', adapterKey: 'stripe', method: 'card', amountMinor: item.amountMinor, status: 'created', liveBookingId: booking.id,
          idempotencyKey: `booking:${booking.id}:attempt:1`, pendingExpiresAt: new Date(Date.now() + 60 * 60_000), presentation: 'embedded',
        },
        select: { id: true },
      });
      return { paymentId: payment.id, accountId: account.id };
    });
    process.stdout.write(JSON.stringify(result));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'e2e-stripe-attempt failed');
  process.exit(1);
});
