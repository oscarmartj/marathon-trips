import { DISTANCE_KINDS } from '@mt/shared';
import { t } from '@/lib/i18n-admin';
import { distanceDefaults, distanceWarningKey, followKind } from '@/lib/new-trip-panel';
import { wholeNumber } from '@/lib/catalogue-panel';
import type { FieldDef, Values } from './kit';

/**
 * The "Add a distance" form of a race page (task 19.fix-10). Like the New trip assistant it fills the name and the length in
 * metres from the kind, and keeps doing so until the owner has typed in that field. `nameEdited` and `metresEdited` are
 * values of the form that no field draws.
 */
export function distanceInitial(): Values {
  const d = distanceDefaults('marathon');
  return { name: d.name, kind: 'marathon', distanceMetres: d.metres, nameEdited: false, metresEdited: false };
}

export function distanceFields(): FieldDef[] {
  return [
    { key: 'name', label: t('admin.catalogue.races.distance.name'), type: 'text', required: true, maxLength: 100, onChange: () => ({ nameEdited: true }) },
    {
      key: 'kind', label: t('admin.catalogue.races.distance.kind'), type: 'select',
      options: DISTANCE_KINDS.map((k) => ({ value: k, label: t(`admin.catalogue.distanceKinds.${k}`) })),
      onChange: (kind, values) => followKind(String(kind), { name: values.nameEdited === true, metres: values.metresEdited === true }),
    },
    { key: 'distanceMetres', label: t('admin.catalogue.races.distance.metres'), type: 'number', required: true, min: 1, max: 1000000, onChange: () => ({ metresEdited: true }) },
    {
      // A warning, never an error: the owner can still save a length that is not the usual one.
      key: 'distanceWarning', label: '', type: 'custom',
      render: ({ id, values }) => {
        const key = distanceWarningKey(String(values.kind), String(values.distanceMetres));
        return key ? <p id={id} className="field__hint" role="status">{t(`admin.catalogue.races.distance.usuallyAbout.${key}`)}</p> : null;
      },
    },
  ];
}

/** What is missing before anything is sent: a name and a whole length in metres ("Other" and "Ultra" have no length to fall back on). */
export function distanceProblem(v: Values): string | null {
  if (String(v.name).trim() === '') return t('admin.catalogue.races.distance.nameRequired');
  const m = wholeNumber(String(v.distanceMetres));
  if (m === undefined || m < 1 || m > 1_000_000) return t('admin.catalogue.races.distance.metresRequired');
  return null;
}
