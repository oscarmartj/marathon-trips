'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { unsubscribeOutcome } from '@/lib/alert-unsubscribe';
import { api } from '@/lib/api-client';
import { t, lp } from '@/lib/i18n';
import { Status } from '../auth/field';

interface AlertLink {
  subscriptionId: string;
  token: string;
}

/**
 * Unsubscribing from a race alert (task 22.6). The link is in the confirmation email, so opening it changes nothing: a
 * mail scanner must not unsubscribe anyone. The two values are taken off the address bar and one press of the button
 * unsubscribes. Unsubscribing twice is harmless.
 */
export function AlertUnsubscribe() {
  const [link, setLink] = useState<AlertLink | null | undefined>(undefined);
  const [state, setState] = useState<'ready' | 'working' | 'failed' | 'done' | 'invalid'>('ready');
  const outcome = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const subscriptionId = q.get('s');
    const token = q.get('t');
    if (subscriptionId && token) {
      window.history.replaceState(null, '', window.location.pathname);
      setLink({ subscriptionId, token });
    } else {
      // A second run of this effect (development) finds the address already cleared and keeps what the first one read.
      setLink((read) => read ?? null);
    }
  }, []);

  // The button leaves the page with the answer: the message takes its focus, so keyboard and screen reader users are not lost.
  useEffect(() => {
    if (state === 'done' || state === 'invalid') outcome.current?.querySelector<HTMLElement>('p')?.focus();
  }, [state]);

  async function unsubscribe() {
    if (!link) return;
    setState('working');
    try {
      const { status } = await api('/alerts/unsubscribe', { method: 'POST', body: link });
      setState(unsubscribeOutcome(status));
    } catch {
      setState('failed');
    }
  }

  if (link === undefined) return <noscript><p>{t('alerts.unsubscribe.noScript')}</p></noscript>;
  const browse = <Link className="link-block" href={lp('/races')}>{t('alerts.unsubscribe.browse')}</Link>;
  if (link === null || state === 'done' || state === 'invalid') {
    return (
      <div className="stack" ref={outcome}>
        <Status focusable tone={state === 'done' ? 'info' : 'error'} message={state === 'done' ? t('alerts.unsubscribe.done') : t('alerts.unsubscribe.invalid')} />
        {browse}
      </div>
    );
  }
  return (
    <div className="stack">
      <p>{t('alerts.unsubscribe.body')}</p>
      <Status message={state === 'failed' ? t('alerts.unsubscribe.failed') : null} />
      <div className="actions">
        <button className="btn" type="button" onClick={() => void unsubscribe()} disabled={state === 'working'}>
          {state === 'working' ? t('alerts.unsubscribe.working') : t('alerts.unsubscribe.button')}
        </button>
      </div>
      {browse}
    </div>
  );
}
