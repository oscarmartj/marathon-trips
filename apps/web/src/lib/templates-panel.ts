import type { CustomTemplateAudienceValue, TemplateChannelValue } from '@mt/shared';

/**
 * The template editor's rules as plain functions, so they can be tested without a browser. The API checks everything
 * again; this only shapes what is sent and what is shown.
 */
export interface TemplateVariable {
  name: string;
  description: string;
  sample: string;
}
export interface TemplateDefinition {
  channel: TemplateChannelValue;
  key: string;
  label: string;
  variables: TemplateVariable[];
  starter: { subject: string; body: string };
  /** Task 12.2: a template staff created (key custom.<slug>), with its audience, state and lock. */
  custom?: boolean;
  id?: string;
  audience?: CustomTemplateAudienceValue;
  status?: 'active' | 'archived';
  version?: number;
}
export interface TemplateRow {
  id: string;
  channel: TemplateChannelValue;
  key: string;
  locale: string;
  revision: number;
  status: 'draft' | 'active' | 'archived';
  subject: string;
  body: string;
  version: number;
}

/** `{{name}}`, the way a variable is typed into the wording. */
export const placeholder = (name: string): string => `{{${name}}}`;

/** The body of a create request: documents have a title in the same field as an email's subject. */
export function createBody(key: string, subject: string, body: string): { key: string; subject: string; body: string } {
  return { key, subject: subject.trim(), body };
}

/** Where a revision's actions are offered: a draft can be edited and put into use, one in use can be taken out of use. */
export function actionsFor(row: Pick<TemplateRow, 'status' | 'channel'>): Array<'edit' | 'activate' | 'archive' | 'pdf'> {
  const out: Array<'edit' | 'activate' | 'archive' | 'pdf'> = [];
  if (row.status === 'draft') out.push('edit', 'activate');
  if (row.status !== 'archived') out.push('archive');
  if (row.channel === 'document') out.push('pdf');
  return out;
}

/** The revision in use now, if any: putting another into use archives it (task 19.1 names it in the question). */
export function revisionInUse<T extends Pick<TemplateRow, 'status'>>(rows: readonly T[]): T | undefined {
  return rows.find((r) => r.status === 'active');
}

/** Task 12.2: the body that creates a template of your own. The API derives its key from the name. */
export function customTemplateBody(label: string, audience: CustomTemplateAudienceValue): { label: string; audience: CustomTemplateAudienceValue } {
  return { label: label.trim(), audience };
}

/** Task 12.2: the templates staff created, in use first, then by name. */
export function customTemplates(defs: readonly TemplateDefinition[]): TemplateDefinition[] {
  return defs.filter((d) => d.custom).sort((a, b) => (a.status === b.status ? a.label.localeCompare(b.label) : a.status === 'active' ? -1 : 1));
}

/** Task 12.2: a test copy can be sent of any email revision (whatever its state), by someone allowed to. */
export const canTestSend = (row: Pick<TemplateRow, 'channel'>, allowed: boolean): boolean => allowed && row.channel === 'email';

/** The template shown: the one chosen, else the first one in use (an archived custom template only when chosen). */
export function pickDefinition(defs: readonly TemplateDefinition[], key: string): TemplateDefinition | undefined {
  return defs.find((d) => d.key === key) ?? defs.find((d) => d.status !== 'archived') ?? defs[0];
}

/** Task 12.2: whether the session may send itself a test (both permissions; the API checks again). */
export const mayTestSend = (permissions: readonly string[]): boolean => permissions.includes('templates.template.testSend') && permissions.includes('templates.template.read');
