import { Inject, Injectable } from '@nestjs/common';
import { brand } from '@mt/shared';
import { z } from 'zod';
import type { AppConfig } from '../config/config';
import { APP_CONFIG } from '../database/prisma.service';
import { AppError } from '../errors/safe-error';
import { SettingsService } from '../flags/flags.service';
import { JobsService } from '../jobs/jobs.service';
import { QUEUES } from '../jobs/queues';
import { MAIL_NOT_SENDABLE, MAIL_SKIPPED, MailService } from '../mail/mail.service';
import { MailTemplateRegistry, type RenderContext, type RenderedMail } from '../mail/templates';
import { MONITOR_ALERT_MESSAGES } from './monitor-alert.messages';
import { MONITOR_ALERT_SETTING, SystemMonitorService } from './system-monitor.service';

export { MONITOR_ALERT_SETTING };
export const MONITOR_ALERT_TEMPLATE = { key: 'platform.monitor_attention', version: 1 } as const;

const brisbaneDay = (at: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/**
 * Task 24.6: tells the owners by email that the monitor's status is `attention`. Looked at every hour, so a problem is
 * told the day it appears and a missed hour costs nothing; the dedupe key allows one email per owner and Brisbane day.
 * The reasons are read again when the email is sent (only fixed codes, never data), and the mail service's own guard
 * decides who can receive anything outside production.
 */
@Injectable()
export class MonitorAlertService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(SystemMonitorService) private readonly monitor: SystemMonitorService,
    @Inject(MailTemplateRegistry) templates: MailTemplateRegistry,
    @Inject(SettingsService) settings: SettingsService,
  ) {
    settings.define(MONITOR_ALERT_SETTING, z.boolean(), 1, { description: 'Email the owners, at most once a day, when the system monitor needs attention' });
    templates.register({ ...MONITOR_ALERT_TEMPLATE, render: (ctx) => this.render(ctx) });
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
      const { created } = await this.mail.enqueue({
        to: owner.email, templateKey: MONITOR_ALERT_TEMPLATE.key, templateVersion: MONITOR_ALERT_TEMPLATE.version, locale: 'en-AU',
        dedupeKey: `monitor:attention:${brisbaneDay(now)}:${owner.id}`, relatedEntityType: 'User', relatedEntityId: owner.id,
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
    const link = `${new URL(this.config.WEB_ORIGIN).origin}/api/admin/system/status`;
    return {
      subject: words.subject.replace('{brand}', brand.name),
      text: [words.intro, '', ...[...status.reasons].sort().map((r) => `- ${r}`), '', words.open, link, '', words.guide, words.off.replace('{setting}', MONITOR_ALERT_SETTING)].join('\n'),
    };
  }
}
