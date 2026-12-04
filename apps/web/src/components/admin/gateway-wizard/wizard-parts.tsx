// Task 13.1b: the gateway setup assistant's building blocks. No state, no effects and no API calls, so each renders on
// the server in tests (gateway-wizard.test.tsx). The words come from lib/gateway-wizard-panel.ts; nothing here offers a
// way to real money: there is no mode control anywhere in this folder.
import type { FormEvent } from 'react';
import { t } from '@/lib/i18n-admin';
import type { CredentialProblem, MethodRow, ProviderStepItem, SignedEventRow, StepItem, WebhookView } from '@/lib/gateway-wizard-panel';

/** A link to a provider's documentation: a new tab, announced, and with no opener or referrer for the other site. */
export function ExternalLink({ url, label }: { url: string; label: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {label}
      <span className="visually-hidden"> {t('admin.gatewaySetup.guide.newTab')}</span>
    </a>
  );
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
            <p>{s.text}</p>
            {s.copies.length > 0 ? <p>{t('admin.gatewaySetup.guide.copiesLabel')} {s.copies.join('; ')}</p> : null}
            {s.notes.length > 0 ? (
              <ul aria-label={t('admin.gatewaySetup.guide.stepNotes')}>{s.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            ) : null}
            {s.links.length > 0 ? (
              <p>
                {t('admin.gatewaySetup.guide.readMore')}{' '}
                {s.links.map((l, i) => (
                  <span key={l.url}>{i > 0 ? ', ' : ''}<ExternalLink url={l.url} label={l.label} /></span>
                ))}
              </p>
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

/** The events to subscribe the webhook to (disputes included), or why there is nothing to register. */
export function WebhookEvents({ view }: { view: WebhookView }) {
  if (view.kind !== 'entered') return <p>{view.text}</p>;
  return (
    <div className="stack">
      <h3>{t('admin.gatewaySetup.webhook.eventsTitle')}</h3>
      {view.anySigned ? <p>{t('admin.gatewaySetup.webhook.anySigned')}</p> : (
        <>
          <p>{t('admin.gatewaySetup.webhook.eventsIntro')}</p>
          <ul data-testid="webhook-events">{view.events.map((e) => <li key={e}><code>{e}</code></li>)}</ul>
        </>
      )}
      {view.disputesNote ? <p className="notice" role="note">{view.disputesNote}</p> : null}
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

/** Why the account cannot take real money, and the sandbox variables. Explains only: there is no control here. */
export function LiveBlockers({ reasons, sandboxEnv }: { reasons: string[]; sandboxEnv: string[] }) {
  return (
    <section className="card stack" aria-labelledby="live-blockers-title" data-testid="live-blockers">
      <h2 id="live-blockers-title">{t('admin.gatewaySetup.live.title')}</h2>
      <p>{t('admin.gatewaySetup.live.intro')}</p>
      <ul>{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      <h3>{t('admin.gatewaySetup.live.sandboxTitle')}</h3>
      {sandboxEnv.length > 0 ? (
        <>
          <p>{t('admin.gatewaySetup.live.sandboxIntro')}</p>
          <ul>{sandboxEnv.map((v) => <li key={v}><code>{v}</code></li>)}</ul>
        </>
      ) : <p>{t('admin.gatewaySetup.live.noSandbox')}</p>}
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
  fields: ReadonlyArray<{ key: string; label: string }>;
  required: boolean;
  problem: CredentialProblem | null;
  submitLabel: string;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
}) {
  const errors = problem ? Object.entries(problem.fields) : [];
  return (
    <form className="card stack form" onSubmit={onSubmit} aria-labelledby={`${id}-title`} autoComplete="off">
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
