import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { appEnvSchema, emailSchema } from '@mt/shared';
import { AppModule } from './app.module';
import { OWNER_ROLE } from './platform/access/access.service';
import { SYSTEM_ACTOR, AuditService } from './platform/audit/audit.service';
import { StaffAuthService } from './platform/auth/staff-auth.service';
import { loadConfig } from './platform/config/config';
import { PrismaService } from './platform/database/prisma.service';
import { FLAGS } from './platform/flags/flag-registry';
import { FlagsAdminService } from './platform/flags/flags-admin.service';
import { FeatureFlagService } from './platform/flags/flags.service';
import { claimsReport } from './modules/catalogue';
import { ProviderAccountsService } from './modules/payments';
import { CardSessionsService } from './modules/payments/core/card-sessions/card-sessions.service';
import { TEST_ADAPTER_ENVS } from './modules/payments/core/gateway';
import { STRIPE_TEST_KEY, STRIPE_WEBHOOK_SECRET } from './modules/payments/core/accounts.service';
import { AppError, safeError } from './platform/errors/safe-error';
import { BulkOutcome, MailAdminService } from './platform/mail/mail-admin.service';

/**
 * Console commands for the people who run the server (plan 4.2): the first owner is created here, and an owner who lost
 * their phone and recovery codes is reset here. There is no recovery by email. Each prints a one-time set-up link.
 *
 *   pnpm api:cli staff:create --email someone@example.com [--owner]
 *   pnpm api:cli staff:reset --email someone@example.com
 *   pnpm api:cli maintenance:on | maintenance:off | maintenance:status
 *   pnpm api:cli payments:simulator-account [--name <display name>]
 *   pnpm api:cli payments:manual-account [--name <display name>]
 *   STRIPE_TEST_SECRET_KEY=… STRIPE_TEST_WEBHOOK_SECRET=… pnpm api:cli payments:stripe-test-account [--name <display name>]
 *   pnpm api:cli payments:card-session-bind --ref cs_… --transaction <eWAY transaction id>
 *   pnpm api:cli privacy:erasures-list > erasures.json
 *   pnpm api:cli privacy:erasures-reapply erasures.json
 *   pnpm api:cli customer:2fa-reset --email someone@example.com [--cancel]
 *   pnpm api:cli media:rebuild [--race <race id>]
 *   pnpm api:cli media:retirements-list > media-retirements.json
 *   pnpm api:cli media:retirements-reapply media-retirements.json
 *   pnpm api:cli media:takedown --image <image id> --reason "<complaint>"
 *   pnpm api:cli claims:report
 *   pnpm api:cli mail:retry-failed --since <date or date and time> [--dry-run] [--kind <kind>]...
 *
 * The media commands (task 15.2a) belong to a restore (docs/deploy/guide.md): the public image area is derived data, so
 * after a restore run media:retirements-reapply with the list kept beside the server files, then media:rebuild.
 *
 * customer:2fa-reset (task 10.3) never removes anything at once: it schedules the removal of a customer's two-step
 * verification in 7 days, emails the account, and a sign-in with the second factor cancels it. Nothing in the mailbox
 * proves who someone is (plan section 7).
 *
 * claims:report (task 22.5) only reads: it lists the stored texts that say "official", "accredited" or "guaranteed" where
 * that claim is not switched on, so that staff can correct them. The website already leaves them out.
 *
 * mail:retry-failed (task 24.2) sends again what failed since then, after a mail outage, with the same checks as the panel's
 * "send again". It prints counts by kind and reason, never an address, and is audited as "system". It leaves to staff what
 * the mail server refused, what may already have arrived, and the kinds nobody can classify unless named with --kind.
 *
 * The maintenance commands exist for the moment nobody can sign in to the panel (task 8.6); they are audited as "system".
 */
