import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { loadConfig } from '../src/platform/config/config';
import { SecretBox } from '../src/platform/crypto/secret-box';
import { SIMULATOR_SIGNATURE_HEADER, signSimulator } from '../src/modules/payments/adapters/simulator/simulator';
import { webhookSecretAad } from '../src/modules/payments/core/gateway';
import { WEBHOOK_PATH_PREFIX, webhookPathTokenHash } from '../src/modules/payments/core/webhooks.service';

/**
 * Sends one webhook event to a simulator account, as the simulated gateway would, so an end-to-end test can see the
 * setup assistant's "signed webhook event received" step (task 13.1b). The account is found by the webhook address the
 * panel showed once; the event is signed with that account's own secret, or with a wrong one (`--bad-signature`), and
 * posted over HTTP to the running API like any delivery. Prints only { status }: never the secret.
 * Not an HTTP route; refuses to run outside test and ci, and for any account that is not a test-mode simulator account.
 * Usage: tsx scripts/e2e-simulator-event.ts <webhook address> [--bad-signature]
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (config.APP_ENV !== 'test' && config.APP_ENV !== 'ci') throw new Error('e2e-simulator-event runs only with APP_ENV=test or ci');
  const token = /\/payments\/webhooks\/([A-Za-z0-9_-]{43})$/.exec(process.argv[2] ?? '')?.[1];
  if (!token) throw new Error('give the webhook address the panel showed');
  const bad = process.argv.includes('--bad-signature');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
  try {
    const row = await prisma.providerAccount.findUnique({
      where: { webhookPathTokenHash: webhookPathTokenHash(config.AUTH_HMAC_KEY, token) },
      select: { id: true, adapterKey: true, mode: true, webhookSecretCiphertext: true, webhookKeyVersion: true },
    });
    if (!row || row.adapterKey !== 'simulator' || row.mode !== 'test' || !row.webhookSecretCiphertext || row.webhookKeyVersion === null) throw new Error('not a test-mode simulator account');
    const box = new SecretBox(config.APP_ENCRYPTION_KEY, config.APP_ENCRYPTION_KEY_VERSION);
    const secret = bad ? randomBytes(32).toString('hex') : box.decrypt(row.webhookSecretCiphertext, row.webhookKeyVersion, webhookSecretAad(row.id));
    const body = Buffer.from(JSON.stringify({
      id: `sim_evt_${randomBytes(10).toString('hex')}`,
      type: 'payment.updated',
      created: Math.floor(Date.now() / 1000),
      data: { ref: `sim_e2e_${randomBytes(6).toString('hex')}`, status: 'pending', amountMinor: '100', currency: 'AUD' },
    }));
    const res = await fetch(`http://localhost:${config.API_PORT}${WEBHOOK_PATH_PREFIX}/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SIMULATOR_SIGNATURE_HEADER]: signSimulator(secret, body, new Date()) },
      body,
    });
    process.stdout.write(JSON.stringify({ status: res.status }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'e2e-simulator-event failed');
  process.exit(1);
});
