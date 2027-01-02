// Test support for the mutation registry (task 19.1, round 4). Not imported by the app.
//
// Compares what the code sends (mutations.scan.ts) with what the registry says (mutations.registry.ts), and the registry
// with what the API declares: its routes, its status tables and the moves that cannot be undone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import type { MutationSite } from './mutations.scan';
import type { Mutation } from './mutations.registry';

const REPO = resolve(__dirname, '..', '..', '..', '..', '..', '..');
// Task 22.9: `check` runs once per case of the self-test, and the repository does not change during a run, so each file of
// the API is read and parsed once. Parsing them again on every call took seconds, past the 5 s limit of a test on a busy machine.
const once = <T>(compute: (key: string) => T): ((key: string) => T) => {
  const done = new Map<string, T>();
  return (key) => {
    let v = done.get(key);
    if (v === undefined) done.set(key, (v = compute(key)));
    return v;
  };
};
const read = once((rel: string): ts.SourceFile => ts.createSourceFile(rel, readFileSync(join(REPO, rel), 'utf8'), ts.ScriptTarget.Latest, true));

// ---- What the API declares ----

const declaration = (sf: ts.SourceFile, name: string): ts.Expression => {
  for (const s of sf.statements) {
    if (!ts.isVariableStatement(s)) continue;
    for (const d of s.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || d.name.text !== name || !d.initializer) continue;
      let e: ts.Expression = d.initializer;
      while (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
      return e;
    }
  }
  throw new Error(`${sf.fileName}: ${name} not found`);
};
const strings = (e: ts.Expression): string[] => (ts.isArrayLiteralExpression(e) ? e.elements.filter(ts.isStringLiteral).map((x) => x.text) : []);
const keyOf = (n: ts.PropertyName): string => (ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : n.getText());

/** `{ from: ['to', ...] }` as written in the API (catalogue, complaints, supplier costs). */
export function tableOf(file: string, name: string): Map<string, string[]> {
  const e = declaration(read(file), name);
  if (!ts.isObjectLiteralExpression(e)) throw new Error(`${file}: ${name} is not an object`);
  return new Map(e.properties.filter(ts.isPropertyAssignment).map((p) => [keyOf(p.name), strings(p.initializer)]));
}

/** `[['from', 'to'], ...]` (payment accounts). */
export function pairsOf(file: string, name: string): Map<string, string[]> {
  const e = declaration(read(file), name);
  const out = new Map<string, string[]>();
  if (!ts.isArrayLiteralExpression(e)) throw new Error(`${file}: ${name} is not an array`);
  for (const p of e.elements) {
    const [a, b] = strings(p);
    if (!a || !b) continue;
    out.set(a, [...(out.get(a) ?? []), b]);
    if (!out.has(b)) out.set(b, []);
  }
  return out;
}

/**
 * Statuses that can never come back: no move leaves them, or every move out leads into one of them (an account that is
 * retired can only be archived).
 */
export function deadEnds(table: Map<string, string[]>): Set<string> {
  const all = new Set([...table.keys(), ...[...table.values()].flat()]);
  const dead = new Set([...all].filter((s) => (table.get(s) ?? []).length === 0));
  for (let changed = true; changed;) {
    changed = false;
    for (const s of all) {
      const next = table.get(s) ?? [];
      if (!dead.has(s) && next.length > 0 && next.every((x) => dead.has(x))) { dead.add(s); changed = true; }
    }
  }
  return dead;
}

const BOOKINGS = 'apps/api/src/modules/bookings/state-machine.ts';
/** The booking events the panel's routes may ask for, and where each takes a booking. Money events are not the panel's. */
export function bookingEvents(): { staff: string[]; table: Map<string, Map<string, string>> } {
  const sf = read(BOOKINGS);
  const alias = sf.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === 'StaffBookingEvent');
  if (!alias || !ts.isUnionTypeNode(alias.type)) throw new Error('StaffBookingEvent not found');
  const staff = alias.type.types.map((x) => (ts.isLiteralTypeNode(x) && ts.isStringLiteral(x.literal) ? x.literal.text : '')).filter(Boolean);
  const e = declaration(sf, 'BOOKING_EVENT_TABLE');
  const table = new Map<string, Map<string, string>>();
  if (ts.isObjectLiteralExpression(e)) {
    for (const p of e.properties.filter(ts.isPropertyAssignment)) {
      const moves = new Map<string, string>();
      if (ts.isObjectLiteralExpression(p.initializer)) for (const m of p.initializer.properties.filter(ts.isPropertyAssignment)) if (ts.isStringLiteral(m.initializer)) moves.set(keyOf(m.name), m.initializer.text);
      table.set(keyOf(p.name), moves);
    }
  }
  return { staff, table };
}

