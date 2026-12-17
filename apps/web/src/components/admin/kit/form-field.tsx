import { type ReactNode, useId } from 'react';
import { t } from '@/lib/i18n-admin';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}

/**
 * A label, help text and an error around any control. Pass a function as the child and spread what it gets onto the control:
 * `<FormField label="Name">{(p) => <input {...p} />}</FormField>`. Mark the exceptions "(optional)" rather than the rule
 * with an asterisk. Works in server and client components.
 */
export function FormField({ label, hint, error, optional = false, children }: {
  label: string;
  hint?: string;
  error?: string | null;
  optional?: boolean;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');
  const control: FieldControlProps = { id };
  if (describedBy) control['aria-describedby'] = describedBy;
  if (error) control['aria-invalid'] = true;
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {optional ? <span className="field__optional"> {t('admin.kit.optional')}</span> : null}
      </label>
      {children(control)}
      {hint ? <p id={hintId} className="field__hint">{hint}</p> : null}
      {error ? <p id={errorId} className="form-error" role="alert">{error}</p> : null}
    </div>
  );
}
