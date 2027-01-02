import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { AuditService, NIL_UUID, SYSTEM_ACTOR } from '../audit/audit.service';
import type { AppConfig } from '../config/config';
import { emailHash } from '../crypto/hmac';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { QUEUES } from '../jobs/queues';
import { takeUnwritten } from './unwritten-attempts';

/**
 * Task 22.8: one audit row per account and hour for the staff sign-in attempts the audit did not write one by one, with how
 * many there were and from how many sources (an IPv4 address or an IPv6 /64). It says nothing else: neither which address
 * nor whether a password was right. An address with no staff account is a row about nobody, as its failures are.
 */
@Injectable()
export class SignInSummaryService implements OnApplicationBootstrap {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.JOBS_WORKERS !== 'on') return;
    await this.jobs.work(QUEUES.authSignInSummary, async () => void (await this.run()));
    await this.jobs.schedule(QUEUES.authSignInSummary, '7 * * * *');
  }

  /** The counts go and the rows arrive together, or neither: an hour is neither lost nor told twice. */
  async run(now: Date = new Date()): Promise<{ rows: number }> {
    return this.prisma.$transaction(async (tx) => {
      const hours = await takeUnwritten(tx, now);
      if (hours.length === 0) return { rows: 0 };
      // The counts hold an HMAC of the address, not whose it is: the staff accounts are few.
      const staff = await tx.user.findMany({ where: { kind: 'staff' }, select: { id: true, email: true } });
      const byKey = new Map(staff.map((u) => [emailHash(this.config.AUTH_HMAC_KEY, u.email), u.id]));
      for (const h of hours) {
        await this.audit.record(tx, {
          actor: SYSTEM_ACTOR, action: 'auth.staff.signInAttemptsSummarised', entityType: 'User', entityId: byKey.get(h.accountKey) ?? NIL_UUID,
          context: { reason: 'verdict_withheld', attempts: h.attempts, sources: h.sources, hour: h.hour.toISOString() },
        });
      }
      return { rows: hours.length };
    }, { timeout: 60_000, maxWait: 15_000 });
  }
}
