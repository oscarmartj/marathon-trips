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
const read = (rel: string): ts.SourceFile => ts.createSourceFile(rel, readFileSync(join(REPO, rel), 'utf8'), ts.ScriptTarget.Latest, true);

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
 * Requests that send an email or a message to a customer or a third party, with where the API says so. Never `safe`:
 * confirmed, or an exception with its own review step.
 */
export const MESSAGES: ReadonlyArray<{ method: string; path: RegExp; file: string; evidence: string; what: string }> = [
  { method: 'POST', path: /^\/admin\/quotes\/[^/]+\/send$/, file: 'apps/api/src/modules/crm/quote.service.ts', evidence: 'QUOTE_SENT_TEMPLATE', what: 'emails the quote to the customer' },
  { method: 'POST', path: /^\/admin\/payments\/bookings\/[^/]+\/payment-links$/, file: 'apps/api/src/modules/payments/core/payment-links.service.ts', evidence: 'any active link of the booking is revoked in the same transaction', what: 'emails a payment link to the customer and revokes the active one' },
  { method: 'POST', path: /^\/admin\/integrations\/webhooks\/[^/]+\/test$/, file: 'apps/api/src/platform/integrations/webhooks.service.ts', evidence: 'async test(', what: "sends a test event to the webhook's address" },
];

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
    if ((m.kind === 'safe' ? m.note : m.what).trim().length < 3) f.malformed.push(`${m.key}: say what it does`);
  }
  const sent = new Set(sites.map((s) => s.key));
  for (const s of sites) if (!byKey.has(s.key)) f.missing.push(`${s.key} (${s.file}:${s.line}, from ${s.from})`);
  for (const m of registry) if (!sent.has(m.key)) f.stale.push(m.key);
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
  for (const msg of MESSAGES) if (!readFileSync(join(REPO, msg.file), 'utf8').includes(msg.evidence)) f.malformed.push(`MESSAGES: ${msg.file} no longer says "${msg.evidence}"; check what ${msg.path} does`);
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
