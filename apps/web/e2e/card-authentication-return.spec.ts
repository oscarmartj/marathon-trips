import { expect, test } from '@playwright/test';

// Task 24.14: the address the bank sends a customer back to, in the built web app and a real browser. The whole return, with a
// card session and a fake gateway, is in apps/api/test/platform/card-authentication-return.test.ts; here, that the
// framework passes the redirect on and answers HEAD, and that the customer never stays on a raw page.
const address = `/api/payments/card-sessions/cs_${'0'.repeat(32)}/authenticated?session_token=se_aaaaaaaaaaaaaaaa`;

test('back_from_the_bank_always_ends_on_a_page_of_the_site', async ({ page, request }) => {
  for (const answer of [await request.get(address, { maxRedirects: 0 }), await request.head(address, { maxRedirects: 0 })]) {
    expect(answer.status()).toBe(303);
    expect(answer.headers().location).toBe('/payments/return');
    expect(answer.headers()['cache-control']).toBe('no-store');
  }

  const landed = async () => {
    await expect(page).toHaveURL(/\/payments\/return$/);
    await expect(page.getByRole('heading', { level: 1, name: 'We could not show this payment' })).toBeVisible();
    await expect(page.getByText('Check your booking before you pay again.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to your account' })).toHaveAttribute('href', '/account');
  };
  await page.goto(address);
  await landed();

  // A bank that returns with a form.
  await page.goto('/faq');
  await page.evaluate((action) => {
    const form = document.createElement('form');
    form.method = 'post';
    form.action = action;
    document.body.append(form);
    form.submit();
  }, address);
  await landed();
});
