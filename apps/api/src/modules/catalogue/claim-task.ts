import type { Prisma } from '../../generated/prisma/client';
import type { TasksService } from '../../platform/common/tasks/tasks.service';
import { claimsReport, type ClaimRow } from './claims-report';

/**
 * Task 22.5: staff are told which texts to correct when a claim stops holding for a race: it was switched off, or entry
 * stock behind "guaranteed" is no longer confirmed. The public pages leave those texts out; nothing is unpublished or
 * changed. One open task per race and claim; a later event rewrites its list.
 */
export const MAX_LISTED_TEXTS = 40;

export function listTexts(rows: ClaimRow[]): string {
  const excerpt = (s: string) => (s.length > 120 ? `${s.slice(0, 120)}…` : s);
  const listed = rows.slice(0, MAX_LISTED_TEXTS).map((r) => [
    `${r.field} (${r.id}${r.slug ? `, page /${r.slug}` : ''}): "${r.word}"`,
    ...(r.omitted ?? []).map((o) => `  left out, paragraph ${o.number}: "${excerpt(o.text)}"`),
  ].join('\n'));
  if (rows.length > MAX_LISTED_TEXTS) listed.push(`and ${rows.length - MAX_LISTED_TEXTS} more: run claims:report`);
  return listed.join('\n');
}

export async function openClaimTextsTask(tx: Prisma.TransactionClient, tasks: TasksService, raceId: string, kind: string): Promise<void> {
  const rows = await claimsReport(tx, { raceId });
  if (rows.length === 0) return;
  const race = await tx.race.findUniqueOrThrow({ where: { id: raceId }, select: { slug: true } });
  await tasks.createSystemIn(tx, {
    title: `Claim no longer holds: correct the texts of race ${race.slug}`,
    description: `These texts use a claim word that is not switched on, or no longer holds. The website leaves them out until they are corrected.\n${listTexts(rows)}`,
    entityType: 'Race', entityId: raceId, sourceRef: `catalogue:claim_off:${raceId}:${kind}`,
  }, { refresh: true });
}

/** After stock or entries change: only a race that claims guaranteed entry, and has a text that may no longer say it. */
export async function noteGuaranteeLost(tx: Prisma.TransactionClient, tasks: TasksService, raceId: string): Promise<void> {
  if (!(await tx.raceClaim.count({ where: { raceId, kind: 'guaranteed_entry', enabled: true } }))) return;
  if (!(await claimsReport(tx, { raceId })).some((r) => r.kind === 'guaranteed_entry')) return;
  await openClaimTextsTask(tx, tasks, raceId, 'guaranteed_entry');
}
