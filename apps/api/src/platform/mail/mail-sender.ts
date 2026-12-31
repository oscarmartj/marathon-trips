import { AppError } from '../errors/safe-error';

export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Extra headers, such as List-Unsubscribe for marketing mail. */
  headers?: Record<string, string>;
}

/**
 * Task 24.2: why the mail server did not take a message. `smtp_refused` is about this message and is final; the others
 * (no answer, a temporary reply, our account refused) pass and are retried.
 */
export type SmtpFailureReason = 'smtp_unreachable' | 'smtp_temporary' | 'smtp_setup' | 'smtp_refused' | 'smtp_unconfirmed';

/** Keeps the code callers and logs already know; the reason says whether trying again can help. */
export class MailDeliveryError extends AppError {
  constructor(public readonly reason: SmtpFailureReason) {
    super('smtp_send_failed', 'The mail server could not accept the message');
  }
}

export interface MailSender {
  /** Throws MailDeliveryError (or AppError('smtp_send_failed')) on failure; the message never carries the recipient. */
  send(message: MailMessage): Promise<{ providerMessageId: string }>;
}

export const MAIL_SENDER = Symbol('MAIL_SENDER');
