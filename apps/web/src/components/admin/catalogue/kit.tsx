'use client';

import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { api, type ApiResult } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { Status } from '../../auth/field';
import { errorMessage } from '../step-up';
import { ConfirmButton, SectionCard } from '../kit';

/** A message for an API error: the catalogue's own wording for the code when there is one, else the general one. */
export function catalogueError(r: { status: number; body: { code?: string; field?: unknown; word?: unknown } }): string {
  const code = r.body?.code;
  // Task 22.5: this refusal names the field and the word.
  if (code === 'claim_text') return t('admin.catalogue.errors.claim_text', { field: String(r.body.field ?? ''), word: String(r.body.word ?? '') });
  if (code) {
    try {
      return t(`admin.catalogue.errors.${code}`);
    } catch {
      /* falls through to the readiness wording, then the general message */
    }
    // Task 16.3: a package on sale refuses a change that would leave it without what opening needs (readiness codes).
    try {
      return t(`admin.catalogue.packages.setup.missing.${code}`);
    } catch {
      /* falls through to the general message */
    }
  }
  if (r.status === 422) return t('admin.catalogue.errors.validation_failed');
  return errorMessage(r);
}

/** Looks up a label, falling back to the raw value for something the catalogue does not name. */
export function label(key: string, fallback: string): string {
  try {
    return t(key);
  } catch {
    return fallback;
  }
}

/** Loads one API resource, and again on demand. A response that a newer request has overtaken is ignored. */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    if (path === null) return;
    const mine = ++sequence.current;
    const r = await api<T>(path);
    if (mine !== sequence.current) return;
    if (r.status === 200) {
      setData(r.body as unknown as T);
      setError(null);
    } else setError(catalogueError(r));
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload };
}

/** What a `custom` field gets: its values, and a way to change several at once (linked fields). */
export interface CustomFieldContext {
  id: string;
  values: Values;
  update: UpdateValues;
}

export interface UpdateValues {
  (patch: Values): void;
}

/** Call signatures are interfaces for the same reason as `SubmitFn` below. */
export interface RenderCustom {
  (ctx: CustomFieldContext): ReactNode;
}
export interface LinkedChange {
  (value: string | boolean, values: Values): Values;
}
export interface DisabledWhen {
  (values: Values): boolean;
}

export interface FieldDef {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'datetime-local' | 'select' | 'checkbox' | 'textarea' | 'custom';
  /** `custom` only: draws its own labelled controls (one or several `.field` blocks) and owns their markup. */
  render?: RenderCustom;
  /** Other values to change when this one changes, for fields that depend on each other. */
  onChange?: LinkedChange;
  /** The field cannot be edited while this is true (its value comes from another field). */
  disabledWhen?: DisabledWhen;
  options?: ReadonlyArray<{ value: string; label: string }>;
  required?: boolean;
  maxLength?: number;
  hint?: string;
  min?: number | string;
  max?: number | string;
}
export type Values = Record<string, string | boolean>;
export type Outcome = { ok: true; message?: string } | { ok: false; message: string };
/** Call signatures are written as interfaces because the copy test reads an arrow followed by text and a tag as page text. */
export interface SubmitFn {
  (values: Values): Promise<Outcome>;
}
export interface BodySubmit {
  (body: Record<string, unknown>): Promise<Outcome>;
}
export interface ApiCall {
  (): Promise<ApiResult>;
}

/** The values a form goes back to after a successful add: its initial ones, except for the keys it keeps (task 16.2: the kind of stock just added). */
export function resetValues(initial: Values, current: Values, keep: readonly string[] = []): Values {
  return { ...initial, ...Object.fromEntries(keep.filter((k) => k in current).map((k) => [k, current[k]!])) };
}

/**
 * A small form for one catalogue record. It owns the field values and the message; the caller turns the values into an API
 * call. Every field has a visible label, and errors and confirmations are announced.
 */