/** A booking status that no move of the panel can leave. */
export function bookingDeadEnds(): Set<string> {
  const { staff, table } = bookingEvents();
  const all = new Set([...table.values()].flatMap((m) => [...m.keys(), ...m.values()]));
  const leaves = new Set(staff.flatMap((ev) => [...(table.get(ev)?.keys() ?? [])]));
  return new Set([...all].filter((s) => !leaves.has(s)));
}

/** The status endpoints of the panel and the API table each one follows. */
export const STATUS_TABLES: ReadonlyArray<{ path: RegExp; source: string; table: () => Map<string, string[]> }> = [
  { path: /^\/admin\/catalogue\/editions\/[^/]+\/status$/, source: 'apps/api/src/modules/catalogue/transitions.ts EDITION_TRANSITIONS', table: () => tableOf('apps/api/src/modules/catalogue/transitions.ts', 'EDITION_TRANSITIONS') },
  { path: /^\/admin\/catalogue\/races\/[^/]+\/status$/, source: 'apps/api/src/modules/catalogue/transitions.ts RACE_TRANSITIONS', table: () => tableOf('apps/api/src/modules/catalogue/transitions.ts', 'RACE_TRANSITIONS') },
  { path: /^\/admin\/catalogue\/packages\/[^/]+\/sale-status$/, source: 'apps/api/src/modules/catalogue/transitions.ts SALE_TRANSITIONS', table: () => tableOf('apps/api/src/modules/catalogue/transitions.ts', 'SALE_TRANSITIONS') },
  { path: /^\/admin\/complaints\/[^/]+\/status$/, source: 'packages/shared/src/schemas/complaints.ts COMPLAINT_TRANSITIONS', table: () => tableOf('packages/shared/src/schemas/complaints.ts', 'COMPLAINT_TRANSITIONS') },
  { path: /^\/admin\/suppliers\/costs\/[^/]+\/status$/, source: 'apps/api/src/modules/suppliers/cost.service.ts COST_TRANSITIONS', table: () => tableOf('apps/api/src/modules/suppliers/cost.service.ts', 'COST_TRANSITIONS') },
  { path: /^\/admin\/payments\/provider-accounts\/[^/]+\/status$/, source: 'apps/api/src/modules/payments/core/account-rules.ts PROVIDER_ACCOUNT_STATUS_PAIRS', table: () => pairsOf('apps/api/src/modules/payments/core/account-rules.ts', 'PROVIDER_ACCOUNT_STATUS_PAIRS') },
];
/** Status endpoints with no table in the API, and why none is needed. */
export const TWO_WAY_STATUS: ReadonlyArray<{ path: RegExp; why: string }> = [
  { path: /^\/admin\/content\/[^/]+\/[^/]+\/status$/, why: 'content is draft or published, and each undoes the other' },
];

/**
 * Verbs of a one-way action: the last literal segment of the path. Such a request is never `safe` unless the API has the
 * route that undoes it (archive and restore, disable and enable).
 */
export const ONE_WAY = ['archive', 'revoke', 'revoke-others', 'withdraw', 'void', 'erasure', 'release', 'takedown', 'cancel', 'cancel-manual', 'decline', 'reset-enrolment', 'rotate-secret', 'webhook-url', 'delete', 'disable', 'evidence-submitted'] as const;
const UNDO: Record<string, string[]> = { archive: ['restore', 'unarchive'], disable: ['enable'], delete: ['restore'] };

