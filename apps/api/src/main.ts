import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './platform/config/config';
import { SecretKeysService } from './platform/crypto/secret-keys.service';
import { assertSchemaVersion } from './platform/database/schema-version';
import { errorTrace } from './platform/errors/error-trace';
import { configureApp } from './platform/http/configure-app';

async function bootstrap(): Promise<void> {
  const config = loadConfig(); // throws before anything starts if APP_ENV or DATABASE_URL is missing
  await assertSchemaVersion(config); // one line and exit 1 when the schema is behind (task 24.3)
  const app = await NestFactory.create(AppModule);
  configureApp(app, config);
  app.enableShutdownHooks();
  await app.listen(config.API_PORT, '0.0.0.0');
  // Task 24.5: whether the configured keys read every stored secret. In the background, and it only warns.
  app.get(SecretKeysService).warnAtStart().catch((err: unknown) => {
    const { error, code } = errorTrace(err);
    console.error(`The stored secrets could not be checked (${error}, ${code})`);
  });
}

bootstrap().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'API failed to start');
  process.exit(1);
});
