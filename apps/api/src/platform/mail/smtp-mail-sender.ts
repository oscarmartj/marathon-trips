import { createTransport } from 'nodemailer';
import type { AppConfig } from '../config/config';
import { MailDeliveryError, MailMessage, MailSender, SmtpFailureReason } from './mail-sender';

export interface SmtpSecurity {
  /** `implicit`: TLS from the first byte (port 465). `starttls`: the upgrade is required. `none`: plain text. */
  tls: AppConfig['SMTP_TLS'];
  user?: string;
  password?: string;
  /** An extra trusted certificate authority. For tests only: no environment variable reaches it. */
  ca?: string;
  /** How long a silent server is waited for. For tests only: no environment variable reaches it. */
  timeoutMs?: number;
}

/** Replies about signing in: they say nothing about the message, whichever command they answer. */
const SIGN_IN_REPLIES = new Set([530, 534, 535, 538]);
/**
 * The commands whose 5xx reply refuses this message. A refused greeting, sign-in or sender (MAIL FROM: an unverified
 * domain, a suspended account) refuses us, not the message, and can be put right.
 */
const MESSAGE_COMMANDS = new Set(['RCPT TO', 'DATA']);

/**
 * Enhanced status codes that, on a recipient or message reply, are still about us: policy and authentication (5.7.x),
 * a bad sender address (5.1.7, 5.1.8) and our quotas (5.4.5, 5.5.3). Any other 5xx there is about this message, a full
 * mailbox (5.2.2) included.
 */
const ABOUT_US = /^5\.(7\.\d+|1\.[78]|4\.5|5\.3)$/;
/**
 * Task 24.13: 5.7.1 to a recipient is either their policy or ours refused (no relaying, sender not verified, not signed
 * in, over our limit, blocked by reputation). These words keep it ours, so that an outage of our account is not hidden.
 */
const SPEAKS_OF_US = /relay|\bsend|\bfrom\b|verif|authenticat|\bauth\b|account|quota|limit|suspend|domain|\bspf\b|dkim|dmarc|block|blacklist|reputation|spamhaus|\bip\b/i;

/** Whether a 5xx on the recipient or the message is nevertheless about us. The reply is only matched, never kept. */
function aboutUs(command: string, response: string): boolean {
  const enhanced = /^\d{3}[ -](\d\.\d{1,3}\.\d{1,3})/.exec(response)?.[1] ?? '';
  // Addresses are cut out first: a word in one says nothing about the reply.
  const text = response.replace(/<[^>]*>|\S+@\S+/g, ' ');
  if (enhanced === '5.2.2') return /\bsend/i.test(text);
  if (enhanced === '5.7.1' && command === 'RCPT TO') return SPEAKS_OF_US.test(text);
  return ABOUT_US.test(enhanced);
}

/** `bodyLeft`: the message itself had been handed to the connection when it failed. */
export function classifySmtpError(err: unknown, bodyLeft = false): SmtpFailureReason {
  const e = (err ?? {}) as { code?: string; responseCode?: number; command?: string; response?: string };
  const reply = e.responseCode ?? 0;
  if (e.code === 'EAUTH' || e.code === 'ENOAUTH' || SIGN_IN_REPLIES.has(reply)) return 'smtp_setup';
  if (reply >= 400 && reply < 500) return 'smtp_temporary';
  if (reply >= 500) {
    return MESSAGE_COMMANDS.has(e.command ?? '') && !aboutUs(e.command ?? '', e.response ?? '') ? 'smtp_refused' : 'smtp_setup';
  }
  // No reply after the message left: the server may have taken it, so sending again could make a second copy.
  if (bodyLeft) return 'smtp_unconfirmed';
  // No reply at all. An envelope nodemailer will not even offer (no usable recipient) is final.
  return e.code === 'EENVELOPE' ? 'smtp_refused' : 'smtp_unreachable';
}

/** SMTP through nodemailer. Locally it talks to Mailpit (docker compose service "mail"), in plain text. */
export class SmtpMailSender implements MailSender {
  private readonly options: Parameters<typeof createTransport>[0] & object;

  constructor(host: string, port: number, security: SmtpSecurity = { tls: 'none' }) {
    const { tls, user, password, ca, timeoutMs } = security;
    this.options = {
      host, port, connectionTimeout: timeoutMs ?? 10_000, greetingTimeout: timeoutMs ?? 10_000, socketTimeout: timeoutMs ?? 20_000,
      secure: tls === 'implicit',
      // requireTLS fails the send when the server does not offer the upgrade: never a fallback to plain text.
      requireTLS: tls === 'starttls',
      ignoreTLS: tls === 'none',
      // Explicit, so that NODE_TLS_REJECT_UNAUTHORIZED cannot switch verification off.
      tls: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
      // forceAuth: with a password set, a server that offers no sign-in is an error, not a reason to send without it.
      ...(user && password ? { auth: { user, pass: password }, forceAuth: true } : {}),
    };
  }

  async send(message: MailMessage): Promise<{ providerMessageId: string }> {
    // One transport for one message (nothing is pooled), so what its connection reports is about this message only.
    let bodyLeft = false;
    const quiet = () => undefined;
    // nodemailer reports `tnx: message` once the message has been streamed to the server. Nothing is written anywhere:
    // the entries can name addresses.
    const info = (entry: unknown) => {
      if ((entry as { tnx?: string } | undefined)?.tnx === 'message') bodyLeft = true;
    };
    const transport = createTransport({ ...this.options, logger: { level: quiet, trace: quiet, debug: quiet, info, warn: quiet, error: quiet, fatal: quiet } } as never);
    try {
      const sent = (await transport.sendMail({
        from: message.from, to: message.to, subject: message.subject, text: message.text, html: message.html, headers: message.headers,
      })) as { messageId?: string };
      return { providerMessageId: String(sent.messageId) };
    } catch (err) {
      // The original error can quote the recipient; keep only a fixed code.
      throw new MailDeliveryError(classifySmtpError(err, bodyLeft));
    } finally {
      transport.close();
    }
  }

  /** Kept for callers that close what they open: each send closes its own connection. */
  close(): void {}
}
