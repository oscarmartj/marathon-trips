import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { appEnvSchema, emailSchema } from '@mt/shared';
import { AppModule } from './app.module';
import { OWNER_ROLE } from './platform/access/access.service';
import { SYSTEM_ACTOR, AuditService } from './platform/audit/audit.service';
import { StaffAuthService } from './platform/auth/staff-auth.service';
import { ConfigRefusalError, loadConfig } from './platform/config/config';
import { ALL_ENCRYPTED_COLUMNS } from './encrypted-columns';
import { SecretHealth } from './platform/crypto/secret-health';
import { exitCodeOf, SecretKeysService, type SecretsState, unreadableLine } from './platform/crypto/secret-keys.service';
import { PrismaService } from './platform/database/prisma.service';
import { EntityRegistry } from './platform/entities/entity-registry';
import { FLAGS } from './platform/flags/flag-registry';
import { FlagsAdminService } from './platform/flags/flags-admin.service';
import { FeatureFlagService } from './platform/flags/flags.service';
import { claimsReport } from './modules/catalogue';
import { ProviderAccountsService } from './modules/payments';
import { CardSessionsService } from './modules/payments/core/card-sessions/card-sessions.service';
import { TEST_ADAPTER_ENVS } from './modules/payments/core/gateway';
import { STRIPE_TEST_KEY, STRIPE_WEBHOOK_SECRET } from './modules/payments/core/accounts.service';
import { AppError } from './platform/errors/safe-error';
import { traceCommandFailure } from './platform/errors/console-failure';
import { errorTrace } from './platform/errors/error-trace';
import { conflict, notFound } from './platform/http/api-error';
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
 *   pnpm api:cli mail:retry-failed --since <date or date and time> [--dry-run] [--kind <kind>]... [--include-before-restore]
 *   pnpm api:cli config:check
 *   pnpm api:cli keys:status | keys:reencrypt
 *   pnpm api:cli restore:report [--erasures erasures.json] [--retirements media-retirements.json]
 *   pnpm api:cli mail:discard-queued --before <time> [--kind <template key>]... [--restored-at <time>] [--i-have-checked-the-time] [--apply]
 *
 * restore:report and mail:discard-queued (task 24.4) also belong to a restore (docs/deploy/guide.md): what to look at
 * before the background jobs are switched on, and the old queued mail that must not go out. Both are audited as "system".
 *
 * config:check (task 24.7) loads the configuration as the API does at start-up and connects to nothing: it is run with the
 * new image before the web is stopped (docs/deploy/guide.md, "Actualizaciones").
 *
 * keys:status and keys:reencrypt (task 24.5) belong to a change of APP_ENCRYPTION_KEY (docs/deploy/guide.md, "Cambiar la
 * clave de cifrado"). The first writes nothing; the second writes the secrets, their versions and its audit rows. Neither
 * starts the application, so they work before the migrations of a new version. Both exit with 0 when nothing needs the previous
 * key, 3 when something still does and all of it can be read, and 4 when something cannot be read or the database lacks
 * something of this version: stop. They print counts, ids and versions, never a value.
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
 * After a restore it also leaves what was created before it, unless --include-before-restore is given (task 24.13).
 *
 * The maintenance commands exist for the moment nobody can sign in to the panel (task 8.6); they are audited as "system".
 */
export async function runCli(argv: string[], print: (line: string) => void = console.log): Promise<number> {
  try {
    return await dispatch(argv, print);
  } catch (e) {
    // The one place a failed command ends (task 24.11): no command catches for itself, so none can stay silent. Only a
    // known command gets far enough to throw, so the name is one of ours.
    traceCommandFailure(argv[0]!, e);
    // Only the fixed text of our own errors is shown: a library's message can quote the connection string or a value. A refused
    // configuration is one of them (task 24.5): its text names variables, never what they hold.
    const { error, code } = errorTrace(e);
    print(e instanceof AppError || e instanceof ConfigRefusalError ? e.message : `The command failed (${error}, ${code}). See the log line above.`);
    return 1;
  }
}

async function dispatch(argv: string[], print: (line: string) => void): Promise<number> {
  const [command, ...rest] = argv;
  const flag = (name: string) => rest.includes(`--${name}`);
  const value = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (command === 'config:check') return runConfigCheck(print);
  if (command === 'keys:status' || command === 'keys:reencrypt') return runKeys(command, print);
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
  if (command === 'mail:retry-failed') return runMailRetryFailed(value('since'), flag('dry-run'), rest.flatMap((a, i) => (a === '--kind' && rest[i + 1] ? [rest[i + 1]!] : [])), flag('include-before-restore'), print);
  if (command === 'restore:report') return runRestoreReport(value('erasures'), value('retirements'), flag('erasures'), flag('retirements'), print);
  if (command === 'mail:discard-queued') return runDiscardQueuedMail(rest, print);
  if (command === 'content:legal-drafts') return (await import('./modules/content/legal-drafts/run')).runLegalDrafts(print);
  if (command !== 'staff:create' && command !== 'staff:reset') {
    print('Usage: staff:create --email <address> [--owner] | staff:reset --email <address> | maintenance:on|off|status | payments:simulator-account [--name <name>] | payments:manual-account [--name <name>] | payments:stripe-test-account [--name <name>] | payments:card-session-bind --ref <cs_…> --transaction <id> | privacy:erasures-list | privacy:erasures-reapply <file> | customer:2fa-reset --email <address> [--cancel] | claims:report | config:check | keys:status | keys:reencrypt | mail:retry-failed --since <date> [--dry-run] [--kind <kind>]... [--include-before-restore] | restore:report [--erasures <file>] [--retirements <file>] | mail:discard-queued --before <time> [--kind <key>] [--restored-at <time>] [--i-have-checked-the-time] [--apply]');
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
        if (!existing) throw notFound('staff_not_found', 'No staff account with that email');
        return staff.resetCredentials(tx, existing.id, SYSTEM_ACTOR, null);
      }
      if (existing) throw conflict('staff_exists', 'A staff account with that email already exists; use staff:reset');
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
  } finally {
    await app.close();
  }
}