/** Every route of the API: `METHOD /path` with each parameter as `:`. */
export function apiRoutes(): Set<string> {
  const out = new Set<string>();
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(n) && !/\.(spec|test)\.ts$/.test(n) ? [p] : [];
  });
  const arg = (d: ts.Decorator): string | null => {
    if (!ts.isCallExpression(d.expression)) return null;
    const a = d.expression.arguments[0];
    return a === undefined ? '' : ts.isStringLiteral(a) ? a.text : null;
  };
  const name = (d: ts.Decorator): string => (ts.isCallExpression(d.expression) ? d.expression.expression.getText() : '');
  for (const f of files(join(REPO, 'apps/api/src'))) {
    const text = readFileSync(f, 'utf8');
    if (!text.includes('@Controller')) continue;
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node): void => {
      if (ts.isClassDeclaration(n)) {
        const c = (ts.getDecorators(n) ?? []).find((d) => name(d) === 'Controller');
        const prefix = c ? arg(c) : null;
        if (prefix !== null) {
          for (const m of n.members) {
            for (const d of ts.canHaveDecorators(m) ? ts.getDecorators(m) ?? [] : []) {
              const verb = name(d);
              if (!['Get', 'Post', 'Put', 'Patch', 'Delete'].includes(verb)) continue;
              const sub = arg(d);
              if (sub === null) continue;
              const path = `/${[prefix, sub].filter(Boolean).join('/')}`.replace(/\/+/g, '/').replace(/\/$/, '');
              out.add(`${verb.toUpperCase()} ${path.split('/').map((s) => (s.startsWith(':') ? ':' : s)).join('/')}`);
            }
          }
        }
      }
      n.forEachChild(visit);
    };
    visit(sf);
  }
  return out;
}

/**
 * Requests that send an email or a message to a customer or a third party. Never `safe`: confirmed, or an exception with
 * its own review step. The proof is the send itself: `method` of the class in `file` must contain the call `send` (read
 * from the code, not from a word in the file).
 */
export const MESSAGES: ReadonlyArray<{ method: string; path: RegExp; file: string; handler: string; send: string; what: string }> = [
  { method: 'POST', path: /^\/admin\/quotes\/[^/]+\/send$/, file: 'apps/api/src/modules/crm/quote.service.ts', handler: 'send', send: 'mail.enqueue', what: 'emails the quote to the customer' },
  { method: 'POST', path: /^\/admin\/payments\/bookings\/[^/]+\/payment-links$/, file: 'apps/api/src/modules/payments/core/payment-links.service.ts', handler: 'send', send: 'mail.enqueue', what: 'emails a payment link to the customer and revokes the active one' },
  { method: 'POST', path: /^\/admin\/integrations\/webhooks\/[^/]+\/test$/, file: 'apps/api/src/platform/integrations/webhooks.service.ts', handler: 'test', send: 'deliveries.insertDelivery', what: "sends a test event to the webhook's address" },
];

/**
 * Every place in the API that queues an email (`mail.enqueue`) or a webhook delivery (`insertDelivery`), and why it is not
 * a panel request that needs a confirmation: either it is a MESSAGES entry (`'MESSAGES'`), or the reason says who receives
 * it and what starts it. A new sending method fails the check until it is listed here, so a new endpoint that emails
 * someone cannot be added unnoticed. (It does not follow a route down to the method: the controllers reach these methods
 * through other services, so the guard stops at the send itself.)
 */
export const SEND_SITES: ReadonlyArray<{ file: string; handler: string; reason: 'MESSAGES' | string }> = [
  { file: 'apps/api/src/modules/alerts/alerts.service.ts', handler: 'notifyOpen', reason: 'Alert subscribers are told when a race opens, from an event consumer; each subscribed to it themselves (public form).' },
  { file: 'apps/api/src/modules/alerts/alerts.service.ts', handler: 'subscribe', reason: 'The public alert form: sends a confirmation to the address its visitor typed; no panel request.' },
  { file: 'apps/api/src/modules/automations/actions.ts', handler: 'definitions', reason: 'Sent only when an automation rule runs; switching a rule on is the guarded step (POST /admin/automations/:id/enable) and a test run only simulates.' },
  { file: 'apps/api/src/modules/crm/emails.ts', handler: 'onBookingEvent', reason: 'Booking emails to the customer, sent on the states of BOOKING_MAIL_STATES; the requests that move a booking there are found by rule (d).' },
  { file: 'apps/api/src/modules/crm/quote.service.ts', handler: 'send', reason: 'MESSAGES' },
  { file: 'apps/api/src/modules/payments/core/payment-links.service.ts', handler: 'openForReminder', reason: 'A payment reminder queued by the reminder job for the booking’s own customer; no panel request.' },
  { file: 'apps/api/src/modules/payments/core/payment-links.service.ts', handler: 'send', reason: 'MESSAGES' },
  { file: 'apps/api/src/modules/reports/scheduler.ts', handler: 'runOne', reason: 'A scheduled report to the staff recipients saved on the report (active staff only); no customer or third party.' },
  { file: 'apps/api/src/modules/templates/test-send.ts', handler: 'send', reason: "A template test to the signed-in staff member's own address only; no customer or third party." },
  { file: 'apps/api/src/modules/waitlist/waitlist.service.ts', handler: 'offerIn', reason: 'Offers a freed place to the next customer on the waiting list (promoteIn, after a booking is cancelled, declined or amended): a consequence of requests that are confirmed or previewed in the registry.' },
  { file: 'apps/api/src/platform/auth/customer-auth.service.ts', handler: 'requestLink', reason: "A sign-in link to the address its owner typed on the public page; no panel request." },
  { file: 'apps/api/src/platform/auth/customer-notices.ts', handler: 'queueNotice', reason: "Security notices to the customer about their own sign-in settings, made by that customer; no panel request." },
  { file: 'apps/api/src/platform/auth/customer-step-up.service.ts', handler: 'sendEmailCode', reason: "A code to the signed-in customer's own address; no panel request." },
  { file: 'apps/api/src/platform/monitor/monitor-alert.service.ts', handler: 'run', reason: 'The hourly job tells the active owners (staff) that the system monitor needs attention; no panel request, no customer.' },
  { file: 'apps/api/src/platform/integrations/webhook-delivery.service.ts', handler: 'fanOut', reason: 'Domain events go to the webhooks the team created (creating one is a registry entry); no request of its own.' },
  { file: 'apps/api/src/platform/integrations/webhooks.service.ts', handler: 'test', reason: 'MESSAGES' },
];

