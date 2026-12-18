// Test support for the mutation registry (task 19.1, round 4). Not imported by the app.
//
// Reads the web sources with the TypeScript parser and lists every request that changes something (POST, PUT, PATCH,
// DELETE) made from the staff panel: `api(...)`, `fetch(...)` and `xhr.open(...)` in components/admin, app/admin and the
// lib files they import. Calls made through a helper (`change(row, 'archive')`, `act(path, body)`, `runner.run(...)`)
// are followed to each place the helper is called, so every key names the real method and path, and each place is
// judged on its own: is it reached only through the kit's confirmation (`onConfirm` of ConfirmButton or ConfirmDialog,
// `run` of an ActionButton marked `danger`), or can a click reach it directly?
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, dirname, resolve } from 'node:path';
import ts from 'typescript';

export type Reach = 'confirmed' | 'direct';
/** A source file to scan; tests build them from snippets. */
export function sourceOf(rel: string, code: string): Source {
  const abs = join(SRC, rel);
  return { file: rel, abs, sf: ts.createSourceFile(abs, code, ts.ScriptTarget.Latest, true, abs.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS) };
}

export interface MutationSite {
  /** `METHOD /path/:param`, with `{field=value}` when the body names a status or a switch. */
  key: string;
  /** Path relative to apps/web/src, and the line of the request itself. */
  file: string;
  line: number;
  /** Where the chain of calls starts: the file and line of the click (or of the effect) that leads to the request. */
  from: string;
  /** The control that starts it, without the line: `file <tag attribute>` (`<form onSubmit>`) plus ` #id` when the element has `data-mutation="id"`, or `file (no control)`. */
  via: string;
  reach: Reach;
}

/** Body fields that change what a request does (a status move, an archive flag, an on/off switch). */
const DISCRIMINATORS = ['status', 'archived', 'enabled', 'active', 'event', 'action'] as const;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type Domain = { in?: string[]; notIn?: string[] };
/** A symbolic string: literal text, or a hole with a name and what the conditions around it allow. */
type Part = { lit: string } | { hole: string; text: string; domain: Domain } | { alt: Part[][] };
interface Binding { expr: ts.Expression | undefined; env: Env; dflt?: ts.Expression }
type Env = Map<ts.Node, Binding>; // parameter declaration -> what the caller passed
interface Request { method: Part[]; path: Part[]; body: Map<string, Part[]> }
interface RawRequest { method: ts.Expression | 'GET'; path: ts.Expression; body?: ts.Expression; client: 'api' | 'fetch' | 'param' | 'unknown'; callee: ts.Expression }
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export interface Source { file: string; abs: string; sf: ts.SourceFile }

const SRC = resolve(__dirname, '..', '..', '..');

const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  if (statSync(p).isDirectory()) return walk(p);
  return /\.tsx?$/.test(n) && !/\.(test|spec)\.tsx?$/.test(n) && !/\.d\.ts$/.test(n) ? [p] : [];
});

function resolveModule(fromAbs: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = resolve(dirname(fromAbs), spec);
  else return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

/** The admin sources plus every lib file they import, directly or not. */
export function adminSources(): Source[] {
  const roots = [...walk(join(SRC, 'components', 'admin')), ...walk(join(SRC, 'app', 'admin'))];
  const seen = new Map<string, Source>();
  const queue = [...roots];
  while (queue.length) {
    const abs = queue.pop()!;
    if (seen.has(abs) || /\.(test|spec)\.tsx?$/.test(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true, abs.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    seen.set(abs, { file: relative(SRC, abs), abs, sf });
    sf.forEachChild((n) => {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
        const target = resolveModule(abs, n.moduleSpecifier.text);
        if (target && target.startsWith(join(SRC, 'lib'))) queue.push(target);
      }
    });
  }
  return [...seen.values()].sort((a, b) => a.file.localeCompare(b.file));
}

// ---- Lexical lookup (no type checker: the sources are small and the shapes are plain) ----

type Decl =
  | { kind: 'param'; decl: ts.ParameterDeclaration; fn: ts.SignatureDeclaration; index: number }
  | { kind: 'var'; decl: ts.VariableDeclaration }
  | { kind: 'fn'; decl: ts.FunctionDeclaration }
  | { kind: 'import'; module: string; name: string; sf: ts.SourceFile }
  | { kind: 'binding' };

function lookup(name: string, at: ts.Node): Decl | null {
  for (let n: ts.Node | undefined = at; n; n = n.parent) {
    if (ts.isFunctionLike(n)) {
      const i = n.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === name);
      if (i >= 0) return { kind: 'param', decl: n.parameters[i]!, fn: n, index: i };
      if (n.parameters.some((p) => !ts.isIdentifier(p.name) && bindsName(p.name, name))) return { kind: 'binding' };
    }
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && ts.isVariableDeclarationList(n.initializer) && n.initializer.declarations.some((d) => bindsName(d.name, name))) return { kind: 'binding' };
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isCaseClause(n) || ts.isDefaultClause(n) || ts.isModuleBlock(n)) {
      for (const s of n.statements) {
        if (ts.isVariableStatement(s)) {
          for (const d of s.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.name.text === name) return { kind: 'var', decl: d };
            if (!ts.isIdentifier(d.name) && bindsName(d.name, name)) return { kind: 'binding' };
          }
        }
        if (ts.isFunctionDeclaration(s) && s.name?.text === name) return { kind: 'fn', decl: s };
        if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.importClause) {
          const named = s.importClause.namedBindings;
          if (named && ts.isNamedImports(named)) {
            for (const el of named.elements) if (el.name.text === name) return { kind: 'import', module: s.moduleSpecifier.text, name: (el.propertyName ?? el.name).text, sf: n as ts.SourceFile };
          }
          if (s.importClause.name?.text === name) return { kind: 'import', module: s.moduleSpecifier.text, name: 'default', sf: n as ts.SourceFile };
        }
      }
    }
  }
  return null;
}