function runConfigCheck(print: (line: string) => void): number {
  try {
    loadConfig();
  } catch (e) {
    // A refusal is this order's answer (task 24.7); anything else is a failure and ends where they all do (runCli).
    if (!(e instanceof ConfigRefusalError)) throw e;
    print(e.message);
    return 1;
  }
  print('Configuration ok: the API would start with these variables.');
  return 0;
}

function printSecrets(s: SecretsState, print: (line: string) => void): number {
  print(`Current key version: ${s.currentVersion}. Previous key version: ${s.previousVersion ?? 'none configured'}.`);
  for (const c of s.columns) {
    print(`${c.name}: ${c.current} under the current key, ${c.previous} under the previous key, ${c.unreadable.length} unreadable`);
    for (const u of c.unreadable) print(unreadableLine(c.name, u.id, u.version));
  }
  for (const m of s.missing) print(`${m}: not in this database yet`);
  const code = exitCodeOf(s);
  if (s.unreadable > 0) print(`STOP: ${s.unreadable} secret(s) cannot be read with the configured keys.`);
  else if (s.missing.length > 0) print(`STOP: this database is behind this version (${s.missing.length} thing${s.missing.length > 1 ? 's' : ''} missing). Every secret it has can be read.`);
  else if (code === 3) print(`The previous key is still needed by ${s.onPrevious} secret(s). All of them can be read.`);
  else print('Nothing needs a previous key.');
  return code;
}

/**
 * Task 24.5: how the stored secrets stand with the configured keys, and storing them again under the current one. These two do not
 * start the application: keys:status is run with a new image against the database of the version still in use, and starting it
 * would register permissions, look for its queues and pause the gateways it does not know. They use a database client and
 * nothing else, and the one of keys:status can only read.
 */
async function runKeys(command: 'keys:status' | 'keys:reencrypt', print: (line: string) => void): Promise<number> {
  const config = loadConfig();
  const prisma = new PrismaService(command === 'keys:status' ? { ...config, DATABASE_URL: readOnly(config.DATABASE_URL) } : config);
  try {
    const keys = new SecretKeysService(prisma, config, new AuditService(new EntityRegistry()), ALL_ENCRYPTED_COLUMNS, new SecretHealth());
    if (command === 'keys:status') return printSecrets(await keys.state(), print);
    const { state, columns } = await keys.reencrypt();
    for (const c of columns) print(`${c.name}: ${c.converted} stored again, ${c.changedMeanwhile} changed by somebody else meanwhile`);
    return printSecrets(state, print);
  } finally {
    await prisma.$disconnect();
  }
}

/** The same address, for sessions in which PostgreSQL refuses every write. */
function readOnly(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('options', `${url.searchParams.get('options') ?? ''} -c default_transaction_read_only=on`.trim());
  return url.toString();
}

const SKIPPED_BECAUSE: Partial<Record<BulkOutcome, string>> = {
  skipped_refused: 'the mail server refused that message; send it from the panel once the address is put right',
  skipped_unconfirmed: 'it may already have arrived; check, then send it from the panel',
  skipped_staff_decides: 'nobody can tell whether it is still worth sending; add --kind <kind> to include that kind',
  skipped_before_restore: 'it is from before a restore and may have been delivered after the backup was taken; check, then add --include-before-restore',
};

