// Task 22.3: what migration 0057 does to an ordinary page published at the address of a legal one, run again as it is written
// on such a page, in a transaction that is always rolled back.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '../../../src/generated/prisma/client';
import { TasksService } from '../../../src/platform/common/tasks/tasks.service';
import { TestApp, makeApp } from '../../support/auth';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const sql = readFileSync(join(process.cwd(), 'prisma/migrations/0057_content_pending_changes/migration.sql'), 'utf8');
const block = /-- BEGIN legal addresses\n([\s\S]*?)-- END legal addresses/.exec(sql)?.[1] ?? '';

let t: TestApp;
let owner: PrismaClient;
beforeAll(async () => {
  t = await makeApp();
  owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL! }) });
});
afterAll(async () => {
  await owner.$disconnect();
  await t.close();
});

describe('migration 0057: ordinary pages at a legal address', () => {
  it('a published one becomes legal and pending, with the task the content service would open; a draft gets no task', async () => {
    const rollback = new Error('rollback');
    await owner.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE "content_pages" DROP CONSTRAINT "content_pages_legal_slug"');
      const page = (slug: string, live: boolean) => tx.contentPage.create({ data: { slug, locale: 'pt-PT', title: 'x', body: 'Same words.', version: 4, ...(live ? { status: 'published', publishedAt: new Date() } : {}) } });
      const [live, draft, other] = [await page('terms', true), await page('privacy', false), await page('about', true)];
      await tx.$executeRawUnsafe(block);
      const now = (id: string) => tx.contentPage.findUniqueOrThrow({ where: { id }, select: { kind: true, legalReviewPending: true, body: true, version: true } });
      for (const p of [live, draft]) expect(await now(p.id)).toEqual({ kind: 'legal', legalReviewPending: true, body: 'Same words.', version: 5 });
      expect(await now(other.id)).toMatchObject({ kind: 'general', version: 4 });
      const tasks = await tx.task.findMany({ where: { entityType: 'ContentPage', entityId: { in: [live.id, draft.id, other.id] } } });
      expect(tasks).toHaveLength(1);
      const [made] = tasks;
      expect(made).toMatchObject({ title: 'Review the legal page terms (pt-PT)', entityId: live.id, status: 'open', source: 'system', sourceRef: `content:legal_review:${live.id}` });
      const found = await tx.searchDocument.findMany({ where: { entityType: 'Task', entityId: made!.id }, select: { title: true, subtitle: true, permissionKey: true } });
      expect(found).toEqual([{ title: made!.title, subtitle: 'open', permissionKey: 'common.task.read' }]);
      // The service takes it for its own: no second task while it is open, and it closes with the review.
      const tasksService = t.app.get(TasksService);
      expect((await tasksService.createSystemIn(tx, { title: 'x', entityType: 'ContentPage', entityId: live.id, sourceRef: `content:legal_review:${live.id}` })).id).toBe(made!.id);
      expect(await tasksService.closeSystemIn(tx, `content:legal_review:${live.id}`)).toBe(1);
      // Run again, it finds nothing to do.
      await tx.$executeRawUnsafe(block);
      expect((await now(live.id)).version).toBe(5);
      throw rollback;
    }, { timeout: 30_000 }).catch((e) => { if (e !== rollback) throw e; });
  });
});
