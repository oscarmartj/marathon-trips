import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MUTATIONS, type Mutation } from './mutations.registry';
import { Scanner, adminSources, sourceOf, type MutationSite } from './mutations.scan';
import ts from 'typescript';
import { MESSAGES, SEND_SITES, STATUS_TABLES, apiRoutes, bookingDeadEnds, bookingMailStates, check, deadEnds, messageFindings, pairsOf, sendsIn, tableOf } from './mutations.check';
import { noEnterSubmit } from '../pricing/publish-panel';

// Task 19.1, round 4. Three review rounds found destructive actions that ran on one click, each time because the guard
// looked at the words on buttons. This guard looks at the requests instead: every request that changes something is
// listed in mutations.registry.ts and classified, and the classification is checked against the code and the API.

const scanner = new Scanner();
const sites = scanner.sites();
const routes = apiRoutes();
const findings = check(sites, MUTATIONS, routes);

describe('every request that changes something is classified (mutations.registry.ts)', () => {
  it('reads the whole panel: components/admin, app/admin and the lib files they use', () => {
    const files = new Set(adminSources().map((s) => s.file));
    expect([...files].some((f) => f.startsWith('app/admin/'))).toBe(true);
    expect([...files].some((f) => f.startsWith('lib/'))).toBe(true);
    expect(scanner.problems).toEqual([]);
    expect(sites.length).toBeGreaterThan(200);
    // Helpers are followed to their callers: the template revision's archive is its own key, not `:action`.
    expect(sites.some((s) => s.key === 'POST /admin/templates/:channel/:id/archive')).toBe(true);
    expect(sites.some((s) => /\/:a(?:\b|!)/.test(s.key))).toBe(false);
  });

  it('(a) has no request in the code that the registry does not classify', () => {
    expect(findings.missing).toEqual([]);
  });

  it('(b) has no registry entry that the code no longer sends', () => {
    expect(findings.stale).toEqual([]);
  });

  it('(c) reaches every confirmed request only through the kit\'s confirmation', () => {
    expect(findings.unconfirmed).toEqual([]);
  });

  it('(d) never calls safe what the API makes final: a DELETE, a move into a status never left, a one-way verb', () => {
    expect(findings.terminalSafe).toEqual([]);
  });

  it('keeps every entry well formed and every key a real route of the API', () => {
    expect(findings.malformed).toEqual([]);
  });
});

describe('what the API declares, as the guard reads it', () => {
  it('reads the status tables and their dead ends', () => {
    const editions = tableOf('apps/api/src/modules/catalogue/transitions.ts', 'EDITION_TRANSITIONS');
    expect([...deadEnds(editions)]).toEqual(['completed']);
    expect([...deadEnds(tableOf('packages/shared/src/schemas/complaints.ts', 'COMPLAINT_TRANSITIONS'))].sort()).toEqual(['closed', 'withdrawn']);
    expect([...deadEnds(pairsOf('apps/api/src/modules/payments/core/account-rules.ts', 'PROVIDER_ACCOUNT_STATUS_PAIRS'))].sort()).toEqual(['archived', 'retired']);
    expect(deadEnds(tableOf('apps/api/src/modules/catalogue/transitions.ts', 'SALE_TRANSITIONS')).size).toBe(0);
    for (const t of STATUS_TABLES) expect(t.table().size, t.source).toBeGreaterThan(1);
    expect([...bookingDeadEnds()]).toEqual(expect.arrayContaining(['cancelled', 'declined']));
    expect([...bookingDeadEnds()]).not.toContain('approved');
    // The booking states the API emails the customer about: approving and declining tell the customer.
    expect(bookingMailStates()).toEqual(expect.arrayContaining(['approved', 'declined', 'cancelled']));
  });

  it('reads the routes of the API', () => {
    expect(routes.has('POST /admin/templates/:/:/archive')).toBe(true);
    expect(routes.has('POST /admin/staff/:/reset-enrolment')).toBe(true);
    expect(routes.has('DELETE /admin/catalogue/packages/:/extras/:')).toBe(true);
  });
});

// ---- The done record is generated from the registry ----

