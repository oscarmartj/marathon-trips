import { Inject, Injectable } from '@nestjs/common';
import { boughtNames } from '../../platform/claims';
import { AUTOMATION_EMAIL_TEMPLATES, automationTemplateKey, isCustomerTemplate } from '@mt/shared';
import type { AppConfig } from '../../platform/config/config';
import { APP_CONFIG } from '../../platform/database/prisma.service';
import { AppError } from '../../platform/errors/safe-error';
import { MAIL_NOT_SENDABLE } from '../../platform/mail/mail.service';
import type { MailDelivery, MailTemplate, RenderContext, RenderedMail } from '../../platform/mail/templates';
import { CustomTemplatesService, TemplatesService } from '../templates';
import type { CustomAudience } from '../templates';
import { loadEntity } from './facts';
import { publicTripNames } from '../catalogue';

const en = (v: unknown): string => {
  const o = (v ?? {}) as Record<string, string>;
  return o['en-AU'] ?? Object.values(o)[0] ?? '';
};

const ADMIN_PATH = { Booking: 'bookings', Quote: 'quotes', Package: 'packages' } as const;

/**
 * The emails an automation sends (task 7.4). The wording is only ever a template staff put into use in the templates
 * panel (task 5.4); there is no built-in text, so with no template in use nothing is sent. Values are read from ids at
 * send time. Customer notices carry no amount; the staff notice carries no customer name or address.
 */
