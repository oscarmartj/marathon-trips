'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { actionProblemText, isVersionConflict } from '@/lib/gateway-wizard-panel';
import { countryName } from '@/lib/catalogue-format';
import { Status } from '../../auth/field';
import { ConfirmDialog } from '../catalogue/race-media/confirm-dialog';
import { useStepUp } from '../step-up';

/** Runs after a save and returns the words that follow "Bank details saved." */
interface AfterSave {
  (): Promise<string>;
}

/** The manual method this form sets up: "PayID or bank transfer". */
export const BANK_METHOD = 'payid_transfer';
const PAY_ID_TYPES = ['email', 'phone', 'abn', 'org_id'] as const;
type PayIdType = (typeof PAY_ID_TYPES)[number];

/** GET /admin/payments/methods, one item. PayID, BSB and account number arrive masked (task 19.4): they are only shown. */
export interface ManualMethodView {
  method: string;
  version: number;
  enabled: boolean;
  countries: string[];
  displayOrder: number;
  instructions: Record<string, string> | null;
  payeeName: string | null;
  payId: { type: PayIdType; value: string } | null;
  bank: { bsb: string; accountNumber: string } | null;
  problems: string[];
}

export const BANK_FIELDS = ['holder', 'bsb', 'account', 'payIdType', 'payId'] as const;
export type BankField = (typeof BANK_FIELDS)[number];
export interface BankProblem {
  fields: Partial<Record<BankField, string>>;
  general: string | null;
}

const KNOWN_PROBLEMS = ['payee_name_missing', 'payee_account_missing', 'payid_invalid', 'bsb_invalid', 'account_number_invalid', 'countries_missing'];
const FIELD_OF_PROBLEM: Record<string, BankField> = { payee_name_missing: 'holder', payid_invalid: 'payId', bsb_invalid: 'bsb', account_number_invalid: 'account' };
const FIELD_OF_PATH: Record<string, BankField> = { payeeName: 'holder', 'payId.type': 'payIdType', 'payId.value': 'payId', 'bank.bsb': 'bsb', 'bank.accountNumber': 'account' };

/** What is still missing before customers can pay this way, in words (the API's codes, worked out on the real details). */
export const problemText = (code: string): string => t(`admin.gatewaySetup.bank.problems.${KNOWN_PROBLEMS.includes(code) ? code : 'other'}`);

/** A refused save as field errors and one general line. Only fixed codes and field paths come back: never a value. */
export function bankProblem(r: { status: number; body: Record<string, unknown> }): BankProblem {
  const fields: BankProblem['fields'] = {};
  let general: string | null = null;
  if (r.status === 422 && r.body.code === 'payee_details_invalid' && Array.isArray(r.body.problems)) {
    for (const code of r.body.problems.map(String)) {
      const f = FIELD_OF_PROBLEM[code];
      if (f) fields[f] = problemText(code);
      else general = problemText(code);
    }
  } else if (r.status === 422 && r.body.code === 'validation_failed' && Array.isArray(r.body.fields)) {
    for (const path of r.body.fields.map(String)) {
      const f = FIELD_OF_PATH[path];
      if (f) fields[f] = t(`admin.gatewaySetup.bank.fieldErrors.${f}`);
      else general = t('admin.common.error');
    }
  } else general = actionProblemText(r);
  return { fields, general };
}

/** The form's values. Spaces are dropped from the BSB, account number and a phone PayID (as people type them); nothing else changes. */
export function bankBody(m: ManualMethodView, data: FormData): Record<string, unknown> {
  const get = (k: string) => String(data.get(`bank-${k}`) ?? '').trim();
  const bsb = get('bsb').replace(/\s/g, '');
  const accountNumber = get('account').replace(/\s/g, '');
  const type = get('payIdType');
  const raw = get('payId');
  const value = type === 'phone' ? raw.replace(/\s/g, '') : raw;
  return {
    version: m.version,
    enabled: true,
    countries: m.countries.length > 0 ? m.countries : ['AU'],
    displayOrder: m.displayOrder,
    instructions: m.instructions,
    payeeName: get('holder') || null,
    payId: type && value ? { type, value } : null,
    bank: bsb || accountNumber ? { bsb, accountNumber } : null,
  };
}

