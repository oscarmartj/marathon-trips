import { statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Prisma } from '../../generated/prisma/client';
import { AppError } from './safe-error';

/**
 * Task 24.1: what may be written to the log about an error. Every part is safe by where it comes from, not by redaction:
 * the class name of our code or a library's, the safe code, and places in files that exist in this application. The
 * message, `name`, `cause`, `meta`, `detail` and every other property can quote a value and are never read into a line.
 */
export interface ErrorTrace {
  /** Class name of the error; for a thrown value that is not an object, its type. */
  error: string;
  /** A code of ours, a Prisma code or an SQLSTATE; anything else is `unexpected_error`. */
  code: string;
  /** `file:line:column`, relative to the application root, innermost first. */
  stack: string[];
}

/** The repository root, or /app in the image: src/platform/errors and dist/platform/errors are equally deep. */
const ROOT = resolve(__dirname, '../../../../..');
const MAX_FRAMES = 30;
/** How error classes are named, here and in the libraries: a class called anything else is `other`. */
const ERROR_CLASS = /^(?:[A-Z][A-Za-z0-9]{0,60})?(?:Error|Exception)$/;
const FRAME = /^\s+at (?:.*\()?((?:file:\/\/)?\/[^()\s]+):(\d{1,7}):(\d{1,7})\)?$/;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

/** From the prototype: `err.name` can be assigned, and `err.constructor` can be an own property. */
function className(err: unknown): string {
  if (err === null) return 'null';
  if (typeof err !== 'object' && typeof err !== 'function') return typeof err;
  const name: unknown = (Object.getPrototypeOf(err) as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  return typeof name === 'string' && (ERROR_CLASS.test(name) || name === 'Object') ? name : 'other';
}

/** `code` is a property like any other and can hold anything, so only the three shapes we know come out. */
function safeCode(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== 'string') return 'unexpected_error';
  if (err instanceof AppError) return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(code) && code.length <= 64 ? code : 'unexpected_error';
  if (err instanceof Prisma.PrismaClientKnownRequestError) return /^P\d{4}$/.test(code) ? `prisma_${code}` : 'unexpected_error';
  // Every SQLSTATE of PostgreSQL, and ours (MT409), has a digit; EPIPE or a surname has none.
  return /^(?=.*\d)[0-9A-Z]{5}$/.test(code) ? `pg_${code}` : 'unexpected_error';
}

/** The frame's file relative to the root, or null unless it is a source file that exists there. */
function ownFile(file: string): string | null {
  const path = resolve(file.startsWith('file://') ? fileURLToPath(file) : file);
  if (!path.startsWith(ROOT + sep) || !SOURCE_FILE.test(path)) return null;
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  // pnpm's store repeats the package name in a long folder: what follows the last node_modules says it all.
  const shown = relative(ROOT, path);
  return shown.slice(Math.max(0, shown.lastIndexOf('node_modules/')));
}

/**
 * The stack without its header. A message can imitate frames, so it is cut off first; if it was changed after the stack
 * was taken and is not found, only names of files that exist can come out anyway. Function names are left out: a
 * computed method name can be a value, and the file and line say where the frame is without it.
 */
function frames(err: unknown): string[] {
  const { stack, message } = (err ?? {}) as { stack?: unknown; message?: unknown };
  if (typeof stack !== 'string') return [];
  const at = typeof message === 'string' && message !== '' ? stack.indexOf(message) : -1;
  const inHeader = at >= 0 && !stack.slice(0, at).includes('\n');
  const out: string[] = [];
  for (const line of (inHeader ? stack.slice(at + (message as string).length) : stack).split('\n')) {
    const m = FRAME.exec(line);
    const file = m ? ownFile(m[1]!) : null;
    if (file) out.push(`${file}:${m![2]}:${m![3]}`);
    if (out.length === MAX_FRAMES) break;
  }
  return out;
}

/** Runs `read`; an error made to throw when it is looked at must not break the answer or the line about it. */
export function readSafely<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

export const errorTrace = (err: unknown): ErrorTrace => ({
  error: readSafely(() => className(err), 'other'),
  code: readSafely(() => safeCode(err), 'unexpected_error'),
  stack: readSafely(() => frames(err), []),
});

type Facts = Record<string, string | number>;
interface Withheld { where: string; error: string; code: string; count: number }

/** Full traces of one failure (same place, class, code and first frame), and of all of them, in a minute. */
export const TRACES_PER_FAILURE = 5;
export const TRACES_PER_MINUTE = 60;
const MINUTE_MS = 60_000;
const MAX_GROUPS = 10;

/**
 * Writes traces, a bounded number a minute: the container's log has a size limit, so a storm of errors would otherwise push
 * out the ones that matter. What is not written is counted, in one line when the minute ends.
 */
export class TraceLog {
  private written = 0;
  private readonly seen = new Map<string, number>();
  private readonly withheld = new Map<string, Withheld>();
  private withheldCount = 0;
  private timer: NodeJS.Timeout | null = null;
  private log: ((line: string) => void) | null = null;

  /** One line: a fixed label and JSON. `facts` are ids, codes and names chosen in code, never a value from a person. */
  write(log: (line: string) => void, label: string, facts: Facts, err: unknown): void {
    const trace = errorTrace(err);
    const where = String(facts.route ?? facts.queue ?? facts.consumer ?? label);
    const failure = [label, where, trace.error, trace.code, trace.stack[0] ?? ''].join(' ');
    this.log = log;
    this.timer ??= setTimeout(() => this.flush(), MINUTE_MS).unref();
    const times = this.seen.get(failure) ?? 0;
    if (times < TRACES_PER_FAILURE && this.written < TRACES_PER_MINUTE) {
      this.seen.set(failure, times + 1);
      this.written++;
      log(`${label} ${JSON.stringify({ ...facts, ...trace })}`);
      return;
    }
    this.withheldCount++;
    const group = this.withheld.get(failure);
    if (group) group.count++;
    else if (this.withheld.size < MAX_GROUPS) this.withheld.set(failure, { where, error: trace.error, code: trace.code, count: 1 });
  }

  /** The end of the minute: says what was withheld, if anything, and starts again. */
  flush(): void {
    const { log, withheldCount: count } = this;
    const groups = [...this.withheld.values()];
    this.reset();
    if (log && count > 0) log(`traces withheld ${JSON.stringify({ count, groups })}`);
  }

  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.written = 0;
    this.withheldCount = 0;
    this.seen.clear();
    this.withheld.clear();
  }
}

/** The process's one: requests and jobs share the bound because they share the log. */
export const traces = new TraceLog();
