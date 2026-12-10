export interface DayCardProps {
  /** The date or the day number: "Thu 28 Oct" or "Day 1". */
  label: string;
  title: string;
  text?: string;
  /** Race day: dark card with a lime label. Say it in words too (in the title or text), not only by colour. */
  raceDay?: boolean;
  headingLevel?: 3 | 4;
}

/** One day of the itinerary (task 17.1). Put several in a `CardGrid ordered`, in date order. */
export function DayCard({ label, title, text, raceDay = false, headingLevel = 3 }: DayCardProps) {
  const Heading = `h${headingLevel}` as 'h3' | 'h4';
  return (
    <div className={`day-card${raceDay ? ' day-card--race' : ''}`}>
      <p className="day-card__label">{label}</p>
      <Heading className="day-card__title">{title}</Heading>
      {text ? <p className="day-card__text">{text}</p> : null}
    </div>
  );
}