/** The countries saving offers the method in: the stored ones, or Australia when none is stored (what `bankBody` sends). */
export const offeredCountries = (m: ManualMethodView): string[] => (m.countries.length > 0 ? m.countries : ['AU']);

const countryList = (codes: string[]): string => new Intl.ListFormat('en-AU', { style: 'long', type: 'conjunction' }).format(codes.map(countryName));

export type RemovedDetail = 'bank' | 'payId';

/** What saving would delete from the customers' payment instructions: a stored detail the form being saved does not have. */
export function removedDetails(m: ManualMethodView, body: Record<string, unknown>): RemovedDetail[] {
  const removed: RemovedDetail[] = [];
  if (m.bank && !body.bank) removed.push('bank');
  if (m.payId && !body.payId) removed.push('payId');
  return removed;
}

/** One clear sentence for the confirmation: which detail goes, and what customers are left with. */
export const removalText = (removed: RemovedDetail[]): string =>
  removed.length > 1 ? t('admin.gatewaySetup.bank.confirmRemove.both') : t(`admin.gatewaySetup.bank.confirmRemove.${removed[0] ?? 'bank'}`);

/** Checks the browser can make without the API: a holder, and a PayID or both bank fields. The API checks the formats. */
export function missingFields(body: Record<string, unknown>): BankProblem | null {
  const fields: BankProblem['fields'] = {};
  if (!body.payeeName) fields.holder = t('admin.gatewaySetup.bank.problems.payee_name_missing');
  const bank = body.bank as { bsb: string; accountNumber: string } | null;
  if (bank && !bank.bsb) fields.bsb = t('admin.gatewaySetup.bank.fieldErrors.bsb');
  if (bank && !bank.accountNumber) fields.account = t('admin.gatewaySetup.bank.fieldErrors.account');
  const general = !bank && !body.payId ? t('admin.gatewaySetup.bank.problems.payee_account_missing') : null;
  return Object.keys(fields).length > 0 || general ? { fields, general } : null;
}

function Input({ field, label, hint, error, ...rest }: { field: BankField; label: string; hint?: string; error?: string; inputMode?: 'numeric' | 'text'; maxLength: number }) {
  const id = `bank-${field}`;
  const described = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint ? <p className="field__hint" id={`${id}-hint`}>{hint}</p> : null}
      {/* Never pre-filled: the API only gives masked values back. No autocomplete, no spell check. */}
      <input id={id} name={id} type="text" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={described} {...rest} />
      {error ? <p className="form-error" id={`${id}-error`}>{error}</p> : null}
    </div>
  );
}

const shown = (v: string | null | undefined): string => v || t('admin.gatewaySetup.bank.notSet');

/**
 * The bank details of "PayID or bank transfer" (task 19.4, plan docs/plans/19.4.md, W1): what is saved, masked as the API
 * gives it, and a form that replaces it through PUT /admin/payments/methods/payid_transfer. Pure: the page passes the data.
 */