export async function runCli(argv: string[], print: (line: string) => void = console.log): Promise<number> {
  const [command, ...rest] = argv;
  const flag = (name: string) => rest.includes(`--${name}`);
  const value = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (command === 'maintenance:on' || command === 'maintenance:off' || command === 'maintenance:status') return runMaintenance(command, print);
  if (command === 'payments:simulator-account') return runSimulatorAccount(value('name'), print);
  if (command === 'payments:manual-account') return runManualAccount(value('name'), print);
  if (command === 'payments:stripe-test-account') return runStripeTestAccount(value('name'), print);
  if (command === 'payments:card-session-bind') return runCardSessionBind(value('ref'), value('transaction'), print);
  if (command === 'privacy:erasures-list') return runErasuresList(print);
  if (command === 'privacy:erasures-reapply') return runErasuresReapply(rest[0], print);
  if (command === 'customer:2fa-reset') return runCustomerTwoFactorReset(value('email'), flag('cancel'), print);
  if (command === 'media:rebuild') return runMediaRebuild(value('race'), print);
  if (command === 'media:retirements-list') return runMediaRetirementsList(print);
  if (command === 'media:retirements-reapply') return runMediaRetirementsReapply(rest[0], print);
  if (command === 'media:takedown') return runMediaTakedown(value('image'), value('reason'), print);
  if (command === 'claims:report') return runClaimsReport(print);
  if (command === 'mail:retry-failed') return runMailRetryFailed(value('since'), flag('dry-run'), rest.flatMap((a, i) => (a === '--kind' && rest[i + 1] ? [rest[i + 1]!] : [])), print);
  if (command === 'content:legal-drafts') return (await import('./modules/content/legal-drafts/run')).runLegalDrafts(print);
  if (command !== 'staff:create' && command !== 'staff:reset') {
    print('Usage: staff:create --email <address> [--owner] | staff:reset --email <address> | maintenance:on|off|status | payments:simulator-account [--name <name>] | payments:manual-account [--name <name>] | payments:stripe-test-account [--name <name>] | payments:card-session-bind --ref <cs_…> --transaction <id> | privacy:erasures-list | privacy:erasures-reapply <file> | customer:2fa-reset --email <address> [--cancel] | claims:report | mail:retry-failed --since <date> [--dry-run] [--kind <kind>]...');
    return 2;
  }
  const email = emailSchema.safeParse(value('email'));
  if (!email.success) {
    print('A valid --email is required');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const prisma = app.get(PrismaService);
    const staff = app.get(StaffAuthService);
    const audit = app.get(AuditService);
    const link = await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { kind_email: { kind: 'staff', email: email.data } }, select: { id: true } });
      if (command === 'staff:reset') {
        if (!existing) throw new Error('No staff account with that email');
        return staff.resetCredentials(tx, existing.id, SYSTEM_ACTOR, null);
      }
      if (existing) throw new Error('A staff account with that email already exists; use staff:reset');
      const user = await tx.user.create({ data: { kind: 'staff', email: email.data }, select: { id: true, kind: true, status: true } });
      const roleKeys: string[] = [];
      if (flag('owner')) {
        const role = await tx.role.findUniqueOrThrow({ where: { key: OWNER_ROLE } });
        await tx.userRole.create({ data: { userId: user.id, roleId: role.id } });
        roleKeys.push(OWNER_ROLE);
      }
      await audit.record(tx, {
        actor: SYSTEM_ACTOR, action: 'access.user.created', entityType: 'User', entityId: user.id, fieldClasses: { roleKeys: 'nopii' },
        after: { kind: user.kind, status: user.status, email: email.data, roleKeys },
      });
      return staff.issueEnrolment(tx, user.id, email.data);
    });
    print(`Set-up link (single use, expires ${link.expiresAt.toISOString()}). Send it to the person over a channel you trust:`);
    print(link.url);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

const SKIPPED_BECAUSE: Partial<Record<BulkOutcome, string>> = {
  skipped_refused: 'the mail server refused that message; send it from the panel once the address is put right',
  skipped_unconfirmed: 'it may already have arrived; check, then send it from the panel',
  skipped_staff_decides: 'nobody can tell whether it is still worth sending; add --kind <kind> to include that kind',
};

