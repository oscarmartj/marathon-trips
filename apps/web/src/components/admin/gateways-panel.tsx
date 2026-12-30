'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { formatMoment } from '@/lib/business-time';
import { actionsFor, capabilitiesText, creatableText, credentialsFrom, embeddedSwitchView, lostText, statusText, testResultText, warningText } from '@/lib/gateways-panel';
import type { AccountStatus, AccountView, AdapterView, Warning } from '@/lib/gateways-panel';
import { gatewaySetupGuide } from '@mt/shared';
import { ACCOUNTS_CHANGED, RULES_CHANGED } from '@/lib/payment-setup-events';
import { fieldLabel, fieldTerm, methodList, offerResultText, sendsNotices } from '@/lib/gateway-wizard-panel';
import { Field, Status } from '../auth/field';
import { errorMessage, useStepUp } from './step-up';
import { ConfirmButton, ConfirmDialog } from './kit';

/** Sent after the accounts were (re)loaded, so the routing rules section shows the same state (lib/payment-setup-events.ts). */
export { ACCOUNTS_CHANGED } from '@/lib/payment-setup-events';

const when = formatMoment;
const items = <T,>(r: ApiResult): T[] => (r.status === 200 ? ((r.body as { items?: T[] }).items ?? []) : []);

/** The API's own codes in words; anything else is the generic message for its status. */
function problem(r: ApiResult, adapterKey?: string): string {
  const code = String(r.body.code ?? '');
  if (code === 'credentials_invalid') {
    // Task 20.2 (R5): a field by the panel's own label, never by its key or the manifest's words.
    const fields = ((r.body.fields as string[] | undefined) ?? []).map((f) => (f === '(unknown)' ? t('admin.gateways.errors.unknownField') : adapterKey ? fieldLabel(adapterKey, f) : f)).join(', ');
    return t('admin.gateways.errors.credentials_invalid', { fields });
  }
  if (code === 'connection_test_failed') return t('admin.gateways.errors.connection_test_failed', { result: testResultText(String(r.body.connectionTest ?? '')) });
  if (['connection_test_required', 'archive_blocked', 'status_transition_not_allowed', 'version_conflict', 'live_mode_not_available', 'publishable_key_missing', 'embedded_checkout_unsupported', 'provider_account_retired'].includes(code)) return t(`admin.gateways.errors.${code}`);
  return errorMessage(r);
}

/**
 * A secret field with the panel's own label (task 20.2, R5) and, where the provider calls it something else, that name
 * quoted and marked `data-provider-term`. Never pre-filled.
 */
function SecretField({ adapterKey, fieldKey, id, required = false }: { adapterKey: string; fieldKey: string; id: string; required?: boolean }) {
  const term = fieldTerm(adapterKey, fieldKey);
  return (
    <div className="field">
      <label htmlFor={id}>{fieldLabel(adapterKey, fieldKey)}</label>
      {term ? <p className="field__hint">{t('admin.gatewaySetup.fieldLabels.providerCalls')} <q data-provider-term>{term}</q></p> : null}
      <input id={id} name={id} type="password" autoComplete="off" spellCheck={false} required={required} />
    </div>
  );
}

/** The notification address, shown once in this component's state only: never stored, never fetched again. */
function OnceOnly({ label, url }: { label: string; url: string | null }) {
  if (!url) return null;
  return (
    <div className="card stack" role="status">
      <p>
        <strong>{label}</strong> {t('admin.gateways.url.copyNow')}
      </p>
      <output data-testid="webhook-url">
        <code>{url}</code>
      </output>
    </div>
  );
}

/**
 * Payment gateways (task 4.1): the adapters in the code, the accounts, their warnings and every change to them. The API
 * decides what is allowed, what a change would cost and when an authenticator code is needed; this page shows and asks.
 * Credential inputs are password fields, never pre-filled, cleared after each request.
 */
