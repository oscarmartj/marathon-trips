import { PAYMENT_SETTINGS } from '../modules/payments/core/settings';
import type { PrismaService } from '../platform/database/prisma.service';
import { erasureState, isPending, isUnmatched } from './erasure-state';
import type { ErasureList, RetirementList } from './lists';
import { restoredAt } from './restored-at';

/** References are listed up to this many per group; the count is always the whole one. */
const LISTED = 50;

// Free text typed by staff (names): never more than one line of output, whatever it holds.
const line = (s: string): string => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, 80);
const iso = (d: Date | null | undefined): string => (d ? d.toISOString() : 'never');
const brisbaneDay = (at: Date, offset: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date(at.getTime() + offset * 86_400_000));

/**
 * `restore:report` (task 24.4): what the owner must look at between restoring a backup and switching the background jobs
 * on. It only reads. It prints identifiers, booking references, counts, and what the panel already shows staff about
 * staff, keys, gateway accounts and webhooks: nothing about a customer, and no secret.
 */
export async function restoreReport(prisma: PrismaService, lists: { erasures?: ErasureList; retirements?: RetirementList }, now: Date = new Date()): Promise<string[]> {
  const out: string[] = [];
  const say = (s = '') => void out.push(s);
  const section = (title: string) => {
    say();
    say(`== ${title} ==`);
  };

  const restored = await restoredAt(prisma);
  const newest = await prisma.auditLog.findFirst({ where: restored ? { occurredAt: { lt: restored } } : {}, orderBy: { occurredAt: 'desc' }, select: { occurredAt: true } });
  const day = (offset: number) => brisbaneDay(now, offset);
  say(`Restore report, ${now.toISOString()}`);
  say(`Restored at: ${restored ? restored.toISOString() : 'not recorded on this database (not restored with restore.sh)'}`);
  say(`Newest audit entry${restored ? ' before that' : ''}: ${iso(newest?.occurredAt)}. What happened after it is not in this database.`);

  section('Erasures to apply again');
  if (!lists.erasures) say('No file given: pass --erasures <erasures.json from the newest lists file>.');
  else {
    const todo: string[] = [];
    const unmatched: string[] = [];
    for (const e of lists.erasures) {
      const state = await erasureState(prisma, e);
      if (isPending(state)) todo.push(state.customer === 'live' ? `customer ${e.customerId}` : `account ${e.userId}`);
      else if (isUnmatched(state)) unmatched.push(`unmatched ${e.customerId ?? e.userId}`);
    }
    const toApply = `${todo.length} still to apply (privacy:erasures-reapply)`;
    // With an entry that matched nothing, never "0 still to apply": it would read as if all were confirmed.
    if (unmatched.length === 0) say(`${lists.erasures.length} in the file, ${toApply}.`);
    else say(`${lists.erasures.length} in the file: ${todo.length ? `${toApply}, ` : ''}${unmatched.length} unmatched (nothing with that id in this database, so nothing confirms the erasure).`);
    [...todo, ...unmatched].forEach((t) => say(`  ${t}`));
  }

  section('Image retirements to apply again');
  if (!lists.retirements) say('No file given: pass --retirements <media-retirements.json from the newest lists file>.');
  else {
    const live = await prisma.imageAsset.findMany({ where: { id: { in: lists.retirements.map((r) => r.id) }, status: { not: 'retired' } }, select: { id: true }, orderBy: { id: 'asc' } });
    say(`${lists.retirements.length} in the file, ${live.length} still to apply (media:retirements-reapply).`);
    live.forEach((a) => say(`  image ${a.id}`));
  }

  section('What the background jobs will act on as soon as they are switched on');
  const bookings = async (label: string, rows: Array<{ reference: string }>) => {
    const refs = rows.slice(0, LISTED).map((r) => r.reference).join(', ');
    say(`${label}: ${rows.length}${rows.length ? ` (${refs}${rows.length > LISTED ? ', ...' : ''})` : ''}`);
  };
  await bookings('Booking requests past their deadline', await prisma.$queryRaw<Array<{ reference: string }>>`
    SELECT reference FROM bookings WHERE status = 'requested' AND "requestExpiresAt" <= clock_timestamp() ORDER BY "requestExpiresAt", id`);
  await bookings('Approvals past their payment deadline', await prisma.$queryRaw<Array<{ reference: string }>>`
    SELECT reference FROM bookings WHERE status = 'approved' AND "approvalExpiresAt" <= clock_timestamp() ORDER BY "approvalExpiresAt", id`);

  // The same lines the reminder sweep looks at (payments/core/reminders.service.ts); it may still skip some of them.
  const setting = await prisma.setting.findUnique({ where: { key: PAYMENT_SETTINGS.balanceReminderOffsetsDays.key }, select: { value: true } });
  const parsed = PAYMENT_SETTINGS.balanceReminderOffsetsDays.schema.safeParse(setting?.value);
  const offsets = parsed.success ? parsed.data : PAYMENT_SETTINGS.balanceReminderOffsetsDays.fallback;
  const reminders = offsets.length === 0 ? [] : await prisma.$queryRaw<Array<{ reference: string }>>`
    SELECT b.reference
    FROM payment_schedule_items i JOIN bookings b ON b.id = i."bookingId" JOIN race_editions e ON e.id = b."editionId"
    CROSS JOIN LATERAL (SELECT min(o) AS off FROM unnest(${offsets}::int[]) AS o WHERE o >= (i."dueDate" - ${day(0)}::date)) AS w
    WHERE i.state = 'active' AND i.kind::text IN ('balance', 'instalment', 'adjustment') AND b.status::text IN ('deposit_paid', 'confirmed')
      AND e."cancelledAt" IS NULL AND w.off IS NOT NULL AND i."dueDate" >= ${day(0)}::date AND i."dueDate" <= ${day(Math.max(...offsets))}::date
      AND NOT EXISTS (SELECT 1 FROM outbound_emails m WHERE m."dedupeKey" IN (
        'balance-reminder:' || i."bookingId"::text || ':' || i.kind::text || ':' || to_char(i."dueDate", 'YYYY-MM-DD') || ':' || w.off::text,
        'balance-reminder:' || i.id::text || ':' || w.off::text))
    ORDER BY i."dueDate", i.id`;
  await bookings('Payment reminders not yet queued (up to)', reminders);

  const count = async (label: string, n: Promise<number>) => say(`${label}: ${await n}`);
  await count('Waiting list offers past their time', prisma.waitlistEntry.count({ where: { status: 'offered', offerExpiresAt: { lte: new Date() } } }));
  await count('Online payment attempts past their time', prisma.payment.count({ where: { liveBookingId: { not: null }, pendingExpiresAt: { lte: new Date() } } }));
  await count('Gateway events stored and not processed', prisma.webhookEvent.count({ where: { status: { in: ['received', 'failed'] } } }));
  await count('Events not yet dispatched', prisma.outboxEvent.count({ where: { dispatchedAt: null } }));
  await count('Event deliveries pending', prisma.eventDelivery.count({ where: { status: 'pending' } }));
  await count('Outgoing webhook deliveries pending', prisma.webhookDelivery.count({ where: { status: { in: ['pending', 'sending'] } } }));
  const jobs = await prisma.$queryRaw<Array<{ name: string; n: number }>>`
    SELECT name, count(*)::int AS n FROM pgboss.job WHERE state IN ('created', 'retry', 'active') GROUP BY name ORDER BY name`;
  say(`Jobs waiting: ${jobs.length ? jobs.map((j) => `${j.name} ${j.n}`).join(', ') : 'none'}`);

  section('Queued mail (kind: number, oldest, newest)');
  const mail = await prisma.outboundEmail.groupBy({ by: ['templateKey'], where: { status: 'queued' }, _count: { _all: true }, _min: { createdAt: true }, _max: { createdAt: true }, orderBy: { templateKey: 'asc' } });
  if (mail.length === 0) say('None.');
  mail.forEach((m) => say(`  ${m.templateKey}: ${m._count._all}, ${iso(m._min.createdAt)}, ${iso(m._max.createdAt)}`));

  section('Staff accounts (compare with who should have access)');
  const staff = await prisma.user.findMany({
    where: { kind: 'staff', anonymisedAt: null }, orderBy: { email: 'asc' },
    select: { email: true, status: true, totpEnabledAt: true, roles: { select: { role: { select: { key: true } } } } },
  });
  staff.forEach((s) => say(`  ${s.email}: ${s.status}, roles ${s.roles.map((r) => r.role.key).sort().join(', ') || 'none'}, authenticator ${s.totpEnabledAt ? 'on' : 'not set up'}`));

  section('Roles and their permissions');
  const roles = await prisma.role.findMany({ orderBy: { key: 'asc' }, select: { key: true, isSystem: true, permissions: { select: { permissionKey: true } } } });
  roles.forEach((r) => say(`  ${r.key}: ${r.isSystem ? 'every permission' : r.permissions.map((p) => p.permissionKey).sort().join(', ') || 'none'}`));

  section('API keys that work (revoke any that was revoked since)');
  const keys = await prisma.apiKey.findMany({ where: { revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'asc' }, select: { name: true, prefix: true, expiresAt: true, lastUsedAt: true } });
  if (keys.length === 0) say('None.');
  keys.forEach((k) => say(`  ${line(k.name)} (${k.prefix}): expires ${iso(k.expiresAt)}, last used ${iso(k.lastUsedAt)}`));

  section('Payment gateway accounts (their credentials are those of the date shown)');
  const accounts = await prisma.providerAccount.findMany({ orderBy: { createdAt: 'asc' }, select: { displayName: true, adapterKey: true, mode: true, status: true, credentialsChangedAt: true } });
  if (accounts.length === 0) say('None.');
  accounts.forEach((a) => say(`  ${line(a.displayName)}: ${a.adapterKey}, ${a.mode}, ${a.status}, credentials of ${iso(a.credentialsChangedAt)}`));

  section('Outgoing webhooks (host only)');
  const hooks = await prisma.webhookSubscription.findMany({ where: { deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { description: true, url: true, enabled: true } });
  if (hooks.length === 0) say('None.');
  hooks.forEach((h) => say(`  ${line(h.description) || '(no description)'}: ${hostOf(h.url)}, ${h.enabled ? 'enabled' : 'disabled'}`));

  section('Feature switches that are on');
  const flags = await prisma.featureFlag.findMany({ where: { enabled: true }, orderBy: { key: 'asc' }, select: { key: true } });
  say(flags.map((f) => f.key).join(', ') || 'None.');
  return out;
}

/** The address of a receiver can carry its own token in the path or query: only the host is ever printed. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '(unreadable address)';
  }
}
