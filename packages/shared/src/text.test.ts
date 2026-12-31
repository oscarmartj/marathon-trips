import { describe, expect, it } from 'vitest';
import { isStorableText } from './text';

describe('isStorableText', () => {
  it.each(['', 'plain', 'Zoë Łódź 東京', 'pair \ud83c\udfc3', 'line\r\n\ttab', '\u0001\u007f\u0085', 'bidi \u202e', 'replacement \ufffd'])('accepts %j', (s) => {
    expect(isStorableText(s)).toBe(true);
  });

  it.each(['\u0000', 'a\u0000b', '\ud800', 'a\ud800b', '\udc00', '\udc00\ud800', '\ud83c\udfc3\udfc3', 'end \udbff'])('refuses %j', (s) => {
    expect(isStorableText(s)).toBe(false);
  });
});
