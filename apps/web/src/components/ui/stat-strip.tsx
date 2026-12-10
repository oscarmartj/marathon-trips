export interface Stat {
  /** A short figure: "42.2 km", "-5 °C", "Ice + gravel". */
  value: string;
  /** What it is: "Marathon, Saturday". */
  label: string;
}

/**
 * The strip of challenge figures (task 17.1): up to four, in a row from tablet width and stacked below it. A description
 * list, so a screen reader hears each label with its value. Colour follows the block (lime figures on night, red on light;
 * `--tone` for a race accent). Pass only figures that exist: with none it renders nothing.
 */
export function StatStrip({ stats }: { stats: readonly Stat[] }) {
  if (stats.length === 0) return null;
  return (
    <dl className="stat-strip">
      {stats.slice(0, 4).map((s) => (
        <div className="stat-strip__item" key={`${s.label}|${s.value}`}>
          <dt className="stat-strip__label">{s.label}</dt>
          <dd className="stat-strip__value">{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}
