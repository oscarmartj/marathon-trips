#!/usr/bin/env node
// Task 24.8: fails on a high or critical advisory in the production dependencies. Exceptions live only in
// scripts/audit-exceptions.json, each with a review-by date after which it fails again. Needs the registry: an answer that
// cannot be read is a failure, never a pass. `node scripts/check-audit.mjs`. No dependencies.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The calendar day in UTC, as YYYY-MM-DD. */
export const isoDay = (date) => date.toISOString().slice(0, 10);
const realDay = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && isoDay(new Date(text)) === text;
/** Only these pass without an exception; anything else (high, critical, or a word not known here) fails. */
const TOLERATED = ['info', 'low', 'moderate'];

export function checkExceptions(list, today) {
  if (!Array.isArray(list)) return ['audit-exceptions.json must be a list'];
  return list.flatMap((e, i) => {
    const label = `exception ${i + 1} (${e?.package ?? '?'} ${e?.advisory ?? '?'})`;
    const missing = ['package', 'advisory', 'reason', 'reviewBy'].filter((k) => typeof e?.[k] !== 'string' || !e[k].trim());
    if (missing.length > 0) return [`${label}: missing ${missing.join(', ')}`];
    if (!realDay(e.reviewBy)) return [`${label}: reviewBy must be a date as YYYY-MM-DD`];
    return e.reviewBy < today ? [`${label}: expired on ${e.reviewBy}; upgrade, or look at it again and set a new date`] : [];
  });
}

export function checkAudit(output, exceptions, today) {
  const errors = checkExceptions(exceptions, today);
  const notes = [];
  let report = null;
  try {
    report = JSON.parse(output);
  } catch {
    // handled below
  }
  if (!report?.advisories || !report?.metadata || report.error) {
    return { errors: [...errors, `the audit report could not be read: ${String(output).slice(0, 500) || '(no output)'}`], notes };
  }
  const list = Array.isArray(exceptions) ? exceptions : [];
  const found = Object.values(report.advisories);
  const same = (e, a) => e?.package === a.module_name && e?.advisory === a.github_advisory_id;
  for (const a of found) {
    if (TOLERATED.includes(a.severity)) continue;
    const paths = (a.findings ?? []).flatMap((f) => (f.paths ?? []).map((p) => `${f.version} via ${p}`));
    const text = `${a.severity}: ${a.module_name} ${a.github_advisory_id} "${a.title}" (${paths.join('; ')})`;
    if (list.some((e) => same(e, a))) notes.push(`excepted ${text}`);
    else errors.push(text);
  }
  for (const e of list) if (!found.some((a) => same(e, a))) notes.push(`exception for ${e.package} ${e.advisory} is no longer reported: remove it`);
  return { errors, notes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  // pnpm exits non-zero when it finds anything, so the report decides, not the exit code.
  const run = spawnSync('pnpm', ['audit', '--prod', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300_000 });
  const exceptions = JSON.parse(readFileSync(join(root, 'scripts/audit-exceptions.json'), 'utf8'));
  const { errors, notes } = checkAudit(run.stdout || run.stderr || String(run.error ?? ''), exceptions, isoDay(new Date()));
  for (const note of notes) console.log(`check-audit: ${note}`);
  if (errors.length > 0) {
    console.error(`check-audit: ${errors.length} problem(s)\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log('check-audit: ok');
}