@Injectable()
export class AutomationEmails {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(TemplatesService) private readonly templates: TemplatesService,
    @Inject(CustomTemplatesService) private readonly custom: CustomTemplatesService,
  ) {}

  mailTemplates(): MailTemplate[] {
    // Task 24.2: staff can reword these, so how urgent one is cannot be known: staff decide whether to send it again.
    const delivery: MailDelivery = { autoRetry: false, isStale: async () => false };
    // Customer notices are checked for an `all` suppression again at send time (task 7.fix-2): a bounce or complaint after
    // queueing stops a retry. Those queued as marketing (no service acknowledgement) are checked for any suppression.
    return AUTOMATION_EMAIL_TEMPLATES.map((t) => {
      const audience: CustomAudience = isCustomerTemplate(t) ? 'customer' : 'staff';
      return { key: automationTemplateKey(t), version: 1, delivery, render: (ctx: RenderContext) => this.render(automationTemplateKey(t), audience, ctx), ...(audience === 'customer' ? { suppressedBy: 'all' as const } : {}) };
    });
  }

  /**
   * Task 12.2: the one template every custom key (custom.<slug>) is sent with, registered for the prefix. It reads the
   * definition at send time and refuses an archived one, or an email queued for another audience than the template's.
   * `all` suppression for every custom email, staff ones included (a bounced staff address gets none either).
   */
  customMailTemplate(): MailTemplate {
    return {
      key: 'custom.*', version: 1, suppressedBy: 'all',
      // Task 24.2: as for the built-in notices above: never retried automatically.
      delivery: { autoRetry: false, isStale: async () => false },
      render: async (ctx: RenderContext) => {
        const row = await this.custom.resolve(ctx.tx, ctx.email.templateKey);
        if (!row || row.status !== 'active') throw new AppError(MAIL_NOT_SENDABLE, 'This template is archived or unknown');
        const queuedFor: CustomAudience | null = ctx.email.customerId && (ctx.email.relatedEntityType === 'Booking' || ctx.email.relatedEntityType === 'Quote') ? 'customer'
          : !ctx.email.customerId && ctx.email.relatedEntityType === 'AutomationRun' ? 'staff' : null;
        if (queuedFor !== row.audience) throw new AppError(MAIL_NOT_SENDABLE, 'This email was not queued for the template’s audience');
        return this.render(row.key, row.audience, ctx);
      },
    };
  }

  private url(path: string): string {
    return `${new URL(this.config.WEB_ORIGIN).origin}${path}`;
  }

  private async render(key: string, audience: CustomAudience, ctx: RenderContext): Promise<RenderedMail> {
    const values = audience === 'customer' ? await this.customerValues(ctx) : await this.staffValues(ctx);
    if (audience === 'customer' && ctx.email.category === 'transactional' && ctx.email.queuedAt) {
      // Task 7.fix-2: a notice was a service message for the wording in use when it was queued. Wording put into use
      // since then was never confirmed as one, so the notice is not sent (failed at once, no retries).
      const changed = await ctx.tx.messageTemplate.count({ where: { channel: 'email', key, status: 'active', updatedAt: { gt: ctx.email.queuedAt } } });
      if (changed > 0) throw new AppError(MAIL_NOT_SENDABLE, 'The wording changed after this service notice was queued');
    }
    const out = await this.templates.renderEmail(ctx.tx, key, ctx.email.locale, values);
    if (!out) throw new AppError(MAIL_NOT_SENDABLE, 'The template for this email is not in use');
    // A notice queued as marketing carries the unsubscribe link in its body too, not only the List-Unsubscribe header.
    const footer = ctx.email.category === 'marketing'
      ? `\n\n--\nTo stop these emails, use this unsubscribe link: ${this.url(`/unsubscribe#ref=${ctx.email.id}.${ctx.unsubscribeToken}`)}\n`
      : '';
    return { subject: out.subject, text: `${out.text}${footer}`, revision: out.revision };
  }

  private async customerValues(ctx: RenderContext): Promise<Record<string, string>> {
    const type = ctx.email.relatedEntityType;
    const id = ctx.email.relatedEntityId;
    if ((type !== 'Booking' && type !== 'Quote') || !id) throw new AppError(MAIL_NOT_SENDABLE, 'The email is not linked to a booking or quote');
    const entity = await loadEntity(ctx.tx, type, id);
    const rec = entity?.entityType === 'Booking' ? entity.booking : entity?.entityType === 'Quote' ? entity.quote : null;
    if (!rec || rec.customer.unavailable) throw new AppError(MAIL_NOT_SENDABLE, 'The record or its customer is no longer available');
    // Task 22.5: a booking keeps the names it was bought under; a quote is still an offer.
    const names = type === 'Booking'
      ? boughtNames(await ctx.tx.bookingSnapshot.findMany({ where: { bookingId: id, version: 1 }, select: { shownNames: true } }), rec.trip.raceName, rec.trip.packageName)
      : await publicTripNames(ctx.tx, rec.packageId);
    const trip = `${en(names.raceName)} ${rec.trip.year}: ${en(names.packageName)}`;
    const link = this.url(type === 'Booking' ? `/trips/requests/${rec.reference}` : `/quotes/${rec.reference}`);
    return { givenName: rec.customer.givenName, reference: rec.reference, trip, link };
  }

  private async staffValues(ctx: RenderContext): Promise<Record<string, string>> {
    const runId = ctx.email.relatedEntityType === 'AutomationRun' ? ctx.email.relatedEntityId : null;
    const run = runId ? await ctx.tx.automationRun.findUnique({ where: { id: runId }, select: { entityType: true, entityId: true, rule: { select: { id: true, name: true } } } }) : null;
    if (!run) throw new AppError(MAIL_NOT_SENDABLE, 'The automation run is gone');
    let reference = '';
    let adminLink = this.url(`/admin/automations/${run.rule.id}`);
    if ((run.entityType === 'Booking' || run.entityType === 'Quote' || run.entityType === 'Package') && run.entityId) {
      const entity = await loadEntity(ctx.tx, run.entityType, run.entityId);
      if (entity?.entityType === 'Booking') reference = entity.booking.reference;
      if (entity?.entityType === 'Quote') reference = entity.quote.reference;
      adminLink = this.url(`/admin/${ADMIN_PATH[run.entityType]}/${run.entityId}`);
    }
    return { ruleName: run.rule.name, reference, adminLink };
  }
}
