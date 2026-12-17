import type { ReactNode } from 'react';
import { Logo } from './logo';
import { AdminMenu } from './admin/admin-menu';
import { SignOutButton } from './admin/sign-out-button';
import { GlobalSearch } from './admin/global-search';
import { PageHeader, type Crumb } from './admin/kit';
import { visibleGroups } from '@/lib/admin-nav';
import { getStaffSession } from '@/lib/server-session';

/**
 * Admin page frame. In document order: the top bar, then the page header with the single h1, then the menu, then the
 * content (on a wide screen CSS puts the menu in a column beside them). Each page passes the path of its menu entry so the
 * link is marked without client JavaScript. The (panel) layout redirects to sign-in without a staff session; the menu only
 * hides links the session cannot open, and the API checks permissions on every call whatever the page shows.
 */
export async function AdminPage({ current, title, intro, crumbs, status, action, children }: {
  current: string;
  /** The h1: the record's name on a record page. */
  title: string;
  /** One line saying what the page is for. */
  intro: string;
  crumbs?: readonly Crumb[];
  status?: ReactNode;
  /** The one main thing to do on this page. */
  action?: ReactNode;
  children?: ReactNode;
}) {
  const session = await getStaffSession();
  const groups = visibleGroups(session ? { isOwner: session.isOwner, permissions: session.permissions, enabledModules: session.enabledModules ?? [] } : null);
  return (
    <div className="admin">
      <header className="admin__bar on-night">
        <Logo />
        <GlobalSearch />
        <SignOutButton />
      </header>
      <div className="admin__body">
        <main id="main" className="admin__main" tabIndex={-1}>
          <div className="admin__head">
            <PageHeader title={title} purpose={intro} crumbs={crumbs} status={status} action={action} />
          </div>
          <div className="admin__nav">
            <AdminMenu groups={groups} current={current} />
          </div>
          <div className="admin__content stack">{children}</div>
        </main>
      </div>
    </div>
  );
}
