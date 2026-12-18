import { describe, expect, it } from 'vitest';
import { firstStepsFor } from './dashboard-first-steps';

const label = (key: string, part: string) => `${key}.${part}`;

describe('first steps on an empty start page', () => {
  it('an owner is offered every step, in the order a trip is set up', () => {
    const steps = firstStepsFor({ isOwner: true, permissions: [], enabledModules: [] }, label);
    expect(steps.map((s) => s.href)).toEqual(['/admin/new-trip', '/admin/gateways', '/admin/content', '/admin/packages']);
    expect(steps[0]).toEqual({ href: '/admin/new-trip', label: 'newTrip.label', hint: 'newTrip.hint' });
  });

  it('a step the menu would not show to this session is left out', () => {
    const steps = firstStepsFor({ isOwner: false, permissions: ['catalogue.race.read'], enabledModules: [] }, label);
    expect(steps.map((s) => s.href)).toEqual(['/admin/races']);
    expect(firstStepsFor({ isOwner: false, permissions: [], enabledModules: [] }, label)).toEqual([]);
    // With the right to create races the wizard replaces "Add a race"; with read access only, the plain races list is offered.
    expect(firstStepsFor({ isOwner: false, permissions: ['catalogue.race.read', 'catalogue.race.manage'], enabledModules: [] }, label).map((s) => s.href)).toEqual(['/admin/new-trip']);
    expect(firstStepsFor(null, label)).toEqual([]);
  });
});
