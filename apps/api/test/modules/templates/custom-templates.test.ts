// Task 12.2 against PostgreSQL: custom template definitions (create, rename, archive, limits, the database's own rules),
// their revisions (same machinery as the code templates), and the test send that only ever reaches the staff member who
// asks. The database is shared with every other test file and custom definitions are never deleted, so every name here
// is unique to the run and assertions look only at rows this file created.
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_ACTIVE_CUSTOM_TEMPLATES } from '@mt/shared';
import { TEMPLATES_PERMISSIONS as TP } from '../../../src/modules/templates';
import { TEMPLATE_DEFINITIONS } from '../../../src/modules/templates/definitions';
import { TEST_SEND_TEMPLATE_KEY, TemplateTestSendService } from '../../../src/modules/templates/test-send';
import { PermissionRegistry } from '../../../src/platform/access/permissions';
import { MailService } from '../../../src/platform/mail/mail.service';
import { STATE_HEADERS, TestApp, createStaff, makeApp, uniqueEmail } from '../../support/auth';
import { buildWorld, staffClient } from '../../support/catalogue';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let t: TestApp;
type C = Awaited<ReturnType<typeof staffClient>>;
let admin: C;
const MANAGE = [TP.read, TP.manage, TP.publish];
const run = randomUUID().slice(0, 6);
let n = 0;
/** A name unique to this run (the key derived from it too). */
const name = (base = 'Notice') => `${base} ${run} ${++n}`;

beforeAll(async () => {
  t = await makeApp();
  admin = await staffClient(t, [...MANAGE, TP.testSend]);
});
afterAll(async () => {
  await t.close();
});

async function custom(audience: 'customer' | 'staff' = 'customer', label = name()) {
  const res = await admin.post('/admin/templates/custom', { label, audience });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; key: string; label: string; version: number; status: string; audience: string };
}

const WORDING = {
  customer: { subject: 'About {{reference}}', body: 'Hi {{givenName}}, about {{trip}}: {{link}}\n{{brandName}}' },
  staff: { subject: 'Rule {{ruleName}} ({{reference}})', body: 'Open {{adminLink}}\n{{brandName}}' },
};

async function revision(key: string, wording: { subject: string; body: string }, c: C = admin) {
  return c.post('/admin/templates/email', { key, ...wording });
}

