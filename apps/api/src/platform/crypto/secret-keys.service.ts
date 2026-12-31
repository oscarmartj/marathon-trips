import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AuditService, NIL_UUID, SYSTEM_ACTOR } from '../audit/audit.service';
import type { AppConfig } from '../config/config';
import { APP_CONFIG, PrismaService } from '../database/prisma.service';
import { AppError } from '../errors/safe-error';
import { columnName, columnsNotThere, ENCRYPTED_COLUMNS, functionsNotThere, readStoredSecrets, replaceSecret, type EncryptedColumn, type StoredSecret } from './encrypted-columns';
import { SecretBox, secretBoxOf } from './secret-box';
import { SecretHealth } from './secret-health';

const BATCH = 100;
const MAX_PASSES = 5;
const TRIES_PER_ROW = 3;
/** How often the running API counts again, for the monitor. */
export const RECHECK_MS = 3600_000;

export interface ColumnState {
  name: string;
  /** Readable, under the current version. */
  current: number;
  /** Readable, and only with the previous key. */
  previous: number;
  /** Under neither version, or the key of its version does not open it. Ids and versions only. */
  unreadable: Array<{ id: string; version: number }>;
}

export interface SecretsState {
  currentVersion: number;
  previousVersion: number | null;
  columns: ColumnState[];
  onPrevious: number;
  unreadable: number;
  /** Columns or functions of this version that the database does not have yet, by name. */
  missing: string[];
}

export interface ReencryptResult {
  state: SecretsState;
  /** Per column: stored again under the current key, and changed or removed by somebody else meanwhile. */
  columns: Array<{ name: string; converted: number; changedMeanwhile: number }>;
}

/** What the console answers (docs/deploy/guide.md, "Cambiar la clave de cifrado"): 0 done, 3 the previous key is needed, 4 stop. */
export const exitCodeOf = (s: Pick<SecretsState, 'unreadable' | 'missing' | 'onPrevious'>): 0 | 3 | 4 => (s.unreadable > 0 || s.missing.length > 0 ? 4 : s.onPrevious > 0 ? 3 : 0);

export const unreadableLine = (column: string, id: string, version: number): string => `${column} ${id}: cannot be read with key version ${version}`;

/**
 * Task 24.5: how the stored secrets stand with the configured keys, and storing them again under the current one. Neither a key,
 * a ciphertext nor a secret ever leaves this class: only counts, ids and version numbers. For the console and the start-up only:
 * no request reaches it (test/security/keys-reach.test.ts).
 */