const cell = (s: string) => s.replace(/\|/g, '\\|');
function registryTable(list: readonly Mutation[] = MUTATIONS): string {
  const count = (k: Mutation['kind']) => list.filter((m) => m.kind === k).length;
  const lines = [
    `Generated from \`apps/web/src/components/admin/kit/mutations.registry.ts\` by \`mutations.registry.test.ts\` (which fails if this table and the registry differ; \`WRITE_REGISTRY_TABLE=1\` rewrites it). ${list.length} requests: ${count('safe')} safe, ${count('confirmed')} confirmed, ${count('exception')} exceptions.`,
    '',
    '| # | Request | Class | What it does / why | Final or outward, per the API (rule d) |',
    '|---|---|---|---|---|',
  ];
  const order = { confirmed: 0, exception: 1, safe: 2 } as const;
  [...list].sort((a, b) => order[a.kind] - order[b.kind] || a.key.localeCompare(b.key)).forEach((m, i) => {
    const text = m.kind === 'confirmed' ? m.what : m.kind === 'exception' ? `${m.what}. ${m.why} Only from: ${m.via.join('; ')}.` : m.note;
    const final = findings.finality.get(m.key) ?? [];
    lines.push(`| ${i + 1} | \`${cell(m.key)}\` | ${m.kind} | ${cell(text)} | ${cell(final.join('; '))} |`);
  });
  return lines.join('\n');
}

describe('docs/done/19.1.md', () => {
  it('carries the registry table exactly as generated', () => {
    const path = join(__dirname, '..', '..', '..', '..', '..', '..', 'docs', 'done', '19.1.md');
    const doc = readFileSync(path, 'utf8');
    const [start, end] = ['<!-- registry:start -->', '<!-- registry:end -->'];
    const table = registryTable();
    if (process.env.WRITE_REGISTRY_TABLE === '1') {
      writeFileSync(path, `${doc.slice(0, doc.indexOf(start) + start.length)}\n${table}\n${doc.slice(doc.indexOf(end))}`);
      return;
    }
    expect(doc.indexOf(start)).toBeGreaterThan(0);
    expect(doc.slice(doc.indexOf(start) + start.length, doc.indexOf(end)).trim()).toBe(table);
  });
});

// ---- Self-test: the guard fails on every case the reviewers found (rounds 1, 2 and 3) ----

const head = `'use client';\nimport { api } from '@/lib/api-client';\nimport { ConfirmButton, ConfirmDialog } from '../kit';\n`;
const scan = (files: Record<string, string>): MutationSite[] => new Scanner(Object.entries(files).map(([f, code]) => sourceOf(f, head + code))).sites();
const run = (files: Record<string, string>, registry: Mutation[]) => check(scan(files), registry, routes);
const confirmed = (key: string): Mutation => ({ key, kind: 'confirmed', what: 'x it' });
const safe = (key: string): Mutation => ({ key, kind: 'safe', note: 'x it' });