describe('custom definitions', () => {
  it('creates one from a name and an audience; the key comes from the name; it is listed with the code templates, marked custom', async () => {
    const label = `Welcome Pack ${run}`;
    const res = await admin.post('/admin/templates/custom', { label, audience: 'customer' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ key: `custom.welcome_pack_${run.toLowerCase()}`, label, audience: 'customer', status: 'active', version: 0, archivedAt: null });
    const defs = (await admin.get('/admin/templates/definitions')).body.items as Array<Record<string, unknown>>;
    const mine = defs.find((d) => d.key === res.body.key)!;
    expect(mine).toMatchObject({ custom: true, channel: 'email', audience: 'customer', status: 'active', label });
    expect((mine.variables as Array<{ name: string }>).map((v) => v.name)).toEqual(['givenName', 'reference', 'trip', 'link', 'brandName']);
    expect(defs.filter((d) => d.custom === false)).toHaveLength(TEMPLATE_DEFINITIONS.length);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'templates.custom.created', entityId: res.body.id } });
    expect(audit.entityType).toBe('CustomTemplateDefinition');
  });

  it('the client cannot choose the key, the name must have a letter or digit, and is one line', async () => {
    expect((await admin.post('/admin/templates/custom', { label: name(), audience: 'customer', key: 'custom.mine' })).status).toBe(422);
    const empty = await admin.post('/admin/templates/custom', { label: '¡¡!!', audience: 'customer' });
    expect(empty.status).toBe(422);
    expect(empty.body.code).toBe('custom_template_name_invalid');
    expect((await admin.post('/admin/templates/custom', { label: 'two\nlines', audience: 'staff' })).status).toBe(422);
    expect((await admin.post('/admin/templates/custom', { label: name(), audience: 'everyone' })).status).toBe(422);
  });

  it('same key as any other (archived ones too) is 409; same name as another in use is 409', async () => {
    const a = await custom('customer', `Dup Key ${run}`);
    const again = await admin.post('/admin/templates/custom', { label: `dup-key ${run}!`, audience: 'staff' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('custom_template_key_taken');
    await admin.post(`/admin/templates/custom/${a.id}/archive`, { version: a.version });
    expect((await admin.post('/admin/templates/custom', { label: `Dup Key ${run}`, audience: 'customer' })).body.code).toBe('custom_template_key_taken');
    // A rename can make two names the same; the database index and the service refuse it while both are in use.
    const b = await custom();
    const c = await custom();
    const clash = await admin.patch(`/admin/templates/custom/${c.id}`, { label: ` ${b.label.toUpperCase()} `, version: c.version });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('custom_template_label_taken');
  });

  it('renames only the name (the key stays), with optimistic versions; an archived one cannot be renamed', async () => {
    const a = await custom('staff');
    const stale = await admin.patch(`/admin/templates/custom/${a.id}`, { label: name('Renamed'), version: a.version + 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('version_conflict');
    const label = name('Renamed');
    const ok = await admin.patch(`/admin/templates/custom/${a.id}`, { label, version: a.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ key: a.key, label, version: a.version + 1, audience: 'staff' });
    const arch = await admin.post(`/admin/templates/custom/${a.id}/archive`, { version: ok.body.version, reason: 'Not needed' });
    expect(arch.status).toBe(200);
    expect(arch.body).toMatchObject({ status: 'archived' });
    expect(arch.body.archivedAt).not.toBeNull();
    expect((await admin.patch(`/admin/templates/custom/${a.id}`, { label: name(), version: arch.body.version })).body.code).toBe('custom_template_archived');
    expect((await admin.post(`/admin/templates/custom/${a.id}/archive`, { version: arch.body.version })).body.code).toBe('custom_template_archived');
    const actions = (await t.prisma.auditLog.findMany({ where: { entityId: a.id }, select: { action: true } })).map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['templates.custom.created', 'templates.custom.renamed', 'templates.custom.archived']));
  });

  it(`at most ${MAX_ACTIVE_CUSTOM_TEMPLATES} in use; archived ones do not count`, async () => {
    // Earlier runs leave active ones behind: switch off the rules that use them, then archive them.
    await t.prisma.$executeRawUnsafe(`UPDATE automation_rules SET enabled = false WHERE enabled AND actions::text LIKE '%"custom.%'`);
    for (const r of await t.prisma.customTemplateDefinition.findMany({ where: { status: 'active' } })) {
      expect((await admin.post(`/admin/templates/custom/${r.id}/archive`, { version: r.version })).status).toBe(200);
    }
    const made: Array<{ id: string; version: number }> = [];
    for (let i = 0; i < MAX_ACTIVE_CUSTOM_TEMPLATES; i++) made.push(await custom(i % 2 ? 'staff' : 'customer', name('Cap')));
    const over = await admin.post('/admin/templates/custom', { label: name('Cap'), audience: 'customer' });
    expect(over.status).toBe(422);
    expect(over.body.code).toBe('custom_template_limit');
    await admin.post(`/admin/templates/custom/${made[0]!.id}/archive`, { version: made[0]!.version });
    expect((await admin.post('/admin/templates/custom', { label: name('Cap'), audience: 'customer' })).status).toBe(201);
    for (const r of await t.prisma.customTemplateDefinition.findMany({ where: { status: 'active' } })) await admin.post(`/admin/templates/custom/${r.id}/archive`, { version: r.version });
  });

  it('reading is not managing; an API key can do neither; the custom routes are not taken by the :channel routes', async () => {
    const reader = await staffClient(t, [TP.read]);
    expect((await reader.get('/admin/templates/definitions')).status).toBe(200);
    expect((await reader.post('/admin/templates/custom', { label: name(), audience: 'customer' })).status).toBe(403);
    const a = await custom();
    expect((await reader.patch(`/admin/templates/custom/${a.id}`, { label: name(), version: a.version })).status).toBe(403);
    expect((await reader.post(`/admin/templates/custom/${a.id}/archive`, { version: a.version })).status).toBe(403);
    expect((await t.http().post('/admin/templates/custom').set(STATE_HEADERS).send({ label: name(), audience: 'customer' })).status).toBe(401);
    // Not a 404 from channelOf('custom'): the route exists and answers for itself.
    expect((await admin.post('/admin/templates/custom', {})).status).toBe(422);
    const perms = t.app.get(PermissionRegistry).all().filter((p) => p.module === 'templates');
    expect(perms.every((p) => !p.apiKeyScopable)).toBe(true);
  });
});

