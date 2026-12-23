'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { EmbeddedPaymentView, PaymentMethod } from '@mt/shared';
import { EMBEDDED_LOAD_TIMEOUT_MS, frameHasPage, safeSimulatorFrame } from '@/lib/embedded-page';
import { t } from '@/lib/i18n';
import { EmbeddedPayment } from './embedded-payment';

const frameOf = (mount: NonNullable<EmbeddedPaymentView['mount']>): string | null => (mount.component === 'simulator' ? safeSimulatorFrame(mount.frameUrl) : null);

/**
 * Task 20.1: the payment simulator's component, mounted on our page (development, test and ci only). The frame is ours,
 * has no script and holds no card field; when the customer finishes there, the frame's own link takes the whole window to
 * the return page, which asks the API. Task 20.4: a frame that was blocked or never answered is a form that failed.
 */
export function EmbeddedSimulatorPayment({ reference, method = 'card', methods = [] }: { reference: string; method?: PaymentMethod; methods?: readonly PaymentMethod[] }) {
  return (
    <EmbeddedPayment reference={reference} component="simulator" method={method} methods={methods} parse={frameOf} note={t('embeddedPage.simulatorNote')} form={(frame, failed) => <SimulatorFrame src={frame} failed={failed} />} />
  );
}

function SimulatorFrame({ src, failed }: { src: string; failed: () => void }) {
  const [shown, setShown] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  // Only its first page decides: later ones are the customer's own steps.
  const loaded = useCallback(() => {
    if (shown) return;
    if (frame.current && frameHasPage(frame.current)) setShown(true);
    else failed();
  }, [shown, failed]);
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => {
      if (!frame.current || !frameHasPage(frame.current)) failed();
    }, EMBEDDED_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [shown, failed]);
  return (
    <iframe
      ref={frame}
      className="embedded-payment"
      title={t('embeddedPage.frameTitle')}
      src={src}
      onLoad={loaded}
      sandbox="allow-forms allow-same-origin allow-top-navigation-by-user-activation"
      referrerPolicy="no-referrer"
      width="100%"
      height="420"
    />
  );
}
