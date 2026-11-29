'use client';

import type { ApiResult } from './api-client';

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
    return { status: res.status, body: body as ApiResult['body'] };
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'data.json';
  return { status: res.status, body: {}, blob: await res.blob(), filename: name };
}

/** Saves a downloaded file in the browser. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
