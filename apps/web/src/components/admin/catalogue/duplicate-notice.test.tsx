import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PricesNotCopiedNotice, duplicateRedirect } from './duplicate-notice';

// Task 16.4: the notice after copying a package without permission to manage prices.
describe('copy without prices', () => {
  it('flags the new package only when its prices were not copied', () => {
    expect(duplicateRedirect('abc', false)).toBe('/admin/packages/abc?pricesNotCopied=1');
    expect(duplicateRedirect('abc', true)).toBe('/admin/packages/abc');
    expect(duplicateRedirect('abc', undefined)).toBe('/admin/packages/abc');
  });
  it('shows a clear notice, and nothing otherwise', () => {
    expect(renderToStaticMarkup(<PricesNotCopiedNotice show />)).toMatch(/Package copied without prices: you do not have permission to manage prices/);
    expect(renderToStaticMarkup(<PricesNotCopiedNotice show={false} />)).toBe('');
  });
});