/** The sends in an API file: the method (or function) that holds each call of `mail.enqueue` or `insertDelivery`. */
export function sendsIn(sf: ts.SourceFile): Array<{ handler: string; call: string }> {
  const out: Array<{ handler: string; call: string }> = [];
  const nameOf = (n: ts.Node): string | null => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if ((ts.isMethodDeclaration(p) || ts.isFunctionDeclaration(p)) && p.name) return p.name.getText();
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer && (ts.isArrowFunction(p.initializer) || ts.isFunctionExpression(p.initializer))) return p.name.text;
    }
    return null;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText();
      if (/(^|\.)mail\.enqueue$/.test(callee) || /(^|\.)insertDelivery$/.test(callee)) {
        const call = /(^|\.)mail\.enqueue$/.test(callee) ? 'mail.enqueue' : callee.replace(/^this\./, '');
        // The definition of insertDelivery itself is a method, not a call.
        out.push({ handler: nameOf(n) ?? '(top level)', call });
      }
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return out;
}

/** Every file under `root` that queues an email or a webhook delivery, with the methods that do. */
const queuedSends = once((root: string): Map<string, Array<{ handler: string; call: string }>> => {
  const files = new Map<string, Array<{ handler: string; call: string }>>();
  const dir = (d: string): string[] => readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? dir(p) : /\.ts$/.test(n) && !/\.(spec|test)\.ts$/.test(n) ? [p] : [];
  });
  for (const f of dir(join(REPO, root))) {
    const text = readFileSync(f, 'utf8');
    if (!/mail\.enqueue|insertDelivery/.test(text)) continue;
    const rel = f.slice(REPO.length + 1);
    const sends = sendsIn(ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true));
    if (sends.length) files.set(rel, sends);
  }
  return files;
});

/** What is wrong with MESSAGES and SEND_SITES: a proof that no longer holds, or a send nobody has classified. */
export function messageFindings(sendSites: typeof SEND_SITES = SEND_SITES, messages: typeof MESSAGES = MESSAGES): string[] {
  const out: string[] = [];
  const files = queuedSends('apps/api/src');
  const found = new Set([...files].flatMap(([file, s]) => s.map((x) => `${file}#${x.handler}`)));
  const listed = new Set(sendSites.map((x) => `${x.file}#${x.handler}`));
  for (const k of found) if (!listed.has(k)) out.push(`${k}: queues an email or a webhook delivery and is not in SEND_SITES; say whom it reaches (MESSAGES if a panel request sends it)`);
  for (const k of listed) if (!found.has(k)) out.push(`${k}: listed in SEND_SITES but no longer sends`);
  for (const x of sendSites) {
    if (x.reason !== 'MESSAGES' && x.reason.trim().length < 30) out.push(`${x.file}#${x.handler}: say who receives it and what starts it`);
    if (x.reason === 'MESSAGES' && !messages.some((m) => m.file === x.file && m.handler === x.handler)) out.push(`${x.file}#${x.handler}: marked MESSAGES but has no MESSAGES entry`);
  }
  for (const m of messages) {
    const has = (files.get(m.file) ?? []).some((x) => x.handler === m.handler && x.call === m.send);
    if (!has) out.push(`MESSAGES: ${m.file} method ${m.handler} no longer calls ${m.send}; check what ${m.path} does`);
    if (!sendSites.some((x) => x.file === m.file && x.handler === m.handler && x.reason === 'MESSAGES')) out.push(`MESSAGES: ${m.file}#${m.handler} is not marked MESSAGES in SEND_SITES`);
  }
  return out;
}