describe('the database keeps the rules too', () => {
  const insert = (key: string, label: string) =>
    t.prisma.$executeRawUnsafe(`INSERT INTO custom_template_definitions (id, key, label, audience, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'customer', now())`, key, label);
  it('refuses a bad key, a control character in the name, a changed key or audience, reopening, and deleting', async () => {
    await expect(insert('custom.Bad', 'x')).rejects.toThrow();
    await expect(insert('other.thing', 'x')).rejects.toThrow();
    await expect(insert(`custom.ok_${run}_${++n}`, 'tab\there')).rejects.toThrow();
    const a = await custom();
    await expect(t.prisma.$executeRawUnsafe(`UPDATE custom_template_definitions SET audience = 'staff' WHERE id = $1::uuid`, a.id)).rejects.toThrow(/never change/);
    await expect(t.prisma.$executeRawUnsafe(`UPDATE custom_template_definitions SET key = 'custom.other_${run}' WHERE id = $1::uuid`, a.id)).rejects.toThrow(/never change/);
    await expect(t.prisma.$executeRawUnsafe(`DELETE FROM custom_template_definitions WHERE id = $1::uuid`, a.id)).rejects.toThrow();
    // Also for the owner of the tables (who runs migrations and is not covered by the REVOKE): the triggers refuse.
    const owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try {
      await expect(owner.query('DELETE FROM custom_template_definitions WHERE id = $1::uuid', [a.id])).rejects.toThrow(/append-only/);
      await expect(owner.query('TRUNCATE custom_template_definitions')).rejects.toThrow(/append-only/);
      expect((await owner.query('SELECT count(*)::int AS n FROM custom_template_definitions WHERE id = $1::uuid', [a.id])).rows[0].n).toBe(1);
    } finally {
      await owner.end();
    }
    await admin.post(`/admin/templates/custom/${a.id}/archive`, { version: a.version });
    await expect(t.prisma.$executeRawUnsafe(`UPDATE custom_template_definitions SET status = 'active', "archivedAt" = NULL WHERE id = $1::uuid`, a.id)).rejects.toThrow(/stays archived/);
    await expect(t.prisma.$executeRawUnsafe(`UPDATE custom_template_definitions SET "archivedAt" = NULL WHERE id = $1::uuid`, a.id)).rejects.toThrow();
  });
});

