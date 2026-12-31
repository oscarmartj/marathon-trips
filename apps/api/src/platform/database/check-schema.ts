// Task 24.3: the same check as main.ts, on its own, so that the container can stop before the demo seed
// (scripts/api-entrypoint.sh): node dist/platform/database/check-schema.js
import { loadConfig } from '../config/config';
import { assertSchemaVersion } from './schema-version';

async function run(): Promise<void> {
  await assertSchemaVersion(loadConfig());
}

run().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'API failed to start');
  process.exit(1);
});
