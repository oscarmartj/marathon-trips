import { createTransport, Transporter } from 'nodemailer';
import type { AppConfig } from '../config/config';
import { AppError } from '../errors/safe-error';
import { MailMessage, MailSender } from './mail-sender';

export interface SmtpSecurity {
  /** `implicit`: TLS from the first byte (port 465). `starttls`: the upgrade is required. `none`: plain text. */
  tls: AppConfig['SMTP_TLS'];
  user?: string;
  password?: string;
  /** An extra trusted certificate authority. For tests only: no environment variable reaches it. */
  ca?: string;
}

/** SMTP through nodemailer. Locally it talks to Mailpit (docker compose service "mail"), in plain text. */
export class SmtpMailSender implements MailSender {
  private readonly transport: Transporter;

  constructor(host: string, port: number, security: SmtpSecurity = { tls: 'none' }) {
    const { tls, user, password, ca } = security;
    this.transport = createTransport({
      host, port, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
      secure: tls === 'implicit',
      // requireTLS fails the send when the server does not offer the upgrade: never a fallback to plain text.
      requireTLS: tls === 'starttls',
      ignoreTLS: tls === 'none',
      // Explicit, so that NODE_TLS_REJECT_UNAUTHORIZED cannot switch verification off.
      tls: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
      // forceAuth: with a password set, a server that offers no sign-in is an error, not a reason to send without it.
      ...(user && password ? { auth: { user, pass: password }, forceAuth: true } : {}),
    });
  }

  async send(message: MailMessage): Promise<{ providerMessageId: string }> {
    try {
      const info = await this.transport.sendMail({
        from: message.from, to: message.to, subject: message.subject, text: message.text, html: message.html, headers: message.headers,
      });
      return { providerMessageId: String(info.messageId) };
    } catch {
      // The original error can quote the recipient; keep only a fixed code.
      throw new AppError('smtp_send_failed', 'The mail server could not accept the message');
    }
  }

  close(): void {
    this.transport.close();
  }
}
