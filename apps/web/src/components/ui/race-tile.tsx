import type { ReactNode } from 'react';
import { Button } from './button';
import { ArtPlaceholder } from './art-placeholder';

export interface RaceTileProps {
  /** The race name (the card's heading). */
  name: string;
  /** Where the action goes: the race page for `open`, the alerts form (`#alerts`) for `coming-soon`. */
  href: string;
  /** What the action says, such as "See the race" or "Tell me when it opens". The race name is added for screen readers. */
  ctaLabel: string;
  /** The line above the name: the status and dates, for example "Open for booking · 30 to 31 Oct 2027". */
  eyebrow?: ReactNode;
  /** Place and distances, for example "Kangerlussuaq, Greenland · Marathon or half". */
  subtitle?: ReactNode;
  /** The photo (a `ResponsiveImage`, `alt=""`: the name is right beside it). Without it the tile shows `ArtPlaceholder`. */
  media?: ReactNode;
  /** `open`: lime action. `coming-soon`: outlined action and a muted frame. */
  variant?: 'open' | 'coming-soon';
  headingLevel?: 2 | 3;
  /** Optional extra content between the subtitle and the action (claim badges, a date notice). Only what the API reports. */
  extra?: ReactNode;
}

/**
 * A large race card for the home page, collections and the list (task 17.1): the photo dominates, then status and dates, the
 * name, place and one action. It works the same for 3 races or 50: nothing in it is specific to a race. Never pass sample
 * text: a race without dates passes no `eyebrow`. The action is the only link, so the card has one tab stop.
 */
export function RaceTile({ name, href, ctaLabel, eyebrow, subtitle, media, variant = 'open', headingLevel = 3, extra }: RaceTileProps) {
  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  return (
    <article className={`race-tile race-tile--${variant}`}>
      <div className="race-tile__media">{media ?? <ArtPlaceholder ratio="4:3" seed={name} />}</div>
      <div className="race-tile__body">
        {eyebrow ? <p className="race-tile__eyebrow">{eyebrow}</p> : null}
        <Heading className="race-tile__name">{name}</Heading>
        {subtitle ? <p className="race-tile__subtitle">{subtitle}</p> : null}
        {extra}
        <Button href={href} variant={variant === 'open' ? 'lime' : 'outline-light'} className="race-tile__cta">
          {ctaLabel}
          <span className="visually-hidden">: {name}</span>
        </Button>
      </div>
    </article>
  );
}
