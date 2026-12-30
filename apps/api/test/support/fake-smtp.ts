import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';

export interface Received {
  from: string;
  to: string[];
  data: string;
  /** Whether the message arrived over TLS, and the user that had signed in. */
  encrypted: boolean;
  user: string | null;
}

export interface TestCertificate {
  key: string;
  cert: string;
}

/** A throwaway self-signed certificate for 127.0.0.1, made at test time so no private key lives in the repository. */
export function makeTestCertificate(): TestCertificate {
  const dir = mkdtempSync(join(tmpdir(), 'mt-smtp-cert-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
    return { key: readFileSync(join(dir, 'key.pem'), 'utf8'), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface FakeSmtpOptions {
  /** `starttls` offers STARTTLS and refuses everything else before it; `implicit` speaks TLS from the first byte. */
  tls?: { mode: 'starttls' | 'implicit'; certificate: TestCertificate };
  /** When given, MAIL is refused until this user has signed in with AUTH PLAIN. */
  auth?: { user: string; password: string };
}

export interface FakeSmtp {
  port: number;
  received: Received[];
  /** Every command line the clients sent (message data excluded), with whether it came over TLS. */
  commands: Array<{ line: string; encrypted: boolean }>;
  close(): Promise<void>;
  /** Change at any time. `down`: connections are dropped. `refuse`: that command is answered with `reply`. `acceptDelayMs`: a slow server. */
  behaviour: { down?: boolean; refuse?: { command: 'MAIL FROM' | 'RCPT TO' | 'DATA'; reply: string }; finalReply?: string; acceptDelayMs?: number };
}

/**
 * A minimal SMTP server for tests (no relay): enough for nodemailer to deliver one message. Without options it takes
 * anything in plain text, like the development mail catcher; with `tls` and `auth` it is strict, like a real provider.
 */
export async function startFakeSmtp(options: FakeSmtpOptions = {}): Promise<FakeSmtp> {
  const received: Received[] = [];
  const commands: FakeSmtp['commands'] = [];
  const sockets = new Set<Socket>();
  const behaviour: FakeSmtp['behaviour'] = {};
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
  };
  const secured = (socket: Socket): TLSSocket => {
    const tlsSocket = new TLSSocket(socket, { isServer: true, key: options.tls!.certificate.key, cert: options.tls!.certificate.cert });
    track(tlsSocket);
    return tlsSocket;
  };

  const session = (socket: Socket, encrypted: boolean) => {
    let inData = false;
    let user: string | null = null;
    const blank = (): Received => ({ from: '', to: [], data: '', encrypted, user: null });
    let current = blank();
    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          current.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          received.push(current);
          current = blank();
          const reply = `${behaviour.finalReply ?? '250 OK queued as fake-id'}\r\n`;
          if (behaviour.acceptDelayMs) setTimeout(() => socket.write(reply), behaviour.acceptDelayMs);
          else socket.write(reply);
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        commands.push({ line, encrypted });
        const cmd = line.toUpperCase();
        const mustUpgrade = options.tls?.mode === 'starttls' && !encrypted;
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) {
          const extension = mustUpgrade ? 'STARTTLS' : options.auth ? 'AUTH PLAIN' : null;
          socket.write(extension ? `250-fake\r\n250 ${extension}\r\n` : '250 fake\r\n');
        } else if (cmd === 'STARTTLS') {
          if (!mustUpgrade) { socket.write('502 not offered\r\n'); continue; }
          socket.removeListener('data', onData);
          socket.write('220 go ahead\r\n');
          session(secured(socket), true);
          return;
        } else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else if (behaviour.refuse && cmd.startsWith(behaviour.refuse.command)) socket.write(`${behaviour.refuse.reply}\r\n`);
        else if (mustUpgrade) socket.write('530 5.7.0 Must issue a STARTTLS command first\r\n');
        else if (cmd.startsWith('AUTH PLAIN ')) {
          const [, name, password] = Buffer.from(line.slice(11), 'base64').toString('utf8').split('\0');
          if (options.auth && name === options.auth.user && password === options.auth.password) { user = name; socket.write('235 OK\r\n'); }
          else socket.write('535 5.7.8 Authentication failed\r\n');
        }
        else if (cmd.startsWith('MAIL FROM')) {
          if (options.auth && !user) { socket.write('530 5.7.0 Authentication required\r\n'); continue; }
          current.from = line.slice(10);
          current.user = user;
          socket.write('250 OK\r\n');
        }
        else if (cmd.startsWith('RCPT TO')) { current.to.push(line.slice(8)); socket.write('250 OK\r\n'); }
        else if (cmd === 'DATA') { inData = true; socket.write('354 go\r\n'); }
        else socket.write('250 OK\r\n');
      }
    };
    socket.on('data', onData);
  };

  const server: Server = createServer((raw) => {
    track(raw);
    if (behaviour.down) { raw.destroy(); return; }
    const implicit = options.tls?.mode === 'implicit';
    const socket = implicit ? secured(raw) : raw;
    socket.write('220 fake ESMTP\r\n');
    session(socket, implicit);
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const port = (server.address() as { port: number }).port;
  return { port, received, commands, behaviour, close: () => new Promise((res) => { server.close(() => res()); sockets.forEach((s) => s.destroy()); }) };
}
