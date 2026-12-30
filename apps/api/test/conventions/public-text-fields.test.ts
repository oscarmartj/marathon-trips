// Task 22.5: a new text column must be classified, so the list of public text that is checked cannot go stale.
// That every checked field is really refused through the admin API is proved by test/modules/catalogue/claim-text.test.ts,
// which fails when a field of CLAIM_TEXT_FIELDS has no writer of its own.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLAIM_TEXT_FIELDS } from '../../src/platform/claims';
import { NOT_PUBLIC_TEXT } from './public-text-fields';

const dir = join(__dirname, '../../prisma/schema');
const schema = readdirSync(dir).filter((f) => f.endsWith('.prisma')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');

/** `Model.field` of every String and Json column, ids and fixed-width codes aside. */
function textColumns(source: string): string[] {
  return [...source.matchAll(/^model (\w+) \{(.*?)^\}/gms)].flatMap(([, model, body]) =>
    body!.split('\n').flatMap((line) => {
      const column = /^\s*(\w+)\s+(?:String|Json)(?:\?|\[\])?(?:\s|$)/.exec(line);
      return column && !/@db\.(Uuid|Char)/.test(line) ? [`${model}.${column[1]}`] : [];
    }));
}

const flat = (list: Readonly<Record<string, readonly string[] | Readonly<Record<string, string>>>>): string[] =>
  Object.entries(list).flatMap(([model, f]) => (Array.isArray(f) ? f : Object.keys(f)).map((field) => `${model}.${field}`));

const checked = flat(CLAIM_TEXT_FIELDS);
const listed = flat(NOT_PUBLIC_TEXT);
const unclassified = (columns: string[]) => columns.filter((c) => !checked.includes(c) && !listed.includes(c));

describe('public text fields', () => {
  it('catches a new text column', () => {
    const added = 'model Race {\n  id String @id @db.Uuid\n  name Json\n  tagline String?\n  highlights Json[]\n}\n';
    expect(unclassified(textColumns(added))).toEqual(['Race.tagline', 'Race.highlights']);
  });

  it('every text column is checked for claim words, or listed with the reason it need not be', () => {
    expect(unclassified(textColumns(schema)), 'add it to CLAIM_TEXT_FIELDS (and check it), or list it in public-text-fields.ts').toEqual([]);
  });

  it('neither list names a column that is gone, and none is in both', () => {
    const columns = textColumns(schema);
    expect([...checked, ...listed].filter((c) => !columns.includes(c))).toEqual([]);
    expect(checked.filter((c) => listed.includes(c))).toEqual([]);
  });
});
