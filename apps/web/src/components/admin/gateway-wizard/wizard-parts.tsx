// Task 13.1b: the gateway setup assistant's building blocks. No state, no effects and no API calls, so each renders on
// the server in tests (gateway-wizard.test.tsx). The words come from lib/gateway-wizard-panel.ts; nothing here offers a
// way to real money: there is no mode control anywhere in this folder.
import type { FormEvent, ReactNode } from 'react';
import { t } from '@/lib/i18n-admin';
import type { CredentialProblem, MethodRow, ProviderStepItem, SignedEventRow, StepItem, WebhookView } from '@/lib/gateway-wizard-panel';

/** A link to a provider's documentation: a new tab, announced, and with no opener or referrer for the other site. */
export function ExternalLink({ url, label }: { url: string; label: string }) {
  return (
    <a className="link-block" href={url} target="_blank" rel="noopener noreferrer">
      {label}
      <span className="visually-hidden"> {t('admin.gatewaySetup.guide.newTab')}</span>
    </a>
  );
}

/**
 * Task 20.2 (plan 20.2, section 5): what only a developer needs, folded away. Developer words (and every message under
 * `admin.gatewaySetup.technical`) appear only inside this element; a test checks it on every gateway page.
 */
export function TechnicalDetails({ children }: { children: ReactNode }) {
  return (
    <details className="technical-details" data-technical>
      <summary>{t('admin.gatewaySetup.technical.summary')}</summary>
      <div className="stack">{children}</div>
    </details>
  );
}

/** A provider's own name for what to click, quoted: the only place a provider's word may differ from ours. */
export function ProviderTerm({ gateway, term }: { gateway: string; term: string }) {
  return <> {t('admin.gatewaySetup.guide.providerCalls', { gateway })} <q data-provider-term>{term}</q>.</>;
}

