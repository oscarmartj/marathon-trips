'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { credentialsFrom, statusText, testResultText } from '@/lib/gateways-panel';
import type { AccountView, AdapterView } from '@/lib/gateways-panel';
import {
  accountFromSearch, actionProblemText, credentialProblem, isVersionConflict, guideNotes, humanOnlyList, keyPermissionTexts, liveBlockerTexts, methodRows, notCreatableText, onlyCurrency,
  providerStepsView, signedEventRows, stepperView, webhookView, wizardHref,
} from '@/lib/gateway-wizard-panel';
import type { AccountSetupView, CredentialProblem, SetupGuideItem } from '@/lib/gateway-wizard-panel';
import { formatInstant } from '@/lib/panel-time';
import { Field, Status } from '../../auth/field';
import { errorMessage, useStepUp } from '../step-up';
import { ConfirmButton } from '../kit';
import { BankDetails } from './bank-details';
import { HumanOnly, LiveBlockers, MethodsTable, ProviderSteps, SecretForm, SetupStepper, SignedEvents, WebhookEvents } from './wizard-parts';

type Problems = { create: CredentialProblem | null; credentials: CredentialProblem | null; webhookSecret: CredentialProblem | null };
const NO_PROBLEMS: Problems = { create: null, credentials: null, webhookSecret: null };

type FormHandler = (e: FormEvent<HTMLFormElement>) => void;

export interface WizardActions {
  onCreate?: FormHandler;
  onCredentials?: FormHandler;
  onWebhookSecret?: FormHandler;
  onChoose?: (id: string) => void;
  onTest?: () => void;
  onActivate?: () => void;
  onNewUrl?: () => unknown;
  onCopy?: () => void;
  onRetry?: () => void;
}

export interface WizardState {
  /** The account whose setup could not be loaded, with a retry that keeps the one-time webhook address on screen. */
  setupFailed?: string | null;
  guide: SetupGuideItem;
  adapter: AdapterView | undefined;
  accounts: AccountView[];
  setup: AccountSetupView | null;
  /** The webhook address, only right after it was made, for the account it was made for. Never stored. */
  url: { account: string; accountId: string; value: string } | null;
  problems: Problems;
  /** Task 19.4: the bank details form, shown only on the manual (bank transfer) gateway's page, before the account. */
  bankDetails?: ReactNode;
}

const when = (iso: string): string => formatInstant(iso);

function accountOf(accounts: AccountView[], setup: AccountSetupView | null): AccountView | undefined {
  return setup ? accounts.find((a) => a.id === setup.accountId) : undefined;
}

/**
 * One gateway's setup assistant (task 13.1b). Everything it shows comes from the API; every change goes through the
 * routes of task 4.1, with the authenticator code where the API asks for it. It offers no way to real money: accounts
 * are created with `mode: 'test'`, the only status change offered is activation, and the live-mode section only explains.
 */