async function runMailRetryFailed(since: string | undefined, dryRun: boolean, kinds: string[], print: (line: string) => void): Promise<number> {
  // A date alone is that day from its start in the business time zone (Australia/Brisbane, UTC+10 all year).
  const usable = since && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(since);
  const from = usable ? new Date(since.includes('T') ? since : `${since}T00:00:00+10:00`) : null;
  if (!from || Number.isNaN(from.getTime())) {
    print('Usage: mail:retry-failed --since <YYYY-MM-DD or ISO date and time with offset> [--dry-run] [--kind <kind>]...');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const counts = await app.get(MailAdminService).retryFailed(SYSTEM_ACTOR, from, dryRun, kinds);
    print(`${dryRun ? 'Dry run, nothing changed. ' : ''}Emails failed since ${from.toISOString()}: ${counts.reduce((n, c) => n + c.count, 0)}`);
    for (const c of counts) print(`${c.templateKey} ${c.reason} ${c.outcome}: ${c.count}`);
    for (const outcome of new Set(counts.map((c) => c.outcome))) if (SKIPPED_BECAUSE[outcome]) print(`${outcome}: ${SKIPPED_BECAUSE[outcome]}`);
    return counts.some((c) => c.outcome === 'error') ? 1 : 0;
  } catch (e) {
    print(safeError(e).code);
    return 1;
  } finally {
    await app.close();
  }
}