/** The account's rules, as the payment rules section lists them: whether there are any, whether one is on, and their methods. */
type RuleFacts = { any: boolean; on: boolean; methods: string[] };

/**
 * Task 20.2 (plan 20.2, R2 and R3): a provider gateway with no payment rule is not offered to customers, so its row says
 * so and offers the same explicit step as the assistant; a paused one with a rule on is offered as soon as it is
 * activated, and its row says that before anyone presses "Activate".
 */
export function offerFacts(a: Pick<AccountView, 'adapterKey' | 'status'>, rules: RuleFacts | undefined): 'notOffered' | 'offeredWhenActivated' | null {
  if (a.adapterKey === 'manual' || a.status === 'retired' || a.status === 'archived') return null;
  if (!rules?.any) return 'notOffered';
  return a.status === 'paused' && rules.on ? 'offeredWhenActivated' : null;
}

/** What "Offer" adds: the adapter's methods the account has no rule for, never pay later (it has no default rule). */
export function offerable(adapter: Pick<AdapterView, 'methods'> | undefined, have: readonly string[] = []): string[] {
  return (adapter?.methods ?? []).filter(notPayLater).filter(function notYet(m) { return !have.includes(m); });
}
const notPayLater = (m: string): boolean => m !== 'bnpl';

export function GatewaysPanel({ canManageRules = false }: { canManageRules?: boolean } = {}) {
  const [adapters, setAdapters] = useState<AdapterView[] | null>(null);
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [warnings, setWarnings] = useState<Warning[]>([]);
  // Null until GET /routing-rules answers 200: without it the page cannot know who is offered, so it says nothing (review, point 4).
  const [rules, setRules] = useState<Record<string, RuleFacts> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [url, setUrl] = useState<{ account: string; value: string } | null>(null);
  const [chosen, setChosen] = useState<string>('');
  const [editing, setEditing] = useState<{ id: string; kind: 'credentials' | 'webhookSecret' } | null>(null);
  const [confirming, setConfirming] = useState<{ account: AccountView; to: AccountStatus; lost: Array<{ method: string; country: string }> } | null>(null);
  const { run, prompt } = useStepUp();

  /** The rules per account (task 20.2), read again when the payment rules section changes one. */
  async function loadRules() {
    const r = await api('/admin/payments/routing-rules').catch(() => ({ status: 0, body: {} }) as ApiResult);
    if (r.status !== 200) return setRules(null);
    const byAccount: Record<string, RuleFacts> = {};
    for (const x of items<{ providerAccountId: string; enabled: boolean; method: string }>(r)) {
      const f = (byAccount[x.providerAccountId] ??= { any: false, on: false, methods: [] });
      f.any = true;
      f.on = f.on || x.enabled;
      if (!f.methods.includes(x.method)) f.methods.push(x.method);
    }
    setRules(byAccount);
  }

  async function load() {
    const [a, b, w] = await Promise.all([api('/admin/payments/adapters'), api('/admin/payments/provider-accounts'), api('/admin/payments/provider-accounts/warnings'), loadRules()]);
    if (a.status !== 200) {
      setError(errorMessage(a));
      return;
    }
    const list = items<AdapterView>(a);
    setAdapters(list);
    setAccounts(items<AccountView>(b));
    setWarnings(items<Warning>(w));
    setChosen((c) => c || list.find((x) => x.creatable)?.key || '');
    // The routing rules section (task 4.2) reloads too: a new account comes with its rules, a status changes routing.
    window.dispatchEvent(new Event(ACCOUNTS_CHANGED));
  }
  useEffect(() => {
    void load();
    const reload = () => void loadRules();
    window.addEventListener(RULES_CHANGED, reload);
    return () => window.removeEventListener(RULES_CHANGED, reload);
  }, []);

  const adapterOf = (key: string) => adapters?.find((x) => (x.key === key));

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const adapter = adapterOf(chosen);
    if (!adapter) return;
    const body = { adapterKey: adapter.key, displayName: String(data.get('accountName') ?? ''), mode: 'test', credentials: credentialsFrom(data, adapter.credentialFields, 'new-') };
    const r = await run(() => api('/admin/payments/provider-accounts', { method: 'POST', body }));
    form.reset();
    if (r.status === 201) {
      setError(null);
      // The address to copy only where the provider sends notifications (never for a bank transfer).
      setUrl(sendsNotices(adapter.key, gatewaySetupGuide(adapter.key)) ? { account: body.displayName, value: String(r.body.webhookUrl) } : null);
      // Task 20.2: a provider gateway made here is not offered to customers until its row's "Offer" step.
      const offerNote = adapter.key === 'manual' ? '' : ` ${t('admin.gateways.create.notOfferedYet')}`;
      setNotice(`${t('admin.gateways.create.created')} ${testResultText(String(r.body.connectionTest))}${adapter.webhookSecret.source === 'entered' ? ` ${t('admin.gateways.create.secretAfter')}` : ''}${offerNote}`);
      await load();
    } else setError(problem(r, adapter.key));
  }

  async function changeStatus(a: AccountView, to: AccountStatus, confirmCoverageLoss = false) {
    const r = await run(() => api(`/admin/payments/provider-accounts/${a.id}/status`, { method: 'POST', body: { version: a.version, status: to, ...(confirmCoverageLoss ? { confirmCoverageLoss: true } : {}) } }));
    if (r.status === 409 && r.body.code === 'coverage_loss_unconfirmed') {
      setConfirming({ account: a, to, lost: (r.body.lost as Array<{ method: string; country: string }>) ?? [] });
      return;
    }
    setConfirming(null);
    if (r.status === 200) {
      setError(null);
      await load();
    } else setError(problem(r));
  }

  async function test(a: AccountView) {
    const r = await run(() => api(`/admin/payments/provider-accounts/${a.id}/connection-test`, { method: 'POST' }));
    if (r.status === 200) {
      setError(null);
      setNotice(`${a.displayName}: ${testResultText(String(r.body.result))}${r.body.recorded === false ? ` ${t('admin.gateways.test.notRecorded')}` : ''}`);
      await load();
    } else setError(problem(r));
  }

  /** Task 20.2: the same explicit, audited "Offer" step as the assistant (payments.routingRule.manage, authenticator code). */
  async function offer(a: AccountView, methods: readonly string[]) {
    const id = a.id;
    const r = await run(() => api(`/admin/payments/provider-accounts/${id}/routing-rules/defaults`, { method: 'POST', body: {} }));
    if (r.status === 200) {
      setError(null);
      setNotice(`${a.displayName}: ${offerResultText(Number(r.body.added ?? 0), methods)}`);
      await load();
    } else setError(problem(r));
  }

  /** Task 20.3: the account's "pay inside the site" switch (payments.providerAccount.manage, authenticator code, audited). */
  async function setEmbedded(a: AccountView, enabled: boolean) {
    const r = await run(() => api(`/admin/payments/provider-accounts/${a.id}/embedded-checkout`, { method: 'PUT', body: { enabled, version: a.version } }));
    if (r.status === 200) {
      setError(null);
      setNotice(`${a.displayName}: ${t(enabled ? 'admin.gateways.embedded.turnedOn' : 'admin.gateways.embedded.turnedOff')}`);
      await load();
    } else setError(problem(r));
  }

  async function newUrl(a: AccountView) {
    const r = await run(() => api(`/admin/payments/provider-accounts/${a.id}/webhook-url`, { method: 'POST', body: { version: a.version } }));
    if (r.status === 200) {
      setUrl({ account: a.displayName, value: String(r.body.webhookUrl) });
      await load();
    } else setError(problem(r));
  }

  async function saveSecrets(e: FormEvent<HTMLFormElement>, a: AccountView, kind: 'credentials' | 'webhookSecret') {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const adapter = adapterOf(a.adapterKey);
    const body = kind === 'credentials'
      ? { version: a.version, credentials: credentialsFrom(data, adapter?.credentialFields ?? [], 'edit-') }
      : { version: a.version, webhookSecret: String(data.get('edit-webhookSecret') ?? '') };
    const r = await run(() => api(`/admin/payments/provider-accounts/${a.id}/${kind === 'credentials' ? 'credentials' : 'webhook-secret'}`, { method: 'PUT', body }));
    form.reset();
    if (r.status === 200) {
      setEditing(null);
      setError(null);
      setNotice(t(kind === 'credentials' ? 'admin.gateways.credentials.saved' : 'admin.gateways.webhookSecret.saved'));
      await load();
    } else setError(problem(r, a.adapterKey));
  }

  if (!adapters) return error ? <Status message={error} /> : <p role="status">{t('admin.common.loading')}</p>;
  const creatable = adapters.filter((a) => (a.creatable));
  const selected = adapterOf(chosen);
  return (
    <div className="stack">
      <Status message={error} />
      <Status message={notice} tone="info" />
      {prompt}
      <OnceOnly label={url ? t('admin.gateways.url.label', { account: url.account }) : ''} url={url?.value ?? null} />

      {warnings.length > 0 ? (
        <section className="card stack" aria-labelledby="gateway-warnings-title">
          <h2 id="gateway-warnings-title">{t('admin.gateways.warning.title')}</h2>
          <ul>
            {warnings.map((w, i) => (
              <li key={`${w.code}-${w.accountId ?? w.country ?? i}`}>{warningText(w, accounts)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* The API's second question (task 4.1): asked through the kit's dialog, so the move it sends is confirmed too. */}
      <ConfirmDialog
        open={confirming !== null}
        danger
        title={t('admin.gateways.confirm.title')}
        confirmLabel={t('admin.gateways.confirm.proceed')}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          const c = confirming;
          setConfirming(null);
          if (c) void changeStatus(c.account, c.to, true);
        }}
      >
        <p>{confirming ? t('admin.gateways.confirm.intro', { lost: lostText(confirming.lost) }) : null}</p>
      </ConfirmDialog>

      <section className="stack" aria-labelledby="gateway-accounts-title">
        <h2 id="gateway-accounts-title">{t('admin.gateways.accounts.title')}</h2>
        {accounts.length === 0 ? <p>{t('admin.gateways.accounts.none')}</p> : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('admin.gateways.accounts.name')}</th>
                <th scope="col">{t('admin.gateways.accounts.gateway')}</th>
                <th scope="col">{t('admin.gateways.accounts.mode')}</th>
                <th scope="col">{t('admin.gateways.accounts.status')}</th>
                <th scope="col">{t('admin.gateways.accounts.lastTest')}</th>
                <th scope="col">{t('admin.gateways.accounts.webhook')}</th>
                <th scope="col">{t('admin.gateways.accounts.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const adapter = adapterOf(a.adapterKey);
                const facts = rules ? offerFacts(a, rules[a.id]) : null;
                const toOffer = offerable(adapter, rules?.[a.id]?.methods);
                const inSite = embeddedSwitchView(a);
                return (
                  <tr key={a.id} data-testid={`account-${a.id}`}>
                    <td>
                      {a.displayName}
                      {/* Task 20.2: whether customers are offered it (not the status cell, whose words are the status alone). */}
                      {facts ? <p className="field__hint" data-offer={facts}>{t(`admin.gateways.offer.${facts}`)}</p> : null}
                      {/* Tasks 20.3 and 20.4: where its customers pay, and what they are offered if the form does not load. */}
                      {inSite ? <p className="field__hint" data-embedded={inSite.on ? 'on' : 'off'}>{inSite.where}</p> : null}
                      {inSite ? <p className="field__hint" role="note">{inSite.note}</p> : null}
                    </td>
                    <td>
                      {adapter?.displayName ?? a.adapterKey} ({t(`admin.gateways.adapterStatus.${['verified', 'experimental', 'planned'].includes(a.adapterStatus) ? a.adapterStatus : 'unknown'}`)})
                    </td>
                    <td>{a.mode === 'live' ? t('admin.gateways.accounts.liveMode') : t('admin.gateways.accounts.testMode')}</td>
                    <td>
                      {statusText(a.status)}
                      {a.status === 'paused' && a.pauseReasonCode && a.pauseReasonCode !== 'staff' ? ` (${t(`admin.gateways.pauseReason.${a.pauseReasonCode}`)})` : ''}
                    </td>
                    <td>
                      {testResultText(a.lastConnectionTestResult)} {when(a.lastConnectionTestAt)}{' '}
                      {a.lastConnectionTestResult ? (a.connectionTestCurrent ? t('admin.gateways.accounts.current') : t('admin.gateways.accounts.stale')) : ''}
                    </td>
                    <td>
                      {!a.webhookSecretSet ? t('admin.gateways.accounts.webhookSecretMissing') : a.lastWebhookRejection ? t('admin.gateways.accounts.webhookRejected', { reason: a.lastWebhookRejection.reason }) : a.lastWebhookReceivedAt ? t('admin.gateways.accounts.webhookReceived', { at: when(a.lastWebhookReceivedAt) }) : t('admin.gateways.accounts.webhookNone')}
                    </td>
                    <td>
                      <div className="actions">
                        {a.status !== 'archived' ? (
                          <button className="link-button" type="button" onClick={() => void test(a)}>
                            {t('admin.gateways.action.test')}
                          </button>
                        ) : null}
                        {actionsFor(a).map((x) => (x.to === 'retired' || x.to === 'archived' ? (
                          <ConfirmButton key={x.to} text={x.label} body={t('admin.gateways.confirmEnd')} onConfirm={async () => { await changeStatus(a, x.to); }} />
                        ) : (
                          <button key={x.to} className="link-button" type="button" onClick={() => void changeStatus(a, x.to)}>
                            {x.label}
                          </button>
                        )))}
                        {facts === 'notOffered' && canManageRules && toOffer.length > 0 ? (
                          <button className="link-button" type="button" onClick={() => void offer(a, toOffer)}>
                            {t('admin.gatewaySetup.offer.button', { methods: methodList(toOffer) })}
                          </button>
                        ) : null}
                        {inSite ? (
                          <button className="link-button" type="button" onClick={() => void setEmbedded(a, !inSite.on)}>
                            {inSite.action}
                          </button>
                        ) : null}
                        {adapter && adapter.credentialFields.length > 0 ? (
                          <button className="link-button" type="button" onClick={() => setEditing({ id: a.id, kind: 'credentials' })}>
                            {t('admin.gateways.action.credentials')}
                          </button>
                        ) : null}
                        {adapter?.webhookSecret.source === 'entered' ? (
                          <button className="link-button" type="button" onClick={() => setEditing({ id: a.id, kind: 'webhookSecret' })}>
                            {t('admin.gateways.action.webhookSecret')}
                          </button>
                        ) : null}
                        {/* The API replaces the only token in the address: the old one stops working at once. */}
                        {sendsNotices(a.adapterKey, gatewaySetupGuide(a.adapterKey)) ? <ConfirmButton
                          text={t('admin.gateways.action.webhookUrl')}
                          className="link-button link-button--danger"
                          title={t('admin.gateways.webhookUrlConfirm.title', { account: a.displayName })}
                          body={t('admin.gateways.webhookUrlConfirm.body')}
                          onConfirm={() => newUrl(a)}
                        /> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {editing ? (() => {
          const a = accounts.find((x) => (x.id === editing.id));
          const adapter = a ? adapterOf(a.adapterKey) : undefined;
          if (!a || !adapter) return null;
          return (
            <form method="post" className="card stack form" onSubmit={(e) => void saveSecrets(e, a, editing.kind)} aria-labelledby="secrets-title" autoComplete="off">
              <h3 id="secrets-title">{t(editing.kind === 'credentials' ? 'admin.gateways.credentials.title' : 'admin.gateways.webhookSecret.title', { account: a.displayName })}</h3>
              {editing.kind === 'credentials' ? <p>{t('admin.gateways.credentials.intro')}</p> : null}
              {editing.kind === 'credentials'
                ? adapter.credentialFields.map((f) => <SecretField key={f.key} adapterKey={adapter.key} fieldKey={f.key} id={`edit-${f.key}`} />)
                : adapter.webhookSecret.source === 'entered' ? <SecretField adapterKey={adapter.key} fieldKey="webhookSecret" id="edit-webhookSecret" required /> : null}
              <div className="actions">
                <button className="btn" type="submit">
                  {t(editing.kind === 'credentials' ? 'admin.gateways.credentials.submit' : 'admin.gateways.webhookSecret.submit')}
                </button>
                <button className="link-button" type="button" onClick={() => setEditing(null)}>
                  {t('admin.gateways.credentials.cancel')}
                </button>
              </div>
            </form>
          );
        })() : null}
      </section>

      <section className="stack" aria-labelledby="gateway-create-title">
        <h2 id="gateway-create-title">{t('admin.gateways.create.title')}</h2>
        <p>{t('admin.gateways.create.intro')}</p>
        {creatable.length > 0 ? (
          <form method="post" className="card stack form" onSubmit={(e) => void create(e)} autoComplete="off">
            <div className="field">
              <label htmlFor="new-adapter">{t('admin.gateways.create.gateway')}</label>
              <select id="new-adapter" name="new-adapter" value={chosen} onChange={(e) => setChosen(e.currentTarget.value)}>
                {creatable.map((a) => (
                  <option key={a.key} value={a.key}>
                    {a.displayName}
                  </option>
                ))}
              </select>
            </div>
            <Field label={t('admin.gateways.create.name')} id="accountName" required maxLength={100} />
            {selected?.credentialFields.map((f) => <SecretField key={f.key} adapterKey={selected.key} fieldKey={f.key} id={`new-${f.key}`} required={f.optional !== true} />)}
            <div className="actions">
              <button className="btn" type="submit">
                {t('admin.gateways.create.submit')}
              </button>
            </div>
          </form>
        ) : null}
      </section>

      <section className="stack" aria-labelledby="gateway-catalogue-title">
        <h2 id="gateway-catalogue-title">{t('admin.gateways.catalogue.title')}</h2>
        <p>{t('admin.gateways.catalogue.intro')}</p>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{t('admin.gateways.catalogue.name')}</th>
              <th scope="col">{t('admin.gateways.catalogue.adapterStatus')}</th>
              <th scope="col">{t('admin.gateways.catalogue.methods')}</th>
              <th scope="col">{t('admin.gateways.catalogue.currencies')}</th>
              <th scope="col">{t('admin.gateways.catalogue.capabilities')}</th>
              <th scope="col">{t('admin.gateways.catalogue.availability')}</th>
            </tr>
          </thead>
          <tbody>
            {adapters.map((a) => (
              <tr key={a.key}>
                <td>{a.displayName}</td>
                <td>{t(`admin.gateways.adapterStatus.${a.status}`)}</td>
                <td>{a.methods.map((m) => t(`admin.gateways.method.${m}`)).join(', ')}</td>
                <td>{a.currencies.join(', ')}</td>
                <td><ul className="plain-list">{capabilitiesText(a.capabilities).map((x) => <li key={x}>{x}</li>)}</ul></td>
                <td>{creatableText(a)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
