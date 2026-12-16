import type { Page } from '@playwright/test';

/**
 * Opens a group of the admin menu (task 19.1) unless it is already open, so a link inside it can be clicked. The group of
 * the current page is open already; Advanced and the others start folded.
 */
export async function openMenuGroup(page: Page, group: string): Promise<void> {
  const details = page.locator('details.admin-menu__group').filter({ has: page.locator('summary', { hasText: group }) });
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator('summary').click();
}

/**
 * Goes to a page through the menu, the way a person does: the start page (so the menu is drawn from the session as it is
 * now, for example after a module was switched on), the group opened, the link clicked.
 */
export async function goThroughMenu(page: Page, group: string, link: string): Promise<void> {
  await page.goto('/admin');
  await openMenuGroup(page, group);
  await page.getByRole('navigation', { name: 'Admin navigation' }).getByRole('link', { name: link, exact: true }).click();
}
