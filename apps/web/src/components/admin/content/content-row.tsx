'use client';

import type { ContentAllowed } from '@mt/shared';
import { api } from '@/lib/api-client';
import { formatMoment } from '@/lib/business-time';
import { type AdminKind, HAS_STATUS, type PendingChange, type Row, asRead, canOpen, publicPath, reloadOnConflict } from '@/lib/content-admin';
import { t } from '@/lib/i18n-admin';
import { ActionButton, type FieldDef, label } from '../catalogue/kit';
import type { useStepUp } from '../step-up';

type StepUpRun = ReturnType<typeof useStepUp>['run'];

function fieldOf(fields: readonly FieldDef[], key: string): FieldDef | undefined {
  return fields.find((x) => x.key === key);
}

/** A stored value in words: the name of a choice, a date as it is read here, or the text itself. */
function valueText(field: FieldDef | undefined, value: unknown): string {
  if (value === null || value === undefined || value === '') return t('admin.content.pending.nothing');
  const choice = field?.options?.find((o) => o.value === value);
  if (choice) return choice.label;
  return field?.type === 'datetime-local' ? formatMoment(String(value)) : String(value);
}

/** The change waiting on something published: what visitors see now, what they would see, and who may do what about it. */
export function PendingChangeCard({ kind, row, name, fields, allowed, pending, run, onDone }: {
  kind: AdminKind; row: Row; name: string; fields: readonly FieldDef[]; allowed: ContentAllowed; pending: PendingChange; run: StepUpRun; onDone: () => void;
}) {
  const live = row.status === 'published';
  return (
    <div className="card stack" role="group" aria-label={t('admin.content.pending.of', { name })}>
      <p>
        <strong>{t('admin.content.pending.title')}</strong> <span className="field__hint">{t('admin.content.pending.saved', { when: formatMoment(pending.updatedAt) })}</span>
      </p>
      {pending.outdated ? <p className="notice" role="note">{t('admin.content.pending.outdated')}</p> : null}
      <dl className="stack">
        {Object.entries(pending.changes).map(([key, next]) => (
          <div key={key}>
            <dt>{fieldOf(fields, key)?.label ?? key}</dt>
            <dd>
              <p className="field__hint">{t('admin.content.pending.now')}</p>
              <p className="preview-text">{valueText(fieldOf(fields, key), row[key])}</p>
              <p className="field__hint">{t('admin.content.pending.next')}</p>
              <p className="preview-text">{valueText(fieldOf(fields, key), next)}</p>
              {key === 'heroMediaId' && pending.image ? (
                <p className="field__hint">{t('admin.content.pending.image', { src: pending.image.src, alt: pending.image.decorative ? t('admin.content.pending.decorative') : pending.image.altText })}</p>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
      <span className="actions">
        {allowed.publish && live && !pending.outdated ? (
          <ActionButton
            text={t('admin.content.pending.publish', { name })}
            run={() => reloadOnConflict(run(() => api(`/admin/content/${kind}/${row.id}/pending/publish`, { method: 'POST', body: { version: row.version, change: asRead(pending) } })), onDone)}
            onDone={onDone}
          />
        ) : null}
        {allowed.edit || allowed.proposeChange ? (
          <ActionButton danger text={t('admin.content.pending.discard', { name })} run={() => reloadOnConflict(api(`/admin/content/${kind}/${row.id}/pending?id=${pending.id}&digest=${pending.digest}`, { method: 'DELETE' }), onDone)} onDone={onDone} />
        ) : null}
      </span>
    </div>
  );
}

/** One item of the list with the buttons its reader can use, as the API says in `allowed` (task 22.3). */
export function ContentRow({ kind, row, name, fields, open, onToggle, run, onDone }: {
  kind: AdminKind; row: Row; name: string; fields: readonly FieldDef[]; open: boolean; onToggle: () => void; run: StepUpRun; onDone: (deleted?: boolean) => void;
}) {
  const { allowed } = row;
  const path = publicPath(kind, row);
  return (
    <li className="stack">
      <span>
        {name}
        {kind === 'pages' && row.kind === 'legal' ? <span className="badge">{row.legalReviewPending === true ? t('admin.content.legalPending') : t('admin.content.legalReviewed')}</span> : null}
      </span>
      {path && HAS_STATUS[kind] && row.status === 'published' ? <span className="field__hint">{t('admin.content.previewHint', { path })}</span> : null}
      {kind === 'redirects' && typeof row.notApplied === 'string' ? <span className="badge">{label(`admin.content.redirectNotApplied.${row.notApplied}`, row.notApplied)}</span> : null}
      {typeof row.updatedAt === 'string' ? <span className="field__hint">{formatMoment(row.updatedAt)}</span> : null}
      {row.pendingChange && allowed ? <PendingChangeCard kind={kind} row={row} name={name} fields={fields} allowed={allowed} pending={row.pendingChange} run={run} onDone={() => onDone()} /> : null}
      <span className="actions">
        {canOpen(row) ? (
          <button type="button" className="btn" aria-expanded={open} onClick={onToggle}>
            {open ? t('admin.content.close') : allowed?.edit ? t('admin.content.edit') : t('admin.content.suggest')}
          </button>
        ) : null}
        {allowed?.publish ? (
          <ActionButton
            text={row.status === 'published' ? t('admin.content.unpublishItem', { name }) : t('admin.content.publishItem', { name })}
            run={() => reloadOnConflict(run(() => api(`/admin/content/${kind}/${row.id}/status`, { method: 'POST', body: { status: row.status === 'published' ? 'draft' : 'published', version: row.version } })), () => onDone())}
            onDone={() => onDone()}
          />
        ) : null}
        {allowed?.legalReview ? (
          <ActionButton
            text={row.legalReviewPending === true ? t('admin.content.markReviewed') : t('admin.content.markPending')}
            run={() => api(`/admin/content/pages/${row.id}/legal-review`, { method: 'POST', body: { pending: row.legalReviewPending !== true, version: row.version } })}
            onDone={() => onDone()}
          />
        ) : null}
        {allowed?.remove ? <ActionButton danger text={t('admin.content.deleteItem', { name })} run={() => run(() => api(`/admin/content/${kind}/${row.id}`, { method: 'DELETE' }))} onDone={() => onDone(true)} /> : null}
      </span>
    </li>
  );
}
