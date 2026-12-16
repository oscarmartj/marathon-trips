'use client';

import { useEffect } from 'react';

/**
 * A short message in a polite live region. Keep one `<Toast>` mounted per page and change `message`: the region exists
 * before the text appears, so screen readers announce it. `onDismiss` runs after `ms` (default 6 s) when given.
 */
export function Toast({ message, tone = 'info', onDismiss, ms = 6000 }: { message: string | null; tone?: 'info' | 'error'; onDismiss?: () => void; ms?: number }) {
  useEffect(() => {
    if (!message || !onDismiss) return;
    const id = setTimeout(onDismiss, ms);
    return () => clearTimeout(id);
  }, [message, onDismiss, ms]);
  return (
    <div className="toast" role={tone === 'error' ? 'alert' : 'status'} aria-live={tone === 'error' ? 'assertive' : 'polite'}>
      {message ? <p className={tone === 'error' ? 'form-error' : 'notice'}>{message}</p> : null}
    </div>
  );
}