export function BankDetailsView({ method, problem, message, onSubmit, busy = false }: {
  method: ManualMethodView | null;
  problem: BankProblem | null;
  message?: ReactNode;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  busy?: boolean;
}) {
  const errors = problem?.fields ?? {};
  const listed = Object.entries(errors) as Array<[BankField, string]>;
  return (
    <section className="card stack" aria-labelledby="bank-title" data-testid="bank-details">
      <h2 id="bank-title">{t('admin.gatewaySetup.bank.title')}</h2>
      <p>{t('admin.gatewaySetup.bank.intro')}</p>
      {message}
      {method ? (
        <>
          <h3>{t('admin.gatewaySetup.bank.savedTitle')}</h3>
          <dl className="stack" data-testid="bank-saved">
            <div><dt>{t('admin.gatewaySetup.bank.holder')}</dt><dd>{shown(method.payeeName)}</dd></div>
            <div><dt>{t('admin.gatewaySetup.bank.bsb')}</dt><dd>{shown(method.bank?.bsb)}</dd></div>
            <div><dt>{t('admin.gatewaySetup.bank.account')}</dt><dd>{shown(method.bank?.accountNumber)}</dd></div>
            <div>
              <dt>{t('admin.gatewaySetup.bank.payId')}</dt>
              <dd>{method.payId ? t('admin.gatewaySetup.bank.payIdShown', { kind: t(`admin.gatewaySetup.bank.payIdTypes.${method.payId.type}`), value: method.payId.value }) : shown(null)}</dd>
            </div>
            <div><dt>{t('admin.gatewaySetup.bank.offered')}</dt><dd>{t(method.enabled ? 'admin.gatewaySetup.bank.offeredYes' : 'admin.gatewaySetup.bank.offeredNo')}</dd></div>
            <div>
              <dt>{t('admin.gatewaySetup.bank.offeredIn')}</dt>
              <dd>{countryList(offeredCountries(method))}{method.countries.length === 0 ? ` ${t('admin.gatewaySetup.bank.offeredInDefault')}` : ''}</dd>
            </div>
          </dl>
          {method.problems.length > 0 ? (
            <div className="notice" role="note">
              <p>{t('admin.gatewaySetup.bank.missingTitle')}</p>
              <ul>{[...new Set(method.problems.map(problemText))].map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          ) : null}

          <form className="stack form" onSubmit={onSubmit} aria-labelledby="bank-form-title" autoComplete="off" noValidate>
            <h3 id="bank-form-title">{t('admin.gatewaySetup.bank.formTitle')}</h3>
            <p>{t('admin.gatewaySetup.bank.formIntro')}</p>
            {problem && (listed.length > 0 || problem.general) ? (
              <div className="form-error" role="alert" data-testid="bank-errors" data-bank-error-summary tabIndex={-1}>
                {listed.length > 0 ? <p>{t('admin.gatewaySetup.errors.summary')}</p> : null}
                {listed.length > 0 ? <ul>{listed.map(([k, e]) => <li key={k}><a className="link-block" href={`#bank-${k}`}>{e}</a></li>)}</ul> : null}
                {problem.general ? <p>{problem.general}</p> : null}
              </div>
            ) : null}
            <Input field="holder" label={t('admin.gatewaySetup.bank.holder')} hint={t('admin.gatewaySetup.bank.holderHint')} error={errors.holder} maxLength={140} />
            <Input field="bsb" label={t('admin.gatewaySetup.bank.bsb')} hint={t('admin.gatewaySetup.bank.bsbHint')} error={errors.bsb} inputMode="numeric" maxLength={9} />
            <Input field="account" label={t('admin.gatewaySetup.bank.account')} hint={t('admin.gatewaySetup.bank.accountHint')} error={errors.account} inputMode="numeric" maxLength={14} />
            <div className="field">
              <label htmlFor="bank-payIdType">{t('admin.gatewaySetup.bank.payIdType')}</label>
              <select id="bank-payIdType" name="bank-payIdType" aria-invalid={errors.payIdType ? true : undefined} aria-describedby={errors.payIdType ? 'bank-payIdType-error' : undefined}>
                <option value="">{t('admin.gatewaySetup.bank.payIdTypes.none')}</option>
                {PAY_ID_TYPES.map((k) => <option key={k} value={k}>{t(`admin.gatewaySetup.bank.payIdTypes.${k}`)}</option>)}
              </select>
              {errors.payIdType ? <p className="form-error" id="bank-payIdType-error">{errors.payIdType}</p> : null}
            </div>
            <Input field="payId" label={t('admin.gatewaySetup.bank.payId')} hint={t('admin.gatewaySetup.bank.payIdHint')} error={errors.payId} maxLength={80} />
            <div className="actions">
              <button className="btn" type="submit" disabled={busy}>{t('admin.gatewaySetup.bank.submit')}</button>
            </div>
          </form>
        </>
      ) : null}
    </section>
  );
}

/**
 * Loads the saved details and saves new ones, with the authenticator code when the API asks for it (payments.method.manage
 * always needs a check in the last five minutes). The form is cleared after every answer; values are never kept in the
 * page's state, the URL or browser storage. `onSaved` runs the account's connection test and says how it went.
 */
export function BankDetails({ onSaved }: { onSaved: AfterSave }) {
  const [method, setMethod] = useState<ManualMethodView | null>(null);
  const [problem, setProblem] = useState<BankProblem | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [announced, setAnnounced] = useState(0);
  const [removing, setRemoving] = useState<RemovedDetail[] | null>(null);
  const result = useRef<HTMLDivElement>(null);
  // The form stays on screen (and filled) while the question is open; only the element is kept, never its values.
  const pendingForm = useRef<HTMLFormElement | null>(null);
  const { run, prompt } = useStepUp();

  const load = useCallback(async () => {
    const r = await api('/admin/payments/methods').catch(() => ({ status: 0, body: {} }) as ApiResult);
    if (r.status === 200) setMethod(((r.body as { items?: ManualMethodView[] }).items ?? []).find((m) => m.method === BANK_METHOD) ?? null);
    else setMessage({ text: r.status === 403 ? t('admin.common.forbidden') : t('admin.common.error'), tone: 'error' });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Once an answer is on screen, focus goes to the error summary (which links each field) or to the message.
  useEffect(() => {
    if (announced > 0) (document.querySelector<HTMLElement>('[data-bank-error-summary]') ?? result.current)?.focus();
  }, [announced]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!method || busy) return;
    const form = e.currentTarget;
    const body = bankBody(method, new FormData(form));
    const missing = missingFields(body);
    if (missing) {
      setProblem(missing);
      setMessage(null);
      setAnnounced((n) => n + 1);
      return;
    }
    // Saving replaces everything: ask first when a stored detail would be dropped. The authenticator code comes after.
    const removed = removedDetails(method, body);
    if (removed.length > 0) {
      pendingForm.current = form;
      setRemoving(removed);
      return;
    }
    await save(form);
  }

  async function save(form: HTMLFormElement) {
    if (!method) return;
    const body = bankBody(method, new FormData(form));
    setBusy(true);
    try {
      const r = await run(() => api(`/admin/payments/methods/${BANK_METHOD}`, { method: 'PUT', body }));
      form.reset();
      if (r.status === 200) {
        setProblem(null);
        setMethod(r.body as unknown as ManualMethodView);
        setMessage({ text: `${t('admin.gatewaySetup.bank.saved')} ${await onSaved()}`, tone: 'info' });
      } else if (isVersionConflict(r)) {
        await load();
        setProblem(null);
        setMessage({ text: t('admin.gatewaySetup.bank.reloaded'), tone: 'error' });
      } else {
        setProblem(bankProblem(r));
        setMessage(null);
      }
    } finally {
      setBusy(false);
      setAnnounced((n) => n + 1);
    }
  }

  return (
    <>
      {prompt}
      <ConfirmDialog
        open={removing !== null}
        title={t('admin.gatewaySetup.bank.confirmRemove.title')}
        confirmLabel={t('admin.gatewaySetup.bank.confirmRemove.confirm')}
        danger
        busy={busy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const form = pendingForm.current;
          setRemoving(null);
          pendingForm.current = null;
          if (form) void save(form);
        }}
      >
        <p>{removing ? removalText(removing) : null}</p>
        <p>{t('admin.gatewaySetup.bank.confirmRemove.next')}</p>
      </ConfirmDialog>
      <BankDetailsView
        method={method}
        problem={problem}
        busy={busy}
        onSubmit={(e) => void submit(e)}
        message={<div ref={result} tabIndex={-1} data-testid="bank-messages"><Status message={message?.text ?? null} tone={message?.tone ?? 'error'} /></div>}
      />
    </>
  );
}
