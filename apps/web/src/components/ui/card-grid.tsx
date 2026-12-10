import { Children, type ReactNode } from 'react';

/**
 * A responsive grid of cards as a real list (task 17.1): each child becomes one `<li>`. `min` is the narrowest a card gets
 * before the row wraps (`sm` 12.5rem for days, `md` 16.25rem for gallery and packages, `lg` 17.5rem for race tiles); it is a
 * single column at 320 px with no sideways scroll. `ordered` for steps and itineraries. Name the list with `label` when no
 * heading directly above it does.
 */
export function CardGrid({ children, min = 'md', ordered = false, label }: { children: ReactNode; min?: 'sm' | 'md' | 'lg'; ordered?: boolean; label?: string }) {
  const List = ordered ? 'ol' : 'ul';
  return (
    <List className={`card-grid card-grid--${min}`} aria-label={label}>
      {Children.toArray(children).map((child, i) => (
        <li key={i}>{child}</li>
      ))}
    </List>
  );
}