export function WizardView({ state, actions = {} }: { state: WizardState; actions?: WizardActions }) {
  const { guide: item, adapter, accounts, setup, url, problems } = state;
  const guide = item.guide;
  const fields = item.credentialFields;
  const secretLabel = adapter?.webhookSecret.source === 'entered' ? adapter.webhookSecret.label : t('admin.gatewaySetup.secrets.webhookSecretTitle');
  const currency = onlyCurrency(adapter?.currencies);
  const account = accountOf(accounts, setup);
  const canActivate = !!account && account.allowedTransitions.includes('active');
  const webhook = webhookView(guide);
  return (
    <div className="stack">
      <p><strong>{t('admin.gatewaySetup.gatewayLine', { gateway: item.displayName, status: t(`admin.gateways.adapterStatus.${['verified', 'experimental', 'planned'].includes(item.status) ? item.status : 'unknown'}`) })}</strong></p>
      {!guide ? <p className="notice" role="note">{t('admin.gatewaySetup.noGuide')}</p> : null}
      <HumanOnly items={humanOnlyList(guide)} />

      {url && (!setup || url.accountId === setup.accountId) ? (
        <div className="card stack" role="status" data-testid="webhook-url-once">
          <p><strong>{t('admin.gatewaySetup.webhook.urlTitle', { account: url.account })}</strong> {t('admin.gatewaySetup.webhook.urlOnce')}</p>
          <p data-testid="webhook-url"><code>{url.value}</code></p>
          <div className="actions">
            <button className="link-button" type="button" onClick={actions.onCopy}>{t('admin.gatewaySetup.webhook.copy')}</button>
          </div>
        </div>
      ) : null}

      {state.setupFailed && !setup ? (
        <div className="form-error stack" role="alert" data-testid="setup-failed">
          <p>{t('admin.gatewaySetup.account.setupFailed')}</p>
          <div className="actions">
            <button className="btn" type="button" onClick={actions.onRetry}>{t('admin.gatewaySetup.account.retry')}</button>
          </div>
        </div>
      ) : null}

      {setup ? (
        <>
          <p>{t('admin.gatewaySetup.account.summary', { account: setup.displayName, status: statusText(setup.status) })}</p>
          <SetupStepper steps={stepperView(setup.steps)} />
        </>
      ) : null}

      {item.adapterKey === 'manual' ? state.bankDetails ?? null : null}

      <section className="stack" aria-labelledby="account-title">
        <h2 id="account-title">{t('admin.gatewaySetup.account.title')}</h2>
        {accounts.length === 0 ? <p>{t('admin.gatewaySetup.account.none')}</p> : (
          <div className="field">
            <label htmlFor="setup-account">{t('admin.gatewaySetup.account.choose')}</label>
            <select id="setup-account" name="setup-account" value={setup?.accountId ?? ''} onChange={(e) => actions.onChoose?.(e.currentTarget.value)}>
              <option value="">{t('admin.gatewaySetup.account.chooseNone')}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{`${a.displayName} (${statusText(a.status)})`}</option>)}
            </select>
          </div>
        )}

        {setup ? (
          <div className="stack">
            {fields.length > 0 ? (
              <SecretForm id="change-credentials" title={t('admin.gatewaySetup.secrets.credentialsTitle')} intro={t('admin.gatewaySetup.secrets.credentialsIntro')}
                fields={fields} required={false} problem={problems.credentials} submitLabel={t('admin.gatewaySetup.secrets.credentialsSubmit')} onSubmit={actions.onCredentials} />
            ) : null}

            <section className="card stack" aria-labelledby="webhook-title">
              <h3 id="webhook-title">{t('admin.gatewaySetup.webhook.accountTitle')}</h3>
              {webhook.kind !== 'none' ? (
                <>
                  <p>{t('admin.gatewaySetup.webhook.lost')}</p>
                  <div className="actions">
                    {/* The API replaces the only token in the address: the old one stops working at once. */}
                    <ConfirmButton
                      text={t('admin.gatewaySetup.webhook.regenerate')}
                      className="link-button link-button--danger"
                      title={t('admin.gatewaySetup.webhook.regenerateTitle')}
                      body={t('admin.gateways.webhookUrlConfirm.body')}
                      onConfirm={async () => { await actions.onNewUrl?.(); }}
                    />
                  </div>
                </>
              ) : null}
              {item.webhookSecret === 'entered' ? (
                <SecretForm id="webhook-secret" title={t('admin.gatewaySetup.secrets.webhookSecretTitle')} intro={t('admin.gatewaySetup.secrets.webhookSecretIntro')}
                  fields={[{ key: 'webhookSecret', label: secretLabel }]} required problem={problems.webhookSecret} submitLabel={t('admin.gatewaySetup.secrets.webhookSecretSubmit')} onSubmit={actions.onWebhookSecret} />
              ) : null}
              {setup.signedEvents ? <SignedEvents rows={signedEventRows(setup.signedEvents, when)} lastBadSignature={setup.signedEvents.lastBadSignatureAt ? when(setup.signedEvents.lastBadSignatureAt) : null} /> : null}
            </section>

            <section className="card stack" aria-labelledby="connection-test-title">
              <h3 id="connection-test-title">{t('admin.gatewaySetup.account.testTitle')}</h3>
              <p>
                {t('admin.gatewaySetup.account.testLast', { result: testResultText(setup.connectionTest.result) })}{' '}
                {setup.connectionTest.result ? (setup.connectionTest.current ? t('admin.gatewaySetup.account.testCurrent') : t('admin.gatewaySetup.account.testStale')) : null}
              </p>
              <div className="actions">
                <button className="btn" type="button" onClick={actions.onTest}>{t('admin.gatewaySetup.account.test')}</button>
              </div>
              {canActivate ? (
                <>
                  <p>{t('admin.gatewaySetup.account.activateIntro')}</p>
                  <div className="actions">
                    <button className="btn" type="button" onClick={actions.onActivate}>{t('admin.gatewaySetup.account.activate')}</button>
                  </div>
                </>
              ) : null}
            </section>

            <MethodsTable rows={methodRows(setup.methods, currency)} perAccount />
            <LiveBlockers reasons={liveBlockerTexts(setup.live.blockers)} sandboxEnv={setup.sandboxEnv} />
          </div>
        ) : null}
      </section>

      <section className="card stack" aria-labelledby="webhook-events-title">
        <h2 id="webhook-events-title">{t('admin.gatewaySetup.webhook.title')}</h2>
        <WebhookEvents view={webhook} />
      </section>

      {guide ? (
        <ProviderSteps gateway={item.displayName} notes={guideNotes(guide)} steps={providerStepsView(item.adapterKey, guide, fields)} keyPermissions={keyPermissionTexts(guide)} />
      ) : null}

      {!setup ? (
        <>
          <MethodsTable rows={methodRows(item.methods, currency)} perAccount={false} />
          <LiveBlockers reasons={liveBlockerTexts(item.liveBlockers)} sandboxEnv={guide?.sandboxEnv ? [...guide.sandboxEnv] : []} />
        </>
      ) : null}

      <section className="stack" aria-labelledby="create-title">
        <h2 id="create-title">{t('admin.gatewaySetup.create.title')}</h2>
        {item.creatable ? (
          <>
            <p>{t('admin.gatewaySetup.create.intro')}</p>
            <form className="card stack form" onSubmit={actions.onCreate} aria-labelledby="create-title" autoComplete="off">
              {problems.create?.general || (problems.create && Object.keys(problems.create.fields).length > 0) ? (
                <div className="form-error" role="alert" data-testid="create-errors" data-error-summary tabIndex={-1}>
                  {Object.keys(problems.create.fields).length > 0 ? <p>{t('admin.gatewaySetup.errors.summary')}</p> : null}
                  <ul>{Object.entries(problems.create.fields).map(([k, e]) => <li key={k}><a href={`#create-${k}`}>{e.message}</a></li>)}</ul>
                  {problems.create.general ? <p>{problems.create.general}</p> : null}
                </div>
              ) : null}
              <Field label={t('admin.gatewaySetup.create.name')} id="create-name" required maxLength={100} autoComplete="off" />
              {fields.map((f) => {
                const e = problems.create?.fields[f.key];
                return (
                  <div className="field" key={f.key}>
                    <label htmlFor={`create-${f.key}`}>{f.label}</label>
                    <input id={`create-${f.key}`} name={`create-${f.key}`} type="password" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} required maxLength={500}
                      aria-invalid={e ? true : undefined} aria-describedby={e ? `create-${f.key}-error` : undefined} />
                    {e ? <p className="form-error" id={`create-${f.key}-error`} data-live-looking={e.liveLooking ? 'true' : undefined}>{e.message}</p> : null}
                  </div>
                );
              })}
              <div className="actions">
                <button className="btn" type="submit">{t('admin.gatewaySetup.create.submit')}</button>
              </div>
            </form>
          </>
        ) : <p className="notice" role="note">{notCreatableText(item.creatableReason)}</p>}
      </section>
    </div>
  );
}