/** Where the account stands: an ordered list, each state in words, the first open step marked as the current one. */
export function SetupStepper({ steps }: { steps: StepItem[] }) {
  return (
    <section className="card stack" aria-labelledby="setup-steps-title">
      <h2 id="setup-steps-title" tabIndex={-1}>{t('admin.gatewaySetup.stepper.title')}</h2>
      <p>{t('admin.gatewaySetup.stepper.intro')}</p>
      <ol className="stack" data-testid="setup-steps">
        {steps.map((s) => (
          <li key={s.id} aria-current={s.current ? 'step' : undefined} data-step={s.id} data-state={s.state}>
            <strong>{s.name}</strong>{' '}
            <span className={s.state === 'blocked' ? 'badge badge--warn' : 'badge'}>{s.stateText}</span>
            {s.current ? <> <em>{t('admin.gatewaySetup.stepper.current')}</em></> : null}
            {s.detail ? <p>{s.detail}</p> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** What only the person can do at the provider; the panel never does it. */
export function HumanOnly({ items }: { items: string[] }) {
  return (
    <section className="card stack" aria-labelledby="human-only-title">
      <h2 id="human-only-title">{t('admin.gatewaySetup.humanOnly.title')}</h2>
      <p>{t('admin.gatewaySetup.humanOnly.intro')}</p>
      <ul>
        {items.map((x) => <li key={x}>{x}</li>)}
      </ul>
    </section>
  );
}

/** The provider's steps, in order, with the guide's own links only. */
export function ProviderSteps({ gateway, notes, steps, keyPermissions }: { gateway: string; notes: string[]; steps: ProviderStepItem[]; keyPermissions: string[] }) {
  return (
    <section className="card stack" aria-labelledby="provider-steps-title">
      <h2 id="provider-steps-title">{t('admin.gatewaySetup.guide.title', { gateway })}</h2>
      <p>{t('admin.gatewaySetup.guide.intro')}</p>
      {notes.length > 0 ? (
        <>
          <h3>{t('admin.gatewaySetup.guide.notesTitle')}</h3>
          <ul>{notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      ) : null}
      <ol className="stack" data-testid="provider-steps">
        {steps.map((s) => (
          <li key={s.id} data-provider-step={s.id}>
            <p>{s.text}{s.term ? <ProviderTerm gateway={gateway} term={s.term} /> : null}</p>
            {s.technical ? <TechnicalDetails><p>{s.technical}</p></TechnicalDetails> : null}
            {s.copies.length > 0 ? <p>{t('admin.gatewaySetup.guide.copiesLabel')} {s.copies.join('; ')}</p> : null}
            {s.notes.length > 0 ? (
              <ul aria-label={t('admin.gatewaySetup.guide.stepNotes')}>{s.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            ) : null}
            {s.links.length > 0 ? (
              <ul className="plain-list" aria-label={t('admin.gatewaySetup.guide.readMore')}>
                {s.links.map((l) => <li key={l.url}><ExternalLink url={l.url} label={l.label} /></li>)}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      {keyPermissions.length > 0 ? (
        <>
          <h3>{t('admin.gatewaySetup.guide.keyPermissionsTitle')}</h3>
          <ul>{keyPermissions.map((p) => <li key={p}>{p}</li>)}</ul>
        </>
      ) : null}
    </section>
  );
}

/**
 * The notifications to choose at the provider (disputes included), or why there is nothing to add. The event names are
 * the provider's own codes: they are under "Technical details", with a plain sentence above.
 */
export function WebhookEvents({ view, manual = false }: { view: WebhookView; manual?: boolean }) {
  if (manual) return <p>{t('admin.gatewaySetup.webhook.manual')}</p>;
  if (view.kind !== 'entered') return <p>{view.text}</p>;
  return (
    <div className="stack">
      <p>{view.anySigned ? t('admin.gatewaySetup.webhook.anySigned') : t('admin.gatewaySetup.webhook.eventsPlain')}</p>
      {view.disputesNote ? <p className="notice" role="note">{view.disputesNote}</p> : null}
      {view.anySigned ? null : (
        <TechnicalDetails>
          <h3>{t('admin.gatewaySetup.technical.eventsTitle')}</h3>
          <p>{t('admin.gatewaySetup.technical.eventsIntro')}</p>
          <ul data-testid="webhook-events">{view.events.map((e) => <li key={e}><code>{e}</code></li>)}</ul>
        </TechnicalDetails>
      )}
    </div>
  );
}

/** Per event type: whether a signed event arrived since the last credential change. Seen or not in words. */
export function SignedEvents({ rows, lastBadSignature }: { rows: SignedEventRow[]; lastBadSignature: string | null }) {
  return (
    <div className="stack">
      <h3>{t('admin.gatewaySetup.signed.title')}</h3>
      {rows.length > 0 ? (
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.gatewaySetup.signed.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.gatewaySetup.signed.event')}</th>
                <th scope="col">{t('admin.gatewaySetup.signed.seen')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.event} data-event={r.event}>
                  <td><code>{r.event}</code></td>
                  <td>{r.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {lastBadSignature ? <p>{t('admin.gatewaySetup.signed.lastBadSignature', { at: lastBadSignature })}</p> : null}
    </div>
  );
}

/** The methods table: offered, routing rule, manual switch and "enabled at the provider: we cannot check this". */
export function MethodsTable({ rows, perAccount }: { rows: MethodRow[]; perAccount: boolean }) {
  return (
    <section className="stack" aria-labelledby="methods-title">
      <h2 id="methods-title">{t('admin.gatewaySetup.methods.title')}</h2>
      <div className="table-wrap">
        <table className="table">
          <caption>{t('admin.gatewaySetup.methods.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('admin.gatewaySetup.methods.method')}</th>
              <th scope="col">{t('admin.gatewaySetup.methods.offered')}</th>
              {perAccount ? <th scope="col">{t('admin.gatewaySetup.methods.routing')}</th> : null}
              {perAccount ? <th scope="col">{t('admin.gatewaySetup.methods.manualSwitch')}</th> : null}
              <th scope="col">{t('admin.gatewaySetup.methods.atProvider')}</th>
              <th scope="col">{t('admin.gatewaySetup.methods.notes')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.method} data-method={r.method}>
                <th scope="row">{r.name}</th>
                <td>{r.offered}</td>
                {perAccount ? <td>{r.routing ?? ''}</td> : null}
                {perAccount ? <td>{r.manualSwitch ?? ''}</td> : null}
                <td>{r.atProvider}</td>
                <td>
                  {r.notes.length + r.subMethods.length > 0 ? (
                    <ul className="plain-list">
                      {r.subMethods.map((s) => <li key={s}>{s}</li>)}
                      {r.notes.map((n) => <li key={n}>{n}</li>)}
                    </ul>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Why the account cannot take real money, and (folded) the test variables. Explains only: there is no control here. */
export function LiveBlockers({ reasons, sandboxEnv }: { reasons: string[]; sandboxEnv: string[] }) {
  return (
    <section className="card stack" aria-labelledby="live-blockers-title" data-testid="live-blockers">
      <h2 id="live-blockers-title">{t('admin.gatewaySetup.live.title')}</h2>
      <p>{t('admin.gatewaySetup.live.intro')}</p>
      <ul>{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      <TechnicalDetails>
        <h3>{t('admin.gatewaySetup.technical.sandboxTitle')}</h3>
        {sandboxEnv.length > 0 ? (
          <>
            <p>{t('admin.gatewaySetup.technical.sandboxIntro')}</p>
            <ul>{sandboxEnv.map((v) => <li key={v}><code>{v}</code></li>)}</ul>
          </>
        ) : <p>{t('admin.gatewaySetup.technical.noSandbox')}</p>}
      </TechnicalDetails>
    </section>
  );
}

/**
 * A form of secret fields: password inputs that are never pre-filled (no value, no defaultValue), never autocompleted
 * or spell-checked, each with its own error, and a summary that names the fields only. The caller resets the form
 * after every answer, so a typed value lives in the browser only until the request ends.
 */
export function SecretForm({ id, title, intro, fields, required, problem, submitLabel, onSubmit }: {
  id: string;
  title: string;
  intro: string;
  fields: ReadonlyArray<{ key: string; label: string; term?: string | null }>;
  required: boolean;
  problem: CredentialProblem | null;
  submitLabel: string;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
}) {
  const errors = problem ? Object.entries(problem.fields) : [];
  return (
    <form method="post" className="card stack form" onSubmit={onSubmit} aria-labelledby={`${id}-title`} autoComplete="off">
      <h3 id={`${id}-title`}>{title}</h3>
      <p>{intro} {t('admin.gatewaySetup.secrets.neverShown')}</p>
      {problem && (errors.length > 0 || problem.general) ? (
        <div className="form-error" role="alert" data-testid={`${id}-errors`} data-error-summary tabIndex={-1}>
          {errors.length > 0 ? <p>{t('admin.gatewaySetup.errors.summary')}</p> : null}
          {errors.length > 0 ? (
            <ul>{errors.map(([key, e]) => <li key={key}><a href={`#${id}-${key}`}>{e.message}</a></li>)}</ul>
          ) : null}
          {problem.general ? <p>{problem.general}</p> : null}
        </div>
      ) : null}
      {fields.map((f) => {
        const e = problem?.fields[f.key];
        const inputId = `${id}-${f.key}`;
        return (
          <div className="field" key={f.key}>
            <label htmlFor={inputId}>{f.label}</label>
            {f.term ? <p className="field__hint">{t('admin.gatewaySetup.fieldLabels.providerCalls')} <q data-provider-term>{f.term}</q></p> : null}
            <input
              id={inputId}
              name={inputId}
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              required={required}
              maxLength={500}
              aria-invalid={e ? true : undefined}
              aria-describedby={e ? `${inputId}-error` : undefined}
            />
            {e ? <p className="form-error" id={`${inputId}-error`} data-live-looking={e.liveLooking ? 'true' : undefined}>{e.message}</p> : null}
          </div>
        );
      })}
      <div className="actions">
        <button className="btn" type="submit">{submitLabel}</button>
      </div>
    </form>
  );
}

/**
 * Task 20.2 (plan 20.2, section 4): after activation, the explicit step that offers the account to customers. The button
 * names the methods the API will add (the account's methods with no rule yet; pay later never has one by default), and is
 * shown only to someone who may manage payment rules. Nothing is offered to customers without it.
 */
export function OfferSection({ point, methods, canManageRules, onOffer }: {
  point: 'activate_first' | 'offer' | 'rules_page' | 'offered' | 'not_applicable';
  methods: string;
  canManageRules: boolean;
  onOffer?: () => void;
}) {
  if (point === 'not_applicable') return null;
  return (
    <section className="card stack" aria-labelledby="offer-title" data-testid="offer-section" data-point={point}>
      <h3 id="offer-title">{t('admin.gatewaySetup.offer.title')}</h3>
      <p>{t(`admin.gatewaySetup.offer.point.${point}`)}</p>
      {point === 'offer' ? (
        canManageRules ? (
          <>
            <p>{t('admin.gatewaySetup.offer.intro', { methods })}</p>
            <div className="actions">
              <button className="btn" type="button" onClick={onOffer}>{t('admin.gatewaySetup.offer.button', { methods })}</button>
            </div>
          </>
        ) : <p className="notice" role="note">{t('admin.gatewaySetup.offer.noPermission')}</p>
      ) : null}
      {point === 'rules_page' ? <p><a href="/admin/gateways#routing-title">{t('admin.gatewaySetup.offer.rulesLink')}</a></p> : null}
    </section>
  );
}

/**
 * Task 20.2 (plan 20.2, section 3): the test payment, explained. The panel makes no booking or customer and never drives
 * the provider's screens: the step is done only when the API sees a succeeded test payment with the current details.
 */
export function TestPaymentSection({ state, code }: { state: string; code: string | undefined }) {
  return (
    <section className="card stack" aria-labelledby="test-payment-title" data-testid="test-payment-section" data-state={state}>
      <h3 id="test-payment-title">{t('admin.gatewaySetup.testPayment.title')}</h3>
      {state === 'done' ? <p>{t('admin.gatewaySetup.testPayment.done')}</p> : (
        <>
          <p>{code === 'credentials_changed_since_last_payment' ? t('admin.gatewaySetup.testPayment.changed') : t('admin.gatewaySetup.testPayment.intro')}</p>
          <ol>
            {['book', 'pay', 'back'].map((k) => <li key={k}>{t(`admin.gatewaySetup.testPayment.how.${k}`)}</li>)}
          </ol>
          <p className="field__hint">{t('admin.gatewaySetup.testPayment.noShortcut')}</p>
        </>
      )}
    </section>
  );
}
