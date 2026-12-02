import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CustomTemplates, TemplatesPanel } from './templates-panel';
import type { TemplateDefinition } from '@/lib/templates-panel';

// Task 12.2 (criterion g): the "your own templates" section is native, labelled controls in English. Creating, putting
// into use, choosing in a rule and the test send run end to end in e2e/custom-templates.spec.ts.
const def = (key: string, label: string, audience: 'customer' | 'staff', status: 'active' | 'archived'): TemplateDefinition => ({
  channel: 'email', key, label, variables: [], starter: { subject: '', body: '' }, custom: true, id: `id-${key}`, audience, status, version: 0,
});

describe('your own templates', () => {
  const html = renderToStaticMarkup(
    <CustomTemplates defs={[def('custom.welcome', 'Welcome', 'customer', 'active'), def('custom.old', 'Old one', 'staff', 'archived')]} onChanged={async () => undefined} />,
  );

  it('labels the name and groups the recipient choice under a legend', () => {
    expect(html).toContain('<label for="tpl-custom-name">Name</label>');
    expect(html).toMatch(/<fieldset[^>]*><legend>Who receives it<\/legend>/);
    expect(html).toContain('<label for="tpl-custom-customer">The customer (a notice about their booking or quote)</label>');
    expect(html).toContain('<label for="tpl-custom-staff">Staff (the automation’s owner)</label>');
    expect(html).toMatch(/type="radio"[^>]*checked=""[^>]*value="customer"|value="customer"[^>]*checked=""/);
  });

  it('lists them in a table with a caption; only one in use can be archived, by a named button', () => {
    expect(html).toContain('<caption>Templates you created</caption>');
    expect(html).toContain('aria-label="Archive “Welcome”"');
    expect(html).not.toContain('Archive “Old one”');
    expect(html).toContain('Archived');
  });

  it('the whole panel starts with a loading status', () => {
    expect(renderToStaticMarkup(<TemplatesPanel canTest />)).toContain('role="status"');
  });
});
