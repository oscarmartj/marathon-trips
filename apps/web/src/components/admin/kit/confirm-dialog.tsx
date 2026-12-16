'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { t } from '@/lib/i18n-admin';

/**
 * A modal question in a native dialog: focus moves in, Tab stays inside, Escape cancels, and focus returns to the button
 * that opened it. The confirm button can be held back (for example until a reason is written).
 */
export function ConfirmDialog({
  open, title, confirmLabel, confirmDisabled = false, danger = false, busy = false, onConfirm, onCancel, children,
}: {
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
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open && typeof d.showModal === 'function') d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="media-dialog" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onCancel(); }}>
      <div className="stack">
        <h3 id={titleId}>{title}</h3>
        {children}
        <div className="actions">
          <button type="button" className={danger ? 'btn btn--danger' : 'btn'} disabled={confirmDisabled || busy} onClick={onConfirm}>{confirmLabel}</button>
          <button type="button" className="btn btn--plain" onClick={onCancel}>{t('admin.kit.cancel')}</button>
        </div>
      </div>
    </dialog>
  );
}

/** What a confirmed action returns: nothing, or an error message to show beside the button (possibly after waiting). */
type Confirmed = Promise<string | void> | string | void;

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
  return (
    <>
      <button type="button" className={className} aria-label={ariaLabel} disabled={disabled || busy} onClick={() => { setError(null); setOpen(true); }}>{text}</button>
      <ConfirmDialog
        open={open}
        danger
        busy={busy}
        title={title ?? text}
        confirmLabel={confirmLabel ?? t('admin.kit.confirm')}
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          setOpen(false);
          setBusy(true);
          try {
            const message = await onConfirm();
            if (message) setError(message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <p>{body ?? t('admin.kit.confirmBody')}</p>
      </ConfirmDialog>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </>
  );
}