/** The booking states the API emails the customer about (crm/emails.ts BOOKING_MAIL_STATES). */
export function bookingMailStates(): string[] {
  return strings(declaration(read('apps/api/src/modules/crm/emails.ts'), 'BOOKING_MAIL_STATES'));
}

// ---- Keys ----

export interface Key { method: string; path: string; body: Map<string, string>; web: boolean; spread: boolean }
export function parseKey(key: string): Key {
  const [method, rest] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)];
  const brace = rest.indexOf(' {');
  const pathPart = brace >= 0 ? rest.slice(0, brace) : rest;
  const body = new Map<string, string>();
  for (const m of (brace >= 0 ? rest.slice(brace + 1) : '').matchAll(/\{(\w+)=([^}]*)\}/g)) body.set(m[1]!, m[2]!);
  return { method, path: pathPart.replace(/^web:/, ''), body, web: pathPart.startsWith('web:'), spread: rest.includes('{...}') };
}

/** The values a discriminator can take: a literal, `:s!a|b` (anything but a and b) or `:s` (anything). */
const valuesOf = (v: string, all: Iterable<string>): string[] => {
  if (!v.startsWith(':')) return [v];
  const not = v.includes('!') ? v.slice(v.indexOf('!') + 1).split('|') : [];
  return [...all].filter((s) => !not.includes(s));
};

const routeMatches = (route: string, k: Key): boolean => {
  const [m, p] = [route.slice(0, route.indexOf(' ')), route.slice(route.indexOf(' ') + 1)];
  if (m !== k.method) return false;
  const a = p.split('/');
  const b = k.path.split('/');
  return a.length === b.length && a.every((s, i) => s === ':' || s === b[i] || b[i]!.startsWith(':'));
};

// ---- The check ----

export interface Findings {
  /** (a) A request in the code that the registry does not classify. */
  missing: string[];
  /** (b) A registry entry that no code sends any more. */
  stale: string[];
  /** (c) A `confirmed` request that some click reaches without the kit's confirmation, or an exception reached by a control it does not name. */
  unconfirmed: string[];
  /** (d) A request the API makes final (a DELETE, a move into a dead end, a one-way verb) classified as `safe`. */
  terminalSafe: string[];
  /** An exception without a reason, a status endpoint with no table, a key that matches no API route, a duplicate. */
  malformed: string[];
  /** What (d) found final or outward about each registry key, exceptions included: shown in the generated table. */
  finality: Map<string, string[]>;
}

