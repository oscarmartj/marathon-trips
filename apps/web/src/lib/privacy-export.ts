'use client';

import type { ApiResult } from './api-client';
import { announceReference } from './error-reference';

/**
 * Task 10.3 (review): the data download goes through fetch, not a plain link, so a refusal (a step-up needed with
 * two-step verification on) comes back as an answer the page can act on instead of a saved error file.
 */
export async function fetchExport(fetchImpl: typeof fetch = fetch): Promise<ApiResult & { blob?: Blob; filename?: string }> {
  const res = await fetchImpl('/api/account/privacy/export', { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-MT-CSRF': '1' } });
  if (!res.ok) {
    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    announceReference(res.status, body);
    return { status: res.status, body: body as ApiResult['body'] };
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'data.json';
  return { status: res.status, body: {}, blob: await res.blob(), filename: name };
}

/** How long the file's object URL lives after the click: revoking it at once can cancel the download in some browsers. */
export const REVOKE_AFTER_MS = 1000;

/** Saves a downloaded file in the browser. `doc` is the page's document (a stand-in in tests). */
export function saveBlob(blob: Blob, filename: string, doc: Pick<Document, 'createElement' | 'body'> = document): void {
  const url = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = filename;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