function bindsName(b: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(b)) return b.text === name;
  return b.elements.some((e) => !ts.isOmittedExpression(e) && bindsName(e.name, name));
}

// ---- The analysis ----

export class Scanner {
  readonly sources: Source[];
  private readonly byAbs: Map<string, Source>;
  readonly problems: string[] = [];

  constructor(sources: Source[] = adminSources()) {
    this.sources = sources;
    this.byAbs = new Map(sources.map((s) => [s.abs, s]));
  }

  private src(n: ts.Node): Source { return this.byAbs.get(n.getSourceFile().fileName)!; }
  private where(n: ts.Node): string {
    const s = this.src(n);
    return `${s.file}:${s.sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  }

  /** Every mutating request site in the scanned sources, expanded per caller of the helpers around it. */
  sites(): MutationSite[] {
    const out: MutationSite[] = [];
    const tags = new Map<string, string>();
    for (const s of this.sources) {
      // The client itself (api-client.ts wraps fetch) and this test support are not requests of the panel.
      if (s.file === 'lib/api-client.ts' || /^components\/admin\/kit\/mutations\./.test(s.file)) continue;
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
          const req = this.requestOf(n);
          if (req) out.push(...this.expand(n, req));
        }
        // `fetch(new Request(url, { method: 'DELETE' }))` carries its method inside an object this scan does not read.
        if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'Request' && lookup('Request', n) === null) {
          this.problems.push(`${this.where(n)}: a Request object holds its method where it cannot be read; pass the method in the options of api() or fetch()`);
        }
        // A control that an exception names carries `data-mutation="id"`; the id belongs to one control in the panel.
        if (ts.isJsxAttribute(n) && n.name.getText() === 'data-mutation' && n.initializer && ts.isStringLiteral(n.initializer)) {
          const prior = tags.get(n.initializer.text);
          if (prior) this.problems.push(`${this.where(n)}: data-mutation="${n.initializer.text}" is already used at ${prior}; each control has its own`);
          else tags.set(n.initializer.text, this.where(n));
        }
        n.forEachChild(visit);
      };
      visit(s.sf);
    }
    const seen = new Set<string>();
    return out.filter((x) => {
      const id = `${x.key}|${x.file}:${x.line}|${x.from}|${x.via}|${x.reach}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  /**
   * The request a call makes, as expressions still to be resolved, or null when it is not a request. A request is a call
   * of `api` or `fetch`, of a parameter or variable that receives them (`saveItemPrices(api, …)`, `fetchFn = fetch`), or of
   * any function given an options object that names a `method` (a client passed in under another name).
   */
  private requestOf(call: ts.CallExpression): RawRequest | null {
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'open' && call.arguments.length >= 2 && /xhr/i.test(callee.expression.getText())) {
      return { method: call.arguments[0]!, path: call.arguments[1]!, client: 'fetch', callee };
    }
    const [path, init] = call.arguments;
    if (!path) return null;
    const client = this.clientOf(callee);
    const obj = init ? this.objectOf(init) : null;
    // The properties of the options, spreads followed (`{ ...DEL, body }`); `open` when a spread cannot be read.
    const flat = this.flatProps(obj);
    const prop = (name: string): ts.Expression | undefined => {
      for (const p of flat.props) {
        if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
        if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
      }
      return undefined;
    };
    if (client === null) {
      // Another function given `{ method: ... }`: a request through a client under another name. `t(key, { method })`
      // is a translation with a placeholder, not a request.
      if (!obj || prop('method') === undefined || (ts.isIdentifier(callee) && callee.text === 't')) return null;
      return { method: prop('method')!, path, body: prop('body'), client: 'unknown', callee };
    }
    if (!init) return { method: 'GET', path, client, callee };
    if (!obj) {
      this.problems.push(`${this.where(call)}: the request options are not written out, so the method cannot be read`);
      return null;
    }
    if (flat.open && prop('method') === undefined) {
      this.problems.push(`${this.where(call)}: the request options hold a spread that cannot be read and no method, so it would fall back to GET unseen; write the method out`);
      return null;
    }
    return { method: prop('method') ?? 'GET', path, body: prop('body'), client, callee };
  }

