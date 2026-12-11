'use client';
import { useEffect, useRef, useState } from 'react';
import { type DocProblem, type DocVariant, problemOf, swaggerOptions } from '@/lib/api-docs';

export interface SwaggerViewText {
  loading: string;
  problems: Record<DocProblem, string>;
}

/**
 * Task 18.1: Swagger UI for one OpenAPI document. The document is fetched from our own origin and handed to Swagger UI
 * (never a URL it fetches itself), so a 401, 403 or 404 shows our own translated notice. Swagger UI is loaded only on this
 * page, as a chunk of our own build: no CDN and no script of its own outside the page's Content-Security-Policy.
 */
export function SwaggerView({ url, variant, labelledBy, text }: { url: string; variant: DocVariant; labelledBy: string; text: SwaggerViewText }) {
  const node = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | DocProblem>('loading');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(url, { headers: { accept: 'application/json' }, credentials: variant === 'public' ? 'omit' : 'same-origin', cache: 'no-store' });
        if (!res.ok) {
          if (!cancelled) setState(problemOf(res.status, variant));
          return;
        }
        const doc = (await res.json()) as object;
        const [{ default: SwaggerUIBundle }] = await Promise.all([
          import('swagger-ui-dist/swagger-ui-es-bundle.js') as Promise<{ default: (o: Record<string, unknown>) => unknown }>,
          import('./swagger-styles'),
        ]);
        if (cancelled || !node.current) return;
        SwaggerUIBundle(swaggerOptions(doc, variant, node.current));
        setState('ready');
      } catch {
        if (!cancelled) setState('unavailable');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url, variant]);

  return (
    <section aria-labelledby={labelledBy} className="api-docs stack">
      {state === 'loading' ? <p role="status">{text.loading}</p> : null}
      {state !== 'loading' && state !== 'ready' ? <p className="notice" role="status">{text.problems[state]}</p> : null}
      <div ref={node} className="api-docs__swagger" />
    </section>
  );
}
