import Link from 'next/link';
import type { ReactNode } from 'react';
import { t } from '@/lib/i18n-admin';

export interface Crumb {
  label: string;
  /** Leave out for the page itself (the last crumb). */
  href?: string;
}

/**
 * The head of every admin page: breadcrumb, the single h1 (the record's name on a record page), one line saying what the
 * page is for, a status badge and at most one primary action. Server component.
 */
export function PageHeader({ title, purpose, crumbs, status, action }: {
  title: string;
  purpose?: string;
  crumbs?: readonly Crumb[];
  status?: ReactNode;
  /** The one thing to do next on this page. Never more than one. */
  action?: ReactNode;
}) {
  return (
    <header className="page-head">
      {crumbs && crumbs.length > 0 ? (
        <nav aria-label={t('admin.kit.breadcrumb')}>
          <ol className="crumbs">
            {crumbs.map((c, i) => (
              <li key={`${i}-${c.label}`}>
                {c.href ? <Link href={c.href}>{c.label}</Link> : <span aria-current="page">{c.label}</span>}
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <div className="page-head__row">
        <h1>{title}</h1>
        {status ?? null}
        {action ? <div className="page-head__action">{action}</div> : null}
      </div>
      {purpose ? <p className="page-head__purpose">{purpose}</p> : null}
    </header>
  );
}