describe('revisions of a custom template behave like the code ones', () => {
  it('draft, preview, edit, put into use, retire', async () => {
    const a = await custom();
    const d = await revision(a.key, WORDING.customer);
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body).toMatchObject({ key: a.key, revision: 1, status: 'draft', locale: 'en-AU' });
    const p = await admin.post('/admin/templates/email/preview', { key: a.key, ...WORDING.customer });
    expect(p.body.problems).toEqual([]);
    expect(p.body.subject).toBe('About BK-7QX4MD');
    const e = await admin.patch(`/admin/templates/email/${d.body.id}`, { version: d.body.version, body: 'Hi {{givenName}}: {{link}}' });
    expect(e.status).toBe(200);
    const on = await admin.post(`/admin/templates/email/${d.body.id}/activate`, { version: e.body.version });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.status).toBe('active');
    expect((await admin.post(`/admin/templates/email/${d.body.id}/archive`, { version: on.body.version })).body.status).toBe('archived');
  });

  it('unknown key 422; archived 422; another language 422; a document channel does not know custom keys', async () => {
    expect((await revision(`custom.nothing_${run}`, WORDING.customer)).body.code).toBe('template_unknown_key');
    expect((await admin.post('/admin/templates/document', { key: (await custom()).key, subject: 'T', body: 'B' })).body.code).toBe('template_unknown_key');
    expect((await admin.post('/admin/templates/email/preview', { key: `custom.nothing_${run}`, ...WORDING.customer })).body.code).toBe('template_unknown_key');
    const a = await custom();
    expect((await admin.post('/admin/templates/email', { key: a.key, locale: 'es-ES', ...WORDING.customer })).body.code).toBe('template_locale_not_supported');
    const d = await revision(a.key, WORDING.customer);
    await admin.post(`/admin/templates/custom/${a.id}/archive`, { version: a.version });
    expect((await revision(a.key, WORDING.customer)).body.code).toBe('custom_template_archived');
    expect((await admin.patch(`/admin/templates/email/${d.body.id}`, { version: d.body.version, body: 'Hi' })).body.code).toBe('custom_template_archived');
    expect((await admin.post(`/admin/templates/email/${d.body.id}/activate`, { version: d.body.version })).body.code).toBe('custom_template_archived');
    // History stays readable.
    expect((await admin.get(`/admin/templates/email/${d.body.id}/preview`)).status).toBe(200);
  });

  // Criterion (c): only the audience's list, checked on save and again on activation.
  it.each([
    ['customer', '{{adminLink}}'], ['customer', '{{ruleName}}'], ['customer', '{{total}}'], ['customer', '{{email}}'],
    ['staff', '{{givenName}}'], ['staff', '{{link}}'], ['staff', '{{total}}'], ['staff', '{{trip}}'], ['staff', '{{customerName}}'],
  ] as const)('%s template refuses %s on save and on activation', async (audience, placeholder) => {
    const a = await custom(audience);
    const bad = await revision(a.key, { subject: 'S', body: `x ${placeholder}` });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('template_wording_invalid');
    // A draft written some other way is checked again when put into use.
    const row = await t.prisma.messageTemplate.create({ data: { channel: 'email', key: a.key, revision: 99, subject: 'S', body: `x ${placeholder}` } });
    const on = await admin.post(`/admin/templates/email/${row.id}/activate`, { version: row.version });
    expect(on.body.code).toBe('template_wording_invalid');
    expect(await t.prisma.messageTemplate.count({ where: { key: a.key, status: 'active' } })).toBe(0);
  });
});

