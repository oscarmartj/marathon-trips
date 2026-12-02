// Task 12.2, without a database: the key derived from a name, the code definitions left exactly as they were, the two
// variable lists, the rule schema (today's stored rules still parse) and the mail registry's prefix resolution.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { automationActionSchema, automationRuleDefinitionSchema, automationTemplateKey, isCustomTemplateKey, testSendTemplateSchema } from '@mt/shared';
import { slugOf } from '../../../src/modules/templates/custom-templates.service';
import { CUSTOMER_NOTICE_VARIABLES, STAFF_NOTICE_VARIABLES, TEMPLATE_DEFINITIONS, customDefinition, definitionOf } from '../../../src/modules/templates/definitions';
import { checkWording } from '../../../src/modules/templates/render';
import { MailTemplateRegistry, type MailTemplate } from '../../../src/platform/mail/templates';

const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

describe('the code definitions do not change (task 12.2)', () => {
  it('the six starter texts of 11.5 are byte for byte what they were before this task', () => {
    const SIX = ['payments.payment_link', 'payments.balance_reminder', 'automations.customer_notice_1', 'automations.customer_notice_2', 'automations.customer_notice_3', 'automations.staff_notice'];
    // Taken from main (6d6ff2a) before the change, with the same expression.
    expect(sha(TEMPLATE_DEFINITIONS.filter((d) => SIX.includes(d.key)).map((d) => [d.key, d.starter]))).toBe('366e7334db4fa85d89e33e765884f03946d0449f0c4858b5b5f70505724a4e83');
  });
  it('the 16 code definitions (keys, labels, variables, starters) are unchanged, and none is under custom.', () => {
    expect(TEMPLATE_DEFINITIONS).toHaveLength(16);
    expect(sha(TEMPLATE_DEFINITIONS.map((d) => [d.channel, d.key, d.label, d.variables, d.starter]))).toBe('ccb1829cd36d63cd8c13eb009c8b456402de35a36a73b7a84484be21cfe019f1');
    expect(TEMPLATE_DEFINITIONS.some((d) => d.key.startsWith('custom.'))).toBe(false);
  });
  it('the built-in notices use exactly the two lists a custom template can choose from', () => {
    expect(definitionOf('email', 'automations.customer_notice_1')!.variables).toEqual(CUSTOMER_NOTICE_VARIABLES);
    expect(definitionOf('email', 'automations.staff_notice')!.variables).toEqual(STAFF_NOTICE_VARIABLES);
  });
});

describe('custom definitions', () => {
  it.each([
    ['Welcome pack', 'welcome_pack'],
    ['  Café — día de carrera!  ', 'cafe_dia_de_carrera'],
    ['Race-week reminder (v2)', 'race_week_reminder_v2'],
    ['ÅNGSTRÖM', 'angstrom'],
    ['2027 kit', '2027_kit'],
    ['!!!', ''],
    ['日本語', ''],
    [`${'word '.repeat(20)}`, 'word_word_word_word_word_word_word_word_word'], // cut at an underscore, not mid-word
  ])('slug of %j is %j', (label, slug) => {
    const s = slugOf(label);
    expect(s).toBe(slug);
    if (s) expect(isCustomTemplateKey(`custom.${s}`)).toBe(true);
  });
  it('a long name gives a key of at most 55 characters that the database accepts', () => {
    for (const label of ['x'.repeat(120), `${'ab_'.repeat(40)}`, 'a b '.repeat(30)]) {
      const key = `custom.${slugOf(label)}`;
      expect(key.length).toBeLessThanOrEqual(55);
      expect(isCustomTemplateKey(key)).toBe(true);
      expect(/^[a-z][a-z0-9_.]{0,63}$/.test(key)).toBe(true); // message_templates_key_form
    }
  });

  // The variables of each audience: a custom template never invents one, and a staff one never carries customer data.
  const allowed = (audience: 'customer' | 'staff') => customDefinition({ key: 'custom.x', label: 'X', audience }).variables.map((v) => v.name);
  it.each([
    ['customer', 'givenName', true], ['customer', 'reference', true], ['customer', 'trip', true], ['customer', 'link', true], ['customer', 'brandName', true],
    ['customer', 'total', false], ['customer', 'amountDue', false], ['customer', 'adminLink', false], ['customer', 'ruleName', false], ['customer', 'email', false],
    ['staff', 'ruleName', true], ['staff', 'reference', true], ['staff', 'adminLink', true], ['staff', 'brandName', true],
    ['staff', 'givenName', false], ['staff', 'customerName', false], ['staff', 'email', false], ['staff', 'total', false], ['staff', 'link', false], ['staff', 'trip', false],
  ] as const)('%s template: {{%s}} allowed = %s', (audience, name, ok) => {
    expect(allowed(audience).includes(name)).toBe(ok);
    expect(checkWording({ subject: 'S', body: `x {{${name}}}` }, allowed(audience))).toHaveLength(ok ? 0 : 1);
  });
});

