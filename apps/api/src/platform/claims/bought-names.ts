/**
 * Task 22.5: the names a booking was made under, as the customer was shown them. Stored on the original snapshot
 * (version 1); a booking made before they were stored reads the current names.
 */
export const BOUGHT_NAMES = { where: { version: 1 }, select: { shownNames: true } } as const;

export function boughtNames<R, P>(snapshots: ReadonlyArray<{ shownNames?: unknown }>, raceName: R, packageName: P): { raceName: R; packageName: P } {
  const shown = snapshots.find((s) => s.shownNames)?.shownNames as { raceName: R; packageName: P } | undefined;
  return shown ? { raceName: shown.raceName, packageName: shown.packageName } : { raceName, packageName };
}