async function runMaintenance(command: 'maintenance:on' | 'maintenance:off' | 'maintenance:status', print: (line: string) => void): Promise<number> {
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const flags = app.get(FeatureFlagService);
    if (command !== 'maintenance:status') {
      await app.get(FlagsAdminService).setFlag(SYSTEM_ACTOR, FLAGS.maintenance, command === 'maintenance:on', 'Set from the command line');
    }
    print(`Maintenance mode is ${(await flags.isEnabled(FLAGS.maintenance)) ? 'ON' : 'off'}`);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

/**
 * Task 3.1: a test-mode account with the payment simulator, the only way to create a payment account until the panel
 * (4.1). Refused outside development, test and ci. The webhook URL carries a secret token and is printed once.
 */
async function runSimulatorAccount(name: string | undefined, print: (line: string) => void): Promise<number> {
  process.env.JOBS_WORKERS = 'off';
  // Checked before anything else, even before the configuration is loaded.
  const env = appEnvSchema.safeParse(process.env.APP_ENV);
  if (!env.success || !TEST_ADAPTER_ENVS.includes(env.data)) {
    print('The payment simulator exists only in development, test and ci');
    return 1;
  }
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const created = await app.get(ProviderAccountsService).createSimulatorAccount({ displayName: name });
    print(`Simulator account ${created.id} created (test mode). Its webhook URL, shown once:`);
    print(created.webhookUrl);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

/**
 * Task 9.1 (plan docs/plans/9.1-eway.md, 20 m10): the way out of a card session whose reference the gateway holds on
 * more than one transaction. Staff find the right one at the gateway; only a transaction with this session's reference,
 * amount and currency is accepted. Audited as "system" (the console has no staff session).
 */
async function runCardSessionBind(ref: string | undefined, transaction: string | undefined, print: (line: string) => void): Promise<number> {
  if (!ref || !/^cs_[0-9a-f]{32}$/.test(ref) || !transaction || !/^[0-9]{1,19}$/.test(transaction)) {
    print('Usage: payments:card-session-bind --ref <cs_…> --transaction <transaction number>');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const r = await app.get(CardSessionsService).bindByStaff(SYSTEM_ACTOR, ref, transaction);
    print(`Card session bound; it is now ${r.status}. The booking's payment is recorded on its next read.`);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

/**
 * Task 3.4: the account bank transfers are recorded against (adapter `manual`, test mode). It has no secrets to show: the
 * business's PayID or bank details are set in the payment method's configuration, with step-up, in the panel.
 */
async function runManualAccount(name: string | undefined, print: (line: string) => void): Promise<number> {
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const created = await app.get(ProviderAccountsService).createManualAccount({ displayName: name });
    print(`Bank transfer account ${created.id} created (test mode).`);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

/**
 * A Stripe account in test mode (task 3.3). The keys come only from STRIPE_TEST_SECRET_KEY and STRIPE_TEST_WEBHOOK_SECRET
 * (an argument would stay in the shell history); a live key is refused before anything else; never in production.
 */
export async function runStripeTestAccount(name: string | undefined, print: (line: string) => void, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const appEnv = appEnvSchema.safeParse(env.APP_ENV);
  if (!appEnv.success || appEnv.data === 'production') {
    print('Stripe test accounts are not created in production');
    return 1;
  }
  const secretKey = env.STRIPE_TEST_SECRET_KEY ?? '';
  const webhookSecret = env.STRIPE_TEST_WEBHOOK_SECRET ?? '';
  // The values are never printed, not even in an error.
  if (!STRIPE_TEST_KEY.test(secretKey)) {
    print('STRIPE_TEST_SECRET_KEY must hold a Stripe test-mode key (sk_test_… or rk_test_…)');
    return 2;
  }
  if (!STRIPE_WEBHOOK_SECRET.test(webhookSecret)) {
    print('STRIPE_TEST_WEBHOOK_SECRET must hold the endpoint signing secret (whsec_…)');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const created = await app.get(ProviderAccountsService).createStripeTestAccount({ displayName: name, secretKey, webhookSecret });
    print(`Stripe account ${created.id} created (test mode, adapter experimental). Its webhook URL, shown once:`);
    print(created.webhookUrl);
    return 0;
  } catch (e) {
    print(e instanceof AppError ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code), () => process.exit(1));
}

/**
 * Task 5.5 (plan docs/plans/5.5-privacy-export-erase.md, section 2.11): restoring an older backup brings back customers
 * erased since. Before a restore, list the completed erasures of the live database (ids only, no personal data); after
 * it, apply them again. A customer whose restored data has an open trip is listed, not erased: a person decides.
 */
async function runCustomerTwoFactorReset(rawEmail: string | undefined, cancel: boolean, print: (line: string) => void): Promise<number> {
  const email = emailSchema.safeParse(rawEmail);
  if (!email.success) {
    print('A valid --email is required');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const { CustomerTwoFactorService } = await import('./platform/auth/customer-two-factor.service');
    const service = app.get(CustomerTwoFactorService);
    if (cancel) {
      const r = await service.cancelResetByConsole(email.data);
      print(r.cancelled ? `Cancelled the scheduled reset for user ${r.userId}` : `No reset was scheduled for user ${r.userId}`);
      return 0;
    }
    const r = await service.scheduleReset(email.data);
    print(r.alreadyScheduled
      ? `A reset was already scheduled for user ${r.userId}: two-step verification will be removed at ${r.dueAt.toISOString()} unless they sign in with it first. Nothing new was sent.`
      : `Two-step verification of user ${r.userId} will be removed at ${r.dueAt.toISOString()} unless they sign in with it first. The account has been emailed.`);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

async function runErasuresList(print: (line: string) => void): Promise<number> {
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const { ErasureService } = await import('./modules/privacy');
    const rows = await app.get(ErasureService).erasedIds();
    print(JSON.stringify(rows.map((r) => ({ customerId: r.customerId, userId: r.userId, completedAt: r.completedAt?.toISOString() ?? null }))));
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

async function runErasuresReapply(file: string | undefined, print: (line: string) => void): Promise<number> {
  if (!file) {
    print('Usage: privacy:erasures-reapply <file from privacy:erasures-list>');
    return 2;
  }
  const { readFileSync } = await import('node:fs');
  let list: Array<{ customerId: string | null; userId: string | null }>;
  try {
    list = JSON.parse(readFileSync(file, 'utf8')) as typeof list;
    if (!Array.isArray(list)) throw new Error('not a list');
  } catch {
    print('The file is not a list from privacy:erasures-list');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  let failed = 0;
  try {
    const { ErasureService } = await import('./modules/privacy');
    const erasure = app.get(ErasureService);
    const prisma = app.get(PrismaService);
    for (const row of list) {
      try {
        if (row.customerId) {
          if (!(await prisma.customer.findUnique({ where: { id: row.customerId }, select: { id: true } }))) continue; // not in this backup
          const r = await erasure.erase(row.customerId, SYSTEM_ACTOR);
          print(`${row.customerId}: ${r.alreadyErased ? 'already erased' : 'erased again'}`);
        } else if (row.userId) {
          if (!(await prisma.user.findUnique({ where: { id: row.userId }, select: { id: true } }))) continue;
          await erasure.eraseAccount(row.userId, SYSTEM_ACTOR);
          print(`${row.userId}: account erased again`);
        }
      } catch (e) {
        failed++;
        print(`${row.customerId ?? row.userId}: NOT erased (${e instanceof Error ? (e as { code?: string }).code ?? e.message : 'failed'}); decide by hand`);
      }
    }
    return failed > 0 ? 1 : 0;
  } finally {
    await app.close();
  }
}

async function runClaimsReport(print: (line: string) => void): Promise<number> {
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const rows = await claimsReport(app.get(PrismaService));
    if (rows.length === 0) print('No text uses a claim word that is not switched on.');
    else print(`${rows.length} text(s) use a claim word that is not switched on (record, id, field, word):`);
    for (const r of rows) print(`${r.model} ${r.id} ${r.field} "${r.word}"`);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

/** Task 15.2a: a Nest context for the media commands, with workers off. */
async function mediaContext() {
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const { ImageAssetService } = await import('./platform/media/image-asset.service');
  return { app, assets: app.get(ImageAssetService) };
}

/** Writes every public and private file of the live images again from their masters (same keys). Non-zero if a master is missing. */
async function runMediaRebuild(raceId: string | undefined, print: (line: string) => void): Promise<number> {
  const { app, assets } = await mediaContext();
  try {
    const r = await assets.rebuild(raceId ? { ownerModule: 'catalogue', ownerId: raceId } : {});
    print(`Rebuilt ${r.rebuilt} image(s).`);
    for (const id of r.missing) print(`${id}: master file missing (restore the files backup, then run again)`);
    return r.missing.length > 0 ? 1 : 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

async function runMediaRetirementsList(print: (line: string) => void): Promise<number> {
  const { app, assets } = await mediaContext();
  try {
    print(JSON.stringify(await assets.retirementsList()));
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

async function runMediaRetirementsReapply(file: string | undefined, print: (line: string) => void): Promise<number> {
  if (!file) {
    print('Usage: media:retirements-reapply <file from media:retirements-list>');
    return 2;
  }
  const { readFileSync } = await import('node:fs');
  let list: Array<{ id: string; checksumSha256: string }>;
  try {
    list = JSON.parse(readFileSync(file, 'utf8')) as typeof list;
    if (!Array.isArray(list) || list.some((x) => typeof x?.id !== 'string' || typeof x?.checksumSha256 !== 'string')) throw new Error('not a list');
  } catch {
    print('The file is not a list from media:retirements-list');
    return 2;
  }
  const { app, assets } = await mediaContext();
  try {
    const { RaceMediaService } = await import('./modules/catalogue/race-media.service');
    const media = app.get(RaceMediaService, { strict: false });
    const results = await assets.retirementsReapply(list, (tx, asset, reason) => media.auditReapplied(tx, asset, SYSTEM_ACTOR, reason));
    for (const r of results) print(`${r.id}: ${r.result.replace(/_/g, ' ')}`);
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}

/**
 * Takedown without the panel (task 15.2a review): the same service path as the panel button (detach, retire, public files
 * deleted now, master kept 30 days), audited as system; works for an image of a deleted race too.
 */
async function runMediaTakedown(imageId: string | undefined, reason: string | undefined, print: (line: string) => void): Promise<number> {
  if (!imageId || !/^[0-9a-f-]{36}$/i.test(imageId) || !reason || reason.trim().length < 3) {
    print('Usage: media:takedown --image <image id> --reason "<why, at least 3 characters>"');
    return 2;
  }
  const { app } = await mediaContext();
  try {
    const { RaceMediaService } = await import('./modules/catalogue/race-media.service');
    const r = await app.get(RaceMediaService, { strict: false }).takedownById(SYSTEM_ACTOR, imageId, reason.trim().slice(0, 500));
    print(`Taken down ${r.id}; removed from: ${r.detached.join(', ') || 'nothing'}. Public files deleted; browsers and crawlers may keep cached copies.`);
    print('Run media:retirements-list again and keep the file with the server files (docs/deploy/guide.md).');
    return 0;
  } catch (e) {
    print(e instanceof Error ? e.message : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}
