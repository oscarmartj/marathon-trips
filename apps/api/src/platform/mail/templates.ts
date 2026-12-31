import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { AppError } from '../errors/safe-error';

export interface RenderContext {
  /** A short transaction before the send. What is written here is rolled back; see `MailDelivery.minted`. */
  tx: Prisma.TransactionClient;
  email: {
    /** Task 12.2: the key the email was queued with (a template registered for a prefix renders several keys). */
    templateKey: string;
    id: string; to: string; locale: string; customerId: string | null; relatedEntityType: string | null; relatedEntityId: string | null;
    /** Task 7.fix-2: how the email was queued, and when (a template may refuse wording put into use after that). */
    category?: 'transactional' | 'marketing'; queuedAt?: Date;
  };
  /** HMAC of the email id for unsubscribe links. */
  unsubscribeToken: string;
}

export interface RenderedMail {
  subject: string;
  text: string;
  html?: string;
  /** Task 12.2: the revision of the editable wording used, stored with the email (outbound_emails.templateRevision). */
  revision?: number;
}

/** Task 24.2: the email a delivery rule is asked about. */
export interface QueuedMail {
  id: string;
  templateKey: string;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  createdAt: Date;
}

export interface DeliveryContext {
  tx: Prisma.TransactionClient;
  email: QueuedMail;
  now: Date;
  /** A retry, a resend, or long after it was queued: what the email says may no longer be true. */
  late: boolean;
}

/** Task 24.2: what may happen to this kind of email when it cannot go out at once. */
export interface MailDelivery {
  /**
   * Nobody can tell how urgent it is (its wording is staff's): a temporary failure gets the quick retries only, not the
   * hours-long ones, and the console order leaves it to staff unless its kind is named.
   */
  staffDecides?: true;
  /**
   * For a template whose `render` writes something, such as the hash of a one-time token. Rendering happens in a part of
   * the transaction that is rolled back; this is asked right after it, and returns the write to make once the message is
   * with the mail server (or may be). A template that writes and does not declare it loses the write.
   */
  minted?(ctx: DeliveryContext): Promise<(tx: Prisma.TransactionClient) => Promise<unknown>>;
  /** true: what a new send would need is already used up (a payment link that has its token). */
  cannotResend?(ctx: DeliveryContext): Promise<boolean>;
  /** Asked before every send and resend. true: too late to be of use; marked `expired` and never sent. */
  isStale(ctx: DeliveryContext): Promise<boolean>;
  /** After a late email has been handed to the mail server, in a transaction of its own. A failure is only logged. */
  afterLateSend?(ctx: DeliveryContext): Promise<void>;
  /** A reference staff know the email's subject by, such as a booking reference. Never an address or a name. */
  reference?(tx: Prisma.TransactionClient, email: QueuedMail): Promise<string | null>;
}

const HOUR_MS = 3_600_000;
export const staleAfter = (hours: number) => async ({ email, now }: DeliveryContext): Promise<boolean> => now.getTime() - email.createdAt.getTime() > hours * HOUR_MS;
/** For a template that declares nothing: conservative. Every registered template declares its own (a test checks). */
export const DEFAULT_DELIVERY: MailDelivery = { isStale: staleAfter(24) };

export interface MailTemplate {
  delivery?: MailDelivery;
  key: string;
  version: number;
  /** Builds the message from ids at send time. The result is never stored; only its SHA-256 is. */
  render(ctx: RenderContext): Promise<RenderedMail>;
  /**
   * Task 7.fix-2: `all` = a transactional email of this template is checked at send time too, and an `all` suppression
   * (bounce, complaint) that came in after it was queued stops it (`suppressed`, never retried). Marketing email is
   * always checked against any suppression. Left out for sign-in, booking and payment emails that must still go out.
   */
  suppressedBy?: 'all';
}

@Injectable()
export class MailTemplateRegistry {
  private readonly templates = new Map<string, MailTemplate>();
  /** Task 12.2: one template renders every key under a prefix (custom.<slug>), for every version. */
  private readonly prefixes = new Map<string, MailTemplate>();

  register(t: MailTemplate): void {
    const id = `${t.key}@${t.version}`;
    if (this.templates.has(id)) throw new AppError('mail_template_duplicate', `Template ${id} is already registered`);
    // Whatever the start-up order: a key may never fall under a prefix registered before it (nor after: registerPrefix).
    if ([...this.prefixes.keys()].some((p) => t.key.startsWith(p))) throw new AppError('mail_template_overlap', `Template ${t.key} falls under a registered prefix`);
    this.templates.set(id, t);
  }

  /** Registers one template for every key that starts with `prefix` (which ends with a dot). */
  registerPrefix(prefix: string, t: MailTemplate): void {
    if (!/^[a-z][a-z0-9_]*\.$/.test(prefix)) throw new AppError('mail_template_prefix_invalid', `Prefix ${prefix} must be a word followed by a dot`);
    if ([...this.prefixes.keys()].some((p) => p.startsWith(prefix) || prefix.startsWith(p))) throw new AppError('mail_template_duplicate', `Prefix ${prefix} overlaps a registered prefix`);
    if ([...this.templates.values()].some((x) => x.key.startsWith(prefix))) throw new AppError('mail_template_overlap', `A registered template falls under ${prefix}`);
    this.prefixes.set(prefix, t);
  }

  /** Every registered template, the prefix ones included. */
  all(): MailTemplate[] {
    return [...this.templates.values(), ...this.prefixes.values()];
  }

  get(key: string, version: number): MailTemplate | undefined {
    const exact = this.templates.get(`${key}@${version}`);
    if (exact) return exact;
    for (const [p, t] of this.prefixes) if (key.startsWith(p) && key.length > p.length) return t;
    return undefined;
  }
}
