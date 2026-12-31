import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** The two files a backup stores beside its bundle (scripts/backup/lib.sh), or that the list commands print. */
export const erasureList = z.array(z.object({ customerId: z.string().uuid().nullable(), userId: z.string().uuid().nullable() }));
export const retirementList = z.array(z.object({ id: z.string().uuid(), checksumSha256: z.string().regex(/^[0-9a-f]{64}$/) }));

export type ErasureList = z.infer<typeof erasureList>;
export type RetirementList = z.infer<typeof retirementList>;

/** Null when the file is missing or is not such a list. Nothing of its content is ever echoed. */
export function readList<T>(file: string, schema: z.ZodType<T>): T | null {
  try {
    const r = schema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
