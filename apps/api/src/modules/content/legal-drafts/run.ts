import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../app.module';
import { loadConfig } from '../../../platform/config/config';
import { PrismaService } from '../../../platform/database/prisma.service';
import { ContentService } from '../content.service';
import { createLegalDrafts } from './create-drafts';
import { legalDrafts } from './index';

/**
 *   pnpm api:cli content:legal-drafts
 *
 * Task 12.3: creates the booking terms, privacy policy and complaints policy (en-AU) as draft legal pages, pending legal
 * review, without overwriting a page that already exists. Running it again changes nothing. Publishing the pages and
 * clearing the review notice are done by a person in the panel; replace every "[TO CONFIRM: ...]" first.
 */
export async function runLegalDrafts(print: (line: string) => void = console.log): Promise<number> {
  process.env.JOBS_WORKERS = 'off';
  loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const outcomes = await createLegalDrafts(app.get(PrismaService), app.get(ContentService), legalDrafts());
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
    print(e instanceof Error ? `Failed: ${(e as { code?: string }).code ?? e.name}` : 'Failed');
    return 1;
  } finally {
    await app.close();
  }
}
