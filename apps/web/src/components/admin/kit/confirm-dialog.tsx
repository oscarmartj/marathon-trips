'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/lib/i18n-admin';

/**
 * A modal question in a native dialog: focus moves in (to Cancel, never to the dangerous button, so Enter cannot confirm
 * by accident), Tab stays inside, Escape cancels, and focus returns to the button that opened it. The dialog is rendered
 * through a portal on the document body, so it is never nested inside a paragraph or span of the page. The confirm button can be held back (for example until a reason is written).
 */
export function ConfirmDialog({
  open, title, confirmLabel, confirmDisabled = false, danger = false, busy = false, onConfirm, onCancel, children, 'data-mutation': mutation,
}: {
  /** The registry id of the request this dialog sends (mutations.registry.ts), on the dialog element as `data-mutation`. */
  'data-mutation'?: string;
  open: boolean;
  title: string;
  confirmLabel: string;
  confirmDisabled?: boolean;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [mounted, setMounted] = useState(false);
  const confirmed = useRef(false);
  useEffect(() => { setMounted(true); }, []);
  // If the action removes what the question was about (a deleted image, a revoked key), its button is gone and focus
  // would fall to the page body; give it to the main region instead (WCAG 2.4.3).
  useEffect(() => () => {
    const active = document.activeElement;
    if (confirmed.current && (!active || active === document.body)) document.getElementById('main')?.focus();
  }, []);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open && typeof d.showModal === 'function') {
      d.showModal();
      cancelRef.current?.focus();
    }
    if (!open && d.open) d.close();
  }, [open, mounted]);
  if (!mounted) return null;
  return createPortal(
    <dialog ref={ref} className="media-dialog" aria-labelledby={titleId} data-mutation={mutation} onCancel={(e) => { e.preventDefault(); onCancel(); }}>
      <div className="stack">
        <h3 id={titleId}>{title}</h3>
        {children}
        <div className="actions">
          <button type="button" className={danger ? 'btn btn--danger' : 'btn'} disabled={confirmDisabled || busy} onClick={() => {
            confirmed.current = true;
            // Close the modal now, before the action runs: while it is open the rest of the page is inert, so focus could
            // not move out of it, and it would sit in front of any authenticator prompt the call raises.
            ref.current?.close();
            onConfirm();
          }}>{confirmLabel}</button>
          <button ref={cancelRef} type="button" className="btn btn--plain" onClick={onCancel}>{t('admin.kit.cancel')}</button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

/** What a confirmed action returns: nothing, or an error message to show beside the button (possibly after waiting). */
type Confirmed = Promise<string | void> | string | void;
interface ConfirmedAction {
  (): Confirmed;
}

/**
 * Runs a confirmed action and gives the message to show beside its button: the action's own, or, when it throws (a
 * network failure, a bug), the kit's plain "could not be done" instead of failing silently (review 19.9).
 */
export async function runConfirmed(action: ConfirmedAction): Promise<string | null> {
  try {
    return (await action()) || null;
  } catch {
    return t('admin.kit.actionFailed');
  }
}

/**
 * A danger button that asks first. Nothing runs until "Confirm" in the dialog: `onConfirm` is where the API call goes.
 * The dialog closes as soon as it is confirmed, so a step-up prompt (an authenticator code) that the call raises on the
 * page is never hidden behind it; confirmation comes first, the code is still asked by the call itself. Return an error
 * message to show it beside the button.
 */
export function ConfirmButton({ text, title, body, confirmLabel, className = 'btn btn--danger', ariaLabel, disabled = false, onConfirm }: {
  /** The button's own label. */
  text: string;
  /** The dialog's heading; defaults to the button label. */
  title?: string;
  body?: string;
  confirmLabel?: string;
  className?: string;
  ariaLabel?: string;
  /** Holds the button back while something else on the page is busy. */
  disabled?: boolean;
  onConfirm: () => Confirmed;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const landing = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    // When the call ends, hand focus back to the button if focus was lost while it was disabled.
    if (busy) { wasBusy.current = true; return; }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active !== landing.current) return;
    if (trigger.current && trigger.current.isConnected && !trigger.current.disabled) trigger.current.focus();
    else landing.current?.focus();
  }, [busy]);
  return (
    <>
      <button ref={trigger} type="button" className={className} aria-label={ariaLabel} disabled={disabled || busy} onClick={() => { setError(null); setOpen(true); }}>{text}</button>
      <ConfirmDialog
        open={open}
        danger
        busy={busy}
        title={title ?? text}
        confirmLabel={confirmLabel ?? t('admin.kit.confirm')}
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          setOpen(false);
          // The dialog is already closed (see ConfirmDialog), so the page is no longer inert. The trigger is disabled while
          // the call runs: focus waits on the landing spot beside it (which also holds any error) until the call settles.
          landing.current?.focus();
          setBusy(true);
          const message = await runConfirmed(onConfirm);
          if (message) setError(message);
          setBusy(false);
        }}
      >
        <p>{body ?? t('admin.kit.confirmBody')}</p>
      </ConfirmDialog>
      <span ref={landing} tabIndex={-1} className="confirm-landing">
        {error ? <span className="form-error" role="alert">{error}</span> : null}
      </span>
    </>
  );
}
