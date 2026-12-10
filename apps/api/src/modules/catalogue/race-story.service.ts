import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { updateEditionItinerarySchema, updateRaceStorySchema } from '@mt/shared';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../../platform/audit/audit.service';
import type { AuditActor } from '../../platform/audit/audit.service';
import { PrismaService } from '../../platform/database/prisma.service';
import { assertNoStoryClaimText, enabledMediaClaims } from './media-claims';
import { normaliseItinerary } from './race-story';
import { RaceService } from './race.service';
import { assertVersion, versionConflict, view } from './support';

type Actor = AuditActor & { id: string };

/**
 * Task 17.2: the story of a race (accent, challenge facts, "know before you go") and the itinerary of an edition. Both are
 * optional text for the public race page (17.6). Every write is optimistic (the row's version), audited with the before and
 * after, and refuses text that claims a partnership, accreditation or guaranteed entry the race has not switched on.
 */
@Injectable()
export class RaceStoryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RaceService) private readonly races: RaceService,
  ) {}

  private enabledClaims(tx: Prisma.TransactionClient, raceId: string): Promise<Set<string>> {
    return tx.raceClaim.findMany({ where: { raceId, enabled: true }, select: { kind: true } }).then(enabledMediaClaims);
  }

  async updateRaceStory(actor: Actor, id: string, input: z.infer<typeof updateRaceStorySchema>) {
    const { version, reason, accent, challengeFacts, knowBeforeYouGo } = input;
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.race.findFirst({ where: { id, deletedAt: null } });
      assertVersion(before, version, 'Race not found');
      const enabled = await this.enabledClaims(tx, id);
      assertNoStoryClaimText(enabled, ...(challengeFacts ?? []).flatMap((f) => [f.value, f.label]), ...(knowBeforeYouGo ?? []));
      const data = {
        ...(accent === undefined ? {} : { accent }),
        ...(challengeFacts === undefined ? {} : { challengeFacts }),
        ...(knowBeforeYouGo === undefined ? {} : { knowBeforeYouGo }),
      };
      const res = await tx.race.updateMany({ where: { id, version, deletedAt: null }, data: { ...data, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      const after = await tx.race.findUniqueOrThrow({ where: { id } });
      const pick = (r: typeof after) => ({ accent: r.accent, challengeFacts: r.challengeFacts, knowBeforeYouGo: r.knowBeforeYouGo });
      await this.audit.record(tx, { actor, action: 'catalogue.race.story_updated', entityType: 'Race', entityId: id, reason, before: view(pick(before)), after: view(pick(after)) });
    });
    return this.races.get(id);
  }

  async updateItinerary(actor: Actor, id: string, input: z.infer<typeof updateEditionItinerarySchema>) {
    const { version, reason, days } = input;
    const sorted = normaliseItinerary(days);
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.raceEdition.findFirst({ where: { id, race: { deletedAt: null } } });
      assertVersion(before, version, 'Edition not found');
      const enabled = await this.enabledClaims(tx, before.raceId);
      assertNoStoryClaimText(enabled, ...sorted.flatMap((d) => [d.title, d.text]));
      const res = await tx.raceEdition.updateMany({ where: { id, version }, data: { itinerary: sorted, version: { increment: 1 } } });
      if (res.count !== 1) throw versionConflict();
      const after = await tx.raceEdition.findUniqueOrThrow({ where: { id } });
      await this.audit.record(tx, { actor, action: 'catalogue.edition.itinerary_updated', entityType: 'RaceEdition', entityId: id, reason, before: view({ itinerary: before.itinerary }), after: view({ itinerary: after.itinerary }) });
    });
    return this.races.getEdition(id);
  }
}