export function check(sites: readonly MutationSite[], registry: readonly Mutation[], routes: Set<string> = apiRoutes()): Findings {
  const f: Findings = { missing: [], stale: [], unconfirmed: [], terminalSafe: [], malformed: [], finality: new Map() };
  const byKey = new Map<string, Mutation>();
  for (const m of registry) {
    if (byKey.has(m.key)) f.malformed.push(`${m.key}: listed twice`);
    byKey.set(m.key, m);
    if (m.kind === 'exception' && m.why.trim().length < 20) f.malformed.push(`${m.key}: an exception needs its reason`);
    // An exception names one exact request: no open value in it (`{status=:to}` would let any future status through).
    if (m.kind === 'exception' && /\{\w+=:/.test(m.key)) f.malformed.push(`${m.key}: an exception cannot hold an open value; name each value`);
    if (m.kind === 'exception' && (m.via ?? []).length === 0) f.malformed.push(`${m.key}: an exception must name the controls that send it`);
    // Each control is named by its own `data-mutation` id, not by its kind: another button or form in the file cannot take its place.
    if (m.kind === 'exception') for (const v of m.via) if (!/ #[\w-]+$/.test(v)) f.malformed.push(`${m.key}: "${v}" names no control; add its data-mutation id (\`file <tag attribute> #id\`)`);
    if ((m.kind === 'safe' ? m.note : m.what).trim().length < 3) f.malformed.push(`${m.key}: say what it does`);
  }
  const sent = new Set(sites.map((s) => s.key));
  for (const s of sites) if (!byKey.has(s.key)) f.missing.push(`${s.key} (${s.file}:${s.line}, from ${s.from})`);
  for (const m of registry) if (!sent.has(m.key)) f.stale.push(m.key);
  // A control named by an exception that no longer sends its request (the id moved or went).
  for (const m of registry) if (m.kind === 'exception') for (const v of m.via) if (sent.has(m.key) && !sites.some((s) => s.key === m.key && s.via === v)) f.stale.push(`${m.key}: no control ${v} sends it any more`);
  for (const s of sites) {
    const m = byKey.get(s.key);
    if (m?.kind === 'confirmed' && s.reach !== 'confirmed') f.unconfirmed.push(`${s.key}: ${s.file}:${s.line}, reached without confirmation from ${s.from}`);
    // An exception is reached only through the controls it names (its own second step), or through the kit's dialog.
    if (m?.kind === 'exception' && s.reach !== 'confirmed' && !m.via.includes(s.via)) f.unconfirmed.push(`${s.key}: ${s.file}:${s.line}, reached from ${s.via} (${s.from}), which the exception does not name`);
  }

  const tables = STATUS_TABLES.map((t) => ({ ...t, data: t.table() }));
  const booking = bookingEvents();
  const bookingDead = bookingDeadEnds();
  const mailStates = bookingMailStates();
  f.malformed.push(...messageFindings());
  for (const m of registry) {
    const k = parseKey(m.key);
    if (k.path.startsWith(':')) f.malformed.push(`${m.key}: the path cannot be read from the code`);
    else if (!k.web) {
      const matching = [...routes].filter((r) => routeMatches(r, k));
      if (matching.length === 0) f.malformed.push(`${m.key}: no such route in the API`);
      // A hole where the API has a fixed word (`/:id/${action}` against `/:id/archive`): the action cannot be told.
      else if (/\/:[^/]*$/.test(k.path) && !matching.some((r) => r.endsWith('/:'))) f.malformed.push(`${m.key}: the action at the end of the path cannot be read: pass it as written text`);
    }
    const why: string[] = [];
    if (k.method === 'DELETE') why.push('a DELETE');
    const last = k.path.split('/').filter((x) => x && !x.startsWith(':')).pop() ?? '';
    if ((ONE_WAY as readonly string[]).includes(last)) {
      const base = k.path.slice(0, k.path.lastIndexOf('/'));
      const undone = (UNDO[last] ?? []).some((u) => [...routes].some((r) => routeMatches(r, { ...k, method: 'POST', path: `${base}/${u}` })));
      if (!undone) why.push(`"${last}" cannot be undone in the API`);
    }
    if (/\/(status|sale-status)$/.test(k.path)) {
      const t = tables.find((x) => x.path.test(k.path.replace(/:[^/]+/g, 'x')));
      if (!t && !TWO_WAY_STATUS.some((x) => x.path.test(k.path.replace(/:[^/]+/g, 'x')))) f.malformed.push(`${m.key}: a status endpoint with no table in STATUS_TABLES`);
      const status = k.body.get('status');
      if (t && status === undefined) f.malformed.push(`${m.key}: the status sent cannot be read`);
      if (t && status !== undefined) {
        const dead = deadEnds(t.data);
        const into = valuesOf(status, new Set([...t.data.keys(), ...[...t.data.values()].flat()])).filter((s) => dead.has(s));
        if (into.length) why.push(`may move into ${into.join(', ')}, which ${t.source} never leaves`);
      }
    }
    const ev = /^\/admin\/bookings\/[^/]+\/(\w+)$/.exec(k.path)?.[1];
    if (ev && booking.staff.includes(ev)) {
      const into = [...(booking.table.get(ev)?.values() ?? [])].filter((s) => bookingDead.has(s));
      if (into.length) why.push(`moves a booking into ${[...new Set(into)].join(', ')}, which no move of the panel leaves`);
      const mailed = [...new Set([...(booking.table.get(ev)?.values() ?? [])])].filter((s) => mailStates.includes(s));
      if (mailed.length) why.push(`emails the customer (${mailed.join(', ')})`);
    }
    for (const msg of MESSAGES) if (msg.method === k.method && msg.path.test(k.path)) why.push(msg.what);
    if (why.length && m.kind === 'safe') f.terminalSafe.push(`${m.key}: ${why.join('; ')}`);
    f.finality.set(m.key, why);
  }
  return f;
}
