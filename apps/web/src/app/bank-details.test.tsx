import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BankDetailsView, bankBody, bankProblem, missingFields, problemText } from '@/components/admin/gateway-wizard/bank-details';
import type { ManualMethodView } from '@/components/admin/gateway-wizard/bank-details';
import { WizardView } from '@/components/admin/gateway-wizard/connect-wizard';
import type { WizardState } from '@/components/admin/gateway-wizard/connect-wizard';
import { BANK_TRANSFER_SETUP_HREF, SetUpBankTransfersLink } from '@/components/admin/crm/transfers';
import type { SetupGuideItem } from '@/lib/gateway-wizard-panel';
import { t } from '@/lib/i18n-admin';

// Task 19.4: the bank details of "PayID or bank transfer" in the bank transfer setup, and the booking's link to it.
// Test data only: BSB 000-000, account 12345678, a PayID at example.test, all masked as the API returns them.

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const saved = (over: Partial<ManualMethodView> = {}): ManualMethodView => ({
  method: 'payid_transfer', version: 4, enabled: true, countries: ['AU', 'NZ'], displayOrder: 2, instructions: { 'en-AU': 'Pay with your banking app.' },
  payeeName: 'Tabiso Run Test', payId: { type: 'email', value: 'p•••@example.test' }, bank: { bsb: '•••-000', accountNumber: '•••••678' }, problems: [], ...over,
});
const empty = (): ManualMethodView => saved({ version: 0, enabled: false, countries: [], displayOrder: 0, instructions: null, payeeName: null, payId: null, bank: null, problems: ['payee_name_missing', 'payee_account_missing', 'countries_missing'] });

const form = (values: Record<string, string>) => {
  const d = new FormData();
  for (const [k, v] of Object.entries(values)) d.set(`bank-${k}`, v);
  return d;
};

describe('the saved bank details', () => {
  it('shows them as the API gives them, masked, with the holder name in full', () => {
    const html = renderToStaticMarkup(<BankDetailsView method={saved()} problem={null} />);
    const shown = text(html);
    expect(shown).toContain('Bank details');
    expect(shown).toContain('Account holder name Tabiso Run Test');
    expect(shown).toContain('BSB •••-000');
    expect(shown).toContain('Account number •••••678');
    expect(shown).toContain('PayID Email address: p•••@example.test');
    expect(shown).toContain('Offered to customers Yes');
    expect(shown).not.toContain('Still needed');
  });

  it('says in words what is still missing, and offers no customer anything yet', () => {
    const shown = text(renderToStaticMarkup(<BankDetailsView method={empty()} problem={null} />));
    expect(shown).toContain('Account holder name Not set');
    expect(shown).toContain('Offered to customers No');
    expect(shown).toContain('Still needed before customers can pay this way:');
    for (const code of empty().problems) expect(shown).toContain(problemText(code));
  });

  it('the form is never pre-filled, has no autocomplete, and each input has a visible label', () => {
    const html = renderToStaticMarkup(<BankDetailsView method={saved()} problem={null} />);
    const inputs = html.match(/<input[^>]*>/g) ?? [];
    expect(inputs).toHaveLength(4);
    for (const i of inputs) {
      expect(i).not.toMatch(/\svalue=/);
      expect(i).toContain('autoComplete="off"');
      const id = /id="([^"]+)"/.exec(i)![1];
      expect(html).toContain(`for="${id}"`);
    }
    expect(html).toMatch(/<select[^>]*id="bank-payIdType"/);
    expect(text(html)).toContain('Save bank details');
  });

  it('a refusal marks each field and links it from a summary', () => {
    const problem = bankProblem({ status: 422, body: { code: 'payee_details_invalid', problems: ['bsb_invalid', 'account_number_invalid', 'payid_invalid', 'payee_name_missing'] } });
    expect(Object.keys(problem.fields).sort()).toEqual(['account', 'bsb', 'holder', 'payId']);
    const html = renderToStaticMarkup(<BankDetailsView method={saved()} problem={problem} />);
    expect(html).toContain('data-bank-error-summary');
    for (const f of ['holder', 'bsb', 'account', 'payId']) {
      expect(html).toContain(`href="#bank-${f}"`);
      expect(html).toMatch(new RegExp(`id="bank-${f}"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*id="bank-${f}"`));
    }
    expect(text(html)).toContain('Enter the BSB as six digits, such as 123-456.');
  });

  it('turns the API answers into words: schema paths, missing account, step-up cancelled, no permission', () => {
    expect(bankProblem({ status: 422, body: { code: 'validation_failed', fields: ['payId.type', 'bank.bsb'] } }).fields).toEqual({
      payIdType: t('admin.gatewaySetup.bank.fieldErrors.payIdType'), bsb: t('admin.gatewaySetup.bank.fieldErrors.bsb'),
    });
    expect(bankProblem({ status: 422, body: { code: 'payee_details_invalid', problems: ['payee_account_missing'] } }).general).toBe(t('admin.gatewaySetup.bank.problems.payee_account_missing'));
    expect(bankProblem({ status: 403, body: { code: 'step_up_required' } }).general).toBe(t('admin.gatewaySetup.errors.stepUpCancelled'));
    expect(bankProblem({ status: 403, body: { code: 'forbidden' } }).general).toBe(t('admin.common.forbidden'));
    expect(problemText('something_new')).toBe(t('admin.gatewaySetup.bank.problems.other'));
  });
});

