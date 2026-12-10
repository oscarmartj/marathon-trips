import { brand, raceAccentHex } from '@mt/shared';
import { t } from '@/lib/i18n-admin';
import type { DayRow, DayMode, FactRow, ListRow } from '@/lib/race-story-panel';

// Task 17.2: the preview of the race story, drawn on the night colour with the chosen accent, as the public race page will
// show it (task 17.6). Colours come from the brand file; the accent is the colour of the key, or the brand accent for none.

const night = { background: brand.colours.night, color: brand.colours.onNight, padding: '1rem', borderRadius: 8 } as const;

export function FactsPreview({ accent, facts }: { accent: string; facts: readonly FactRow[] }) {
  const colour = raceAccentHex(accent) ?? brand.colours.accent;
  const shown = facts.filter((f) => { return f.value.trim() && f.label.trim(); });
  if (shown.length === 0) return <p>{t('admin.catalogue.story.previewEmpty')}</p>;
  return (
    <div style={night} data-testid="facts-preview">
      <ul className="plain-list" style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem', margin: 0, padding: 0 }}>
        {shown.map((f, i) => (
          <li key={i} style={{ listStyle: 'none' }}>
            <strong style={{ display: 'block', fontSize: '1.75rem', color: colour }}>{f.value}</strong>
            <span>{f.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function KnowPreview({ items }: { items: readonly ListRow[] }) {
  const shown = items.filter((i) => { return i.text.trim(); });
  if (shown.length === 0) return <p>{t('admin.catalogue.story.previewEmpty')}</p>;
  return (
    <ul data-testid="know-preview">
      {shown.map((i, n) => (
        <li key={n}>{i.text}</li>
      ))}
    </ul>
  );
}

/** Day cards in the order the API will store them (by date, or by day number); a race day has the accent colour on night. */
export function ItineraryPreview({ mode, days, accent }: { mode: DayMode; days: readonly DayRow[]; accent: string }) {
  const colour = raceAccentHex(accent) ?? brand.colours.accent;
  const shown = days.filter((d) => { return d.title.trim() && d.when.trim(); });
  if (shown.length === 0) return <p>{t('admin.catalogue.story.previewEmpty')}</p>;
  const sorted = [...shown].sort((a, b) => (mode === 'dates' ? a.when.localeCompare(b.when) : Number(a.when) - Number(b.when)));
  return (
    <ol className="plain-list" data-testid="itinerary-preview" style={{ display: 'grid', gap: '0.75rem', gridTemplateColumns: 'repeat(auto-fit, minmax(12rem, 1fr))', margin: 0, padding: 0 }}>
      {sorted.map((d, i) => (
        <li key={i} data-race-day={d.raceDay ? 'true' : 'false'} style={d.raceDay ? { ...night, listStyle: 'none' } : { background: brand.colours.surfaceMuted, color: brand.colours.ink, padding: '1rem', borderRadius: 8, listStyle: 'none' }}>
          <strong style={d.raceDay ? { color: colour } : undefined}>{mode === 'dates' ? d.when : t('admin.catalogue.story.dayLabel', { number: d.when })}</strong>
          {d.raceDay ? <span> {t('admin.catalogue.story.raceDayBadge')}</span> : null}
          <h4 style={{ margin: '0.25rem 0' }}>{d.title}</h4>
          {d.text.trim() ? <p style={{ margin: 0 }}>{d.text}</p> : null}
        </li>
      ))}
    </ol>
  );
}
