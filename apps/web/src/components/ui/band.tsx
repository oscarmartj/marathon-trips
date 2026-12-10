import type { ReactNode } from 'react';

export type BandTone = 'surface' | 'tint' | 'night' | 'lime' | 'red';

/**
 * A full-width coloured block with its content in the page container (task 17.1). `night` and `red` set white text, `lime`
 * dark text; `tint` and `surface` are the light blocks. Everything inside inherits the right text colour, link colour and
 * focus ring (lime on night and red, blue elsewhere), so children need no tone prop. Name the region with `labelledBy` (the
 * id of its heading) when it has one. `size="sm"` is a band for a single strip (figures, search).
 */
export function Band({ tone = 'surface', size = 'md', id, labelledBy, children, className }: { tone?: BandTone; size?: 'sm' | 'md'; id?: string; labelledBy?: string; children: ReactNode; className?: string }) {
  const cls = ['band', `band--${tone}`, size === 'sm' ? 'band--sm' : '', tone === 'night' ? 'on-night' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <section id={id} className={cls} aria-labelledby={labelledBy}>
      <div className="container band__inner">{children}</div>
    </section>
  );
}
