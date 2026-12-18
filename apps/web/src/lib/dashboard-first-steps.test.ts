import { describe, expect, it } from 'vitest';
import { firstStepsFor } from './dashboard-first-steps';

const label = (key: string, part: string) => `${key}.${part}`;

describe('first steps on an empty start page', () => {
  it('an owner is offered every step, in the order a trip is set up', () => {
    const steps = firstStepsFor({ isOwner: true, permissions: [], enabledModules: [] }, label);
    expect(steps.map((s) => s.href)).toEqual(['/admin/races', '/admin/gateways', '/admin/content', '/admin/packages']);
    expect(steps[0]).toEqual({ href: '/admin/races', label: 'race.label', hint: 'race.hint' });
  });

  it('a step the menu would not show to this session is left out', () => {
    const steps = firstStepsFor({ isOwner: false, permissions: ['catalogue.race.read'], enabledModules: [] }, label);
    expect(steps.map((s) => s.href)).toEqual(['/admin/races']);
    expect(firstStepsFor({ isOwner: false, permissions: [], enabledModules: [] }, label)).toEqual([]);
    expect(firstStepsFor(null, label)).toEqual([]);
  });
});
