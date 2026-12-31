// Task 24.2: a mail template is rendered in a part of the transaction that is rolled back, so one that writes there (the
// hash of a one-time token) must declare `delivery.minted`, or the link in its email never works. This reads every
// registration in the source and follows its `render` through the calls it makes.
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../..');
const config = ts.getParsedCommandLineOfConfigFile(join(root, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
const program = ts.createProgram(config.fileNames, config.options);
const checker = program.getTypeChecker();
const sources = program.getSourceFiles().filter((f) => !f.isDeclarationFile && relative(root, f.fileName).startsWith('src/') && !f.fileName.includes('/generated/'));

const WRITE_CALL = /\b(tx|db)\.\w+\.(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)$|\.\$executeRaw(Unsafe)?$/;
const WRITE_SQL = /\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+[\w".]+\s+SET)\b/;

function resolve(node: ts.Node): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** Whether running `node` can write to the database, following every call into the application's own functions. */
function writes(node: ts.Node, seen = new Set<ts.Node>()): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  if (ts.isCallExpression(node) && WRITE_CALL.test(node.expression.getText())) return true;
  if (ts.isTaggedTemplateExpression(node) && (/\$executeRaw$/.test(node.tag.getText()) || WRITE_SQL.test(node.template.getText()))) return true;
  if (ts.isCallExpression(node)) {
    const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
    for (const d of resolve(callee)?.declarations ?? []) {
      if (!sources.includes(d.getSourceFile())) continue;
      const body = ts.isVariableDeclaration(d) ? d.initializer : d;
      if (body && writes(body, seen)) return true;
    }
  }
  return ts.forEachChild(node, (child) => writes(child, seen) || undefined) ?? false;
}

/** Whether the delivery rules named at a registration declare `minted`. */
function declaresMinted(delivery: ts.Expression | undefined): boolean {
  if (!delivery) return false;
  const value = ts.isIdentifier(delivery) ? (resolve(delivery)?.declarations?.[0] as ts.VariableDeclaration | undefined)?.initializer : delivery;
  return !!value && ts.isObjectLiteralExpression(value) && value.properties.some((p) => p.name?.getText() === 'minted');
}

interface Registration { where: string; render: ts.Node; delivery?: ts.Expression }

/** `register({ render, delivery })`, a template object with a `render`, and the security notices' `add(t, render, delivery)`. */
function registrations(): Registration[] {
  const found: Registration[] = [];
  const visit = (node: ts.Node) => {
    const at = () => `${relative(root, node.getSourceFile().fileName)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    if (ts.isObjectLiteralExpression(node)) {
      const prop = (name: string) => node.properties.find((p) => p.name?.getText() === name);
      const render = prop('render');
      const key = prop('key');
      const delivery = prop('delivery');
      // A registration spreads the template's key and version in; a template built elsewhere names its key.
      if (render && (key || node.properties.some(ts.isSpreadAssignment))) {
        found.push({
          where: at(), render,
          delivery: delivery && ts.isPropertyAssignment(delivery) ? delivery.initializer : delivery && ts.isShorthandPropertyAssignment(delivery) ? delivery.name : undefined,
        });
      }
    }
    if (ts.isCallExpression(node) && node.expression.getText() === 'add' && node.getSourceFile().fileName.endsWith('customer-security-mail.ts')) {
      found.push({ where: at(), render: node.arguments[1]!, delivery: node.arguments[2] });
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return found;
}

describe('mail_templates_that_write_declare_it', () => {
  const all = registrations();
  const writing = all.filter((r) => writes(r.render));

  it('finds the registrations, and the ones known to mint a token', () => {
    // Fewer places than templates: some are registered in a loop.
    expect(all.length).toBeGreaterThanOrEqual(20);
    // Sign-in link, security code, alert confirmation, payment link, balance reminder.
    expect(writing.map((r) => r.where.split(':')[0]).sort()).toEqual([
      'src/modules/alerts/alerts.module.ts', 'src/modules/payments/payments.module.ts', 'src/modules/payments/payments.module.ts',
      'src/platform/auth/customer-auth.service.ts', 'src/platform/auth/customer-security-mail.ts',
    ]);
  });

  it('every template that writes in render declares minted', () => {
    expect(writing.filter((r) => !declaresMinted(r.delivery)).map((r) => r.where)).toEqual([]);
  });
});