describe('the guard fails on every past finding (self-test)', () => {
  const unconfirmed = (code: string, key: string, file = 'components/admin/fixture.tsx') => {
    const files = { [file]: code };
    expect(scan(files).map((s) => s.key), key).toContain(key);
    expect(run(files, [confirmed(key)]).unconfirmed.filter((u) => u.startsWith(`${key}: `)).length, key).toBeGreaterThan(0);
  };

  it('round 1: plain buttons that delete, archive, withdraw, retire or revoke', () => {
    unconfirmed(`export function A({ r }: { r: { id: string } }) {
      const change = async (label: string, send: () => Promise<unknown>) => { await send(); };
      return <button className="link-button" type="button" onClick={() => void change('x', () => api(\`/admin/payments/routing-rules/\${r.id}/delete\`, { method: 'POST' }))}>Delete</button>;
    }`, 'POST /admin/payments/routing-rules/:id/delete');
    unconfirmed(`export function A({ id, entityType }: { id: string; entityType: string }) {
      async function setDeleted(deleted: boolean) { await api(\`/admin/tables/\${entityType}/\${id}/\${deleted ? 'delete' : 'restore'}\`, { method: 'POST', body: {} }); }
      return <button className="btn" type="button" onClick={() => setDeleted(true)}>{label}</button>;
    }`, 'POST /admin/tables/:entityType/:id/delete');
    unconfirmed(`export function A({ rows }: { rows: Array<{ id: string; enabled: boolean; version: number }> }) {
      async function act(audience: string, r: { id: string; enabled: boolean; version: number }, what: 'toggle' | 'archive') {
        const base = audience === 'rule' ? '/admin/pricing/rules' : '/admin/pricing/promo-codes';
        const call = what === 'toggle' ? () => api(\`\${base}/\${r.id}\`, { method: 'PATCH', body: { enabled: !r.enabled } }) : () => api(\`\${base}/\${r.id}/archive\`, { method: 'POST', body: {} });
        await call();
      }
      return <>{rows.map((r) => <button key={r.id} type="button" onClick={() => void act('rule', r, 'archive')}>{t('admin.pricing.list.archive')}</button>)}</>;
    }`, 'POST /admin/pricing/rules/:id/archive');
    unconfirmed(`export function A({ id }: { id: string }) {
      async function post(action: string) { await api(\`/admin/pricing/cancellation-policies/\${id}/\${action}\`, { method: 'POST', body: {} }); }
      return <button className="link-button" type="button" onClick={() => void post('archive')}>Go</button>;
    }`, 'POST /admin/pricing/cancellation-policies/:id/archive');
    unconfirmed(`export function A({ id, runner }: { id: string; runner: { run: (f: () => unknown) => Promise<void> } }) {
      return <button type="button" className="btn" onClick={async () => { await runner.run(() => api(\`/admin/pricing/price-versions/\${id}/withdraw\`, { method: 'POST' })); }}>Withdraw</button>;
    }`, 'POST /admin/pricing/price-versions/:id/withdraw');
    unconfirmed(`export function A() { return <button type="button" onClick={() => api('/admin/reports/1', { method: 'DELETE' })}>Go</button>; }`, 'DELETE /admin/reports/1');
    unconfirmed(`export function A({ id }: { id: string }) { return <button type="button" onClick={() => api(\`/admin/integrations/api-keys/\${id}/revoke\`, { method: 'POST' })}>Go</button>; }`, 'POST /admin/integrations/api-keys/:id/revoke');
    // Retiring a payment account through a helper called with a value from a list: the key is the open status, which the
    // registry must classify, and which (d) refuses to call safe because retired and archived are dead ends.
    const retire = `export function A({ a, list }: { a: { id: string }; list: Array<{ to: string }> }) {
      async function changeStatus(acc: { id: string }, to: string) { await api(\`/admin/payments/provider-accounts/\${acc.id}/status\`, { method: 'POST', body: { status: to } }); }
      return <>{list.map((x) => <button key={x.to} type="button" onClick={() => void changeStatus(a, x.to)}>{x.to}</button>)}</>;
    }`;
    expect(run({ 'components/admin/f.tsx': retire }, [confirmed('POST /admin/payments/provider-accounts/:id/status {status=retired}')]).missing).toHaveLength(1);
    expect(run({ 'components/admin/f.tsx': retire }, [safe('POST /admin/payments/provider-accounts/:id/status {status=:to}')]).terminalSafe).toHaveLength(1);
  });

  it('round 2: an ActionButton without danger that ends an edition, a booking cancel, a complaint move', () => {
    const edition = `const EDITION_STATUSES = ['draft', 'announced', 'active', 'completed', 'cancelled'];
      export function A({ id }: { id: string }) {
        return <>{EDITION_STATUSES.map((s) => <ActionButton key={s} text={s} run={() => api(\`/admin/catalogue/editions/\${id}/status\`, { method: 'POST', body: { status: s } })} onDone={() => undefined} />)}</>;
      }`;
    const keys = scan({ 'components/admin/f.tsx': edition }).map((s) => s.key);
    expect(keys).toContain('POST /admin/catalogue/editions/:id/status {status=completed}');
    unconfirmed(edition, 'POST /admin/catalogue/editions/:id/status {status=completed}');
    // A danger flag that leaves `completed` out still leaves it one click away.
    unconfirmed(edition.replace('<ActionButton key={s}', "<ActionButton key={s} danger={s === 'cancelled'}"), 'POST /admin/catalogue/editions/:id/status {status=completed}');
    unconfirmed(`export function A({ id }: { id: string }) {
      async function cancel() { await api(\`/admin/bookings/\${id}/cancel\`, { method: 'POST', body: {} }); }
      return <button className="btn" type="button" onClick={() => void cancel()}>{t('admin.crm.booking.cancel')}</button>;
    }`, 'POST /admin/bookings/:id/cancel');
    const complaint = `export function A({ c, next }: { c: { id: string }; next: string[] }) {
      async function move(status: string) { await api(\`/admin/complaints/\${c.id}/status\`, { method: 'POST', body: { status } }); }
      return <>{next.map((s) => <button key={s} type="button" className="btn" onClick={() => void move(s)}>{label}</button>)}</>;
    }`;
    expect(run({ 'components/admin/f.tsx': complaint }, [safe('POST /admin/complaints/:id/status {status=:s}')]).terminalSafe).toHaveLength(1);
  });

  it('round 3: neutral helper names, labels from variables, a checkbox, a select, a form, app/admin, the old substring exemptions', () => {
    // templates-panel: change(row, a) with `a` from a list, and the archive of the revision in use.
    const templates = `export function A({ rows, channel }: { rows: Array<{ id: string; version: number }>; channel: string }) {
      async function change(row: { id: string; version: number }, action: 'activate' | 'archive') { await api(\`/admin/templates/\${channel}/\${row.id}/\${action}\`, { method: 'POST', body: { version: row.version } }); }
      return <>{rows.map((row) => (['activate', 'archive'] as const).map((a) => <button key={a} type="button" onClick={() => void change(row, a)}>{t(\`admin.templates.\${a}\`)}</button>))}</>;
    }`;
    expect(scan({ 'components/admin/f.tsx': templates }).map((s) => s.key)).toContain('POST /admin/templates/:channel/:id/archive');
    unconfirmed(templates, 'POST /admin/templates/:channel/:id/archive');
    // staff-panel: act(path, body) with the path written at the call.
    unconfirmed(`export function A({ s }: { s: { id: string } }) {
      async function act(method: 'POST' | 'PATCH', path: string, body: object) { await api(path, { method, body }); }
      return <button className="btn" type="button" onClick={() => act('POST', \`/admin/staff/\${s.id}/reset-enrolment\`, {})}>{t('admin.staff.reset')}</button>;
    }`, 'POST /admin/staff/:id/reset-enrolment');
    // integrations-panel: hookAction(w, 'rotate') through a table of calls.
    unconfirmed(`export function A({ w }: { w: { id: string } }) {
      async function hookAction(w2: { id: string }, action: 'test' | 'rotate') {
        const call = { test: () => api(\`/admin/integrations/webhooks/\${w2.id}/test\`, { method: 'POST' }), rotate: () => api(\`/admin/integrations/webhooks/\${w2.id}/rotate-secret\`, { method: 'POST' }) }[action];
        await call();
      }
      return <button className="btn" type="button" onClick={() => hookAction(w, 'rotate')}>{t('admin.integrations.rotate')}</button>;
    }`, 'POST /admin/integrations/webhooks/:id/rotate-secret');
    // A neutral `remove` passed as `onDelete` to a child that uses a plain button.
    unconfirmed(`function Row({ onDelete }: { onDelete: () => void }) { return <button type="button" onClick={onDelete}>{label}</button>; }
      export function A({ id }: { id: string }) {
        const remove = () => api(\`/admin/suppliers/\${id}\`, { method: 'DELETE' });
        return <Row onDelete={() => void remove()} />;
      }`, 'DELETE /admin/suppliers/:id');
    // Not a button at all: a checkbox, a select and a form submit.
    unconfirmed(`export function A({ base, offer }: { base: string; offer: { id: string } }) {
      return <input type="checkbox" checked onChange={() => void api(\`/admin/catalogue/packages/\${offer.id}/extras/\${offer.id}\`, { method: 'DELETE' })} />;
    }`, 'DELETE /admin/catalogue/packages/:id/extras/:id');
    unconfirmed(`export function A({ id }: { id: string }) {
      return <select onChange={() => void api(\`/admin/custom-fields/\${id}/archive\`, { method: 'POST', body: {} })}><option>x</option></select>;
    }`, 'POST /admin/custom-fields/:id/archive');
    unconfirmed(`export function A({ id }: { id: string }) {
      async function submit(e: { preventDefault: () => void }) { e.preventDefault(); await api(\`/admin/payments/payment-links/\${id}/revoke\`, { method: 'POST', body: {} }); }
      return <form onSubmit={submit}><button type="submit">Go</button></form>;
    }`, 'POST /admin/payments/payment-links/:id/revoke');
    // A page under app/admin is read too.
    unconfirmed(`export default function Page() { return <button type="button" onClick={() => api('/admin/reports/1', { method: 'DELETE' })}>Go</button>; }`, 'DELETE /admin/reports/1', 'app/admin/(panel)/fixture/page.tsx');
    // No file is exempt by a word in it any more (the old guard skipped files containing 'filter(' or 'disabled>').
    unconfirmed(`export function A({ id, draft }: { id: string; draft: number[] }) {
      const kept = draft.filter((x) => x > 0);
      return <button type="button" disabled>{kept.length}</button>/* disabled> */ && <button type="button" onClick={() => api(\`/admin/reports/\${id}\`, { method: 'DELETE' })}>Go</button>;
    }`, 'DELETE /admin/reports/:id', 'components/admin/pricing/preview-panel.tsx');
  });

  it('round 4: a client passed as a parameter, an unreadable method or spread, loose exceptions, new addresses, customer sends', () => {
    // A helper given the client: `purge(api, id)` calling `call(path, { method: 'DELETE' })`.
    const purge = `async function purge(call: typeof api, id: string) { await call(\`/admin/suppliers/\${id}\`, { method: 'DELETE' }); }
      export function A({ id }: { id: string }) { return <button type="button" onClick={() => void purge(api, id)}>{label}</button>; }`;
    unconfirmed(purge, 'DELETE /admin/suppliers/:id');
    // A fetch passed by default to a refresh helper: a request of the web app.
    const refresh = `async function refreshPages(fetchFn: typeof fetch = fetch) { await fetchFn('/admin/pricing/refresh', { method: 'POST' }); }
      export function A() { return <button type="button" onClick={() => void refreshPages()}>r</button>; }`;
    expect(scan({ 'components/admin/f.tsx': refresh }).map((x) => x.key)).toEqual(['POST web:/admin/pricing/refresh']);
    // A method that cannot be read is reported, not dropped.
    const loose = new Scanner([sourceOf('components/admin/f.tsx', `${head}export function A({ m }: { m: string }) { return <button type="button" onClick={() => api('/admin/reports/1', { method: m.toUpperCase() })}>x</button>; }`)]);
    loose.sites();
    expect(loose.problems.join(' ')).toContain('method of this request cannot be read');
    // A status inside a spread: read when it can be, marked `{...}` when it cannot, and then a status endpoint fails.
    const spread = `export function A({ id, extra }: { id: string; extra: Record<string, unknown> }) {
      const flags = { status: 'completed' };
      return <>
        <button type="button" onClick={() => api(\`/admin/catalogue/editions/\${id}/status\`, { method: 'POST', body: { ...flags, version: 1 } })}>a</button>
        <button type="button" onClick={() => api(\`/admin/catalogue/races/\${id}/status\`, { method: 'POST', body: { ...extra, version: 1 } })}>b</button>
      </>;
    }`;
    const keys = scan({ 'components/admin/f.tsx': spread }).map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['POST /admin/catalogue/editions/:id/status {status=completed}', 'POST /admin/catalogue/races/:id/status {...}']));
    expect(run({ 'components/admin/f.tsx': spread }, keys.map(safe)).malformed.some((m) => m.includes('status sent cannot be read'))).toBe(true);
    // An exception cannot hold an open value, and is reached only through the controls it names.
    const exc = (key: string, via: string[]): Mutation => ({ key, kind: 'exception', what: 'x it', why: 'its own second step, checked here', via });
    const retire = `export function A({ a, to }: { a: { id: string }; to: string }) {
      return <button type="button" onClick={() => api(\`/admin/payments/provider-accounts/\${a.id}/status\`, { method: 'POST', body: { status: to } })}>go</button>;
    }`;
    expect(run({ 'components/admin/f.tsx': retire }, [exc('POST /admin/payments/provider-accounts/:id/status {status=:to}', ['components/admin/f.tsx <button onClick>'])]).malformed.join(' ')).toContain('cannot hold an open value');
    const voidForm = `export function A({ id }: { id: string }) {
      const submit = () => api(\`/admin/payments/payments/\${id}/void\`, { method: 'POST', body: {} });
      return <><form onSubmit={() => void submit()} /><button type="button" onClick={() => void submit()}>Void</button></>;
    }`;
    const loosely = run({ 'components/admin/f.tsx': voidForm }, [exc('POST /admin/payments/payments/:id/void', ['components/admin/f.tsx <form onSubmit>'])]);
    expect(loosely.unconfirmed).toHaveLength(1);
    expect(loosely.unconfirmed[0]).toContain('<button onClick>');
    // A new webhook address, a quote sent, a payment link emailed, an approval that emails the customer, a webhook test.
    const outward = `export function A({ id }: { id: string }) { return <>
      <button type="button" onClick={() => api(\`/admin/payments/provider-accounts/\${id}/webhook-url\`, { method: 'POST', body: {} })}>a</button>
      <button type="button" onClick={() => api(\`/admin/quotes/\${id}/send\`, { method: 'POST', body: {} })}>b</button>
      <button type="button" onClick={() => api(\`/admin/payments/bookings/\${id}/payment-links\`, { method: 'POST', body: {} })}>c</button>
      <button type="button" onClick={() => api(\`/admin/bookings/\${id}/approve\`, { method: 'POST', body: {} })}>d</button>
      <button type="button" onClick={() => api(\`/admin/integrations/webhooks/\${id}/test\`, { method: 'POST' })}>e</button>
    </>; }`;
    const out = run({ 'components/admin/f.tsx': outward }, scan({ 'components/admin/f.tsx': outward }).map((x) => safe(x.key)));
    expect(out.terminalSafe).toHaveLength(5);
  });

  it('passes the same requests once they go through ConfirmButton, ConfirmDialog or ActionButton danger', () => {
    const ok = (code: string, key: string) => {
      const f = run({ 'components/admin/f.tsx': code }, [confirmed(key)]);
      expect([...f.missing, ...f.unconfirmed, ...f.stale], key).toEqual([]);
    };
    ok(`export function A({ id }: { id: string }) { return <ConfirmButton text="Revoke" onConfirm={async () => { await api(\`/admin/integrations/api-keys/\${id}/revoke\`, { method: 'POST' }); }} />; }`, 'POST /admin/integrations/api-keys/:id/revoke');
    ok(`export function A({ id }: { id: string }) {
      const [open, setOpen] = useState(false);
      const remove = () => api(\`/admin/suppliers/\${id}\`, { method: 'DELETE' });
      return <><button type="button" onClick={() => setOpen(true)}>Delete</button><ConfirmDialog open={open} title="x" confirmLabel="y" onCancel={() => setOpen(false)} onConfirm={() => void remove()}>z</ConfirmDialog></>;
    }`, 'DELETE /admin/suppliers/:id');
    ok(`export function A({ id }: { id: string }) { return <ActionButton danger text="Delete" run={() => api(\`/admin/reports/\${id}\`, { method: 'DELETE' })} onDone={() => undefined} />; }`, 'DELETE /admin/reports/:id');
  });

  it('(a) and (b): a new request fails until it is classified, and a removed one fails until its entry goes', () => {
    const f = run({ 'components/admin/f.tsx': `export function A() { return <button type="button" onClick={() => api('/admin/reports', { method: 'POST', body: {} })}>New</button>; }` }, [safe('POST /admin/roles')]);
    expect(f.missing).toHaveLength(1);
    expect(f.stale).toEqual(['POST /admin/roles']);
  });

  it('(d): a DELETE, a one-way verb and a move into a dead end cannot be safe', () => {
    const f = run({
      'components/admin/f.tsx': `export function A({ id }: { id: string }) { return <>
        <button type="button" onClick={() => api(\`/admin/reports/\${id}\`, { method: 'DELETE' })}>a</button>
        <button type="button" onClick={() => api(\`/admin/templates/custom/\${id}/archive\`, { method: 'POST', body: {} })}>b</button>
        <button type="button" onClick={() => api(\`/admin/catalogue/editions/\${id}/status\`, { method: 'POST', body: { status: 'completed' } })}>c</button>
        <button type="button" onClick={() => api(\`/admin/bookings/\${id}/decline\`, { method: 'POST', body: {} })}>d</button>
      </>; }`,
    }, ['DELETE /admin/reports/:id', 'POST /admin/templates/custom/:id/archive', 'POST /admin/catalogue/editions/:id/status {status=completed}', 'POST /admin/bookings/:id/decline'].map(safe));
    expect(f.terminalSafe).toHaveLength(4);
    // An archive that the API can undo (custom fields have a restore route) may be safe.
    const undone = run({ 'components/admin/f.tsx': `export function A({ id }: { id: string }) { return <button type="button" onClick={() => api(\`/admin/custom-fields/\${id}/archive\`, { method: 'POST', body: {} })}>a</button>; }` }, [safe('POST /admin/custom-fields/:id/archive')]);
    expect(undone.terminalSafe).toEqual([]);
  });
});

