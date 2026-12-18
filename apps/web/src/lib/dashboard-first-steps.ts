import { visibleGroups, type MenuSession } from './admin-nav';

// Task 19.8: where a person with nothing waiting should go next. Each step is shown only when the menu would show its link
// to this session, so the start page never offers a page the person cannot open.

export interface FirstStep {
  href: string;
  label: string;
  hint: string;
}

interface StepDef {
  href: string;
  /** Copy key under `admin.dashboard.needs.steps.`. */
  key: string;
}

/** In the order a new trip is set up. "New trip" (the guided wizard of task 19.9) is first for a session whose menu shows it; otherwise "Add a race". */
const STEPS: readonly StepDef[] = [
  { href: '/admin/new-trip', key: 'newTrip' },
  { href: '/admin/races', key: 'race' },
  { href: '/admin/gateways', key: 'payments' },
  { href: '/admin/content', key: 'terms' },
  { href: '/admin/packages', key: 'packages' },
];

export function firstStepsFor(session: MenuSession | null, label: (key: string, part: 'label' | 'hint') => string): FirstStep[] {
  const visible = new Set(visibleGroups(session).flatMap((g) => g.items.map((i) => i.path)));
  // The wizard replaces "Add a race" for a person who can use it; the races list is still one click away from the menu.
  const wizard = visible.has('/admin/new-trip');
  return STEPS.filter((s) => visible.has(s.href) && !(wizard && s.href === '/admin/races')).map((s) => ({ href: s.href, label: label(s.key, 'label'), hint: label(s.key, 'hint') }));
}
