// Some tables keep the rows a change replaced and mark them with the version that replaced them. A reader that does not
// filter them counts a room, a guest or an extra once per change. This finds the reads in the source that do not filter.
import ts from 'typescript';

/** How the rows in force are picked out, per model. A model with a `…InVersion` marker and no entry here fails the test. */
export const IN_FORCE: Record<string, { key: string; value: RegExp; sql: RegExp }> = {
  BookingTraveller: { key: 'removedInVersion', value: /^null$/, sql: /"removedInVersion"\s+IS\s+NULL/i },
  BookingRoom: { key: 'removedInVersion', value: /^null$/, sql: /"removedInVersion"\s+IS\s+NULL/i },
  BookingExtra: { key: 'removedInVersion', value: /^null$/, sql: /"removedInVersion"\s+IS\s+NULL/i },
  PaymentScheduleItem: { key: 'state', value: /^'active'$/, sql: /\bstate\s*=\s*'active'/i },
};

export interface Versioned {
  /** Models with a marker column. */
  models: string[];
  /** Their Prisma delegates and table names. */
  delegates: Map<string, string>;
  tables: Map<string, string>;
  /** Names of the list relations that lead to them, from any model. */
  relations: Map<string, Set<string>>;
}

export function versionedFromSchema(schema: string): Versioned {
  const blocks = [...schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].map((m) => ({ name: m[1]!, body: m[2]! }));
  const marked = blocks.filter((b) => /^\s+(?!added)\w+InVersion\s+Int\?/m.test(b.body));
  const models = marked.map((b) => b.name).sort();
  const delegates = new Map(models.map((n) => [n.charAt(0).toLowerCase() + n.slice(1), n]));
  const tables = new Map(marked.map((b) => [/@@map\("(\w+)"\)/.exec(b.body)?.[1] ?? b.name, b.name]));
  const relations = new Map<string, Set<string>>();
  for (const b of blocks) {
    for (const m of b.body.matchAll(/^\s+(\w+)\s+(\w+)\[\]/gm)) {
      if (models.includes(m[2]!)) relations.set(m[1]!, (relations.get(m[1]!) ?? new Set()).add(m[2]!));
    }
  }
  return { models, delegates, tables, relations };
}

const READS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'aggregate', 'groupBy']);
const QUERY_KEYS = new Set(['select', 'include', 'where', 'orderBy', 'take', 'omit']);
const RELATION_FILTERS = ['some', 'every', 'none'];

const nameOf = (p: ts.ObjectLiteralElementLike): string | null =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;

/** The initialiser of `key` in an object literal, following `...CONSTANT` spreads of object literals in the same file. */
function property(o: ts.Expression | undefined, key: string, constants: Map<string, ts.Expression>): ts.Expression | undefined {
  const value = o && ts.isIdentifier(o) ? constants.get(o.text) : o;
  if (!value || !ts.isObjectLiteralExpression(value)) return undefined;
  for (const p of value.properties) {
    if (ts.isPropertyAssignment(p) && nameOf(p) === key) return p.initializer;
    if (ts.isSpreadAssignment(p)) {
      const found = property(p.expression, key, constants);
      if (found) return found;
    }
  }
  return undefined;
}

export interface Unfiltered { line: number; what: string }

