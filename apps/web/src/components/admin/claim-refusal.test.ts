import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogueError } from './catalogue/kit';
import { mediaMessage } from './catalogue/race-media/race-media';
import { pricingError } from './pricing/pricing-kit';
import { errorMessage } from './step-up';
import { errText } from './table/shared';
import { errorText as templateError } from './templates/templates-panel';
import { actionProblemText } from '../../lib/gateway-wizard-panel';

// Task 22.5: every admin screen that can receive the refusal names the field and the word.
const refused = (code: string, over: Record<string, unknown> = {}) => ({ status: 422, body: { code, field: 'Hotel.name', word: 'official', message: 'This field can never use that claim word.', ...over } });

const MAPPERS = {
  catalogueError, pricingError, templateError, actionProblemText, errText, errorMessage,
  mediaMessage: (r: ReturnType<typeof refused>) => mediaMessage(r, 1),
} as unknown as Record<string, (r: ReturnType<typeof refused>) => string>;

describe('claim refusals', () => {
  it.each(Object.keys(MAPPERS))('%s names the field and the word, for every code', (name) => {
    for (const code of ['claim_text', 'story_claim_text', 'media_claim_text', 'collection_claim_text']) {
      const text = MAPPERS[name]!(refused(code));
      expect(text, code).toContain('Hotel.name');
      expect(text, code).toContain('“official”');
      expect(text, code).not.toContain('{');
    }
  });

  it('names the claim to switch on only when a claim would allow the word', () => {
    const never = catalogueError(refused('claim_text'));
    expect(never).toContain('can never be used in this field');
    expect(never).not.toMatch(/switch/i);
    expect(catalogueError(refused('claim_text', { claim: 'official_partner' }))).toContain('switch on the “Official partner” claim');
    expect(catalogueError(refused('claim_text', { word: 'guaranteed', claim: 'guaranteed_entry' }))).toContain('entry stock');
    expect(catalogueError(refused('claim_text', { word: 'guaranteed' }))).toContain('not even to deny it; say it in the terms');
  });

  // A screen that words API codes itself must go through one of the mappers above, or say why it never gets this refusal.
  const CANNOT: Record<string, string> = {
    'components/admin/automations/rule-editor.tsx': 'automation rules hold no public text; their wording is a template',
    'components/admin/gateways-panel.tsx': 'payment accounts hold no public text',
    'components/admin/complaints/complaints-kit.tsx': 'complaints hold no public text',
    'components/admin/crm/crm-kit.tsx': 'customer records, bookings and quotes hold no checked text',
    'components/admin/crm/refunds.tsx': 'refunds hold no public text',
    'components/admin/crm/transfers.tsx': 'recording transfers writes no public text',
    'components/admin/catalogue/races-panel.tsx': 'the only template key is a check made in the browser; API answers go to catalogueError',
    'components/admin/catalogue/new-trip-race.tsx': 'template keys are browser checks; API answers go to catalogueError',
    'components/admin/catalogue/new-trip-rooms.tsx': 'template keys are browser checks; API answers go to catalogueError',
    'components/admin/catalogue/new-trip-stay.tsx': 'template keys are browser checks; API answers go to catalogueError',
    'lib/finance-panel.ts': 'exports only read',
    'lib/routing-panel.ts': 'routing rules hold no public text',
    'lib/supplier-payments.ts': 'supplier payments hold no public text',
  };
  const src = join(__dirname, '../..');
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /(?<!\.test)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));

  it('every admin file that words an API code handles the refusal or says why it cannot get it', () => {
    const wording = [...files(join(src, 'components/admin')), ...files(join(src, 'lib'))]
      .filter((f) => /t\(`admin\.[\w.]*errors[\w.]*\.\$\{/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(src, f).replaceAll('\\', '/'));
    const handles = (f: string) => /claimRefusal\(|catalogueError\(r\)/.test(readFileSync(join(src, f), 'utf8'));
    expect(wording.filter((f) => !CANNOT[f] && !handles(f))).toEqual([]);
    expect(Object.keys(CANNOT).filter((f) => !wording.includes(f))).toEqual([]);
  });
});
