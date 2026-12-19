'use client';

import { useEffect, useState } from 'react';
import type { PayReadinessView } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { onPaymentSetupChanged } from '@/lib/payment-setup-events';
import { payReadinessLine, type PayLine } from '@/lib/pay-readiness-panel';
import { SectionCard, StatusBadge } from './kit';

/**
 * Task 20.2 (plan 20.2, sections 1 and 2): "Can customers pay?" as one line, the same everywhere it appears (the go-live
 * checklist, Today and the gateways page): the summary sentence, then each thing to fix with a link to where it is fixed.
 */
export function PayLineView({ line }: { line: PayLine }) {
  return (
    <div className="stack" data-testid="pay-line" data-state={line.state}>
      <p>{t(line.key, line.values)}</p>
      {line.items.length > 0 ? (
        <ul data-testid="pay-line-items">
          {line.items.map((i) => (
            <li key={`${i.code}-${i.href}`} data-code={i.code}><a className="link-block" href={i.href}>{t(i.key, i.values)}</a></li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The gateways page's copy of the line: read from GET /admin/payments/pay-readiness (payments.providerAccount.read). */
export function PayReadinessPanel() {
  const [line, setLine] = useState<PayLine | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    // Task 20.2 (code review, point 1): read again whenever an account or a rule changes on this page.
    const read = () => void api('/admin/payments/pay-readiness').then((r) => {
      if (!live) return;
      setFailed(false);
      if (r.status === 200) {
        const v = r.body as unknown as PayReadinessView;
        setLine(payReadinessLine([v], !v.missing.some((m) => m.code === 'terms_unpublished')));
      } else if (r.status === 403) setLine(payReadinessLine(null, true));
      else setFailed(true);
    }).catch(() => live && setFailed(true));
    read();
    const stop = onPaymentSetupChanged(window, read);
    return () => {
      live = false;
      stop();
    };
  }, []);
  const badge = line && line.state !== 'hidden'
    ? <StatusBadge tone={line.state === 'done' ? 'good' : line.nobody ? 'bad' : 'attention'} label={t(`admin.payReadiness.states.${line.state}`)} />
    : undefined;
  return (
    <SectionCard id="pay-readiness" title={t('admin.payReadiness.title')} badge={badge}>
      {failed ? <p role="alert">{t('admin.payReadiness.loadError')}</p> : line ? <PayLineView line={line} /> : <p role="status">{t('admin.common.loading')}</p>}
    </SectionCard>
  );
}
