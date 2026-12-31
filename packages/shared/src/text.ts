/**
 * Task 24.12: what the database can store and compare. PostgreSQL text has no NUL character, and an unpaired surrogate
 * has no UTF-8 form. Every other character, other control characters included, is left to the field's own rule.
 */
const UNSTORABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export const isStorableText = (value: string): boolean => !UNSTORABLE.test(value);
