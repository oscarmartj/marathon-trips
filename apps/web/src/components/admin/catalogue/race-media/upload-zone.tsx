'use client';

import { useRef, useState } from 'react';
import { MEDIA_ACCEPTED_TYPES } from '@mt/shared';
import { megabytes } from '@/lib/race-media-panel';
import { t } from '@/lib/i18n-admin';

/**
 * Upload by drag and drop or by the "Choose image" button (a real button that opens the file picker, so the keyboard and
 * screen readers get the same as the pointer). Several files go one after another; the caller shows progress.
 */
export function UploadZone({ disabled, reason, maxBytes, onFiles }: { disabled: boolean; reason: string | null; maxBytes: number; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const hint = 'media-upload-hint';
  return (
    <div
      className={over ? 'upload-zone upload-zone--over' : 'upload-zone'}
      onDragOver={(e) => { if (!disabled) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) onFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <p id={hint}>{reason ?? t('admin.catalogue.media.upload.hint', { max: megabytes(maxBytes) })}</p>
      <input
        ref={input}
        id="media-upload-input"
        className="visually-hidden"
        type="file"
        multiple
        tabIndex={-1}
        accept={MEDIA_ACCEPTED_TYPES.join(',')}
        aria-label={t('admin.catalogue.media.upload.inputLabel')}
        disabled={disabled}
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <button type="button" className="btn" disabled={disabled} aria-describedby={hint} onClick={() => input.current?.click()}>
        {t('admin.catalogue.media.upload.choose')}
      </button>
    </div>
  );
}
