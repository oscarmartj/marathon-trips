import type { ReactNode } from 'react';
import { Eyebrow } from './eyebrow';

/**
 * An optional eyebrow and a section title (task 17.1). `level` is the heading level in the page outline (default 2; a page has
 * one `h1`, usually its `PageHeader` or hero). The look is the same at every level, so the outline never depends on size.
 */
export function SectionHeading({ title, eyebrow, level = 2, id, children }: { title: ReactNode; eyebrow?: ReactNode; level?: 2 | 3; id?: string; children?: ReactNode }) {
  const Heading = `h${level}` as 'h2' | 'h3';
  return (
    <div className="section-heading">
      {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
      <Heading id={id} className="section-heading__title">{title}</Heading>
      {children}
    </div>
  );
}
