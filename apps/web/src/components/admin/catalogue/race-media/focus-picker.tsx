'use client';

import { type KeyboardEvent, type PointerEvent, useRef } from 'react';
import { bpToPercent, focusFromKey, focusFromPointer, percentToBp } from '@/lib/race-media-panel';
import { t } from '@/lib/i18n-admin';

export interface Focus {
  focusXBp: number;
  focusYBp: number;
}

/**
 * The focal point: click or tap the picture, move the marker with the arrow keys (Shift for bigger steps), or type the
 * two percentages. All three set the same value. `id` keeps the labels of several pickers apart.
 */
export function FocusPicker({ id, src, focus, onChange, disabled }: { id: string; src: string; focus: Focus; onChange: (f: Focus) => void; disabled: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const x = bpToPercent(focus.focusXBp);
  const y = bpToPercent(focus.focusYBp);
  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || !frame.current) return;
    onChange(focusFromPointer(frame.current.getBoundingClientRect(), e.clientX, e.clientY));
  };
  const fromKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = focusFromKey(e.key, e.shiftKey, focus);
    if (!next || disabled) return;
    e.preventDefault();
    onChange(next);
  };
  const number = (axis: 'focusXBp' | 'focusYBp', value: number) => (
    <div className="field">
      <label htmlFor={`${id}-${axis}`}>{t(axis === 'focusXBp' ? 'admin.catalogue.media.focus.x' : 'admin.catalogue.media.focus.y')}</label>
      <input
        id={`${id}-${axis}`}
        type="number"
        min={0}
        max={100}
        step={1}
        disabled={disabled}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (e.target.value !== '' && Number.isFinite(n)) onChange({ ...focus, [axis]: percentToBp(n) });
        }}
      />
    </div>
  );
  return (
    <div className="stack">
      <p id={`${id}-help`} className="field__hint">{t('admin.catalogue.media.focus.help')}</p>
      <div ref={frame} className="focus-picker" onPointerDown={fromPointer}>
        <img src={src} alt="" draggable={false} />
        <button
          type="button"
          className="focus-picker__marker"
          style={{ left: `${x}%`, top: `${y}%` }}
          aria-label={t('admin.catalogue.media.focus.marker', { x: Math.round(x), y: Math.round(y) })}
          aria-describedby={`${id}-help`}
          disabled={disabled}
          onKeyDown={fromKey}
          onPointerDown={(e) => e.stopPropagation()}
        />
      </div>
      <div className="actions">
        {number('focusXBp', Math.round(x))}
        {number('focusYBp', Math.round(y))}
      </div>
    </div>
  );
}