  /** `api` (from api-client), `fetch`, a parameter or variable that may hold one of them, or null for anything else. */
  private clientOf(callee: ts.Expression): RawRequest['client'] | null {
    if (!ts.isIdentifier(callee)) return null;
    const d = lookup(callee.text, callee);
    if (callee.text === 'api' && d?.kind === 'import' && /api-client$/.test(d.module)) return 'api';
    if (callee.text === 'fetch' && d === null) return 'fetch';
    if (d?.kind === 'param') {
      const t = d.decl.type?.getText() ?? '';
      const init = d.decl.initializer?.getText();
      if (init === 'api' || init === 'fetch' || /\bfetch\b|Caller|ApiCall|typeof\s+api\b/.test(t)) return 'param';
    }
    if (d?.kind === 'var' && d.decl.initializer && ts.isIdentifier(d.decl.initializer) && /^(api|fetch)$/.test(d.decl.initializer.text)) return d.decl.initializer.text as 'api' | 'fetch';
    // `const send = deps.send ?? fetch`: a client that may be the real one or another passed in.
    if (d?.kind === 'var' && d.decl.initializer) {
      let x: ts.Expression = d.decl.initializer;
      while (ts.isParenthesizedExpression(x)) x = x.expression;
      if (ts.isBinaryExpression(x) && (x.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || x.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
        for (const side of [x.left, x.right]) if (ts.isIdentifier(side) && /^(api|fetch)$/.test(side.text)) return side.text as 'api' | 'fetch';
      }
    }
    return null;
  }

  /** Which client a parameter holds at this caller: what was passed, else its default. */
  private boundClient(callee: ts.Expression, env: Env): 'api' | 'fetch' | null {
    if (!ts.isIdentifier(callee)) return null;
    const d = lookup(callee.text, callee);
    if (d?.kind !== 'param') return null;
    const b = env.get(d.decl);
    const x = b?.expr ?? d.decl.initializer;
    if (!x || !ts.isIdentifier(x)) return null;
    if (x.text === 'api' || x.text === 'fetch') return x.text;
    return this.boundClient(x, b?.env ?? new Map());
  }

  private objectOf(e: ts.Expression, depth = 0): ts.ObjectLiteralExpression | null {
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
    if (ts.isIdentifier(e) && depth < 5) {
      // `const o = { method: 'DELETE' }; call(path, o)`: the options held in a constant.
      const d = lookup(e.text, e);
      if (d?.kind === 'var' && d.decl.initializer && isConst(d.decl)) return this.objectOf(d.decl.initializer, depth + 1);
      return null;
    }
    return ts.isObjectLiteralExpression(e) ? e : null;
  }

  /** The properties of an object literal with its spreads followed; `open` when a spread is not an object written out. */
  private flatProps(obj: ts.ObjectLiteralExpression | null, depth = 0): { props: ts.ObjectLiteralElementLike[]; open: boolean } {
    const out = { props: [] as ts.ObjectLiteralElementLike[], open: false };
    for (const p of obj?.properties ?? []) {
      if (!ts.isSpreadAssignment(p)) { out.props.push(p); continue; }
      const inner = depth < 5 ? this.objectOf(p.expression) : null;
      if (!inner) { out.open = true; continue; }
      const f = this.flatProps(inner, depth + 1);
      out.props.push(...f.props);
      out.open = out.open || f.open;
    }
    return out;
  }

  /**
   * Walks up from the request. Each named function on the way is followed to every place it is used, with what that
   * place passes for its parameters; conditions on the way narrow what a hole can be. Ends at a confirmation, at a
   * plain handler, or at the top of a component.
   */
  private expand(call: ts.CallExpression, raw: RawRequest): MutationSite[] {
    const out: MutationSite[] = [];
    const line = this.where(call);
    const file = line.slice(0, line.lastIndexOf(':'));
    const lineNo = Number(line.slice(line.lastIndexOf(':') + 1));
    const finish = (env: Env, conds: Cond[], from: ts.Node, reach: Reach): void => {
      // A way down that the values passed make impossible (`act(r, 'archive')` never takes the 'toggle' branch).
      if (conds.some((c) => this.decide(c, env) === false)) return;
      const body = raw.method === 'GET' ? new Map<string, Part[]>() : this.bodyOf(raw.body, call, env);
      if (body === null) {
        this.problems.push(`${line}: the request body cannot be read, so a status or switch in it would be missed`);
        return;
      }
      const req: Request = {
        method: raw.method === 'GET' ? [{ lit: 'GET' }] : this.sym(raw.method, call, env),
        path: this.sym(raw.path, call, env),
        body,
      };
      // Through a parameter: the client is what the caller passed. Unknown: a path through the proxy says fetch.
      const client = raw.client === 'param' || raw.client === 'unknown' ? this.boundClient(raw.callee, env) : raw.client;
      const viaFetch = client === 'fetch' || (client === null && req.path.length > 0 && 'lit' in req.path[0]! && /^\/api\//.test(req.path[0].lit));
      for (const key of this.keys(req, conds, viaFetch)) {
        const method = key.slice(0, key.indexOf(' '));
        if (!METHODS.has(method)) {
          this.problems.push(`${line}: the method of this request cannot be read (${method}); write it out`);
          continue;
        }
        out.push({ key, file, line: lineNo, from: this.where(from), via: this.viaOf(from), reach });
      }
    };
    this.climb(call, new Map(), [], finish, new Set());
    return out.filter((s) => MUTATING.has(s.key.split(' ')[0]!));
  }

  private climb(node: ts.Node, env: Env, conds: Cond[], finish: (env: Env, conds: Cond[], from: ts.Node, reach: Reach) => void, stack: Set<ts.Node>): void {
    let prev: ts.Node = node;
    for (let n: ts.Node | undefined = node.parent; n; prev = n, n = n.parent) {
      // Conditions that guard the way down to the request.
      if (ts.isConditionalExpression(n) && prev !== n.condition) conds = [...conds, { expr: n.condition, positive: prev === n.whenTrue }];
      if (ts.isIfStatement(n) && prev !== n.expression) conds = [...conds, { expr: n.expression, positive: prev === n.thenStatement }];
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && prev === n.right) conds = [...conds, { expr: n.left, positive: true }];
      // `{ toggle: () => ..., delete: () => ... }[action]`: this entry runs only when action is its name.
      if (ts.isPropertyAssignment(n) && ts.isObjectLiteralExpression(n.parent) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name))) {
        let o: ts.Node = n.parent.parent;
        while (ts.isParenthesizedExpression(o)) o = o.parent;
        if (ts.isElementAccessExpression(o)) conds = [...conds, { subject: o.argumentExpression, in: [n.name.text] }];
      }
      if (ts.isJsxAttribute(n)) {
        // The element may itself sit under a condition (`s === 'closed' ? <ConfirmButton .../> : <button .../>`).
        const around = [...conds, ...outerConds(n)];
        const c = this.confirms(n);
        if (c === 'follow') {
          if (this.followProp(n, node, env, around, finish, stack)) return;
          finish(env, around, n, 'direct');
        } else if (typeof c === 'boolean') finish(env, around, n, c ? 'confirmed' : 'direct');
        else {
          // `<ActionButton danger={cond} run={...} />`: confirmed where cond holds, a plain button where it does not.
          finish(env, [...around, { expr: c, positive: true }], n, 'confirmed');
          finish(env, [...around, { expr: c, positive: false }], n, 'direct');
        }
        return;
      }
      if (ts.isFunctionLike(n) && !ts.isJsxAttribute(n.parent)) {
        const name = this.nameOf(n);
        if (!name) continue; // an inline callback: keep climbing
        if (/^[A-Z]/.test(name.text)) {
          finish(env, conds, n, 'direct'); // the body of a component (an effect, a render): nothing asks first
          return;
        }
        if (stack.has(n)) return; // recursion
        const refs = this.references(name, n);
        if (refs.length === 0) {
          finish(env, conds, n, 'direct'); // never used here: listed all the same, as if a click reached it
          return;
        }
        const next = new Set(stack).add(n);
        for (const ref of refs) {
          const callAt = ts.isCallExpression(ref.parent) && ref.parent.expression === ref ? ref.parent : null;
          // The caller's own environment applies to its arguments: bound once the climb from the call has ended.
          this.climb(ref, new Map(), conds, (callerEnv, callerConds, from, reach) => {
            const bound: Env = new Map([...callerEnv, ...env]);
            (n as ts.SignatureDeclaration).parameters.forEach((p, i) => bound.set(p, { expr: callAt?.arguments[i], env: callerEnv, dflt: p.initializer }));
            finish(bound, callerConds, from, reach);
          }, next);
        }
        return;
      }
    }
    finish(env, conds, node, 'direct');
  }

  /**
   * `<ImageCard onDelete={() => api(...)} />`: climbs on from each place ImageCard uses `onDelete` (its own ConfirmDialog,
   * a plain button, a form). Returns false when the component or the prop cannot be found here.
   */
  private followProp(attr: ts.JsxAttribute, start: ts.Node, env: Env, conds: Cond[], finish: (env: Env, conds: Cond[], from: ts.Node, reach: Reach) => void, stack: Set<ts.Node>): boolean {
    const el = attr.parent.parent as ts.JsxSelfClosingElement | ts.JsxOpeningElement;
    if (!ts.isIdentifier(el.tagName)) return false;
    const comp = this.resolveFn(el.tagName);
    if (!comp || stack.has(comp) || !this.byAbs.has(comp.getSourceFile().fileName)) return false;
    const prop = attr.name.getText();
    // `actions={{ remove: () => ..., takedown: () => ... }}`: only the uses of `actions.remove` lead to this request.
    const value = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
    const member = value && ts.isObjectLiteralExpression(value)
      ? value.properties.find((p) => p.pos <= start.pos && start.end <= p.end && p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))?.name?.getText().replace(/['"]/g, '') ?? null
      : null;
    const first = comp.parameters[0];
    if (!first) return false;
    const uses: ts.Node[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(first.name)) {
        if (ts.isPropertyAccessExpression(n) && n.name.text === prop && ts.isIdentifier(n.expression) && n.expression.text === first.name.text) uses.push(n);
      } else if (ts.isIdentifier(n) && n.text === prop && !(ts.isBindingElement(n.parent) && n.parent.name === n) && !(ts.isBindingElement(n.parent) && n.parent.propertyName === n)
        && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !(ts.isJsxAttribute(n.parent) && n.parent.name === n)
        && !(ts.isPropertySignature(n.parent))) {
        const d = lookup(prop, n);
        if (d?.kind === 'binding') {
          if (!member) uses.push(n);
          else if (ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n && n.parent.name.text === member) uses.push(n.parent);
          else if (!ts.isPropertyAccessExpression(n.parent)) uses.push(n); // passed on whole: every member may be used
        }
      }
      n.forEachChild(visit);
    };
    if (comp.body) visit(comp.body);
    if (!ts.isIdentifier(first.name) && !bindsName(first.name, prop)) return false;
    if (uses.length === 0) return false;
    const next = new Set(stack).add(comp);
    for (const u of uses) this.climb(u, new Map(), [], (innerEnv, innerConds, from, reach) => finish(new Map([...innerEnv, ...env]), [...conds, ...innerConds], from, reach), next);
    return true;
  }

  /** Whether a condition holds for the values bound so far: true, false, or null when it cannot be told. */
  private decide(c: Cond, env: Env): boolean | null {
    if ('subject' in c) {
      const v = this.literalOf(c.subject, env);
      return v === null ? null : c.in.includes(v);
    }
    const r = this.evalBool(c.expr, env);
    return r === null ? null : r === c.positive;
  }

  private literalOf(e: ts.Expression, env: Env): string | null {
    const parts = this.sym(e, e, env);
    if (parts.length === 1 && 'lit' in parts[0]!) return parts[0].lit;
    return null;
  }

  private evalBool(e: ts.Expression, env: Env): boolean | null {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (e.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      const v = this.evalBool(e.operand, env);
      return v === null ? null : !v;
    }
    if (ts.isIdentifier(e)) {
      const d = lookup(e.text, e);
      const b = d?.kind === 'param' ? env.get(d.decl) : undefined;
      const x = b?.expr ?? (b ? b.dflt : undefined);
      if (!x) return null;
      return x.kind === ts.SyntaxKind.TrueKeyword ? true : x.kind === ts.SyntaxKind.FalseKeyword ? false : null;
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        const a = this.literalOf(e.left, env);
        const b = this.literalOf(e.right, env);
        if (a === null || b === null) return null;
        return (a === b) === (op === ts.SyntaxKind.EqualsEqualsEqualsToken);
      }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
        const a = this.evalBool(e.left, env);
        const b = this.evalBool(e.right, env);
        if (op === ts.SyntaxKind.BarBarToken) return a === true || b === true ? true : a === false && b === false ? false : null;
        return a === false || b === false ? false : a === true && b === true ? true : null;
      }
    }
    return null;
  }

  private viaOf(n: ts.Node): string {
    const file = this.src(n).file;
    if (!ts.isJsxAttribute(n)) return `${file} (no control)`;
    const el = n.parent.parent as ts.JsxOpeningLikeElement;
    const tag = el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'data-mutation');
    const id = tag?.initializer && ts.isStringLiteral(tag.initializer) ? ` #${tag.initializer.text}` : '';
    return `${file} <${el.tagName.getText()} ${n.name.getText()}>${id}`;
  }

  /** `onConfirm` of ConfirmButton / ConfirmDialog, or `run` of an ActionButton marked `danger` (literally). */
  private confirms(attr: ts.JsxAttribute): boolean | ts.Expression | 'follow' {
    const el = attr.parent.parent; // JsxAttributes -> element
    if (!ts.isJsxSelfClosingElement(el) && !ts.isJsxOpeningElement(el)) return false;
    const tag = el.tagName.getText();
    const name = attr.name.getText();
    if ((tag === 'ConfirmButton' || tag === 'ConfirmDialog') && name === 'onConfirm') return true;
    if (tag === 'ConfirmButton' || tag === 'ConfirmDialog') return false;
    // A prop of one of our own components: follow it inside, to where the component calls it.
    if (/^[A-Z]\w*$/.test(tag) && tag !== 'ActionButton') return 'follow';
    if (tag === 'ActionButton' && name === 'run') {
      const danger = el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'danger');
      if (!danger) return false;
      if (!danger.initializer) return true;
      const v = ts.isJsxExpression(danger.initializer) ? danger.initializer.expression : undefined;
      if (!v || v.kind === ts.SyntaxKind.FalseKeyword) return false;
      return v.kind === ts.SyntaxKind.TrueKeyword ? true : v;
    }
    return false;
  }

  private nameOf(fn: ts.SignatureDeclaration): ts.Identifier | null {
    if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name;
    if (ts.isMethodDeclaration(fn)) return null;
    let p: ts.Node = fn.parent;
    // const x = useCallback(async () => ...) or const x = async () => ...
    if (ts.isCallExpression(p) && /^use(Callback|Memo)$/.test(p.expression.getText())) p = p.parent;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer && (p.initializer === fn || ts.isCallExpression(p.initializer))) return p.name;
    return null;
  }

  /** Every use of a named function: in its own file, and in the scanned files that import it. */
  private readonly refCache = new Map<ts.Node, ts.Identifier[]>();
  private references(name: ts.Identifier, fn: ts.Node): ts.Identifier[] {
    const hit = this.refCache.get(fn);
    if (hit) return hit;
    const found = this.findReferences(name, fn);
    this.refCache.set(fn, found);
    return found;
  }

  private findReferences(name: ts.Identifier, fn: ts.Node): ts.Identifier[] {
    const decl = fn.parent && ts.isVariableDeclaration(fn.parent) ? fn.parent : ts.isCallExpression(fn.parent) && ts.isVariableDeclaration(fn.parent.parent) ? fn.parent.parent : fn;
    const own = this.src(fn);
    const refs: ts.Identifier[] = [];
    const same = (d: Decl | null): boolean => !!d && ((d.kind === 'fn' && d.decl === decl) || (d.kind === 'var' && d.decl === decl));
    const collect = (s: Source, accept: (id: ts.Identifier) => boolean): void => {
      const visit = (n: ts.Node): void => {
        if (ts.isIdentifier(n) && n.text === name.text && n !== name && !ts.isImportSpecifier(n.parent) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !(ts.isJsxAttribute(n.parent) && n.parent.name === n) && accept(n)) refs.push(n);
        n.forEachChild(visit);
      };
      visit(s.sf);
    };
    collect(own, (id) => same(lookup(name.text, id)));
    const exported = (ts.isFunctionDeclaration(decl) ? decl.modifiers : (decl.parent?.parent as ts.VariableStatement | undefined)?.modifiers)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (exported) {
      for (const s of this.sources) {
        if (s === own) continue;
        collect(s, (id) => {
          const d = lookup(name.text, id);
          return !!d && d.kind === 'import' && d.name === name.text && resolveModule(s.abs, d.module) === own.abs;
        });
      }
    }
    return refs;
  }

  // ---- Values ----

  /** Resolves an expression to a symbolic string. */
  private sym(e: ts.Expression, at: ts.Node, env: Env, depth = 0): Part[] {
    if (depth > 20) return [{ hole: 'x', text: e.getText(), domain: {} }];
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [{ lit: e.text }];
    if (ts.isTemplateExpression(e)) {
      const parts: Part[] = [{ lit: e.head.text }];
      for (const span of e.templateSpans) parts.push(...this.sym(span.expression, at, env, depth + 1), { lit: span.literal.text });
      return parts;
    }
    if (ts.isConditionalExpression(e)) {
      const known = this.evalBool(e.condition, env);
      if (known !== null) return this.sym(known ? e.whenTrue : e.whenFalse, at, env, depth + 1);
      const a = this.sym(e.whenTrue, at, env, depth + 1);
      const b = this.sym(e.whenFalse, at, env, depth + 1);
      const la = a.length === 1 && 'lit' in a[0]! ? a[0].lit : null;
      const lb = b.length === 1 && 'lit' in b[0]! ? b[0].lit : null;
      if (la !== null && lb !== null) return [{ hole: 'choice', text: e.getText(), domain: { in: [la, lb] } }];
    }
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      // `x ?? ''` only guards against a missing value: an empty fallback is not a path of its own.
      const alts = [this.sym(e.left, at, env, depth + 1), this.sym(e.right, at, env, depth + 1)].filter((a) => !(a.length === 1 && 'lit' in a[0]! && a[0].lit === ''));
      return alts.length === 1 ? alts[0]! : [{ alt: alts }];
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return [...this.sym(e.left, at, env, depth + 1), ...this.sym(e.right, at, env, depth + 1)];
    if (ts.isIdentifier(e)) {
      const d = lookup(e.text, e);
      if (d?.kind === 'param') {
        const b = env.get(d.decl);
        if (b?.expr) return this.sym(b.expr, b.expr, b.env, depth + 1);
        if (b && !b.expr && b.dflt) return this.sym(b.dflt, b.dflt, b.env, depth + 1);
        const dom = this.mapDomain(d);
        if (dom) return [{ hole: e.text, text: e.text, domain: { in: dom } }];
      }
      if (d?.kind === 'var' && d.decl.initializer && isConst(d.decl) && !isCall(d.decl.initializer)) return this.sym(d.decl.initializer, d.decl.initializer, env, depth + 1);
      if (d?.kind === 'import') {
        const v = this.importedConst(d);
        if (v !== null) return [{ lit: v }];
      }
      if (d?.kind === 'binding') {
        // A prop of a component (`function Step({ base }: ...)`): what each `<Step base={...} />` passes.
        const passed = this.propValues(e);
        if (passed.length) return [{ alt: passed.map((x) => this.sym(x, x, new Map(), depth + 1)) }];
      }
    }
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && lookup(e.expression.text, e.expression)?.kind === 'binding') {
      // `endpoints?.importUrl`, where `endpoints={{ importUrl: '...' }}` is passed to the component.
      const objects = this.propValues(e.expression).map((x) => this.objectOf(x)).filter((x): x is ts.ObjectLiteralExpression => x !== null);
      const name = e.name.text;
      const values = objects.flatMap((o) => o.properties.filter((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === name).map((p) => p.initializer));
      if (values.length) return [{ alt: values.map((v) => this.sym(v, v, new Map(), depth + 1)) }];
    }
    if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && /^(String|encodeURIComponent)$/.test(e.expression.text) && e.arguments.length === 1) return this.sym(e.arguments[0]!, at, env, depth + 1);
    if (ts.isCallExpression(e) && ts.isIdentifier(e.expression)) {
      // A small helper that returns a template (`pathFor(id)`): resolve its return with the arguments bound.
      const fn = this.resolveFn(e.expression);
      const ret = fn ? returnedExpression(fn) : null;
      if (fn && ret) {
        const env2: Env = new Map(env);
        fn.parameters.forEach((p, i) => env2.set(p, { expr: e.arguments[i], env, dflt: p.initializer }));
        return this.sym(ret, ret, env2, depth + 1);
      }
    }
    const text = e.getText();
    const last = /^[\w$.?!]+$/.test(text) ? /([A-Za-z_$][\w$]*)!?$/.exec(text.replace(/\?\./g, '.'))?.[1] ?? 'value' : 'value';
    return [{ hole: last, text, domain: {} }];
  }

  /** `['a', 'b'].map((s) => ...)` or `CONST_LIST.map((s) => ...)`: the parameter is one of those strings. */
  private mapDomain(d: Extract<Decl, { kind: 'param' }>): string[] | null {
    if (d.index !== 0) return null;
    const call = d.fn.parent;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || !/^(map|forEach|flatMap)$/.test(call.expression.name.text)) return null;
    let arr: ts.Expression = call.expression.expression;
    while (ts.isParenthesizedExpression(arr) || ts.isAsExpression(arr)) arr = arr.expression;
    if (ts.isIdentifier(arr)) {
      const v = lookup(arr.text, arr);
      if (v?.kind === 'var' && v.decl.initializer) arr = v.decl.initializer;
      while (ts.isParenthesizedExpression(arr) || ts.isAsExpression(arr) || ts.isSatisfiesExpression(arr)) arr = arr.expression;
    }
    if (ts.isArrayLiteralExpression(arr) && arr.elements.every((x) => ts.isStringLiteral(x))) return arr.elements.map((x) => (x as ts.StringLiteral).text);
    return null;
  }

  /** The expressions passed for a destructured prop of a component, at every place the component is rendered. */
  private propValues(id: ts.Identifier): ts.Expression[] {
    let fn: ts.Node | undefined = id.parent;
    while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
    // Find the component whose first parameter destructures this name.
    for (let n: ts.Node | undefined = id; n; n = n.parent) {
      if (!ts.isFunctionLike(n)) continue;
      const first = n.parameters[0];
      if (!first || ts.isIdentifier(first.name) || !bindsName(first.name, id.text)) continue;
      const name = this.nameOf(n);
      if (!name || !/^[A-Z]/.test(name.text)) return [];
      const out: ts.Expression[] = [];
      for (const ref of this.references(name, n)) {
        const el = ref.parent;
        if (!(ts.isJsxSelfClosingElement(el) || ts.isJsxOpeningElement(el)) || el.tagName !== ref) continue;
        for (const a of el.attributes.properties) {
          if (!ts.isJsxAttribute(a) || a.name.getText() !== id.text || !a.initializer) continue;
          if (ts.isStringLiteral(a.initializer)) out.push(a.initializer);
          else if (ts.isJsxExpression(a.initializer) && a.initializer.expression) out.push(a.initializer.expression);
        }
      }
      return out;
    }
    return [];
  }

  /** A function by name: declared in this file, or exported by a module that this file imports. */
  private resolveFn(id: ts.Identifier): ts.FunctionLikeDeclaration | null {
    const d = lookup(id.text, id);
    const asFn = (x: Decl | null): ts.FunctionLikeDeclaration | null =>
      x?.kind === 'fn' ? x.decl : x?.kind === 'var' && x.decl.initializer && (ts.isArrowFunction(x.decl.initializer) || ts.isFunctionExpression(x.decl.initializer)) ? x.decl.initializer : null;
    if (d?.kind !== 'import') return asFn(d);
    const target = resolveModule(d.sf.fileName, d.module);
    if (!target) return null;
    const sf = this.byAbs.get(target)?.sf ?? ts.createSourceFile(target, readFileSync(target, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === d.name) return st;
      if (ts.isVariableStatement(st)) for (const v of st.declarationList.declarations) if (ts.isIdentifier(v.name) && v.name.text === d.name) return asFn({ kind: 'var', decl: v });
    }
    return null;
  }

  private importedConst(d: Extract<Decl, { kind: 'import' }>): string | null {
    const target = resolveModule(d.sf.fileName, d.module);
    if (!target) return null;
    const sf = this.byAbs.get(target)?.sf ?? ts.createSourceFile(target, readFileSync(target, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const s of sf.statements) {
      if (!ts.isVariableStatement(s)) continue;
      for (const v of s.declarationList.declarations) {
        if (ts.isIdentifier(v.name) && v.name.text === d.name && v.initializer && (ts.isStringLiteral(v.initializer) || ts.isNoSubstitutionTemplateLiteral(v.initializer))) return v.initializer.text;
      }
    }
    return null;
  }

  /**
   * The fields of a body that change what a request does (status, archived, enabled…), or null when the body cannot be
   * read: then a status hidden in it would be missed, and the scan reports it. Spreads are followed.
   */
  private bodyOf(e: ts.Expression | undefined, at: ts.Node, env: Env, depth = 0, strict = false): Map<string, Part[]> | null {
    const out = new Map<string, Part[]>();
    if (!e) return out;
    if (depth > 10) return null;
    let x: ts.Expression = e;
    for (let i = 0; i < 5; i++) {
      while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isSatisfiesExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
      if (!ts.isIdentifier(x)) break;
      const d = lookup(x.text, x);
      if (d?.kind === 'param' && env.get(d.decl)?.expr) { const b = env.get(d.decl)!; x = b.expr!; env = b.env; continue; }
      if (d?.kind === 'var' && d.decl.initializer) { x = d.decl.initializer; continue; }
      break;
    }
    if (ts.isCallExpression(x) && x.expression.getText() === 'JSON.stringify' && x.arguments[0]) return this.bodyOf(x.arguments[0], at, env, depth + 1, strict);
    if (ts.isCallExpression(x) && ts.isIdentifier(x.expression)) {
      // A helper that builds the body (`transitionBody(status, version)`): read what it returns, with the arguments bound.
      const fn = this.resolveFn(x.expression);
      const ret = fn ? returnedExpression(fn) : null;
      if (fn && ret) {
        const env2: Env = new Map(env);
        const call = x;
        fn.parameters.forEach((p, i) => env2.set(p, { expr: call.arguments[i], env, dflt: p.initializer }));
        return this.bodyOf(ret, ret, env2, depth + 1, strict);
      }
      if (fn) {
        // Several returns: every object it may return.
        const rets: ts.Expression[] = [];
        const visit = (n: ts.Node): void => { if (ts.isReturnStatement(n) && n.expression) rets.push(n.expression); if (!ts.isFunctionLike(n)) n.forEachChild(visit); };
        if (fn.body) fn.body.forEachChild(visit);
        if (rets.length) {
          const env2: Env = new Map(env);
          const call = x;
          fn.parameters.forEach((p, i) => env2.set(p, { expr: call.arguments[i], env, dflt: p.initializer }));
          return this.mergeBodies(rets.map((r) => this.bodyOf(r, r, env2, depth + 1, strict)));
        }
      }
    }
    if (ts.isConditionalExpression(x)) return this.mergeBodies([this.bodyOf(x.whenTrue, at, env, depth + 1, strict), this.bodyOf(x.whenFalse, at, env, depth + 1, strict)]);
    const obj = this.objectOf(x);
    if (!obj) {
      // A file, form data or text that is not an object of fields has no status in it.
      if (ts.isIdentifier(x) || ts.isNewExpression(x) || ts.isStringLiteral(x) || ts.isTemplateExpression(x)) {
        const text = x.getText();
        if (ts.isNewExpression(x) || /^(file|blob|form|data|csv|text)$/i.test(text)) return out;
      }
      // A whole body taken from a form or built elsewhere: its fields are the form's, read where the key is checked (a
      // status endpoint whose status cannot be read fails there). Inside a spread it could hide a status: reported.
      return strict ? null : out;
    }
    for (const p of obj.properties) {
      if (ts.isSpreadAssignment(p)) {
        const inner = this.bodyOf(p.expression, at, env, depth + 1, true);
        // A spread whose fields cannot be read here (form values, another component's fields): marked in the key as
        // `{...}`, so the registry must say what those fields are, and a status endpoint with one fails the check.
        if (inner === null) { out.set('...', [{ lit: '' }]); continue; }
        for (const [k, v] of inner) out.set(k, v);
        continue;
      }
      const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
      if (!name || !(DISCRIMINATORS as readonly string[]).includes(name)) continue;
      if (ts.isPropertyAssignment(p)) {
        const v = p.initializer;
        if (v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword) out.set(name, [{ lit: v.getText() }]);
        else out.set(name, this.sym(v, v, env));
      } else if (ts.isShorthandPropertyAssignment(p)) out.set(name, this.sym(p.name, p.name, env));
    }
    return out;
  }

  /** Bodies that one of several branches sends: a field set in any branch may be sent, as one of its values. */
  private mergeBodies(all: Array<Map<string, Part[]> | null>): Map<string, Part[]> | null {
    if (all.some((b) => b === null)) return null;
    const out = new Map<string, Part[]>();
    const keys = new Set(all.flatMap((b) => [...b!.keys()]));
    for (const k of keys) {
      const vals = all.map((b) => b!.get(k)).filter((v): v is Part[] => v !== undefined);
      out.set(k, vals.length === 1 ? vals[0]! : [{ alt: vals }]);
    }
    return out;
  }

  /** Renders the request as keys: one per value a narrowed hole can take; an open hole stays `:name`. */
  private keys(req: Request, conds: Cond[], fetchPrefix: boolean): string[] {
    const expand = (parts: Part[]): string[] => {
      let acc = [''];
      for (const p of parts) {
        if ('lit' in p) { acc = acc.map((a) => a + p.lit); continue; }
        if ('alt' in p) { const alts = p.alt.flatMap(expand); acc = acc.flatMap((a) => alts.map((v) => a + v)); continue; }
        const dom = narrowed(p, conds);
        if (dom.in) acc = acc.flatMap((a) => dom.in!.map((v) => a + v));
        else acc = acc.map((a) => a + `:${p.hole}${dom.notIn?.length ? `!${dom.notIn.join('|')}` : ''}`);
      }
      return acc;
    };
    const methods = expand(req.method).map((m) => (METHODS.has(m.toUpperCase()) ? m.toUpperCase() : m));
    let paths = expand(req.path).map((p) => p.split('?')[0]!);
    // fetch and XHR name the proxy (`/api/...`); anything else is a route of the web app itself.
    if (fetchPrefix) paths = paths.map((p) => (/^\/api(?=[/:])/.test(p) ? p.slice(4) : `web:${p}`));
    let bodies = [''];
    for (const [k, v] of [...req.body.entries()].sort(([a], [b]) => a.localeCompare(b))) bodies = bodies.flatMap((b) => (k === '...' ? [`${b}{...}`] : expand(v).map((x) => `${b}{${k}=${x}}`)));
    return methods.flatMap((m) => paths.flatMap((p) => bodies.map((b) => `${m} ${p}${b ? ` ${b}` : ''}`)));
  }
}