/** False for a day or an hour that does not exist, which `new Date` would roll over (30 February, 24:00). */
const realDateTime = (text: string): boolean => {
  const [, year, month, day, hour = 0] = (/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}))?/.exec(text) ?? []).map((part) => (part === undefined ? undefined : Number(part)));
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24;
};

async function runMailRetryFailed(since: string | undefined, dryRun: boolean, kinds: string[], includeBeforeRestore: boolean, print: (line: string) => void): Promise<number> {
  // A date alone is that day from its start in the business time zone (Australia/Brisbane, UTC+10 all year).
  const usable = since && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(since) && realDateTime(since);
  const from = usable ? new Date(since.includes('T') ? since : `${since}T00:00:00+10:00`) : null;
  if (!from || Number.isNaN(from.getTime())) {
    print('Usage: mail:retry-failed --since <YYYY-MM-DD (from 00:00 in Brisbane) or ISO date and time with offset> [--dry-run] [--kind <kind>]... [--include-before-restore]');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const counts = await app.get(MailAdminService).retryFailed(SYSTEM_ACTOR, from, dryRun, kinds, includeBeforeRestore);
    print(`${dryRun ? 'Dry run, nothing changed. ' : ''}Emails failed since ${from.toISOString()}: ${counts.reduce((n, c) => n + c.count, 0)}`);
    for (const c of counts) print(`${c.templateKey} ${c.reason} ${c.outcome}: ${c.count}`);
    for (const outcome of new Set(counts.map((c) => c.outcome))) if (SKIPPED_BECAUSE[outcome]) print(`${outcome}: ${SKIPPED_BECAUSE[outcome]}`);
    return counts.some((c) => c.outcome === 'error') ? 1 : 0;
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
  } finally {
    await app.close();
  }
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
  } finally {
    await app.close();
  }
}