/** Every read of a versioned model in `source` that does not filter out the replaced rows. */
export function unfilteredReads(source: string, v: Versioned): Unfiltered[] {
  const file = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const constants = new Map<string, ts.Expression>();
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) constants.set(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  };
  collect(file);

  const out: Unfiltered[] = [];
  const report = (n: ts.Node, what: string) => out.push({ line: file.getLineAndCharacterOfPosition(n.getStart()).line + 1, what });
  const filters = (where: ts.Expression | undefined, model: string): boolean => {
    const rule = IN_FORCE[model];
    const value = rule && property(where, rule.key, constants);
    return !!value && rule.value.test(value.getText());
  };

  const visit = (n: ts.Node): void => {
    // tx.bookingRoom.findMany({ where }) and tx['bookingRoom'].findMany({ where })
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && READS.has(n.expression.name.text)) {
      const target = n.expression.expression;
      const delegate = ts.isPropertyAccessExpression(target) ? target.name.text
        : ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression) ? target.argumentExpression.text : undefined;
      const model = delegate ? v.delegates.get(delegate) : undefined;
      if (model && !filters(property(n.arguments[0], 'where', constants), model)) report(n, `${model}.${n.expression.name.text}`);
    }
    // { select: { rooms: … } }, { include: { rooms: true } }, { where: { rooms: { some: … } } }
    if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && v.relations.has(nameOf(n) ?? '')) {
      const name = nameOf(n)!;
      const value = ts.isPropertyAssignment(n) ? n.initializer : constants.get(name);
      const owner = n.parent.parent;
      const selected = !!owner && ts.isPropertyAssignment(owner) && ['select', 'include'].includes(nameOf(owner) ?? '');
      const keys = value && ts.isObjectLiteralExpression(value) ? value.properties.map((p) => nameOf(p) ?? '') : [];
      const related = keys.filter((k) => RELATION_FILTERS.includes(k));
      const isRead = selected ? value?.kind !== ts.SyntaxKind.FalseKeyword : value?.kind === ts.SyntaxKind.TrueKeyword || keys.some((k) => QUERY_KEYS.has(k));
      const models = [...v.relations.get(name)!];
      for (const k of related) {
        if (!models.some((m) => filters(property(value, k, constants), m))) report(n, `${name}.${k}`);
      }
      if (related.length === 0 && isRead && !models.some((m) => filters(property(value, 'where', constants), m))) report(n, name);
    }
    // $queryRaw`SELECT … FROM booking_rooms …`
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) {
      const text = n.getText();
      for (const [table, model] of v.tables) {
        if (new RegExp(`\\b(FROM|JOIN)\\s+"?${table}\\b`, 'i').test(text) && !IN_FORCE[model]?.sql.test(text)) report(n, `SQL ${table}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return out;
}

const CLIENT = /^(tx|db|prisma|client|trx|transaction)$/i;

const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) ? unwrap(e.expression) : e;
/** `tx`, `ctx.tx`, `this.prisma` or a variable declared as one of them, however they are cast. */
const isClient = (e: ts.Expression, aliases: ReadonlySet<string>): boolean => {
  const x = unwrap(e);
  if (ts.isIdentifier(x)) return CLIENT.test(x.text) || aliases.has(x.text);
  return ts.isPropertyAccessExpression(x) && CLIENT.test(x.name.text);
};
const castToRecord = (e: ts.Expression): boolean =>
  ts.isAsExpression(e) ? /^Record</.test(e.type.getText()) || castToRecord(e.expression)
    : (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) && castToRecord(e.expression);

/**
 * The lines where a Prisma delegate is chosen at run time: the reads above cannot tell which table such code reads.
 *
 * Seen: an index or a computed destructuring of a client (named tx, db, prisma, client, trx or transaction, or a variable
 * declared from one in the same file), a cast of a client to a Record, Reflect.get, and every call to `delegateOf`.
 * NOT seen: a client under any other name (a parameter or a field), one passed to a function or returned by one, an
 * alias made by a later assignment, and calls to another helper that chooses the delegate itself (its own index is seen
 * once, where it is defined). This is a guard against adding such a reader by habit, not against hiding one.
 */
export function computedDelegates(source: string): number[] {
  const file = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const aliases = new Set<string>();
  const lines: number[] = [];
  const visit = (n: ts.Node): void => {
    let found = false;
    if (ts.isVariableDeclaration(n) && n.initializer && isClient(n.initializer, aliases)) {
      if (ts.isIdentifier(n.name)) aliases.add(n.name.text);
      else found = ts.isObjectBindingPattern(n.name) && n.name.elements.some((e) => !!e.propertyName && ts.isComputedPropertyName(e.propertyName) && !ts.isStringLiteralLike(e.propertyName.expression));
    }
    if (ts.isElementAccessExpression(n)) found = !ts.isStringLiteralLike(n.argumentExpression) && isClient(n.expression, aliases) && !castToRecord(n.expression);
    if (ts.isAsExpression(n)) found = /^Record</.test(n.type.getText()) && isClient(n.expression, aliases);
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText();
      found = /(^|\.)delegateOf$/.test(callee) || (callee === 'Reflect.get' && !!n.arguments[0] && isClient(n.arguments[0], aliases));
    }
    if (found) lines.push(file.getLineAndCharacterOfPosition(n.getStart()).line + 1);
    ts.forEachChild(n, visit);
  };
  visit(file);
  return lines;
}
