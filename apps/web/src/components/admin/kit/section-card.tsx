import type { ReactNode } from 'react';

/**
 * A titled block of a page: an h2, an optional line of help, optional actions beside the title. With `collapsible` the
 * body sits in a native disclosure (no JavaScript); `badge` shows beside the title, for example "Done".
 */
export function SectionCard({ id, title, help, actions, badge, collapsible = false, defaultOpen = true, children }: {
  /** Used for the heading id, so it must be unique on the page. */
  id: string;
  /** Text, or a link when the whole card is a way in to another page. */
  title: ReactNode;
  help?: string;
  actions?: ReactNode;
  badge?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  children?: ReactNode;
}) {
  const head = (
    <>
      <h2 id={`${id}-title`}>{title}</h2>
      {badge ?? null}
      {actions ? <div className="section-card__actions">{actions}</div> : null}
    </>
  );
  if (collapsible) {
    return (
      <section aria-labelledby={`${id}-title`} className="card section-card">
        <details open={defaultOpen}>
          <summary className="section-card__head">{head}</summary>
          <div className="stack">
            {help ? <p>{help}</p> : null}
            {children}
          </div>
        </details>
      </section>
    );
  }
  return (
    <section aria-labelledby={`${id}-title`} className="card section-card stack">
      <div className="section-card__head">{head}</div>
      {help ? <p>{help}</p> : null}
      {children}
    </section>
  );
}
