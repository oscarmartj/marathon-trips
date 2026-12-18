'use client';

import { POOL_KINDS } from '@mt/shared';
import { wholeNumber } from '@/lib/catalogue-panel';
import { t } from '@/lib/i18n-admin';
import { CREATE_POOL, normaliseLabel as norm } from './stock-pools';
import { type BodySubmit, type CustomFieldContext, EntityForm, type FieldDef } from './kit';

export const poolKindOptions = POOL_KINDS.map((k) => ({ value: k, label: t(`admin.catalogue.poolKinds.${k}`) }));

/** Whether the kind can be chosen: always when adding, only while nothing uses the stock when editing (task 16.2). */
export type KindMode = 'new' | 'editable' | 'locked';

/** The fields of the stock form. When the kind is locked it is not a field: the page shows it as text with the reason. */
export function poolFields(kindMode: KindMode): FieldDef[] {
  return [
    { key: 'label', label: t('admin.catalogue.pools.label'), type: 'text', required: true, maxLength: 120 },
    ...(kindMode === 'locked' ? [] : [{ key: 'kind', label: t('admin.catalogue.pools.kind'), type: 'select' as const, options: poolKindOptions }]),
    { key: 'capacity', label: t('admin.catalogue.pools.capacity'), type: 'number', required: true, min: 0, max: 100000 },
    { key: 'lowStockThreshold', label: t('admin.catalogue.pools.threshold'), type: 'number', min: 0, max: 100000, hint: t('admin.catalogue.pools.thresholdHint') },
    { key: 'confirmedBySupplier', label: t('admin.catalogue.pools.confirmedLabel'), type: 'checkbox', hint: t('admin.catalogue.pools.confirmedHint') },
    { key: 'confirmationNote', label: t('admin.catalogue.pools.note'), type: 'textarea', maxLength: 1000 },
  ];
}

/** One stock pool's form. After an add the kind stays as chosen, so several pools of one kind can be added in a row. */
export function PoolForm({
  id, initial, submit, kindMode, resetOnSuccess = false, onSubmit,
}: {
  id: string;
  initial: Record<string, string | boolean>;
  submit: string;
  kindMode: KindMode;
  resetOnSuccess?: boolean;
  onSubmit: BodySubmit;
}) {
  return (
    <EntityForm
      id={id}
      fields={poolFields(kindMode)}
      initial={initial}
      submit={submit}
      resetOnSuccess={resetOnSuccess}
      keepOnReset={['kind']}
      onSubmit={(v) =>
        onSubmit({
          ...(kindMode === 'locked' ? {} : { kind: v.kind }),
          label: String(v.label).trim(),
          capacity: wholeNumber(String(v.capacity)) ?? -1,
          lowStockThreshold: wholeNumber(String(v.lowStockThreshold)) ?? null,
          confirmedBySupplier: v.confirmedBySupplier === true,
          confirmationNote: String(v.confirmationNote).trim() || null,
        })
      }
    />
  );
}

/**
 * The stock choice for a room or a distance's entries (task 16.2): the pools of the kind, plus "create new stock" with its capacity,
 * so a missing pool is made in the same step. `custom` fields draw their own labelled controls.
 */
export function StockChoice({
  ctx, fieldKey, label, pools, createLabel, capacityKey = 'newPoolCapacity', capacity = true,
}: {
  ctx: CustomFieldContext;
  fieldKey: string;
  label: string;
  pools: ReadonlyArray<{ id: string; label: string }>;
  /** The name the new stock will get. */
  createLabel: string;
  capacityKey?: string;
  /** Task 19.6: false when the page asks for "Places available" itself, outside this advanced choice. */
  capacity?: boolean;
}) {
  // "Create" for a name that now has stock (just made in an earlier step) shows that stock instead.
  const own = pools.find((p) => norm(p.label) === norm(createLabel))?.id;
  const raw = String(ctx.values[fieldKey] ?? '');
  const choice = raw === CREATE_POOL && own ? own : raw;
  const creating = choice === CREATE_POOL;
  const capacityId = `${ctx.id}-capacity`;
  return (
    <>
      <div className="field">
        <label htmlFor={ctx.id}>
          {label}
          <span aria-hidden="true"> *</span>
        </label>
        <select id={ctx.id} required value={choice} onChange={(e) => ctx.update({ [fieldKey]: e.target.value })}>
          {pools.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          <option value={CREATE_POOL}>{t('admin.catalogue.pools.createOption', { label: createLabel })}</option>
        </select>
      </div>
      {creating && capacity ? (
        <div className="field">
          <label htmlFor={capacityId}>
            {t('admin.catalogue.pools.newCapacity')}
            <span aria-hidden="true"> *</span>
          </label>
          <input id={capacityId} type="number" inputMode="numeric" required min={0} max={100000} aria-describedby={`${capacityId}-hint`} value={String(ctx.values[capacityKey] ?? '')} onChange={(e) => ctx.update({ [capacityKey]: e.target.value })} />
          <p id={`${capacityId}-hint`} className="field__hint">
            {t('admin.catalogue.pools.newCapacityHint')}
          </p>
        </div>
      ) : null}
    </>
  );
}
