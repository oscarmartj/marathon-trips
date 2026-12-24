import type { ReactNode } from 'react';

/**
 * The single h1 of a page, with an optional eyebrow and an intro line, as the night block that opens every public page
 * (task 17.7). Full width, with the content in the container: the same look on a list, a content page and an account page.
 */
export function PageHeader({ title, intro, eyebrow, headingId, children }: { title: string; intro?: string; eyebrow?: string; headingId?: string; children?: ReactNode }) {
  return (
    <div className="page-hero on-night">
      <div className="page-header container">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        {/* Task 20.4: with an id, the title can take the focus when the page loads (FocusHeading). */}
        {headingId ? <h1 id={headingId} tabIndex={-1}>{title}</h1> : <h1>{title}</h1>}
        {intro ? <p className="page-header__intro">{intro}</p> : null}
        {children}
      </div>
    </div>
  );
}
