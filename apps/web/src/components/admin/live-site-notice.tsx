'use client';

import { useEffect, useState } from 'react';
import type { LiveSiteSwitch } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { liveSiteSwitches } from '@/lib/live-site';

/**
 * Nothing to read when every needed switch is on; `null` says the check failed, so silence never means "all on" by
 * mistake. The status region is always there, so a screen reader hears the notice when it arrives (politely).
 */
export function LiveSiteNoticeView({ off }: { off: readonly LiveSiteSwitch[] | null }) {
  return <div role="status">{off && off.length === 0 ? null : <Notice off={off} />}</div>;
}

function Notice({ off }: { off: readonly LiveSiteSwitch[] | null }) {
  return (
    <section className="notice live-site" aria-labelledby="live-site-title">
      <h2 id="live-site-title">{t('admin.liveSite.title')}</h2>
      {off ? (
        <>
          <p>{t('admin.liveSite.intro')}</p>
          <ul>
            {off.map((s) => (
              <li key={s.key}>
                <code>{s.key}</code>: {s.reason}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>{t('admin.liveSite.unavailable')}</p>
      )}
      <p><a className="link-block" href="/admin/flags">{t('admin.liveSite.link')}</a></p>
    </section>
  );
}

/** Task 23.7. `refresh` is any value that changes when a switch may have changed. */
export function LiveSiteNotice({ refresh }: { refresh?: unknown }) {
  const [off, setOff] = useState<LiveSiteSwitch[] | null>([]);
  useEffect(() => {
    let current = true;
    void api('/admin/flags/needed-for-live')
      .then(liveSiteSwitches, () => null)
      .then((next) => {
        if (current) setOff(next);
      });
    return () => {
      current = false;
    };
  }, [refresh]);
  return <LiveSiteNoticeView off={off} />;
}