describe('follow-ups of the 19.1 review (19.fix-3)', () => {
  const problemsOf = (code: string): string => {
    const sc = new Scanner([sourceOf('components/admin/f.tsx', head + code)]);
    sc.sites();
    return sc.problems.join(' | ');
  };
  const keysOf = (code: string) => scan({ 'components/admin/f.tsx': code }).map((x) => x.key);
  const btn = (call: string) => `<button type="button" onClick={() => void ${call}}>x</button>`;

  it('scanner: options with a spread are resolved, or reported when no method is written', () => {
    const del = `const DEL = { method: 'DELETE' } as const;
export function A({ id }: { id: string }) { return ${btn('api(`/admin/suppliers/${id}`, { ...DEL })')}; }`;
    expect(keysOf(del)).toEqual(['DELETE /admin/suppliers/:id']);
    expect(problemsOf(del)).toBe('');
    const open = `export function A({ id, opts }: { id: string; opts: { method: string } }) { return ${btn('api(`/admin/suppliers/${id}`, { ...opts })')}; }`;
    expect(problemsOf(open)).toContain('spread that cannot be read');
    // A method written next to an unreadable spread is read all the same.
    const named = `export function A({ id, opts }: { id: string; opts: object }) { return ${btn("api(`/admin/suppliers/${id}`, { ...opts, method: 'DELETE' })")}; }`;
    expect(keysOf(named)).toEqual(['DELETE /admin/suppliers/:id']);
    expect(problemsOf(named)).toBe('');
  });

  it('scanner: a helper typed `typeof api` with its options held in a variable is a client', () => {
    const code = `async function purge(call: typeof api, id: string) { const o = { method: 'DELETE' }; await call(\`/admin/suppliers/\${id}\`, o); }
      export function A({ id }: { id: string }) { return ${btn('purge(api, id)')}; }`;
    expect(keysOf(code)).toEqual(['DELETE /admin/suppliers/:id']);
    expect(problemsOf(code)).toBe('');
    unconfirmedKey(code, 'DELETE /admin/suppliers/:id');
    // Options held in a variable that is not a constant object are reported, not read as GET.
    const loose = `async function purge(call: typeof api, id: string, o: RequestInit) { await call(\`/admin/suppliers/\${id}\`, o); }\nexport function A() { return null; }`;
    expect(problemsOf(loose)).toContain('options are not written out');
  });

  it('scanner: a Request object is reported', () => {
    expect(problemsOf(`export function A() { return ${btn("fetch(new Request('/api/admin/reports/1', { method: 'DELETE' }))")}; }`)).toContain('Request object');
  });

  it('scanner: a client taken from `deps.send ?? fetch` is read, and options that are not literal are reported', () => {
    const lit = `export function A({ deps }: { deps: { send?: typeof fetch } }) { const send = deps.send ?? fetch; return ${btn("send('/api/admin/reports/1', { method: 'DELETE' })")}; }`;
    expect(keysOf(lit)).toEqual(['DELETE /admin/reports/1']);
    const init = `export function A({ deps, init }: { deps: { send?: typeof fetch }; init: RequestInit }) { const send = deps.send ?? fetch; return ${btn("send('/api/admin/reports/1', init)")}; }`;
    expect(problemsOf(init)).toContain('options are not written out');
  });

  const unconfirmedKey = (code: string, key: string) => {
    const f = run({ 'components/admin/f.tsx': code }, [confirmed(key)]);
    expect(f.unconfirmed.length, key).toBeGreaterThan(0);
  };

  it('exceptions: `via` names the exact control, so a second control in the same file fails', () => {
    const exc = (via: string): Mutation => ({ key: 'POST /admin/payments/payments/:id/void', kind: 'exception', what: 'x it', why: 'its own second step, checked here', via: [via] });
    const file = (second: string) => `export function A({ id }: { id: string }) {
      const submit = () => api(\`/admin/payments/payments/\${id}/void\`, { method: 'POST', body: {} });
      return <><form data-mutation="void-form" onSubmit={() => void submit()} />${second}</>;
    }`;
    const via = 'components/admin/f.tsx <form onSubmit> #void-form';
    const ok = run({ 'components/admin/f.tsx': file('') }, [exc(via)]);
    expect([...ok.unconfirmed, ...ok.stale, ...ok.malformed.filter((m) => !m.includes('no such route'))]).toEqual([]);
    // Another form of the same kind, without the id, or with another one: not the named control.
    for (const second of ['<form onSubmit={() => void submit()} />', '<form data-mutation="other" onSubmit={() => void submit()} />']) {
      const f = run({ 'components/admin/f.tsx': file(second) }, [exc(via)]);
      expect(f.unconfirmed, second).toHaveLength(1);
      expect(f.unconfirmed[0]).toContain('does not name');
    }
    // A button with the same id is another control, and the id cannot be used twice.
    const twice = new Scanner([sourceOf('components/admin/f.tsx', `${head}export function A() { return <><form data-mutation="same" /><button data-mutation="same" /></>; }`)]);
    twice.sites();
    expect(twice.problems.join(' ')).toContain('already used');
    // A `via` without an id names no control; an id that no control carries any more is stale.
    expect(run({ 'components/admin/f.tsx': file('') }, [exc('components/admin/f.tsx <form onSubmit>')]).malformed.join(' ')).toContain('names no control');
    expect(run({ 'components/admin/f.tsx': file('') }, [exc('components/admin/f.tsx <form onSubmit> #gone')]).stale.join(' ')).toContain('no control');
  });

  it('every exception of the registry pins its controls by id', () => {
    for (const m of MUTATIONS) if (m.kind === 'exception') for (const v of m.via) expect(v, m.key).toMatch(/ #[\w-]+$/);
  });

  it('messages: the proof is the send call in the handler, and a new sending method fails until it is classified', () => {
    expect(messageFindings()).toEqual([]);
    const sf = ts.createSourceFile('x.ts', 'class S { async a() { await this.mail.enqueue({}); } b() { return this.deliveries.insertDelivery(1); } }', ts.ScriptTarget.Latest, true);
    expect(sendsIn(sf)).toEqual([{ handler: 'a', call: 'mail.enqueue' }, { handler: 'b', call: 'deliveries.insertDelivery' }]);
    // A listed send that goes, a MESSAGES proof that no longer holds, and a send nobody listed.
    expect(messageFindings(SEND_SITES.filter((x) => x.handler !== 'subscribe')).join(' ')).toContain('alerts.service.ts#subscribe: queues an email');
    expect(messageFindings(SEND_SITES, MESSAGES.map((m) => ({ ...m, send: 'mail.sendNow' }))).join(' ')).toContain('no longer calls mail.sendNow');
    expect(messageFindings([...SEND_SITES, { file: 'apps/api/src/modules/crm/quote.service.ts', handler: 'ghost', reason: 'A reason long enough to count as one.' }]).join(' ')).toContain('ghost: listed in SEND_SITES but no longer sends');
    expect(messageFindings(SEND_SITES.map((x) => (x.handler === 'runOne' ? { ...x, reason: 'short' } : x))).join(' ')).toContain('say who receives it');
  });

  it('publish prices: Enter in a field of the form does not publish; a button keeps its own Enter', () => {
    const press = (key: string, tag: string) => { let stopped = false; noEnterSubmit({ key, target: { tagName: tag } as unknown as EventTarget, preventDefault: () => { stopped = true; } }); return stopped; };
    expect(press('Enter', 'INPUT')).toBe(true);
    expect(press('Enter', 'BUTTON')).toBe(false);
    expect(press('a', 'INPUT')).toBe(false);
    const src = readFileSync(join(__dirname, '..', 'pricing', 'publish-panel.tsx'), 'utf8');
    expect(src).toMatch(/<form [^>]*onKeyDown=\{noEnterSubmit\}/);
  });
});
