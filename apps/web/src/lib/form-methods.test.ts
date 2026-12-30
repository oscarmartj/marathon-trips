import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Task 23.10: every form says how the browser submits it, so what happens before (or without) the page's scripts is a
// decision and not a default. `post` is the rule: the proxy answers it with a page that explains what happened (proxy.ts).
const SRC = join(__dirname, '..');

/** The forms whose fields belong in the address, each with its reason. Anything else is `method="post"`. */
const GET_FORMS: Readonly<Record<string, string>> = {
  'components/catalogue/race-filters.tsx': 'Public race filters: they work without JavaScript and the address can be shared.',
  'components/home/search-band.tsx': 'The home page search: it sends the same public filters to the race list.',
};

interface Found {
  /** Every form, as `file:line`, with its method when that is written out as text. */
  forms: Array<{ file: string; at: string; method: string | null }>;
  problems: string[];
}

function scan(file: string, source: string): Found {
  const root = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Found = { forms: [], problems: [] };
  const at = (node: ts.Node) => `${file}:${root.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const problem = (node: ts.Node, what: string) => found.problems.push(`${at(node)} ${what}`);

  const element = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) => {
    const attributes = new Map<string, ts.JsxAttribute>();
    let spread = false;
    for (const a of node.attributes.properties) {
      if (ts.isJsxAttribute(a)) attributes.set(a.name.getText(), a);
      else spread = true;
    }
    for (const name of ['formMethod', 'formAction', 'formEncType']) if (attributes.has(name)) problem(node, `a control changes how its form is sent (${name})`);
    if (node.tagName.getText() !== 'form') return;
    const value = attributes.get('method')?.initializer;
    const method = value && ts.isStringLiteral(value) ? value.text : null;
    found.forms.push({ file, at: at(node), method });
    if (spread) problem(node, 'a form with {...props}: write its attributes out');
    if (method === null) problem(node, 'a form without a written method: use method="post"');
    else if (method === 'get') {
      if (!GET_FORMS[file]) problem(node, 'a GET form that is not in GET_FORMS: use method="post", or add it there with its reason');
    } else if (method !== 'post') problem(node, `method="${method}": use method="post"`);
    if (method !== 'get') for (const name of ['action', 'encType']) if (attributes.has(name)) problem(node, `a form with ${name}: it is sent to its own page, as the browser does by default`);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) element(node);
    if (ts.isCallExpression(node) && /(^|\.)createElement$/.test(node.expression.getText()) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === 'form') problem(node, 'a form made with createElement');
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === 'next/form') problem(node, 'next/form sends its fields in the address');
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && /<form\b/i.test(node.text)) problem(node, 'a form written as text');
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

// `mutations.scan.ts` and its register name forms as text (`file <form onSubmit>`); they draw nothing.
const NAMES_FORMS = new Set(['components/admin/kit/mutations.scan.ts', 'components/admin/kit/mutations.registry.ts']);
const files = (readdirSync(SRC, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
  .map((e) => relative(SRC, join(e.parentPath, e.name)).split('\\').join('/'))
  .filter((f) => !NAMES_FORMS.has(f))
  .sort();

describe('every form declares how it is submitted (23.10)', () => {
  const results = files.map((f) => scan(f, readFileSync(join(SRC, f), 'utf8')));

  it('has a written method="post", or is one of the listed GET forms', () => {
    expect(results.flatMap((r) => r.problems)).toEqual([]);
  });

  it('finds the forms, and every listed GET form is still one, once', () => {
    const forms = results.flatMap((r) => r.forms);
    expect(forms.length).toBeGreaterThan(80);
    expect(forms.filter((f) => f.method === 'get').map((f) => f.file).sort()).toEqual(Object.keys(GET_FORMS).sort());
  });
});

describe('the check itself', () => {
  const problems = (jsx: string, file = 'components/x.tsx') => scan(file, `export const A = (p) => ${jsx};`).problems;

  it.each([
    ['<form method="post" onSubmit={go}><button type="submit">Go</button></form>'],
    ['<form\n  method="post"\n  noValidate />'],
    ['<Field name="form" label="method" />'],
  ])('accepts %s', (jsx) => expect(problems(jsx)).toEqual([]));

  it('accepts a listed GET form with its action', () => {
    expect(problems('<form method="get" action="/races" />', 'components/home/search-band.tsx')).toEqual([]);
  });

  it.each([
    ['<form onSubmit={go} />', 'without a written method'],
    ['<form method={p.method} />', 'without a written method'],
    ['<form method />', 'without a written method'],
    ['<form method="post" {...p} />', '{...props}'],
    ['<form method="get" />', 'not in GET_FORMS'],
    ['<form method="GET" />', 'method="GET"'],
    ['<form method="dialog" />', 'method="dialog"'],
    ['<form method="post" action="/x" />', 'with action'],
    ['<form method="post" action={save} />', 'with action'],
    ['<form method="post" encType="text/plain" />', 'with encType'],
    ['<button type="submit" formMethod="get" />', 'formMethod'],
    ['<input type="submit" formAction="/x" />', 'formAction'],
    ['React.createElement("form", null)', 'createElement'],
    ['document.createElement(`form`)', 'createElement'],
    ['<div dangerouslySetInnerHTML={{ __html: "<form>" }} />', 'written as text'],
    ['`${p}<form class="${p}">`', 'written as text'],
  ])('refuses %s', (jsx, why) => expect(problems(jsx).join('\n')).toContain(why));

  it('refuses next/form', () => {
    expect(scan('components/x.tsx', "import Form from 'next/form';").problems.join()).toContain('next/form');
  });
});
