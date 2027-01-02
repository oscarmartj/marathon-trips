import { afterAll, beforeAll, expect, it } from 'vitest';
import { STATE_HEADERS, TestApp, createStaff, makeApp, signInStaff } from '../support/auth';
import { setSuppliersFlag } from '../support/suppliers';

// Task 23.6. Holding the read permission of a module is not enough for its writes: the other permission tests mostly use
// someone with nothing of the module, which cannot tell "asks for approve" from "asks for read". The access check runs
// before validation and lookup, so a record that does not exist is enough: a wrong permission shows as 404 or 422.

let t: TestApp;
beforeAll(async () => {
  t = await makeApp();
  // Off on a new database, and a module that is off answers 404 before anyone asks for a permission.
  await setSuppliersFlag(t, true);
});
afterAll(async () => {
  await setSuppliersFlag(t, false);
  await t.close();
});

const ID = '00000000-0000-4000-8000-000000000000';

it.each([
  ['post', `/admin/bookings/${ID}/approve`, 'bookings.booking.read'],
  ['post', `/admin/bookings/${ID}/decline`, 'bookings.booking.read'],
  ['post', `/admin/payments/disputes/${ID}/evidence-submitted`, 'payments.payment.read'],
  ['patch', `/admin/complaints/${ID}`, 'complaints.complaint.read'],
  ['post', `/admin/automations/${ID}/disable`, 'automations.rule.read'],
  ['post', `/admin/quotes/${ID}/send`, 'crm.quote.read'],
  ['post', '/admin/key-dates', 'keydates.date.read'],
  ['delete', `/admin/catalogue/races/${ID}`, 'catalogue.race.read'],
  ['post', `/admin/pricing/price-versions/${ID}/publish`, 'pricing.priceVersion.read'],
  ['post', `/admin/suppliers/payments/${ID}/void`, 'suppliers.supplier.read'],
  ['delete', `/admin/integrations/webhooks/${ID}`, 'integrations.webhook.read'],
  ['post', `/admin/templates/email/${ID}/activate`, 'templates.template.read'],
] as const)('%s %s is refused with only %s', async (method, path, permission) => {
  const cookie = await signInStaff(t, await createStaff(t, { permissions: [permission] }));
  const res = await t.http()[method](path).set(STATE_HEADERS).set('Cookie', cookie).send({});
  expect({ status: res.status, code: res.body.error?.code ?? res.body.code }).toEqual({ status: 403, code: 'forbidden' });
});
