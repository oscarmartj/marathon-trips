import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../config/config';
import type { SecretBox } from '../crypto/secret-box';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { recoveryCodeHash } from './tokens';
import { verifyTotp } from './totp';

export const SECRET_BOX = Symbol('SECRET_BOX');
export const totpAad = (userId: string) => `totp:${userId}`;

/**
 * The second-factor checks shared by staff (task 0.3) and customers (task 10.3): an authenticator code accepted once
 * per time step (compare-and-set on totpLastUsedStep, T4), and a recovery code used once (compare-and-set on usedAt).
 */
@Injectable()
export class SecondFactorVerifier {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
  ) {}

  async acceptTotp(userId: string, code: string, now: Date): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { totpSecretCiphertext: true, totpKeyVersion: true, totpEnabledAt: true } });
    if (!user?.totpSecretCiphertext || !user.totpKeyVersion || !user.totpEnabledAt) return false;
    const secret = this.box.decrypt(user.totpSecretCiphertext, user.totpKeyVersion, totpAad(userId));
    const step = verifyTotp(secret, code, now.getTime());
    if (step === null) return false;
    const set = await this.prisma.$executeRaw`
      UPDATE users SET "totpLastUsedStep" = ${BigInt(step)}
      WHERE id = ${userId}::uuid AND "totpEnabledAt" IS NOT NULL AND ("totpLastUsedStep" IS NULL OR "totpLastUsedStep" < ${BigInt(step)})`;
    return set === 1;
  }

  async acceptRecoveryCode(userId: string, code: string, now: Date): Promise<boolean> {
    const used = await this.prisma.recoveryCode.updateMany({
      where: { userId, codeHash: recoveryCodeHash(this.config.AUTH_HMAC_KEY, code), usedAt: null },
      data: { usedAt: now },
    });
    return used.count === 1;
  }

  /** Either kind of code, by what the person typed. */
  accept(userId: string, input: { code?: string; recoveryCode?: string }, now: Date): Promise<boolean> {
    return input.code ? this.acceptTotp(userId, input.code, now) : this.acceptRecoveryCode(userId, input.recoveryCode ?? '', now);
  }
}
