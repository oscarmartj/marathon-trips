import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../../src/platform/access/permissions';
import { FLAGS } from '../../src/platform/flags/flag-registry';
import { STATE_HEADERS, TestApp, createStaff, makeApp, signInStaff } from '../support/auth';

// Task 23.7: a freshly installed server starts with its switches off; staff who may read flags are told which ones a live
// site needs. "Fresh" here means the rows are absent, as on a new database that never ran the demo seed. makeApp turns the
// switch on for other tests, so each fresh case removes the row first.
let t: TestApp;
let before: { enabled: boolean } | null;
let reader: string;
let manager: string;

const URL = '/admin/flags/needed-for-live';
const freshDatabase = () => t.prisma.featureFlag.deleteMany({ where: { key: FLAGS.customerSignIn } });
const get = (cookie: string) => t.http().get(URL).set('Cookie', cookie);
const set = (enabled: boolean) => t.http().put(`/admin/flags/${FLAGS.customerSignIn}`).set(STATE_HEADERS).set('Cookie', manager).send({ enabled });

beforeAll(async () => {
  t = await makeApp();
  before = await t.prisma.featureFlag.findUnique({ where: { key: FLAGS.customerSignIn }, select: { enabled: true } });
  reader = await signInStaff(t, await createStaff(t, { permissions: [PERMISSIONS.flagRead] }));
  manager = await signInStaff(t, await createStaff(t, { permissions: [PERMISSIONS.flagRead, PERMISSIONS.flagManage] }));
}, 60_000);
afterAll(async () => {
  await t.prisma.featureFlag.updateMany({ where: { key: FLAGS.customerSignIn }, data: { enabled: before?.enabled ?? true } });
  await t.close();
}, 60_000);

describe('switches a live site needs (task 23.7)', () => {
  it('lists_customer_sign_in_with_its_reason_on_a_fresh_database_and_turns_nothing_on', async () => {
    await freshDatabase();
    const res = await get(reader);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ key: 'auth.customer_sign_in', reason: expect.stringMatching(/^Without it, customers cannot .+\.$/) }]);
    expect(await t.prisma.featureFlag.findUnique({ where: { key: FLAGS.customerSignIn } })).toBeNull();
  });

  it('follows_the_switch_as_staff_change_it_in_the_panel', async () => {
    await freshDatabase();
    expect((await set(true)).status).toBe(200);
    expect((await get(reader)).body).toEqual([]);
    expect((await set(false)).status).toBe(200);
    expect((await get(reader)).body.map((f: { key: string }) => f.key)).toEqual(['auth.customer_sign_in']);
  });

  it('refuses_staff_without_the_flag_read_permission_and_anonymous_callers_without_leaking_the_list', async () => {
    await freshDatabase();
    const other = await signInStaff(t, await createStaff(t, { permissions: [PERMISSIONS.systemRead, PERMISSIONS.flagManage] }));
    const refused = await get(other);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain('customer');
    const anonymous = await t.http().get(URL);
    expect(anonymous.status).toBe(401);
    expect(JSON.stringify(anonymous.body)).not.toContain('customer');
  });
});
