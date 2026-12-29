import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { loadConfig } from '../src/platform/config/config';

/**
 * Puts a redirect in the database without going through the API, or takes it out again (task 21.5): the API no longer
 * writes a redirect from a page of the application, and the spec needs one left from when it did. Not an HTTP route;
 * refuses to run outside test and ci. Usage: tsx scripts/e2e-legacy-redirect.ts add <from> <to> | remove <from>
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (config.APP_ENV !== 'test' && config.APP_ENV !== 'ci') throw new Error('e2e-legacy-redirect runs only with APP_ENV=test or ci');
  const [action, fromPath, toPath] = process.argv.slice(2);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
  try {
    if (action === 'add' && fromPath && toPath) await prisma.contentRedirect.upsert({ where: { fromPath }, create: { fromPath, toPath, statusCode: 302 }, update: { toPath, enabled: true } });
    else if (action === 'remove' && fromPath) await prisma.contentRedirect.deleteMany({ where: { fromPath } });
    else throw new Error('usage: e2e-legacy-redirect.ts add <from> <to> | remove <from>');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : 'e2e-legacy-redirect failed');
  process.exit(1);
});
