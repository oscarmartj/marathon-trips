import { Inject, Injectable } from '@nestjs/common';
import { brand } from '@mt/shared';
import { z } from 'zod';
import type { AppConfig } from '../config/config';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { AppError } from '../errors/safe-error';
import { SettingsService } from '../flags/flags.service';
import { JobsService } from '../jobs/jobs.service';
import { QUEUES } from '../jobs/queues';
import { MAIL_NOT_SENDABLE, MAIL_SKIPPED, MailService } from '../mail/mail.service';
import { MailTemplateRegistry, staleAfter, type RenderContext, type RenderedMail } from '../mail/templates';
import { MONITOR_ALERT_MESSAGES } from './monitor-alert.messages';
import { MONITOR_ALERT_SETTING, SystemMonitorService } from './system-monitor.service';

export { MONITOR_ALERT_SETTING };
export const MONITOR_ALERT_TEMPLATE = { key: 'platform.monitor_attention', version: 1 } as const;

const brisbaneDay = (at: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** The reasons `render` gives for not sending after all. */
const CANCELLED_AT_SEND: ReadonlySet<string> = new Set(['monitor_alert_off', 'monitor_ok']);
const usesUpTheDay = (e: { status: string; error: string | null }): boolean =>
  e.status !== 'failed' && !(e.status === 'suppressed' && CANCELLED_AT_SEND.has(e.error ?? ''));

/**
 * Task 24.6: tells the owners by email that the monitor's status is `attention`. Looked at every hour, so a missed hour
 * costs nothing. One email per owner and Brisbane day: an email queued or handled by the mail service uses up the day; one
 * cancelled when it was about to be sent (all fine again, turned off) or one that failed does not, and a later hour tries
 * again. One the mail guard suppressed (mail mode, allow list) does use it up: the next hour would end the same way.
 * The reasons are read again when the email is sent (only fixed codes, never data), and the mail service's own guard
 * decides who can receive anything outside production.
 */
@Injectable()
export class MonitorAlertService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(SystemMonitorService) private readonly monitor: SystemMonitorService,
    @Inject(MailTemplateRegistry) templates: MailTemplateRegistry,
    @Inject(SettingsService) settings: SettingsService,
  ) {
    settings.define(MONITOR_ALERT_SETTING, z.boolean(), 1, { description: 'Email the owners, at most once a day, when the system monitor needs attention' });
    // Task 24.2: after a day the next one says it better; the reasons are read again at every send.
    templates.register({ ...MONITOR_ALERT_TEMPLATE, render: (ctx) => this.render(ctx), delivery: { isStale: staleAfter(24) } });
  }

  async startWorkers(): Promise<void> {
    await this.jobs.work(QUEUES.monitorAlert, async () => void (await this.run()));
    await this.jobs.schedule(QUEUES.monitorAlert, '23 * * * *');
  }

  /** Queues today's email to each owner who has not had one, if something needs attention. */
  async run(now: Date = new Date()): Promise<{ queued: number }> {
    const status = await this.monitor.status(now);
    if (status.status === 'ok' || !status.alertEmail.enabled) return { queued: 0 };
    let queued = 0;
    for (const owner of await this.monitor.ownerRecipients()) {
      const day = `monitor:attention:${brisbaneDay(now)}:${owner.id}`;
      const today = await this.prisma.outboundEmail.findMany({ where: { dedupeKey: { startsWith: day } }, select: { status: true, error: true } });
      if (today.some(usesUpTheDay)) continue;
      // Numbered, so that two runs at once still make one email.
      const { created } = await this.mail.enqueue({
        to: owner.email, templateKey: MONITOR_ALERT_TEMPLATE.key, templateVersion: MONITOR_ALERT_TEMPLATE.version, locale: 'en-AU',
        dedupeKey: `${day}:${today.length}`, relatedEntityType: 'User', relatedEntityId: owner.id,
      });
      if (created) queued += 1;
    }
    return { queued };
  }

  private async render(ctx: RenderContext): Promise<RenderedMail> {
    const status = await this.monitor.status();
    if (!status.alertEmail.enabled) throw new AppError(MAIL_SKIPPED, 'monitor_alert_off');
    if (status.status === 'ok') throw new AppError(MAIL_SKIPPED, 'monitor_ok');
    if (!(await this.monitor.ownerRecipients()).some((o) => o.id === ctx.email.relatedEntityId)) {
      throw new AppError(MAIL_NOT_SENDABLE, 'The recipient is no longer an owner');
    }
    const words = MONITOR_ALERT_MESSAGES[ctx.email.locale] ?? MONITOR_ALERT_MESSAGES['en-AU']!;
    // The panel page that shows the reasons and has the control to turn this email off.
    const link = `${new URL(this.config.WEB_ORIGIN).origin}/admin/settings`;
    return {
      subject: words.subject.replace('{brand}', brand.name),
      text: [words.intro, '', ...[...status.reasons].sort().map((r) => `- ${r}`), '', words.open, link, '', words.guide, words.off].join('\n'),
    };
  }
}
