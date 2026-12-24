// Task 20.4 (criterion C8): the pages that pay, checkout and the customer's account only show the amounts the API sends. A
// value named *Minor may go to the formatter, to a prop, be looked for (`x && …`) or be compared with '0', and nowhere else: whatever is not on that
// short list (arithmetic, Number(), a copy into another name, += …) fails here, so no new way to compute has to be foreseen.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');
const PLACES = ['components/pay', 'components/checkout', 'components/account', 'app/[locale]/pay', 'app/[locale]/checkout', 'app/[locale]/payments', 'app/[locale]/account', 'lib/checkout.ts', 'lib/payment-start.ts', 'lib/embedded-page.ts', 'lib/embedded-page-server.ts', 'lib/card-page.ts'];
/** `money` is the pages' own short name for formatMoney with the currency filled in: its definition is checked below. */
const FORMATTERS = ['formatMoney', 'money'];

/** Every use of an amount in `code` that is not on the list, as "line: text". */
export function moneyMisuses(code: string, file = 'x.tsx'): string[] {
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  // A plain copy keeps its value: the copy's name is then followed by the same rule.
  const names = new Set<string>();
  const isAmount = (name: string) => /Minor$/.test(name) || names.has(name);
  const copies = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isPropertyAccessExpression(n.initializer) && isAmount(n.initializer.name.text)) names.add(n.name.text);
    ts.forEachChild(n, copies);
  };
  copies(src);
  const allowed = (use: ts.Expression): boolean => {
    let node: ts.Node = use;
    while (ts.isNonNullExpression(node.parent) || ts.isParenthesizedExpression(node.parent)) node = node.parent;
    const p = node.parent;
    if (ts.isCallExpression(p)) return p.arguments[0] === node && ts.isIdentifier(p.expression) && FORMATTERS.includes(p.expression.text);
    if (ts.isJsxExpression(p)) return ts.isJsxAttribute(p.parent);
    if (ts.isBinaryExpression(p)) {
      // "Is there one?": the amount is only looked at, never used.
      if (p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && p.left === node) return true;
      const other = p.left === node ? p.right : p.left;
      return [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(p.operatorToken.kind) && ts.isStringLiteral(other) && other.text === '0';
    }
    return ts.isVariableDeclaration(p) && p.initializer === node && ts.isIdentifier(p.name) && names.has(p.name.text);
  };
  const report = (n: ts.Node) => out.push(`${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${n.parent.getText().slice(0, 80)}`);
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && isAmount(n.name.text) && /Minor$/.test(n.name.text)) {
      if (!allowed(n)) report(n);
    } else if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression) && /Minor$/.test(n.argumentExpression.text)) report(n);
    else if (ts.isBindingElement(n) && /Minor$/.test((n.propertyName ?? n.name).getText())) report(n);
    else if (ts.isIdentifier(n) && isAmount(n.text)) {
      const p = n.parent;
      const declares = (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isPropertySignature(p) || ts.isPropertyAssignment(p)) && p.name === n;
      const isMember = ts.isPropertyAccessExpression(p) && p.name === n;
      if (!declares && !isMember && !ts.isBindingElement(p) && !allowed(n)) report(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

const filesOf = (p: string): string[] => (statSync(p).isDirectory() ? readdirSync(p).flatMap((f) => filesOf(join(p, f))) : /(?<!\.test)\.tsx?$/.test(p) ? [p] : []);

describe('no amount is computed in the browser (C8)', () => {
  const files = PLACES.flatMap((p) => filesOf(join(SRC, p)));

  it('every page that shows money only shows it', () => {
    expect(files.length).toBeGreaterThan(25);
    expect(files.flatMap((f) => moneyMisuses(readFileSync(f, 'utf8'), f).map((m) => `${relative(SRC, f)}:${m}`))).toEqual([]);
    // `money(…)` is formatMoney with the currency filled in, and nothing else, wherever it is defined.
    for (const f of files) for (const def of readFileSync(f, 'utf8').match(/const money = .*/g) ?? []) expect(def, f).toMatch(/^const money = moneyIn\([\w.]+\);$/);
    const helper = /function moneyIn\(currency: string\) \{\s*return function format\(minor: string\): string \{\s*return formatMoney\(minor, currency\);\s*\};\s*\}/g;
    for (const f of files) {
      const code = readFileSync(f, 'utf8');
      expect((code.match(/function moneyIn\b/g) ?? []).length, f).toBe((code.match(helper) ?? []).length);
    }
  });

  it.each([
    'const a = v.amountMinor * 2;', 'const a = v.totalMinor - v.paidMinor;', 'let s = 0; s += v.amountMinor;', 'const a = +v.amountMinor;', 'const a = Number(v.amountMinor);', 'const a = BigInt(v.amountMinor);',
    'const a = v.amountMinor; const b = a / 100;', 'const { amountMinor } = v;', 'const { amountMinor: a } = v;', "const a = v['amountMinor'];", 'const a = `${v.amountMinor}`;', 'const a = <p>{v.amountMinor}</p>;',
    'const a = parseInt(v.amountMinor, 10);', 'const a = v.amountMinor > v.paidMinor;', 'const a = items.reduce((n, i) => add(n, i.amountMinor), 0);', 'const a = formatMoney(v.amountMinor + 1, c);', "const a = v.amountMinor === '100';", 'v.amountMinor++;',
    'const a = (amountMinor: string) => amountMinor + 1;', 'const a = formatMoney(c, v.amountMinor);', 'const a = v.amountMinor.slice(0, -2);',
  ])('refuses %s', (code) => expect(moneyMisuses(code)).not.toEqual([]));

  it.each([
    'const a = formatMoney(v.amountMinor, v.currency);', 'const a = money(q.heldMinor);', "const a = v.paidMinor !== '0' ? 1 : 2;", 'const a = <Total amount={v.amountMinor} />;', 'const a = formatMoney(v.next!.amountMinor, c);',
    "const credit = v.overpaidMinor; const a = credit !== '0' ? formatMoney(credit, c) : null;", 'interface A { amountMinor: string }', "const zero = { amountMinor: '0' };",
  ])('accepts %s', (code) => expect(moneyMisuses(code)).toEqual([]));
});