type Cond = { expr: ts.Expression; positive: boolean } | { subject: ts.Expression; in: string[] };

/** The conditions above a node, up to the function that renders it. */
function outerConds(node: ts.Node): Cond[] {
  const out: Cond[] = [];
  let prev: ts.Node = node;
  for (let n: ts.Node | undefined = node.parent; n && !ts.isSourceFile(n); prev = n, n = n.parent) {
    if (ts.isConditionalExpression(n) && prev !== n.condition) out.push({ expr: n.condition, positive: prev === n.whenTrue });
    if (ts.isIfStatement(n) && prev !== n.expression) out.push({ expr: n.expression, positive: prev === n.thenStatement });
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && prev === n.right) out.push({ expr: n.left, positive: true });
    if (ts.isFunctionDeclaration(n)) break;
  }
  return out;
}

function isCall(e: ts.Expression): boolean {
  while (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
  return ts.isCallExpression(e);
}

function isConst(d: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Const) !== 0;
}

function returnedExpression(fn: ts.FunctionLikeDeclaration): ts.Expression | null {
  if (!fn.body) return null;
  if (!ts.isBlock(fn.body)) return fn.body;
  const r = fn.body.statements.filter(ts.isReturnStatement);
  return r.length === 1 && r[0]!.expression ? r[0]!.expression : null;
}

