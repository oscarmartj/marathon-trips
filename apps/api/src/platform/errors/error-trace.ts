import { statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeError } from './safe-error';

/**
 * Task 24.1: what may be written to the log about an error. Every part is safe by where it comes from, not by redaction:
 * the class name of our code or a library's, the safe code, and places in files that exist in this application. The
 * message, `name`, `cause`, `meta`, `detail` and every other property can quote a value and are never read into a line.
 */
export interface ErrorTrace {
  /** Class name of the error; for a thrown value that is not an object, its type. */
  error: string;
  /** safeError's code. */
  code: string;
  /** `file:line:column`, relative to the application root, innermost first. */
  stack: string[];
}

/** The repository root, or /app in the image: src/platform/errors and dist/platform/errors are equally deep. */
const ROOT = resolve(__dirname, '../../../../..');
const MAX_FRAMES = 30;
const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/;
const FRAME = /^\s+at (?:.*\()?((?:file:\/\/)?\/[^()\s]+):(\d{1,7}):(\d{1,7})\)?$/;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

/** From the prototype: `err.name` can be assigned, and `err.constructor` can be an own property. */
function className(err: unknown): string {
  if (err === null) return 'null';
  if (typeof err !== 'object' && typeof err !== 'function') return typeof err;
  const name: unknown = (Object.getPrototypeOf(err) as { constructor?: { name?: unknown } } | null)?.constructor?.name;
  return typeof name === 'string' && IDENTIFIER.test(name) ? name : 'unknown';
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
  error: readSafely(() => className(err), 'unknown'),
  code: readSafely(() => safeError(err).code, 'unexpected_error'),
  stack: readSafely(() => frames(err), []),
});

/** One line: a fixed label and JSON. `facts` are ids, codes and names chosen in code, never a value from a person. */
export const traceLine = (label: string, facts: Record<string, string | number>, err: unknown): string => `${label} ${JSON.stringify({ ...facts, ...errorTrace(err) })}`;
