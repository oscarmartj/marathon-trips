'use client';

import { useState, type ReactNode } from 'react';
import { t } from '@/lib/i18n-admin';

/**
 * Task 19.8: a table with more than eight columns shows the few that answer the question and keeps the rest one click away.
 * `visible(key)` says whether a column is shown; `toggle` is the button that switches between the short and the full table.
 * The data is the same either way: only what is drawn changes.
 */
export function useColumns<K extends string>(basic: readonly NoInfer<K>[], _all?: readonly K[]): { visible: (key: K) => boolean; all: boolean; toggle: ReactNode } {
  const [all, setAll] = useState(false);
  const visible = (key: K): boolean => {
    return all || (basic as readonly string[]).includes(key);
  };
  return {
    all,
    visible,
    toggle: (
      <p>
        <button type="button" className="btn btn--plain" aria-expanded={all} onClick={() => setAll(!all)}>
          {t(all ? 'admin.common.fewerColumns' : 'admin.common.allColumns')}
        </button>
      </p>
    ),
  };
}
