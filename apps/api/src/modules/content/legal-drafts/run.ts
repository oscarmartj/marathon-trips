import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../app.module';
import { loadConfig } from '../../../platform/config/config';
import { PrismaService } from '../../../platform/database/prisma.service';
import { traceCommandFailure } from '../../../platform/errors/console-failure';
import { ContentService } from '../content.service';
import { LegalDraftError, createLegalDrafts } from './create-drafts';
import { formatEffectiveDate, legalDrafts } from './index';
import type { LegalDraft } from './support';

/**
 *   pnpm api:cli content:legal-drafts
 *
 * Task 12.3: creates the booking terms, privacy policy and complaints policy (en-AU) as draft legal pages, pending legal
 * review, without overwriting a page that already exists. Running it again changes nothing. Publishing the pages and
 * clearing the review notice are done by a person in the panel; replace any "[TO CONFIRM: ...]" first (task 12.8: the
 * only one left is the contact marker, printed when the business details lack an email or a phone number). Task 12.5: the effective date in the texts is the
 * day the command runs (Brisbane time). The command never overwrites, so if the pages are published on another day, the
 * date must be corrected in the panel.
 */
export async function runLegalDrafts(print: (line: string) => void = console.log, drafts?: readonly LegalDraft[]): Promise<number> {
  // The one place the clock is read: the drafts take the effective date as a parameter.
  const toCreate = drafts ?? legalDrafts(formatEffectiveDate(new Date()));
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const outcomes = await createLegalDrafts(app.get(PrismaService), app.get(ContentService), toCreate);
    for (const o of outcomes) {
      if (o.result === 'created') {
        print(`created ${o.slug} (draft, pending legal review)`);
        for (const m of o.markers) print(`  to confirm before publishing: ${m}`);
      } else {
        print(`left ${o.slug}: a page with this address already exists${o.status ? ` (${o.status})` : ''}`);
      }
    }
    return 0;
  } catch (e) {
    if (e instanceof LegalDraftError && e.code === 'legal_draft_invalid') print(`Failed on ${e.slug}: ${e.code}. Nothing was written.`);
    else if (e instanceof LegalDraftError) print(`Failed on ${e.slug}: ${e.code}. Nothing was written for that page; run the command again to see which pages exist.`);
    else {
      traceCommandFailure('content:legal-drafts', e);
      print(e instanceof Error ? `Failed: ${(e as { code?: string }).code ?? e.name}` : 'Failed');
    }
    return 1;
  } finally {
    await app.close();
  }
}
