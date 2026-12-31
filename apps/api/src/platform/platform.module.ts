import { Global, Inject, Injectable, Module, OnApplicationBootstrap, OnApplicationShutdown, OnModuleDestroy } from '@nestjs/common';
import { loadConfig } from './config/config';
import type { AppConfig } from './config/config';
import { APP_CONFIG, PrismaService } from './database/prisma.service';
import { traces } from './errors/error-trace';
import { AccessGuard } from './access/access.guard';
import { AccessService } from './access/access.service';
import { PermissionRegistry } from './access/permissions';
import { AuditService } from './audit/audit.service';
import { SessionService } from './auth/session.service';
import { CustomerStepUpPolicy } from './auth/customer-step-up.policy';
import { ConsumerRegistry } from './events/consumers';
import { EventsService } from './events/events.service';
import { OutboxService } from './events/outbox.service';
import { EntityRegistry } from './entities/entity-registry';
import { FeatureFlagService, SettingsService } from './flags/flags.service';
import { FlagRegistry } from './flags/flag-registry';
import { RequiresFlagGuard } from './flags/requires-flag.guard';
import { RequiresModuleGuard } from './flags/requires-module.guard';
import { MaintenanceGuard } from './http/maintenance.guard';
import { RawBodyRoutes } from './http/raw-body';
import { MonitorAlertService } from './monitor/monitor-alert.service';
import { SecretHealth } from './crypto/secret-health';
import { SecretKeysService } from './crypto/secret-keys.service';
import { SystemMonitorService } from './monitor/system-monitor.service';
import { ApiKeyAuthService } from './integrations/api-key-auth.service';
import { CsrfGuard } from './http/csrf.guard';
import { AuthRateLimitGuard } from './http/rate-limit.guard';
import { IdempotencyService } from './idempotency/idempotency.service';
import { JobsService } from './jobs/jobs.service';
import { QUEUES, QUEUE_LIST } from './jobs/queues';
import { MAIL_SENDER, MailSender } from './mail/mail-sender';
import { MailService } from './mail/mail.service';
import { SmtpMailSender } from './mail/smtp-mail-sender';
import { MailTemplateRegistry } from './mail/templates';
import { NumberSequenceService } from './sequences/number-sequence.service';
import { FILE_STORAGE, FileStorage } from './storage/file-storage';
import { FilesystemFileStorage } from './storage/filesystem-storage';
import { StoredFileService } from './storage/stored-file.service';
import { ImageAssetService } from './media/image-asset.service';
import { IMAGE_PROCESSOR, type ImageProcessor, SharpImageProcessor, loadSharp, switchedOffProcessor } from './media/image-processor';
import { type MediaStore, PRIVATE_MEDIA_STORE, PUBLIC_MEDIA_STORE } from './media/media-storage';

export const QUEUE_DEFS = Symbol('QUEUE_DEFS');

