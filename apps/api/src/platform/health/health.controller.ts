import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { HealthResponse } from '@mt/shared';
import { Public } from '../access/access.decorators';
import { AppConfig } from '../config/config';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';

/** Task 24.6. `timeoutMs`: how long an answer waits for the database. `reuseMs`: how long an answer is given again. */
const HEALTH_LIMITS = { timeoutMs: 2_000, reuseMs: 1_000, abandonMs: 10_000 } as const;

/**
 * 200 when the database answers, 503 when it does not (or not in time): there is no "degraded but serving" answer, and
 * the body is the same three fields either way, never an error. The route is public, so it costs little: one `SELECT 1`
 * in flight at most in this process, and an answer is reused for `reuseMs`, so at any request rate the database is
 * asked at most once a second. A question never answered is left behind after `abandonMs` and a new one is asked.
 */
@Controller('health')
@Public('liveness: status, APP_ENV and whether the database answers')
export class HealthController {
  private last: { up: boolean; at: number } | null = null;
  private probe: { answer: Promise<boolean>; since: number } | null = null;
  private checking: Promise<boolean> | null = null;

  constructor(
    // Explicit tokens: tsx (pnpm dev) does not emit decorator metadata, so never rely on type-based injection.
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthResponse> {
    const up = await this.databaseUp();
    res.status(up ? 200 : 503);
    res.setHeader('Cache-Control', 'no-store');
    return { status: up ? 'ok' : 'degraded', appEnv: this.config.APP_ENV, database: up ? 'up' : 'down' };
  }

  private databaseUp(): Promise<boolean> {
    if (this.last && performance.now() - this.last.at < HEALTH_LIMITS.reuseMs) return Promise.resolve(this.last.up);
    this.checking ??= this.ask().then((up) => {
      this.last = { up, at: performance.now() };
      this.checking = null;
      return up;
    });
    return this.checking;
  }

  private async ask(): Promise<boolean> {
    if (!this.probe || performance.now() - this.probe.since > HEALTH_LIMITS.abandonMs) {
      const probe = { since: performance.now(), answer: Promise.resolve(false) };
      probe.answer = (async () => {
        try {
          await this.prisma.$queryRaw`SELECT 1`;
          return true;
        } catch {
          return false;
        } finally {
          if (this.probe === probe) this.probe = null;
        }
      })();
      this.probe = probe;
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), HEALTH_LIMITS.timeoutMs); });
    try {
      return await Promise.race([this.probe.answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
