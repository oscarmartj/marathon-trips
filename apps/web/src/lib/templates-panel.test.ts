import { describe, expect, it } from 'vitest';
import { actionsFor, canTestSend, createBody, customTemplateBody, customTemplates, mayTestSend, pickDefinition, placeholder } from './templates-panel';
import { adminRoutes } from './routes';
import { t } from './i18n';

describe('templates panel', () => {
  it('writes a variable the way the API reads it', () => {
    expect(placeholder('givenName')).toBe('{{givenName}}');
  });

  it('trims the subject but keeps the body exactly as typed', () => {
    expect(createBody('crm.quote_sent', '  Quote  ', 'Line one\n\nLine two ')).toEqual({ key: 'crm.quote_sent', subject: 'Quote', body: 'Line one\n\nLine two ' });
  });

  it('offers only the actions that make sense for each state', () => {
    expect(actionsFor({ status: 'draft', channel: 'email' })).toEqual(['edit', 'activate', 'archive']);
    expect(actionsFor({ status: 'active', channel: 'email' })).toEqual(['archive']);
    expect(actionsFor({ status: 'archived', channel: 'email' })).toEqual([]);
    expect(actionsFor({ status: 'active', channel: 'document' })).toEqual(['archive', 'pdf']);
  });

  it('has a panel route in the navigation and its copy', () => {
    expect(adminRoutes.find((r) => r.path === '/admin/templates')?.nav).toBe(true);
    expect(t('admin.templates.status.active')).toBe('In use');
    expect(t('admin.templates.errors.template_wording_invalid')).toContain('variable');
  });
});

describe('12.2: templates of your own', () => {
  it('sends a trimmed name and the audience; the key is never sent (the API makes it)', () => {
    expect(customTemplateBody('  Welcome pack ', 'customer')).toEqual({ label: 'Welcome pack', audience: 'customer' });
  });
  it('lists only custom ones, those in use first', () => {
    const defs = [
      { channel: 'email', key: 'crm.quote_sent', label: 'Quote', variables: [], starter: { subject: '', body: '' }, custom: false },
      { channel: 'email', key: 'custom.b', label: 'B', variables: [], starter: { subject: '', body: '' }, custom: true, status: 'archived' },
      { channel: 'email', key: 'custom.z', label: 'Z', variables: [], starter: { subject: '', body: '' }, custom: true, status: 'active' },
      { channel: 'email', key: 'custom.a', label: 'A', variables: [], starter: { subject: '', body: '' }, custom: true, status: 'active' },
    ] as const;
    expect(customTemplates(defs as never).map((d) => d.key)).toEqual(['custom.a', 'custom.z', 'custom.b']);
  });
  it('a test copy is offered for every email revision, only to someone allowed, never for documents', () => {
    expect(canTestSend({ channel: 'email' }, true)).toBe(true);
    expect(canTestSend({ channel: 'email' }, false)).toBe(false);
    expect(canTestSend({ channel: 'document' }, true)).toBe(false);
  });
  it('says queued, never sent, and has the new copy in English', () => {
    expect(t('admin.templates.testQueued', { revision: 2 })).toBe('A test of revision 2 is queued for your email address.');
    expect(t('admin.templates.testQueued', { revision: 2 })).not.toMatch(/\bsent\b/i);
    expect(t('admin.templates.custom.audiences.staff')).toContain('Staff');
    expect(t('admin.automations.codes.template_unavailable')).toContain('archived');
  });
});

describe('12.2: which template is shown, and who sees the test button', () => {
  const d = (key: string, status?: 'active' | 'archived') => ({ channel: 'email' as const, key, label: key, variables: [], starter: { subject: '', body: '' }, ...(status ? { custom: true, status } : {}) });
  it('the chosen one, else the first not archived', () => {
    expect(pickDefinition([d('custom.a', 'archived'), d('crm.x')], '')?.key).toBe('crm.x');
    expect(pickDefinition([d('custom.a', 'archived'), d('crm.x')], 'custom.a')?.key).toBe('custom.a');
    expect(pickDefinition([], '')).toBeUndefined();
  });
  it('needs both the test permission and reading templates', () => {
    expect(mayTestSend(['templates.template.testSend', 'templates.template.read'])).toBe(true);
    expect(mayTestSend(['templates.template.testSend'])).toBe(false);
    expect(mayTestSend(['templates.template.read'])).toBe(false);
  });
});