/** Starts pg-boss, registers the workers and runs the outbox poller. Nothing else in the API starts jobs. */
@Injectable()
class PlatformLifecycle implements OnApplicationBootstrap, OnApplicationShutdown, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(ImageAssetService) private readonly media: ImageAssetService,
    @Inject(MonitorAlertService) private readonly monitorAlert: MonitorAlertService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.jobs.start(); // throws, and the API does not start, when pgboss or a declared queue is missing
    if (this.config.JOBS_WORKERS !== 'on') return;
    await this.jobs.work<{ deliveryId: string }>(QUEUES.eventsDeliver, async (d) => void (await this.events.processDelivery(d.deliveryId)));
    await this.jobs.work<{ outboundEmailId: string }>(QUEUES.mailSend, async (d) => this.mail.runJob(d.outboundEmailId));
    await this.jobs.work(QUEUES.eventsMaintenance, async () => this.events.maintenance());
    await this.jobs.schedule(QUEUES.eventsMaintenance, '*/5 * * * *');
    // Task 15.2a: due media purges, stuck uploads and the orphan sweep, every 15 minutes.
    await this.media.startWorkers();
    await this.monitorAlert.startWorkers();
    let running = false;
    this.timer = setInterval(() => {
      if (running) return;
      running = true;
      this.events.dispatchPending().catch(() => undefined).finally(() => { running = false; });
    }, this.config.EVENTS_POLL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
  }

  /** Last of all, when no request or job is left: the count of traces withheld in this minute is not lost (task 24.1). */
  onApplicationShutdown(): void {
    traces.flush();
  }
}

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    PrismaService,
    { provide: QUEUE_DEFS, useValue: QUEUE_LIST },
    { provide: JobsService, useFactory: (c: AppConfig, q: typeof QUEUE_LIST) => new JobsService(c, q), inject: [APP_CONFIG, QUEUE_DEFS] },
    ConsumerRegistry, OutboxService, EventsService, FeatureFlagService, SettingsService, RequiresModuleGuard,
    IdempotencyService, NumberSequenceService, EntityRegistry, MailTemplateRegistry, MailService, StoredFileService,
    AuditService, PermissionRegistry, AccessService, SessionService, CustomerStepUpPolicy, FlagRegistry,
    RequiresFlagGuard, CsrfGuard, AuthRateLimitGuard, AccessGuard, MaintenanceGuard, SecretKeysService, SecretHealth, SystemMonitorService, MonitorAlertService, ApiKeyAuthService, RawBodyRoutes,
    {
      provide: FILE_STORAGE,
      useFactory: (c: AppConfig): FileStorage =>
        new FilesystemFileStorage({ rootDir: c.FILE_STORAGE_DIR, signingKey: c.FILE_SIGNING_KEY, baseUrl: c.API_BASE_URL }),
      inject: [APP_CONFIG],
    },
    // Task 15.2a: race images. The private area is the same volume as other files; the public area is the one Caddy serves.
    {
      provide: PRIVATE_MEDIA_STORE,
      useFactory: (c: AppConfig): MediaStore => new FilesystemFileStorage({ rootDir: c.FILE_STORAGE_DIR, signingKey: c.FILE_SIGNING_KEY, baseUrl: c.API_BASE_URL }),
      inject: [APP_CONFIG],
    },
    {
      provide: PUBLIC_MEDIA_STORE,
      useFactory: (c: AppConfig): MediaStore => new FilesystemFileStorage({ rootDir: c.PUBLIC_MEDIA_DIR, signingKey: c.FILE_SIGNING_KEY, baseUrl: c.API_BASE_URL }),
      inject: [APP_CONFIG],
    },
    {
      provide: IMAGE_PROCESSOR,
      // If sharp's native library cannot load, uploads are switched off with a reason; nothing is stored unprocessed.
      useFactory: async (c: AppConfig): Promise<ImageProcessor> => {
        if (c.MEDIA_PROCESSING === 'off') return switchedOffProcessor();
        const { sharp, reason } = await loadSharp();
        return new SharpImageProcessor(sharp, reason);
      },
      inject: [APP_CONFIG],
    },
    ImageAssetService,
    { provide: MAIL_SENDER, useFactory: (c: AppConfig): MailSender => new SmtpMailSender(c.SMTP_HOST, c.SMTP_PORT, { tls: c.SMTP_TLS, user: c.SMTP_USER, password: c.SMTP_PASSWORD }), inject: [APP_CONFIG] },
    PlatformLifecycle,
  ],
  exports: [
    APP_CONFIG, PrismaService, JobsService, ConsumerRegistry, OutboxService, EventsService, FeatureFlagService, SettingsService,
    RequiresModuleGuard, IdempotencyService, NumberSequenceService, EntityRegistry, MailTemplateRegistry, MailService, StoredFileService, FILE_STORAGE,
    AuditService, PermissionRegistry, AccessService, SessionService, CustomerStepUpPolicy, FlagRegistry, RequiresFlagGuard, CsrfGuard, AuthRateLimitGuard, AccessGuard, MaintenanceGuard, SystemMonitorService,
    ApiKeyAuthService, RawBodyRoutes, ImageAssetService, IMAGE_PROCESSOR, PRIVATE_MEDIA_STORE, PUBLIC_MEDIA_STORE,
  ],
})
export class PlatformModule {}