/** What the conditions on the way allow for a hole: `x === 'a' || x === 'b'`, `x !== 'a'`, `['a'].includes(x)`. */
function narrowed(p: { text: string; domain: Domain }, conds: Cond[]): Domain {
  let dom: Domain = { ...p.domain };
  for (const c of conds) {
    const facts = 'subject' in c
      ? (c.subject.getText().replace(/\s+/g, '') === p.text.replace(/\s+/g, '') ? { ifTrue: { in: c.in }, ifFalse: { notIn: c.in } } : null)
      : factsOf(c.expr, p.text);
    const positive = 'subject' in c ? true : c.positive;
    if (!facts) continue;
    const allowIn = positive ? facts.ifTrue : facts.ifFalse;
    if (allowIn.in) dom = { in: (dom.in ?? allowIn.in).filter((v) => allowIn.in!.includes(v) && !(dom.notIn ?? []).includes(v)) };
    else if (allowIn.notIn) {
      if (dom.in) dom = { in: dom.in.filter((v) => !allowIn.notIn!.includes(v)) };
      else dom = { notIn: [...new Set([...(dom.notIn ?? []), ...allowIn.notIn])].sort() };
    }
  }
  return dom;
}

function factsOf(e: ts.Expression, text: string): { ifTrue: Domain; ifFalse: Domain } | null {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const strip = (s: string) => s.replace(/\s+/g, '').replace(/\?\./g, '.');
  // A flag used as it is (`archived: !e.archived` under `danger={!e.archived}`).
  if (strip(e.getText()) === strip(text)) return { ifTrue: { in: ['true'] }, ifFalse: { in: ['false'] } };
  if (strip(`!${e.getText()}`) === strip(text) || strip(e.getText()) === strip(`!${text}`)) return { ifTrue: { in: ['false'] }, ifFalse: { in: ['true'] } };
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
      const [subject, lit] = ts.isStringLiteral(e.right) ? [e.left, e.right.text] : ts.isStringLiteral(e.left) ? [e.right, e.left.text] : [null, null];
      if (!subject || lit === null || strip(subject.getText()) !== strip(text)) return null;
      const eq = { in: [lit] };
      const ne = { notIn: [lit] };
      return op === ts.SyntaxKind.EqualsEqualsEqualsToken ? { ifTrue: eq, ifFalse: ne } : { ifTrue: ne, ifFalse: eq };
    }
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const a = factsOf(e.left, text);
      const b = factsOf(e.right, text);
      if (!a || !b) return null;
      // a || b: true when either; false when neither. a && b: the mirror.
      const or = (x: Domain, y: Domain): Domain | null => (x.in && y.in ? { in: [...x.in, ...y.in] } : null);
      const and = (x: Domain, y: Domain): Domain | null => (x.notIn && y.notIn ? { notIn: [...x.notIn, ...y.notIn] } : null);
      const t = op === ts.SyntaxKind.BarBarToken ? or(a.ifTrue, b.ifTrue) : and(a.ifTrue, b.ifTrue);
      const f = op === ts.SyntaxKind.BarBarToken ? and(a.ifFalse, b.ifFalse) : or(a.ifFalse, b.ifFalse);
      if (!t || !f) return null;
      return { ifTrue: t, ifFalse: f };
    }
  }
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    const f = factsOf(e.operand, text);
    return f ? { ifTrue: f.ifFalse, ifFalse: f.ifTrue } : null;
  }
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'includes' && e.arguments.length === 1 && strip(e.arguments[0]!.getText()) === strip(text)) {
    let arr: ts.Expression = e.expression.expression;
    if (ts.isIdentifier(arr)) {
      const d = lookup(arr.text, arr);
      if (d?.kind === 'var' && d.decl.initializer) arr = d.decl.initializer;
      while (ts.isAsExpression(arr) || ts.isParenthesizedExpression(arr) || ts.isSatisfiesExpression(arr)) arr = arr.expression;
    }
    if (ts.isArrayLiteralExpression(arr) && arr.elements.every(ts.isStringLiteral)) {
      const vals = arr.elements.map((x) => (x as ts.StringLiteral).text);
      return { ifTrue: { in: vals }, ifFalse: { notIn: vals } };
    }
  }
  return null;
}
