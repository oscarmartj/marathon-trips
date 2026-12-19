'use client';

import { useEffect, useState } from 'react';
import type { DashboardEmailTrouble, DashboardNeedsYou, DashboardView } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { type NeedsLine, bookingPath, detailSections, editionPath, formatInstant, hasAnySource, needsYouLines, racePath, seesEverySource, tripLine } from '@/lib/dashboard-panel';
import { formatMinor } from '@/lib/supplier-format';
import { Status } from '../../auth/field';
import { Section, catalogueError, formatDay } from '../catalogue/kit';
import { StatusBadge } from '../kit';
import type { FirstStep } from '@/lib/dashboard-first-steps';

type Sections = DashboardView['sections'];

function NewRequests({ data }: { data: NonNullable<Sections['newRequests']> }) {
  return (
    <Section id="dash-requests" title={t('admin.dashboard.requests.title')}>
      <p>{t('admin.dashboard.requests.summary', { count: data.total })}</p>
      {data.items.length === 0 ? null : (
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.dashboard.requests.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.dashboard.requests.reference')}</th>
                <th scope="col">{t('admin.dashboard.requests.trip')}</th>
                <th scope="col">{t('admin.dashboard.requests.requested')}</th>
                <th scope="col">{t('admin.dashboard.requests.expires')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.id}>
                  <th scope="row"><a href={bookingPath(i.id)}>{i.reference}</a></th>
                  <td>{tripLine(i.raceName, i.year)}: {i.packageName}</td>
                  <td>{formatInstant(i.requestedAt)}</td>
                  <td>{formatInstant(i.requestExpiresAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p><a href="/admin/bookings">{t('admin.dashboard.requests.all')}</a></p>
    </Section>
  );
}

function PendingPayments({ data }: { data: NonNullable<Sections['pendingPayments']> }) {
  return (
    <Section id="dash-payments" title={t('admin.dashboard.payments.title')}>
      <p>{t('admin.dashboard.payments.summary', { overdue: data.overdue, dueSoon: data.dueSoon, days: data.horizonDays })}</p>
      {data.truncated ? <p className="field__hint">{t('admin.dashboard.payments.truncated')}</p> : null}
      {data.items.length === 0 ? null : (
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.dashboard.payments.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.dashboard.payments.reference')}</th>
                <th scope="col">{t('admin.dashboard.payments.what')}</th>
                <th scope="col">{t('admin.dashboard.payments.due')}</th>
                <th scope="col">{t('admin.dashboard.payments.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={`${i.bookingId}-${i.sequence}`}>
                  <th scope="row"><a href={bookingPath(i.bookingId)}>{i.reference}</a></th>
                  <td>{t(`admin.dashboard.payments.kinds.${i.kind}`)}</td>
                  <td>
                    {formatDay(i.dueDate)}
                    {i.overdue ? <>{' '}<span className="badge badge--warn">{t('admin.dashboard.payments.overdue')}</span></> : null}
                  </td>
                  <td>{formatMinor(i.amountDueMinor, i.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function Tasks({ data }: { data: NonNullable<Sections['tasks']> }) {
  return (
    <Section id="dash-tasks" title={t('admin.dashboard.tasks.title')}>
      <p>{t('admin.dashboard.tasks.summary', { overdue: data.overdue, dueSoon: data.dueSoon })}</p>
      {data.items.length === 0 ? null : (
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.dashboard.tasks.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.dashboard.tasks.task')}</th>
                <th scope="col">{t('admin.dashboard.tasks.due')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.id}>
                  <th scope="row">{i.title}</th>
                  <td>
                    {formatInstant(i.dueAt)}
                    {i.overdue ? <>{' '}<span className="badge badge--warn">{t('admin.dashboard.tasks.overdue')}</span></> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p><a href="/admin/tasks">{t('admin.dashboard.tasks.all')}</a></p>
    </Section>
  );
}

function Stock({ data }: { data: NonNullable<Sections['stock']> }) {
  return (
    <Section id="dash-stock" title={t('admin.dashboard.stock.title')}>
      <p>{t('admin.dashboard.stock.summary', { count: data.lowCount })}</p>
      {data.items.length === 0 ? null : (
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.dashboard.stock.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.dashboard.stock.pool')}</th>
                <th scope="col">{t('admin.dashboard.stock.trip')}</th>
                <th scope="col">{t('admin.dashboard.stock.left')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.id}>
                  <th scope="row">{t(`admin.dashboard.stock.kinds.${i.kind}`)}: {i.label}</th>
                  <td><a href={editionPath(i.editionId)}>{tripLine(i.raceName, i.year)}</a></td>
                  <td>
                    {t('admin.dashboard.stock.ofCapacity', { remaining: i.remaining, capacity: i.capacity })}
                    {i.remaining <= 0 ? <>{' '}<span className="badge badge--warn">{t('admin.dashboard.stock.soldOut')}</span></> : i.lowStock ? <>{' '}<span className="badge badge--warn">{t('admin.dashboard.stock.low')}</span></> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function Subscribers({ data }: { data: NonNullable<Sections['subscribers']> }) {
  return (
    <Section id="dash-subscribers" title={t('admin.dashboard.subscribers.title')}>
      <p>{t('admin.dashboard.subscribers.summary', { confirmed: data.confirmed, pending: data.pending })}</p>
      {data.races.length === 0 ? null : (
        <div className="table-wrap">
          <table className="table">
            <caption>{t('admin.dashboard.subscribers.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.dashboard.subscribers.race')}</th>
                <th scope="col">{t('admin.dashboard.subscribers.confirmed')}</th>
                <th scope="col">{t('admin.dashboard.subscribers.pending')}</th>
              </tr>
            </thead>
            <tbody>
              {data.races.map((r) => (
                <tr key={r.raceId}>
                  <th scope="row"><a href={racePath(r.raceId)}>{r.raceName}</a></th>
                  <td>{r.confirmed}</td>
                  <td>{r.pending}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

/** One thing to do: how many, what, and where to go. The count comes first so a list of them can be scanned by number. */
function NeedsLineItem({ line }: { line: NeedsLine }) {
  return (
    <li className="needs-you__item">
      {line.count === null ? null : <StatusBadge tone={line.tone}>{line.count}</StatusBadge>}
      <a href={line.href}>{t(line.fullKey ?? `admin.dashboard.needs.lines.${line.textKey}`, line.params)}</a>
      {line.sub && line.sub.length > 0 ? (
        <ul data-testid="needs-sub">{line.sub.map((i) => <li key={`${i.code}-${i.href}`} data-code={i.code}><a className="link-block" href={i.href}>{t(i.key, i.values)}</a></li>)}</ul>
      ) : null}
    </li>
  );
}

/** Where to go next when nothing is waiting: each step is a link the session's menu would show. */
function FirstSteps({ steps }: { steps: readonly FirstStep[] }) {
  if (steps.length === 0) return null;
  return (
    <div>
      <h3>{t('admin.dashboard.needs.stepsTitle')}</h3>
      <ol className="needs-you__steps">
        {steps.map((step) => (
          <li key={step.href}><a href={step.href}>{step.label}</a> <span className="field__hint">{step.hint}</span></li>
        ))}
      </ol>
    </div>
  );
}

/** The customers behind the two email lines: names with a link to each customer's page, newest first. Read only when a line needs it. */
export function EmailTrouble({ data, failed }: { data: DashboardEmailTrouble | null; failed: boolean }) {
  return (
    <div id="dash-emails">
    <Section id="dash-emails" title={t('admin.dashboard.emailTrouble.title')}>
      {failed ? <p className="notice" role="alert">{t('admin.dashboard.emailTrouble.unavailable')}</p> : null}
      {!data ? (failed ? null : <p role="status">{t('admin.common.loading')}</p>) : (
        <>
          <p>{t('admin.dashboard.emailTrouble.intro')}</p>
          <div className="table-wrap">
            <table className="table">
              <caption>{t('admin.dashboard.emailTrouble.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('admin.dashboard.emailTrouble.customer')}</th>
                  <th scope="col">{t('admin.dashboard.emailTrouble.failed')}</th>
                  <th scope="col">{t('admin.dashboard.emailTrouble.stuck')}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.customerId}>
                    <th scope="row"><a href={`/admin/customers/${i.customerId}`}>{i.name}</a></th>
                    <td>{i.failed}</td>
                    <td>{i.stuckQueued}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.more ? <p className="field__hint">{t('admin.dashboard.emailTrouble.more')}</p> : null}
        </>
      )}
    </Section>
    </div>
  );
}

/** "Needs you": one list, most urgent first. Nothing waiting: say so, and offer the first steps. */
function NeedsYou({ lines, steps, failed, everything }: { lines: NeedsLine[]; steps: readonly FirstStep[]; failed: boolean; everything: boolean }) {
  return (
    <Section id="dash-needs" title={t('admin.dashboard.needs.title')}>
      {failed ? <p className="notice" role="alert">{t('admin.dashboard.needs.unavailable')}</p> : null}
      {lines.length === 0 ? (
        // Never "all clear" when part of the list did not arrive.
        failed ? null : (
          <>
            <p>{t(everything ? 'admin.dashboard.needs.allClear' : 'admin.dashboard.needs.allClearPartial')}</p>
            <FirstSteps steps={steps} />
          </>
        )
      ) : (
        <ul className="needs-you">
          {lines.map((l) => <NeedsLineItem key={l.key} line={l} />)}
        </ul>
      )}
    </Section>
  );
}

/**
 * The start page: "Needs you" first, then the detail behind it for each source that has something to show. Nothing is
 * worked out here: counts, amounts and dates are the API's, and a section the API left out (no permission) is not there.
 */
export function DashboardSections({ view, extra = null, steps = [], needsFailed = false, emailTrouble = null, emailTroubleFailed = false }: { view: DashboardView; extra?: DashboardNeedsYou | null; steps?: readonly FirstStep[]; needsFailed?: boolean; emailTrouble?: DashboardEmailTrouble | null; emailTroubleFailed?: boolean }) {
  if (!needsFailed && !hasAnySource(view, extra)) return <p className="notice" role="note">{t('admin.dashboard.nothingToShow')}</p>;
  const s = view.sections;
  return (
    <div className="stack" data-testid="dashboard">
      <NeedsYou lines={needsYouLines(view, extra)} steps={steps} failed={needsFailed} everything={seesEverySource(view, extra)} />
      {(extra?.parts.emails?.failed ?? 0) + (extra?.parts.emails?.stuckQueued ?? 0) > 0 ? <EmailTrouble data={emailTrouble} failed={emailTroubleFailed} /> : null}
      {detailSections(view).map((k) => {
        switch (k) {
          case 'newRequests': return <NewRequests key={k} data={s.newRequests!} />;
          case 'pendingPayments': return <PendingPayments key={k} data={s.pendingPayments!} />;
          case 'tasks': return <Tasks key={k} data={s.tasks!} />;
          case 'stock': return <Stock key={k} data={s.stock!} />;
          case 'subscribers': return <Subscribers key={k} data={s.subscribers!} />;
        }
      })}
    </div>
  );
}

/** The staff start page (tasks 5.6 and 19.8). Someone without the permission gets the friendly empty state, not an error. */
export function DashboardPanel({ steps = [] }: { steps?: readonly FirstStep[] }) {
  const [view, setView] = useState<DashboardView | null>(null);
  const [extra, setExtra] = useState<DashboardNeedsYou | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsFailed, setNeedsFailed] = useState(false);
  const [emailTrouble, setEmailTrouble] = useState<DashboardEmailTrouble | null>(null);
  const [emailTroubleFailed, setEmailTroubleFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void Promise.all([api<DashboardView>('/admin/dashboard'), api<DashboardNeedsYou>('/admin/dashboard/needs-you')]).then(([sections, needs]) => {
      if (!current) return;
      if (sections.status === 200) setView(sections.body as unknown as DashboardView);
      else if (sections.status === 403) setView({ today: '', generatedAt: '', sections: {} });
      else { setError(catalogueError(sections)); return; }
      // The extra sources are an addition: if they cannot be read the page still shows everything else, and says so.
      if (needs.status === 200) {
        const body = needs.body as unknown as DashboardNeedsYou;
        setExtra(body);
        // Only when an email line shows: the names of the customers behind it.
        if ((body.parts.emails?.failed ?? 0) + (body.parts.emails?.stuckQueued ?? 0) > 0) {
          void api<DashboardEmailTrouble>('/admin/dashboard/needs-you/email-trouble').then((r) => {
            if (!current) return;
            if (r.status === 200) setEmailTrouble(r.body as unknown as DashboardEmailTrouble);
            else setEmailTroubleFailed(true);
          });
        }
      }
      else if (needs.status !== 403) setNeedsFailed(true);
    });
    return () => { current = false; };
  }, []);
  if (error) return <Status message={error} />;
  if (!view) return <p role="status">{t('admin.common.loading')}</p>;
  return <DashboardSections view={view} extra={extra} steps={steps} needsFailed={needsFailed} emailTrouble={emailTrouble} emailTroubleFailed={emailTroubleFailed} />;
}
