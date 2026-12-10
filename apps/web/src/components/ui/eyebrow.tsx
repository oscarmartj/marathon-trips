import type { ReactNode } from 'react';

/**
 * The small upper-case line above a heading (task 17.1). Red on light blocks, lime on dark ones: it follows the block it is
 * in (`Band`), and `--tone` (a race accent) overrides the colour on dark blocks. Renders a `<p>`; it is a label, not a heading.
 */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={['eyebrow', className ?? ''].filter(Boolean).join(' ')}>{children}</p>;
}