@Injectable()
export class SecretKeysService {
  private readonly logger = new Logger('SecretKeys');
  private readonly box: SecretBox;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ENCRYPTED_COLUMNS) private readonly columns: readonly EncryptedColumn[],
    @Inject(SecretHealth) private readonly health: SecretHealth,
  ) {
    this.box = secretBoxOf(config);
  }

  /** The secret, or null when no configured key opens it. */
  private open(c: EncryptedColumn, id: string, s: StoredSecret): string | null {
    try {
      return this.box.decrypt(s.ciphertext, s.version, c.aad(id));
    } catch (e) {
      if (e instanceof AppError && e.code.startsWith('crypto_')) return null;
      throw e;
    }
  }

  private async *rows(c: EncryptedColumn, except?: number) {
    for (let after: string | undefined; ;) {
      const batch = await readStoredSecrets(this.prisma, c, { after, except, limit: BATCH });
      yield* batch;
      if (batch.length < BATCH) return;
      after = batch[batch.length - 1]!.id;
    }
  }

  /** Reads and opens every stored secret. Changes nothing. */
  async state(): Promise<SecretsState> {
    const columns: ColumnState[] = [];
    const missing = await columnsNotThere(this.prisma, this.columns);
    for (const c of this.columns.filter((x) => !missing.includes(x))) {
      const s: ColumnState = { name: columnName(c), current: 0, previous: 0, unreadable: [] };
      for await (const row of this.rows(c)) {
        if (this.open(c, row.id, row) === null) s.unreadable.push({ id: row.id, version: row.version });
        else if (row.version === this.box.keyVersion) s.current++;
        else s.previous++;
      }
      columns.push(s);
    }
    const sum = (of: (c: ColumnState) => number) => columns.reduce((n, c) => n + of(c), 0);
    return { currentVersion: this.box.keyVersion, previousVersion: this.box.previousVersion, columns, onPrevious: sum((c) => c.previous), unreadable: sum((c) => c.unreadable.length), missing: missing.map(columnName) };
  }

  /**
   * Stores every secret again under the current key, one row at a time and each in its own transaction, so it may run while
   * the API works and be cut at any point: a row is on one version or the other, never in between, and running it again does
   * the rest. A row is replaced only if it still holds what was read, so a change made meanwhile is never undone.
   */
  async reencrypt(): Promise<ReencryptResult> {
    const run = randomUUID();
    const actor = { ...SYSTEM_ACTOR, requestId: run };
    const counts = new Map(this.columns.map((c) => [c, { name: columnName(c), converted: 0, changedMeanwhile: 0 }]));
    // Nothing is begun on a database that is behind this version: it could not be finished.
    const absent = await functionsNotThere(this.prisma, this.columns);
    if (absent.length > 0 || (await columnsNotThere(this.prisma, this.columns)).length > 0) {
      const state = await this.state();
      return { state: { ...state, missing: [...state.missing, ...absent] }, columns: [] };
    }
    let pending = 0;
    for (const c of this.columns) for await (const _ of this.rows(c, this.box.keyVersion)) pending++;
    const done = async () => ({ state: await this.state(), columns: [...counts.values()] });
    if (pending === 0) return done();

    const versions = { previousVersion: this.box.previousVersion, currentVersion: this.box.keyVersion };
    // Before the first change: a run that is cut leaves this row without its end.
    await this.prisma.$transaction((tx) => this.audit.record(tx, { actor, action: 'platform.keys.reencryptionStarted', entityType: 'EncryptionKey', entityId: NIL_UUID, context: { ...versions, pending } }));
    // A secret no key opens is not tried again in the next pass, unless somebody replaced it.
    const closed = new Map<string, string>();
    // More than one pass: something still running with the old key may store a secret in a column already visited.
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      let converted = 0;
      for (const c of this.columns) {
        for await (const row of this.rows(c, this.box.keyVersion)) {
          const key = `${columnName(c)} ${row.id}`;
          if (closed.get(key) === row.ciphertext) continue;
          const outcome = await this.convert(c, row, run);
          if (outcome === 'converted') { converted++; counts.get(c)!.converted++; }
          if (outcome === 'changed') counts.get(c)!.changedMeanwhile++;
          if (outcome === 'unreadable') closed.set(key, row.ciphertext);
        }
      }
      if (converted === 0) break;
    }
    const result = await done();
    const total = (of: 'converted' | 'changedMeanwhile') => result.columns.reduce((n, c) => n + c[of], 0);
    await this.prisma.$transaction((tx) => this.audit.record(tx, {
      actor, action: 'platform.keys.reencryptionFinished', entityType: 'EncryptionKey', entityId: NIL_UUID,
      context: { ...versions, converted: total('converted'), changedMeanwhile: total('changedMeanwhile'), onPrevious: result.state.onPrevious, unreadable: result.state.unreadable },
    }));
    return result;
  }

  private async convert(c: EncryptedColumn, row: { id: string } & StoredSecret, run: string): Promise<'converted' | 'changed' | 'unreadable' | 'left'> {
    let now: StoredSecret | undefined = row;
    for (let i = 0; i < TRIES_PER_ROW; i++) {
      const plain = this.open(c, row.id, now);
      if (plain === null) return 'unreadable';
      const sealed = this.box.encrypt(plain, c.aad(row.id));
      const to = { ciphertext: sealed.ciphertext, version: sealed.keyVersion };
      if (this.open(c, row.id, to) !== plain) throw new AppError('crypto_check_failed', 'A secret encrypted again does not read the same; it was not stored');
      if (await replaceSecret(this.prisma, c, row.id, now, to, run)) return 'converted';
      now = (await readStoredSecrets(this.prisma, c, { id: row.id, limit: 1 }))[0];
      if (!now || now.version === this.box.keyVersion) return 'changed';
    }
    return 'left';
  }

  /** Counts and leaves the result where the monitor reads it. */
  async count(): Promise<SecretsState> {
    const s = await this.state();
    this.health.latest = { currentKeyVersion: s.currentVersion, previousKeyVersion: s.previousVersion, onPreviousKey: s.onPrevious, unreadable: s.unreadable };
    return s;
  }

  /** At start-up: a line for each thing to look at. It never stops the site: one secret must not take everything down. */
  async warnAtStart(): Promise<void> {
    const s = await this.count();
    for (const c of s.columns) {
      for (const version of new Set(c.unreadable.map((u) => u.version))) {
        this.logger.warn(`${c.name}: ${c.unreadable.filter((u) => u.version === version).length} stored secret(s) cannot be read with key version ${version}; run keys:status (docs/deploy/guide.md, "Cambiar la clave de cifrado")`);
      }
    }
    if (s.onPrevious > 0) this.logger.warn(`${s.onPrevious} stored secret(s) still need APP_ENCRYPTION_KEY_PREVIOUS (key version ${s.previousVersion}); run keys:reencrypt`);
    else if (s.previousVersion !== null && s.unreadable === 0) this.logger.warn('Nothing needs APP_ENCRYPTION_KEY_PREVIOUS any more: it can be removed');
  }
}