describe('rules may name a custom template', () => {
  it('rules stored before this task parse unchanged (no data migration)', () => {
    const stored = {
      name: 'Follow up', triggerType: 'event', eventType: 'bookings.booking.requested', conditions: [],
      actions: [{ type: 'send_email', template: 'customer_notice_1' }, { type: 'send_email', template: 'staff_notice' }],
    };
    const parsed = automationRuleDefinitionSchema.parse(stored);
    expect(parsed.actions).toEqual(stored.actions);
    expect(automationTemplateKey('customer_notice_2')).toBe('automations.customer_notice_2');
  });
  it.each([
    ['custom.welcome_pack', true], ['custom.a1', true], ['custom.', false], ['custom.Welcome', false], ['custom.a__b', false], ['custom.a-b', false],
    ['automations.customer_notice_1', false], ['payments.payment_link', false], [`custom.${'a'.repeat(49)}`, false], ['crm.booking_approved', false],
  ])('send_email.template %j accepted = %s', (template, ok) => {
    expect(automationActionSchema.safeParse({ type: 'send_email', template }).success).toBe(ok);
  });
  it('a custom key is sent under its own key', () => expect(automationTemplateKey('custom.welcome_pack')).toBe('custom.welcome_pack'));
  it('the test send body takes nothing, so a recipient can never be given', () => {
    expect(testSendTemplateSchema.safeParse({}).success).toBe(true);
    for (const extra of [{ to: 'x@example.test' }, { cc: 'x@example.test' }, { email: 'x@example.test' }]) expect(testSendTemplateSchema.safeParse(extra).success).toBe(false);
  });
});

describe('mail registry: one template for a prefix (task 12.2)', () => {
  const tpl = (key: string): MailTemplate => ({ key, version: 1, render: async () => ({ subject: key, text: key }) });
  it('an exact key wins; any key under the prefix, any version, gets the prefix template; the bare prefix does not', () => {
    const r = new MailTemplateRegistry();
    const generic = tpl('custom.*');
    r.register(tpl('automations.staff_notice'));
    r.registerPrefix('custom.', generic);
    expect(r.get('custom.welcome', 1)).toBe(generic);
    expect(r.get('custom.welcome', 7)).toBe(generic);
    expect(r.get('custom.', 1)).toBeUndefined();
    expect(r.get('automations.staff_notice', 1)!.key).toBe('automations.staff_notice');
    expect(r.get('customer.x', 1)).toBeUndefined();
  });
  it('an overlap is refused whatever the start-up order', () => {
    const a = new MailTemplateRegistry();
    a.registerPrefix('custom.', tpl('custom.*'));
    expect(() => a.register(tpl('custom.welcome'))).toThrow(expect.objectContaining({ code: 'mail_template_overlap' }));
    expect(() => a.registerPrefix('custom.', tpl('custom.*'))).toThrow(expect.objectContaining({ code: 'mail_template_duplicate' }));
    const b = new MailTemplateRegistry();
    b.register(tpl('custom.welcome'));
    expect(() => b.registerPrefix('custom.', tpl('custom.*'))).toThrow(expect.objectContaining({ code: 'mail_template_overlap' }));
    expect(() => new MailTemplateRegistry().registerPrefix('custom', tpl('x'))).toThrow(expect.objectContaining({ code: 'mail_template_prefix_invalid' }));
  });
});