describe('test send: only ever to the signed-in staff member', () => {
  const sendAs = (c: C, id: string, body: object = {}) => c.post(`/admin/templates/email/${id}/test-send`, body);
  const testRows = (to?: string) => t.prisma.outboundEmail.findMany({ where: { templateKey: TEST_SEND_TEMPLATE_KEY, ...(to ? { to } : {}) }, orderBy: { createdAt: 'asc' } });

  async function revisionsOfEveryEmailKey(): Promise<string[]> {
    const ids: string[] = [];
    for (const d of TEMPLATE_DEFINITIONS.filter((x) => x.channel === 'email')) {
      const row = await t.prisma.messageTemplate.create({ data: { channel: 'email', key: d.key, revision: 1000 + Math.floor(Math.random() * 1e6), subject: d.starter.subject, body: d.starter.body } });
      ids.push(row.id);
    }
    for (const audience of ['customer', 'staff'] as const) {
      const a = await custom(audience);
      ids.push((await revision(a.key, WORDING[audience])).body.id);
    }
    return ids;
  }

  it('every email template, code and custom: one queued email to the caller, with sample data, no customer, no token; sent as [Test]', async () => {
    const ids = await revisionsOfEveryEmailKey();
    const people = [];
    for (let i = 0; i * 5 < ids.length; i++) people.push(await staffClient(t, [TP.read, TP.testSend]));
    const before = await t.prisma.outboundEmail.count();
    for (const [i, id] of ids.entries()) {
      const c = people[Math.floor(i / 5)]!;
      const res = await sendAs(c, id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ queued: true });
    }
    // The only rows written are test sends, each to the person who pressed the button.
    expect(await t.prisma.outboundEmail.count()).toBe(before + ids.length);
    const rows = (await t.prisma.outboundEmail.findMany({ where: { templateKey: TEST_SEND_TEMPLATE_KEY, relatedEntityId: { in: ids } } }));
    expect(rows).toHaveLength(ids.length);
    for (const r of rows) {
      const i = ids.indexOf(r.relatedEntityId!);
      expect(r.to).toBe(people[Math.floor(i / 5)]!.staff.email);
      expect(r.customerId).toBeNull();
      expect(r.relatedEntityType).toBe('MessageTemplate');
    }
    const mail = t.app.get(MailService);
    const sentBefore = t.mail.sent.length;
    for (const r of rows) expect(await mail.processSend(r.id)).toBe('sent');
    const sent = t.mail.sent.slice(sentBefore);
    expect(sent.map((m) => m.to).sort()).toEqual(rows.map((r) => r.to).sort());
    for (const m of sent) {
      expect(m.subject.startsWith('[Test] ')).toBe(true);
      expect(m.text).toContain('It was sent only to you.');
      expect(m.text).not.toMatch(/#token=[A-Za-z0-9_-]{43}/);
      expect(m.text).not.toMatch(/\{\{|\}\}/);
    }
    expect(sent.some((m) => m.text.includes('https://example.test/pay#token=sample'))).toBe(true);
    const stored = await t.prisma.outboundEmail.findMany({ where: { id: { in: rows.map((r) => r.id) } } });
    expect(stored.every((r) => r.status === 'sent' && r.templateRevision !== null && r.bodySha256)).toBe(true);
  });

  it('a recipient in the body is refused and nothing is queued', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    const before = (await testRows()).length;
    for (const body of [{ to: 'someone@example.test' }, { cc: 'x@example.test' }, { email: admin.staff.email }]) {
      const res = await sendAs(admin, id, body);
      expect(res.status).toBe(422);
    }
    expect((await testRows()).length).toBe(before);
  });

  it('needs the test permission and reading templates; never an API key; not for documents', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    expect((await sendAs(await staffClient(t, MANAGE), id)).status).toBe(403);
    expect((await sendAs(await staffClient(t, [TP.testSend]), id)).status).toBe(403);
    expect((await t.http().post(`/admin/templates/email/${id}/test-send`).set(STATE_HEADERS).send({})).status).toBe(401);
    expect((await admin.post(`/admin/templates/document/${id}/test-send`, {})).status).toBe(404);
    expect(t.app.get(PermissionRegistry).all().find((p) => p.key === TP.testSend)).toMatchObject({ apiKeyScopable: false });
    const owner = await staffClient(t, []);
    await t.prisma.userRole.create({ data: { userId: owner.staff.id, roleId: (await t.prisma.role.findUniqueOrThrow({ where: { key: 'owner' } })).id } });
    const key = await owner.post('/admin/integrations/api-keys', { name: 'x', scopes: [TP.testSend] });
    expect(key.status).toBe(422);
  });

  it('refuses wording with problems, an unknown revision, and nothing is queued', async () => {
    const a = await custom();
    const row = await t.prisma.messageTemplate.create({ data: { channel: 'email', key: a.key, revision: 77, subject: 'S', body: 'x {{adminLink}}' } });
    const before = (await testRows()).length;
    expect((await sendAs(admin, row.id)).body.code).toBe('template_wording_invalid');
    expect((await sendAs(admin, randomUUID())).status).toBe(404);
    expect((await testRows()).length).toBe(before);
  });

  it('a staff address that a customer also uses is refused, when asked and again at send time', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    // A customer record with the staff member's address (any case).
    const viaCustomer = await staffClient(t, [TP.read, TP.testSend]);
    await t.prisma.customer.create({ data: { email: viaCustomer.staff.email.toUpperCase(), givenName: 'Sam', familyName: 'Sample', countryOfResidence: 'AU', source: 'panel' } });
    const r1 = await sendAs(viaCustomer, id);
    expect(r1.status).toBe(422);
    expect(r1.body.code).toBe('test_send_unavailable');
    // A customer account with the address.
    const viaAccount = await staffClient(t, [TP.read, TP.testSend]);
    await t.prisma.user.create({ data: { kind: 'customer', email: viaAccount.staff.email } });
    expect((await sendAs(viaAccount, id)).body.code).toBe('test_send_unavailable');
    // Queued first, then the address becomes a customer's: the send refuses it.
    const later = await staffClient(t, [TP.read, TP.testSend]);
    expect((await sendAs(later, id)).status).toBe(200);
    const [row] = await testRows(later.staff.email);
    await t.prisma.customer.create({ data: { email: later.staff.email, givenName: 'Lee', familyName: 'Late', countryOfResidence: 'AU', source: 'panel' } });
    expect(await t.app.get(MailService).processSend(row!.id)).toBe('failed');
    expect((await t.prisma.outboundEmail.findUniqueOrThrow({ where: { id: row!.id } })).error).toContain('mail_not_sendable');
  });

  it('a staff address on an opening alert or a waiting list entry is refused too, when asked and at send time', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    const catalogue = await staffClient(t);
    const w = await buildWorld(catalogue);
    const onAlert = await staffClient(t, [TP.read, TP.testSend]);
    await t.prisma.alertSubscription.create({ data: { email: onAlert.staff.email.toUpperCase(), raceId: w.race.id, scope: 'race' } });
    expect((await sendAs(onAlert, id)).body.code).toBe('test_send_unavailable');
    const onWaitlist = await staffClient(t, [TP.read, TP.testSend]);
    // One live entry per customer and package: a customer of its own each time (whose address is not the staff one).
    const waitlist = async (email: string) => t.prisma.waitlistEntry.create({ data: { email, customerId: (await t.prisma.customer.create({ data: { email: uniqueEmail('wl'), givenName: 'Wen', familyName: 'Lister', countryOfResidence: 'AU', source: 'panel' } })).id, reason: 'non_resident', packageId: w.pkg.id, countryOfResidence: 'AU', travellers: 1, requestKeyHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), requestConfigHash: '0'.repeat(64) } });
    await waitlist(onWaitlist.staff.email);
    expect((await sendAs(onWaitlist, id)).body.code).toBe('test_send_unavailable');
    // Queued first, then the address shows up on an alert or the waiting list: the send refuses it.
    const mail = t.app.get(MailService);
    for (const add of [(e: string) => t.prisma.alertSubscription.create({ data: { email: e, raceId: w.race.id, scope: 'race' } }), waitlist]) {
      const later = await staffClient(t, [TP.read, TP.testSend]);
      expect((await sendAs(later, id)).status).toBe(200);
      const [row] = await testRows(later.staff.email);
      await add(later.staff.email);
      const before = t.mail.sent.length;
      expect(await mail.processSend(row!.id)).toBe('failed');
      expect(t.mail.sent.length).toBe(before);
    }
  });

  it('a queue row to anyone but an active staff member, or tied to a customer, is never sent (forged rows)', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    const mail = t.app.get(MailService);
    const customerEmail = uniqueEmail('customer');
    const customer = await t.prisma.customer.create({ data: { email: customerEmail, givenName: 'Ann', familyName: 'Other', countryOfResidence: 'AU', source: 'panel' } });
    const disabled = await createStaff(t);
    await t.prisma.user.update({ where: { id: disabled.id }, data: { status: 'disabled' } });
    const cases = [
      { to: customerEmail },
      { to: uniqueEmail('stranger') },
      { to: disabled.email },
      { to: admin.staff.email, customerId: customer.id },
      { to: admin.staff.email, relatedEntityType: 'Booking' },
    ];
    for (const c of cases) {
      const r = await mail.enqueue({ templateKey: TEST_SEND_TEMPLATE_KEY, templateVersion: 1, locale: 'en-AU', dedupeKey: `forged:${randomUUID()}`, relatedEntityType: 'MessageTemplate', relatedEntityId: id, ...c });
      const before = t.mail.sent.length;
      expect(await mail.processSend(r.id)).toBe('failed');
      expect(t.mail.sent.length).toBe(before);
    }
  });

  it('an inactive staff member or a customer session cannot ask', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    const svc = t.app.get(TemplateTestSendService);
    const disabled = await createStaff(t);
    await t.prisma.user.update({ where: { id: disabled.id }, data: { status: 'disabled' } });
    await expect(svc.send({ type: 'staff', id: disabled.id, sessionId: null }, id)).rejects.toMatchObject({ code: 'test_send_unavailable' });
    await expect(svc.send({ type: 'customer', id: randomUUID(), sessionId: null }, id)).rejects.toMatchObject({ code: 'test_send_unavailable' });
    await expect(svc.send({ type: 'api_key', id: randomUUID(), sessionId: null }, id)).rejects.toMatchObject({ code: 'test_send_unavailable' });
  });

  it('at most 5 an hour per person, counted in the database: the 6th is 429 with Retry-After; others are not affected', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    const me = await staffClient(t, [TP.read, TP.testSend]);
    for (let i = 0; i < 5; i++) expect((await sendAs(me, id)).status).toBe(200);
    const sixth = await sendAs(me, id);
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);
    expect((await testRows(me.staff.email))).toHaveLength(5);
    // Changing one's address does not reset the count: it is per person.
    await t.prisma.user.update({ where: { id: me.staff.id }, data: { email: uniqueEmail('moved') } });
    expect((await sendAs(me, id)).status).toBe(429);
    const other = await staffClient(t, [TP.read, TP.testSend]);
    expect((await sendAs(other, id)).status).toBe(200);
    // An hour later the person may send again.
    await t.prisma.$executeRawUnsafe(`UPDATE outbound_emails SET "createdAt" = now() - interval '61 minutes' WHERE "dedupeKey" LIKE $1`, `templates.test:${me.staff.id}:%`);
    expect((await sendAs(me, id)).status).toBe(200);
  });

  it('audited with ids only: no address, subject or wording', async () => {
    const a = await custom();
    const id = (await revision(a.key, { subject: 'Secret-ish subject {{reference}}', body: 'Body words {{givenName}} {{link}}' })).body.id;
    const me = await staffClient(t, [TP.read, TP.testSend]);
    expect((await sendAs(me, id)).status).toBe(200);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'templates.template.test_sent', entityId: id } });
    const text = JSON.stringify(audit);
    expect(text).not.toContain(me.staff.email);
    expect(text).not.toContain('Secret-ish');
    expect(text).not.toContain('Body words');
    const [row] = await testRows(me.staff.email);
    expect(audit.changes).toEqual({ _context: { outboundEmailId: row!.id } });
  });

  it('in MAIL_MODE=catch an address outside the development allow-list is queued, then held back by the guard (the panel says queued)', async () => {
    const id = (await revision((await custom()).key, WORDING.customer)).body.id;
    const me = await staffClient(t, [TP.read, TP.testSend]);
    const outside = `outside-${randomUUID().slice(0, 8)}@not-allowed.invalid`;
    await t.prisma.user.update({ where: { id: me.staff.id }, data: { email: outside } });
    const res = await sendAs(me, id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ queued: true });
    const [row] = await testRows(outside);
    const before = t.mail.sent.length;
    expect(await t.app.get(MailService).processSend(row!.id)).toBe('suppressed');
    expect(t.mail.sent.length).toBe(before);
  });
});
