import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_ENCRYPTED_COLUMNS } from '../../src/encrypted-columns';
import { readSources, type SourceFile } from './module-boundaries';
import { parseSchema } from './schema-conventions';

/**
 * Task 24.5: changing APP_ENCRYPTION_KEY stores again every column on the list of src/encrypted-columns.ts. A column that is not
 * on it would become unreadable when the old key is removed, so both ways in are watched: the schema and every use of the key.
 */
const api = resolve(__dirname, '../..');
const schemaDir = join(api, 'prisma/schema');
const schema = readdirSync(schemaDir).filter((f) => f.endsWith('.prisma')).map((f) => ({ name: f, text: readFileSync(join(schemaDir, f), 'utf8') }));

type Listed = Pick<(typeof ALL_ENCRYPTED_COLUMNS)[number], 'model' | 'table' | 'column' | 'versionColumn'>;

/** Hashes made with EMAIL_HASH_KEY: nothing encrypted, and their key has no rotation (docs/plans/24.5-keys.md, section 9). */
const NOT_ENCRYPTED = new Set(['EmailSuppression.emailHashKeyVersion', 'ConsentRecord.emailHashKeyVersion']);

function problems(files: typeof schema, listed: readonly Listed[]): string[] {
  const out: string[] = [];
  const models = parseSchema(files);
  const ciphertexts = new Set(listed.map((c) => `${c.model}.${c.column}`));
  const versions = new Set(listed.map((c) => `${c.model}.${c.versionColumn}`));
  for (const m of models) {
    for (const f of m.fields) {
      const name = `${m.name}.${f.name}`;
      const says = f.type === 'String' && (/ciphertext/i.test(f.name) || (/@secret/.test(f.doc) && /AES|encrypted/i.test(f.doc)));
      if (says && !ciphertexts.has(name)) out.push(`${name} looks encrypted and is not in src/encrypted-columns.ts`);
      if (/keyVersion$/i.test(f.name) && !versions.has(name) && !NOT_ENCRYPTED.has(name)) out.push(`${name} is a key version nobody lists`);
    }
  }
  for (const c of listed) {
    const m = models.find((x) => x.name === c.model);
    if (m?.table !== c.table) out.push(`${c.model} is not the table ${c.table}`);
    for (const f of [c.column, c.versionColumn]) if (!m?.fields.some((x) => x.name === f)) out.push(`${c.model} has no ${f}`);
  }
  return out;
}

/** Every place that touches the key, by file, and where what it encrypts is stored. */
const USES: Record<string, { calls: number; stores: string[] }> = {
  'platform/crypto/secret-box.ts': { calls: 2, stores: [] }, // the box itself: the cipher and its factory
  'platform/crypto/secret-keys.service.ts': { calls: 2, stores: ALL_ENCRYPTED_COLUMNS.map((c) => `${c.model}.${c.column}`) },
  'platform/auth/auth.module.ts': { calls: 1, stores: [] }, // provides the box
  'platform/auth/second-factor.ts': { calls: 1, stores: [] }, // the decoy, in memory only
  'platform/auth/demo-staff.ts': { calls: 2, stores: ['User.totpSecretCiphertext'] },
  'platform/auth/staff-auth.service.ts': { calls: 1, stores: ['User.totpSecretCiphertext'] },
  'platform/auth/customer-two-factor.service.ts': { calls: 1, stores: ['User.totpSecretCiphertext'] },
  'platform/integrations/webhooks.service.ts': { calls: 1, stores: ['WebhookSubscription.secretCiphertext', 'WebhookSubscription.previousSecretCiphertext'] },
  'modules/payments/core/accounts.service.ts': { calls: 8, stores: ['ProviderAccount.credentialsCiphertext', 'ProviderAccount.webhookSecretCiphertext'] },
  'modules/payments/core/gateway.ts': { calls: 2, stores: ['ProviderAccount.credentialsCiphertext', 'ProviderAccount.webhookSecretCiphertext'] },
  'modules/payments/core/app-refunds.service.ts': { calls: 1, stores: ['Refund.destinationCiphertext'] },
};
const USE = /\bcreateCipheriv\(|\bnew SecretBox\(|\bsecretBoxOf\((?!c: )|\b\w*[bB]ox\.encrypt\(/g;
const countUses = (files: SourceFile[]) => Object.fromEntries(files.map((f) => [f.name, [...f.text.matchAll(USE)].length] as const).filter(([, n]) => n > 0));

describe('columns encrypted with APP_ENCRYPTION_KEY', () => {
  it('every encrypted column of the schema is on the list, with its version, and nothing else is', () => {
    expect(problems(schema, ALL_ENCRYPTED_COLUMNS)).toEqual([]);
    expect(ALL_ENCRYPTED_COLUMNS).toHaveLength(6);
    expect(new Set(ALL_ENCRYPTED_COLUMNS.map((c) => `${c.table}.${c.column}`)).size).toBe(6);
  });

  it('a new encrypted column, however it says so, and a column that no longer exists are noticed', () => {
    const plus = (field: string) => problems([...schema, { name: 'x.prisma', text: `model Thing {\n  id String @id\n${field}\n  @@map("things")\n}\n` }], ALL_ENCRYPTED_COLUMNS);
    expect(plus('  tokenCiphertext String?')).toEqual(['Thing.tokenCiphertext looks encrypted and is not in src/encrypted-columns.ts']);
    expect(plus('  /// @secret the token, encrypted\n  tokenSealed String?')).toEqual(['Thing.tokenSealed looks encrypted and is not in src/encrypted-columns.ts']);
    expect(plus('  tokenKeyVersion Int?')).toEqual(['Thing.tokenKeyVersion is a key version nobody lists']);
    expect(problems(schema, [...ALL_ENCRYPTED_COLUMNS, { model: 'User', table: 'users', column: 'gone', versionColumn: 'totpKeyVersion' }])).toEqual(['User has no gone']);
  });

  it('every use of the key in the sources is known, and what it stores is on the list', () => {
    const files = readSources(join(api, 'src'));
    expect(countUses(files)).toEqual(Object.fromEntries(Object.entries(USES).map(([name, u]) => [name, u.calls])));
    const listed = new Set(ALL_ENCRYPTED_COLUMNS.map((c) => `${c.model}.${c.column}`));
    for (const [name, u] of Object.entries(USES)) for (const s of u.stores) expect(listed.has(s), `${name} ${s}`).toBe(true);
    // Whatever the column is called.
    const more = countUses([{ name: 'modules/crm/x.ts', text: 'const tokenSealed = this.box.encrypt(token, `crm:${id}`);' }, { name: 'modules/crm/y.ts', text: 'const c = createCipheriv("aes-256-gcm", key, iv);' }]);
    expect(more).toEqual({ 'modules/crm/x.ts': 1, 'modules/crm/y.ts': 1 });
  });
});
