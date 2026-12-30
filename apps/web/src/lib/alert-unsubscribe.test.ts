import { describe, expect, it } from 'vitest';
import en from '../../messages/en-AU.json';
import es from '../../messages/es-ES.json';
import { unsubscribeOutcome } from './alert-unsubscribe';

// Task 22.6: the API answers 422 to a link cut short by a mail client and 400 to a wrong signature.
describe('alert unsubscribe', () => {
  it.each([[200, 'done'], [400, 'invalid'], [422, 'invalid'], [403, 'failed'], [429, 'failed'], [500, 'failed'], [502, 'failed']])('an answer of %i is %s', (status, outcome) => {
    expect(unsubscribeOutcome(status)).toBe(outcome);
  });

  it('the form does not promise one click: the link opens a page with a button', () => {
    expect(en.alerts.intro).not.toMatch(/one[ -]click/i);
    expect(es.alerts.intro).not.toMatch(/un (solo )?clic/i);
  });
});