const items = <T,>(r: ApiResult): T[] => (r.status === 200 ? ((r.body as { items?: T[] }).items ?? []) : []);

export function ConnectWizard({ adapterKey }: { adapterKey: string }) {
  const [guides, setGuides] = useState<SetupGuideItem[] | null>(null);
  const [adapters, setAdapters] = useState<AdapterView[]>([]);
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [setup, setSetup] = useState<AccountSetupView | null>(null);
  const [setupFailed, setSetupFailed] = useState<string | null>(null);
  const [url, setUrl] = useState<WizardState['url']>(null);
  const [problems, setProblems] = useState<Problems>(NO_PROBLEMS);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const result = useRef<HTMLDivElement>(null);
  const { run, prompt } = useStepUp();

  /** After each answer, focus moves to the messages so a keyboard or screen reader user hears what happened. */
  const [announced, setAnnounced] = useState(0);
  const announce = (message: { error?: string | null; notice?: string | null }) => {
    setError(message.error ?? null);
    setNotice(message.notice ?? null);
    setAnnounced((n) => n + 1);
  };
  // Once the answer is on screen: a refused form focuses its error summary, which names and links each field;
  // anything else focuses the messages above.
  useEffect(() => {
    if (announced > 0) (document.querySelector<HTMLElement>('[data-error-summary]') ?? result.current)?.focus();
  }, [announced]);

  const loadSetup = useCallback(async (id: string | null) => {
    setSetupFailed(null);
    if (!id) return setSetup(null);
    const r = await api(`/admin/payments/provider-accounts/${encodeURIComponent(id)}/setup`).catch(() => ({ status: 0, body: {} }) as ApiResult);
    if (r.status === 200 && (r.body as unknown as AccountSetupView).adapterKey === adapterKey) setSetup(r.body as unknown as AccountSetupView);
    else {
      setSetup(null);
      // Kept apart from the action messages: an answer announced after it must not hide the way to try again.
      if (r.status !== 200) setSetupFailed(id);
    }
  }, [adapterKey]);

  const load = useCallback(async (id: string | null) => {
    const [g, a, b] = await Promise.all([api('/admin/payments/setup-guides'), api('/admin/payments/adapters'), api('/admin/payments/provider-accounts')]);
    if (g.status !== 200) return setError(errorMessage(g));
    setGuides(items<SetupGuideItem>(g));
    setAdapters(items<AdapterView>(a));
    setAccounts(items<AccountView>(b).filter((x) => x.adapterKey === adapterKey));
    await loadSetup(id);
  }, [adapterKey, loadSetup]);

  useEffect(() => {
    void load(accountFromSearch(window.location.search));
  }, [load]);

  const choose = (id: string) => {
    window.history.replaceState(null, '', wizardHref(adapterKey, id || undefined));
    setProblems(NO_PROBLEMS);
    setUrl(null);
    void loadSetup(id || null);
  };

  const item = guides?.find((g) => g.adapterKey === adapterKey);
  const adapter = adapters.find((x) => x.key === adapterKey);

  /** A 409 means someone else changed the account: show the latest state rather than retrying with an old version. */
  async function reloadAfterConflict(r: ApiResult) {
    if (!isVersionConflict(r)) return false;
    await load(setup?.accountId ?? null);
    announce({ notice: t('admin.gatewaySetup.account.reloaded') });
    return true;
  }

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!item) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    // Test mode, always: this panel has no other mode to offer.
    const body = { adapterKey: item.adapterKey, displayName: String(data.get('create-name') ?? ''), mode: 'test' as const, credentials: credentialsFrom(data, item.credentialFields, 'create-') };
    const r = await run(() => api('/admin/payments/provider-accounts', { method: 'POST', body }));
    form.reset();
    if (r.status === 201) {
      const id = String(r.body.id);
      setProblems(NO_PROBLEMS);
      setUrl({ account: body.displayName, accountId: id, value: String(r.body.webhookUrl) });
      window.history.replaceState(null, '', wizardHref(adapterKey, id));
      await load(id);
      announce({ notice: t('admin.gatewaySetup.create.created', { result: testResultText(String(r.body.connectionTest)) }) });
    } else {
      setProblems({ ...NO_PROBLEMS, create: credentialProblem(r, item.credentialFields) });
      announce({});
    }
  }

  async function saveSecrets(e: FormEvent<HTMLFormElement>, kind: 'credentials' | 'webhookSecret') {
    e.preventDefault();
    if (!setup || !item) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const body = kind === 'credentials'
      ? { version: setup.version, credentials: credentialsFrom(data, item.credentialFields, 'change-credentials-') }
      : { version: setup.version, webhookSecret: String(data.get('webhook-secret-webhookSecret') ?? '') };
    const r = await run(() => api(`/admin/payments/provider-accounts/${setup.accountId}/${kind === 'credentials' ? 'credentials' : 'webhook-secret'}`, { method: 'PUT', body }));
    form.reset();
    if (r.status === 200) {
      setProblems(NO_PROBLEMS);
      await load(setup.accountId);
      announce({ notice: t(kind === 'credentials' ? 'admin.gatewaySetup.secrets.credentialsSaved' : 'admin.gatewaySetup.secrets.webhookSecretSaved') });
      return;
    }
    if (await reloadAfterConflict(r)) return;
    const fields = kind === 'credentials' ? item.credentialFields : [{ key: 'webhookSecret', label: adapter?.webhookSecret.source === 'entered' ? adapter.webhookSecret.label : t('admin.gatewaySetup.secrets.webhookSecretTitle') }];
    setProblems({ ...NO_PROBLEMS, [kind]: credentialProblem(r, fields) });
    announce({});
  }

  async function test() {
    if (!setup) return;
    const r = await run(() => api(`/admin/payments/provider-accounts/${setup.accountId}/connection-test`, { method: 'POST' }));
    if (r.status === 200) {
      await load(setup.accountId);
      announce({ notice: t('admin.gatewaySetup.account.tested', { result: testResultText(String(r.body.result)) }) });
    } else announce({ error: actionProblemText(r) });
  }

  /** Task 19.4: after the bank details are saved, the chosen account's connection test runs again; the answer says how it went. */
  async function afterBankSave(): Promise<string> {
    if (!setup) return t('admin.gatewaySetup.bank.savedNoAccount');
    const r = await run(() => api(`/admin/payments/provider-accounts/${setup.accountId}/connection-test`, { method: 'POST' }));
    await load(setup.accountId);
    return r.status === 200 ? t('admin.gatewaySetup.account.tested', { result: testResultText(String(r.body.result)) }) : actionProblemText(r);
  }

  async function activate() {
    if (!setup) return;
    // The only status change this page offers. Activation is within test mode; nothing here can change `mode`.
    const r = await run(() => api(`/admin/payments/provider-accounts/${setup.accountId}/status`, { method: 'POST', body: { version: setup.version, status: 'active' } }));
    if (r.status === 200) {
      await load(setup.accountId);
      announce({ notice: t('admin.gatewaySetup.account.activated') });
    } else if (!(await reloadAfterConflict(r))) announce({ error: actionProblemText(r) });
  }

  async function newUrl() {
    if (!setup) return;
    const r = await run(() => api(`/admin/payments/provider-accounts/${setup.accountId}/webhook-url`, { method: 'POST', body: { version: setup.version } }));
    if (r.status === 200) {
      setUrl({ account: setup.displayName, accountId: setup.accountId, value: String(r.body.webhookUrl) });
      await load(setup.accountId);
      announce({});
    } else if (!(await reloadAfterConflict(r))) announce({ error: actionProblemText(r) });
  }

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url.value);
      announce({ notice: t('admin.gatewaySetup.webhook.copied') });
    } catch {
      announce({ error: t('admin.gatewaySetup.webhook.copyFailed') });
    }
  }

  if (!guides) return error ? <Status message={error} /> : <p role="status">{t('admin.common.loading')}</p>;
  if (!item) return <p className="notice" role="note">{t('admin.gatewaySetup.unknownAdapter')}</p>;
  return (
    <div className="stack">
      <div ref={result} tabIndex={-1} data-testid="wizard-messages">
        <Status message={error} />
        <Status message={notice} tone="info" />
      </div>
      {prompt}
      <WizardView
        state={{ guide: item, adapter, accounts, setup, url, problems, setupFailed, bankDetails: adapterKey === 'manual' ? <BankDetails onSaved={afterBankSave} /> : undefined }}
        actions={{
          onCreate: (e) => void create(e),
          onChoose: choose,
          onCredentials: (e) => void saveSecrets(e, 'credentials'),
          onWebhookSecret: (e) => void saveSecrets(e, 'webhookSecret'),
          onTest: () => void test(),
          onActivate: () => void activate(),
          onNewUrl: () => newUrl(),
          onCopy: () => void copy(),
          onRetry: () => void loadSetup(setupFailed),
        }}
      />
    </div>
  );
}