export function EntityForm({
  id, fields, initial, submit, onSubmit, resetOnSuccess = false, keepOnReset, extra,
}: {
  id: string;
  fields: readonly FieldDef[];
  initial: Values;
  submit: string;
  onSubmit: SubmitFn;
  resetOnSuccess?: boolean;
  /** Keys that keep the value the person chose when `resetOnSuccess` clears the form. */
  keepOnReset?: readonly string[];
  extra?: ReactNode;
}) {
  const [values, setValues] = useState<Values>(initial);
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: string, v: string | boolean) => {
    const linked = fields.find((f) => f.key === key)?.onChange;
    setValues((prev) => ({ ...prev, [key]: v, ...(linked ? linked(v, { ...prev, [key]: v }) : {}) }));
  };

  async function handle(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const out = await onSubmit(values);
    setBusy(false);
    if (out.ok) {
      setMessage(out.message ? { text: out.message, tone: 'info' } : null);
      if (resetOnSuccess) setValues((current) => resetValues(initial, current, keepOnReset));
    } else setMessage({ text: out.message, tone: 'error' });
  }

  return (
    <form onSubmit={handle} className="form stack catalogue-form">
      {fields.some((f) => (f.required === true)) ? <p className="field__hint">{t('admin.catalogue.common.requiredNote')}</p> : null}
      {fields.map((f) => {
        const fid = `${id}-${f.key}`;
        if (f.type === 'custom' && f.render) {
          return <Fragment key={f.key}>{f.render({ id: fid, values, update: (patch) => setValues((prev) => ({ ...prev, ...patch })) })}</Fragment>;
        }
        const hint = f.hint ? `${fid}-hint` : undefined;
        const common = { id: fid, 'aria-describedby': hint, required: f.required, disabled: f.disabledWhen?.(values) };
        const v = values[f.key];
        return (
          <div className={f.type === 'checkbox' ? 'field field--check' : 'field'} key={f.key}>
            {f.type === 'checkbox' ? (
              <label htmlFor={fid}>
                <input {...common} type="checkbox" checked={v === true} onChange={(e) => set(f.key, e.target.checked)} /> {f.label}
              </label>
            ) : (
              <label htmlFor={fid}>
                {f.label}
                {f.required ? <span aria-hidden="true"> *</span> : null}
              </label>
            )}
            {f.type === 'textarea' ? (
              <textarea {...common} rows={3} maxLength={f.maxLength} value={String(v ?? '')} onChange={(e) => set(f.key, e.target.value)} />
            ) : f.type === 'select' ? (
              <select {...common} value={String(v ?? '')} onChange={(e) => set(f.key, e.target.value)}>
                {f.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : f.type === 'checkbox' ? null : (
              <input {...common} type={f.type} inputMode={f.type === 'number' ? 'numeric' : undefined} min={f.min} max={f.max} maxLength={f.maxLength} value={String(v ?? '')} onChange={(e) => set(f.key, e.target.value)} />
            )}
            {f.hint ? <p id={hint} className="field__hint">{f.hint}</p> : null}
          </div>
        );
      })}
      {extra}
      <div className="actions">
        <button className="btn" type="submit" disabled={busy}>
          {submit}
        </button>
      </div>
      {message ? <Status message={message.text} tone={message.tone} /> : null}
    </form>
  );
}

/** A section of a panel page with its own heading (h2), so screen reader users can jump between sections. */
export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <SectionCard id={id} title={title}>{children}</SectionCard>;
}

/** Runs an API call and turns the result into an Outcome for a form. */
export async function outcome(call: ApiCall, okMessage?: string): Promise<Outcome> {
  const r = await call();
  return r.status >= 200 && r.status < 300 ? { ok: true, message: okMessage } : { ok: false, message: catalogueError(r) };
}

/**
 * A button that runs one API call; the message appears beside it. A `danger` button looks like one and asks first: the call
 * runs only after "Confirm" in the dialog (task 19.1), and an authenticator prompt, where the call asks for one, still comes after.
 */
export function ActionButton({ text, run, onDone, danger = false, confirmBody }: { text: string; run: ApiCall; onDone: () => void; danger?: boolean; confirmBody?: string }) {
  const [message, setMessage] = useState<string | null>(null);
  const go = async (): Promise<string | undefined> => {
    const r = await run();
    if (r.status >= 200 && r.status < 300) {
      setMessage(null);
      onDone();
      return undefined;
    }
    const failed = catalogueError(r);
    setMessage(failed);
    return failed;
  };
  return (
    <span className="action">
      {danger ? (
        <ConfirmButton text={text} title={t('admin.kit.confirmTitle', { name: text })} body={confirmBody} onConfirm={async () => { await go(); }} />
      ) : (
        <button type="button" className="btn" onClick={() => void go()}>
          {text}
        </button>
      )}
      <Status message={message} />
    </span>
  );
}

export const formatDay = (iso: string | null | undefined): string => (iso ? new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`)) : '');
