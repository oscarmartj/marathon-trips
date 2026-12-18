import type { Page } from '@playwright/test';

/**
 * Task 19.8: "New race" is a card at the top of the races list. It is open when the list is empty and folded away otherwise,
 * so a test that fills the form opens it first (and leaves it alone when it is already open).
 */
export async function openNewRace(page: Page): Promise<void> {
  const details = page.locator('section', { has: page.locator('#races-new-title') }).locator('details');
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator('summary').click();
}
