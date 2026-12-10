import Link from 'next/link';
import { lp } from '@/lib/i18n';

export interface CollectionChip {
  label: string;
  href: string;
  current?: boolean;
}

/**
 * The row of collection filters, such as "All races", "Most extreme" or "Leaving soon" (task 17.1). Links, so it works with
 * no JavaScript and each choice has its own address; the current one is filled and marked with `aria-current`. Give the
 * navigation a name (`label`) in the page's language. Renders nothing when there are no chips.
 */
export function CollectionChips({ items, label }: { items: readonly CollectionChip[]; label: string }) {
  if (items.length === 0) return null;
  return (
    <nav aria-label={label}>
      <ul className="collection-chips">
        {items.map((c) => (
          <li key={`${c.href}|${c.label}`}>
            <Link className={`collection-chip${c.current ? ' collection-chip--current' : ''}`} href={lp(c.href)} aria-current={c.current ? 'page' : undefined}>
              {c.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
