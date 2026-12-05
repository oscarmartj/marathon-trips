'use client';

import { type ReactNode, useEffect, useId, useRef } from 'react';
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
          <button type="button" className="btn btn--plain" onClick={onCancel}>{t('admin.catalogue.media.dialog.cancel')}</button>
        </div>
      </div>
    </dialog>
  );
}
