import { describe, expect, it } from 'vitest';
import { catalogueError } from './kit';

// Task 22.5: the refusal names the field and the word.
describe('claim_text', () => {
  it('has its own sentence, with the field and the word', () => {
    const text = catalogueError({ status: 422, body: { code: 'claim_text', field: 'Package.name', word: 'guaranteed' } });
    expect(text).toContain('Package.name');
    expect(text).toContain('“guaranteed”');
    expect(text).not.toContain('{');
  });
});