async function runErasuresReapply(file: string | undefined, print: (line: string) => void): Promise<number> {
  if (!file) {
    print('Usage: privacy:erasures-reapply <file from privacy:erasures-list>');
    return 2;
  }
  const { erasureList, readList } = await import('./restore/lists');
  const list = readList(file, erasureList);
  if (!list) {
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
    const { erasureState, isUnmatched } = await import('./restore/erasure-state');
    for (const row of list) {
      const id = row.customerId ?? row.userId;
      try {
        const state = await erasureState(prisma, row);
        if (isUnmatched(state)) {
          failed++;
          print(`${id}: unmatched (nothing with this id in this database), so not confirmed erased; see docs/deploy/guide.md`);
          continue;
        }
        let done = false;
        if (row.customerId && state.customer === 'live') {
          await erasure.erase(row.customerId, SYSTEM_ACTOR);
          print(`${row.customerId}: erased again`);
          done = true;
        }
        // Looked at again: erasing the customer takes its account with it when the two are linked in this database.
        if (row.userId && (await erasureState(prisma, row)).account === 'live') {
          await erasure.eraseAccount(row.userId, SYSTEM_ACTOR);
          print(row.customerId ? `${row.customerId}: account ${row.userId} erased again` : `${row.userId}: account erased again`);
          done = true;
        }
        if (!done) print(`${id}: already erased`);
      } catch (e) {
        traceCommandFailure('privacy:erasures-reapply', e);
        failed++;
        print(`${id}: NOT erased (${errorTrace(e).code}); decide by hand`);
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
  } finally {
    await app.close();
  }
}

async function runRestoreReport(erasuresFile: string | undefined, retirementsFile: string | undefined, wantsErasures: boolean, wantsRetirements: boolean, print: (line: string) => void): Promise<number> {
  const { erasureList, retirementList, readList } = await import('./restore/lists');
  const erasures = erasuresFile ? readList(erasuresFile, erasureList) : null;
  const retirements = retirementsFile ? readList(retirementsFile, retirementList) : null;
  if ((wantsErasures && !erasures) || (wantsRetirements && !retirements)) {
    print('Usage: restore:report [--erasures <erasures.json>] [--retirements <media-retirements.json>] (a file given could not be read as that list)');
    return 2;
  }
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const { restoreReport } = await import('./restore/report');
    const prisma = app.get(PrismaService);
    const lines = await restoreReport(prisma, { erasures: erasures ?? undefined, retirements: retirements ?? undefined });
    await prisma.$transaction((tx) => app.get(AuditService).record(tx, {
      actor: SYSTEM_ACTOR, action: 'platform.restore.reported', entityType: 'System', entityId: '00000000-0000-0000-0000-000000000000',
    }));
    lines.forEach((l) => print(l));
    return 0;
  } finally {
    await app.close();
  }
}

/** A time with its zone, such as 2031-03-04T05:00:00Z or ...+10:00: without one it would mean the server's own zone. */
const zonedTime = (text: string | undefined): Date | null => {
  if (!text || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(text) || !realDateTime(text)) return null;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
};

const DISCARD_LEFT_SOME = 3;

async function runDiscardQueuedMail(args: string[], print: (line: string) => void): Promise<number> {
  const usage = 'Usage: mail:discard-queued --before <time with zone, such as 2031-03-04T05:00:00+10:00> [--kind <template key>]... [--restored-at <time>] [--i-have-checked-the-time] [--apply]';
  const kinds: string[] = [];
  let before: string | undefined;
  let restored: string | undefined;
  let apply = false;
  let checked = false;
  // Every argument is understood or nothing happens: a mistyped --kind must never widen what is discarded.
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const next = args[i + 1];
    if (a === '--apply') apply = true;
    else if (a === '--i-have-checked-the-time') checked = true;
    else if (a === '--before' && next && before === undefined) before = args[++i];
    else if (a === '--restored-at' && next && restored === undefined) restored = args[++i];
    else if (a === '--kind' && next && /^[a-z][a-z0-9_.-]{0,79}$/i.test(next)) kinds.push(args[++i]!);
    else {
      print(usage);
      return 2;
    }
  }
  const cutOff = zonedTime(before);
  const given = zonedTime(restored);
  if (!cutOff || (restored !== undefined && !given)) {
    print(usage);
    return 2;
  }
  const { discardQueuedMail, discardRefusal } = await import('./restore/discard-mail');
  // Read before this process switches its own workers off: the question is how the API beside it was started.
  const refusal = discardRefusal(process.env);
  if (refusal) {
    print(refusal);
    return 1;
  }
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const prisma = app.get(PrismaService);
    const { restoredAt } = await import('./restore/restored-at');
    const recorded = await restoredAt(prisma);
    // The recorded time cannot be moved later by hand: the older of the two wins.
    const restore = recorded && given ? new Date(Math.min(recorded.getTime(), given.getTime())) : (recorded ?? given);
    if (!restore) {
      print('This database has no record of when it was restored. Pass --restored-at <time of the restore>; nothing was changed.');
      return 1;
    }
    if (restore.getTime() > Date.now()) {
      print('The time of the restore is in the future; nothing was changed.');
      return 1;
    }
    if (cutOff.getTime() > restore.getTime()) {
      print(`--before is after the restore (${restore.toISOString()}): mail created since is never discarded. Nothing was changed.`);
      return 1;
    }
    if (apply && !recorded && !checked) {
      print('This database has no record of when it was restored, so the time given is all there is. Run it without --apply, check the times it prints, then add --i-have-checked-the-time; nothing was changed.');
      return 1;
    }
    const r = await discardQueuedMail(prisma, app.get(AuditService), { before: cutOff, kinds, apply });
    for (const k of r.kinds) print(`  ${k.kind}: ${k.count}`);
    if (r.oldest && r.newest) print(`Oldest created ${r.oldest.toISOString()}, newest created ${r.newest.toISOString()}.`);
    print(apply
      ? `${r.total} queued email(s) from before ${cutOff.toISOString()} discarded.`
      : `Dry run: ${r.total} queued email(s) from before ${cutOff.toISOString()} would be discarded. Nothing was changed; add --apply to discard them.`);
    if (!r.beingSent) return 0;
    print(`NOT all discarded: ${r.beingSent} email(s) left queued, because a send claimed them in the last few minutes. Run this again in 5 minutes, before switching the background jobs on.`);
    // Its own code (task 24.13), so that a script cannot go on as if the queue were clean.
    return apply ? DISCARD_LEFT_SOME : 0;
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
  } finally {
    await app.close();
  }
}

async function runMediaRetirementsList(print: (line: string) => void): Promise<number> {
  const { app, assets } = await mediaContext();
  try {
    print(JSON.stringify(await assets.retirementsList()));
    return 0;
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
    print('The next backup stores the new list of retirements; run one now to have it off the server (docs/deploy/guide.md).');
    return 0;
  } finally {
    await app.close();
  }
}

// Last in the file (task 24.13): an order starts running at once, so everything it reads must be initialised by then.
if (require.main === module) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code), (err: unknown) => {
    // Task 24.13: the last resort, for what escapes runCli itself (its own handling failing), so that no order ends without
    // a word on screen. A failure runCli handled never gets here. Never the message: a library can quote values in it.
    const { error, code } = errorTrace(err);
    console.error(`The command failed (${error}, ${code}). Nothing more is printed; check the server's configuration and logs.`);
    process.exit(1);
  });
}
