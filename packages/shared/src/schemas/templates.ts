import { z } from 'zod';
import { LOCALE_PATTERN, versionSchema } from './catalogue';

// Request bodies of the template routes (task 5.4), shared by the API and the panel. Templates are plain text with
// {{variable}} placeholders; nothing is ever rendered as HTML.

export const TEMPLATE_CHANNELS = ['email', 'document'] as const;
export type TemplateChannelValue = (typeof TEMPLATE_CHANNELS)[number];
export const TEMPLATE_STATUSES = ['draft', 'active', 'archived'] as const;
export type TemplateStatusValue = (typeof TEMPLATE_STATUSES)[number];

const keySchema = z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/);
const localeSchema = z.string().regex(LOCALE_PATTERN);
const subjectSchema = z.string().trim().max(300).refine((s) => !/[\r\n]/.test(s), { message: 'A subject is a single line' });
const bodySchema = z.string().trim().min(1).max(20000);
const reason = z.string().trim().min(1).max(500).optional();

export const createTemplateSchema = z.strictObject({
  key: keySchema,
  locale: localeSchema.default('en-AU'),
  subject: subjectSchema.default(''),
  body: bodySchema,
  reason,
});

export const updateTemplateSchema = z.strictObject({
  version: versionSchema,
  subject: subjectSchema.optional(),
  body: bodySchema.optional(),
  reason,
});

export const templateStatusSchema = z.strictObject({ version: versionSchema, reason });

export const listTemplatesQuerySchema = z.strictObject({
  key: keySchema.optional(),
  locale: localeSchema.optional(),
  status: z.enum(TEMPLATE_STATUSES).optional(),
});

/** A preview of wording that has not been saved yet, rendered with the sample data for its key. */
export const previewTemplateSchema = z.strictObject({
  key: keySchema,
  subject: subjectSchema.default(''),
  body: bodySchema,
});

// ---- Task 12.2: email templates staff create (key custom.<slug>, derived by the server from the name) ----

/** Who receives a custom template: the customer (a notice about their booking or quote) or the automation's owner. */
export const CUSTOM_TEMPLATE_AUDIENCES = ['customer', 'staff'] as const;
export type CustomTemplateAudienceValue = (typeof CUSTOM_TEMPLATE_AUDIENCES)[number];
export const CUSTOM_TEMPLATE_KEY_PATTERN = /^custom\.[a-z0-9]+(_[a-z0-9]+)*$/;
export const CUSTOM_TEMPLATE_KEY_MAX = 55;
/** At most this many custom templates in use at once. */
export const MAX_ACTIVE_CUSTOM_TEMPLATES = 50;
export const isCustomTemplateKey = (key: string): boolean => key.length <= CUSTOM_TEMPLATE_KEY_MAX && CUSTOM_TEMPLATE_KEY_PATTERN.test(key);

// eslint-disable-next-line no-control-regex
const labelSchema = z.string().trim().min(1).max(120).refine((s) => !/[\u0000-\u001f\u007f]/.test(s), { message: 'A name is a single line of text' });

export const createCustomTemplateSchema = z.strictObject({ label: labelSchema, audience: z.enum(CUSTOM_TEMPLATE_AUDIENCES), reason });
export const renameCustomTemplateSchema = z.strictObject({ label: labelSchema, version: versionSchema, reason });
export const archiveCustomTemplateSchema = z.strictObject({ version: versionSchema, reason });
/** The test send takes nothing: the recipient is always the signed-in staff member, never a field of the request. */
export const testSendTemplateSchema = z.strictObject({});