describe('what the form sends', () => {
  it('replaces the details, keeps the countries, order and note, and switches the method on; no amount', () => {
    const body = bankBody(saved(), form({ holder: ' Tabiso Run Test ', bsb: '000 000', account: '1234 5678', payIdType: 'phone', payId: '+61 400 000 000' }));
    expect(body).toEqual({
      version: 4, enabled: true, countries: ['AU', 'NZ'], displayOrder: 2, instructions: { 'en-AU': 'Pay with your banking app.' },
      payeeName: 'Tabiso Run Test', payId: { type: 'phone', value: '+61400000000' }, bank: { bsb: '000000', accountNumber: '12345678' },
    });
    expect(JSON.stringify(body)).not.toMatch(/amount/i);
  });

  it('offers it in Australia when no country was set; a PayID alone is enough', () => {
    const body = bankBody(empty(), form({ holder: 'Tabiso Run Test', payIdType: 'email', payId: 'payments@example.test' }));
    expect([body.countries, body.bank, body.payId, body.version]).toEqual([['AU'], null, { type: 'email', value: 'payments@example.test' }, 0]);
    expect(missingFields(body)).toBeNull();
  });

  it('stops before the API when the holder or every way to pay is missing, or half a bank account is given', () => {
    expect(missingFields(bankBody(saved(), form({}))))
      .toEqual({ fields: { holder: t('admin.gatewaySetup.bank.problems.payee_name_missing') }, general: t('admin.gatewaySetup.bank.problems.payee_account_missing') });
    expect(missingFields(bankBody(saved(), form({ holder: 'x', bsb: '000-000' })))!.fields).toEqual({ account: t('admin.gatewaySetup.bank.fieldErrors.account') });
    // A PayID value without its type is not a PayID.
    expect(bankBody(saved(), form({ holder: 'x', payId: 'payments@example.test' })).payId).toBeNull();
  });
});

describe('where it appears', () => {
  const manualItem: SetupGuideItem = {
    adapterKey: 'manual', displayName: 'Bank transfer (manual)', status: 'experimental', testOnly: false, creatable: true, creatableReason: null,
    credentialFields: [], webhookSecret: 'generated', guide: null, methods: [], liveBlockers: ['live_mode_not_built'],
  };
  const state = (item: SetupGuideItem): WizardState => ({ guide: item, adapter: undefined, accounts: [], setup: null, url: null, problems: { create: null, credentials: null, webhookSecret: null }, bankDetails: <p data-testid="bank-slot">slot</p> });

  it('only on the bank transfer gateway, before the account section', () => {
    const html = renderToStaticMarkup(<WizardView state={state(manualItem)} />);
    expect(html).toContain('data-testid="bank-slot"');
    expect(html.indexOf('bank-slot')).toBeLessThan(html.indexOf('id="account-title"'));
    expect(renderToStaticMarkup(<WizardView state={state({ ...manualItem, adapterKey: 'stripe', displayName: 'Stripe' })} />)).not.toContain('bank-slot');
  });

  it('the booking links "No account is set up…" to that page', () => {
    const html = renderToStaticMarkup(<SetUpBankTransfersLink />);
    expect(BANK_TRANSFER_SETUP_HREF).toBe('/admin/gateways/connect/manual');
    expect(html).toContain(`href="${BANK_TRANSFER_SETUP_HREF}"`);
    expect(text(html).trim()).toBe('Set up bank transfers');
    expect(t('admin.crm.transfers.errors.no_manual_account')).toBe('No account is set up to receive bank transfers yet.');
  });
});
