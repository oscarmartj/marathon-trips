// Task 23.3: the one place the dates of the sample trip come from. Every date is an offset from today's Brisbane day (the
// day the product works in), so the suite does not fail because the calendar moves. The offsets are the distances the
// fixed sample trip had on 30 December 2026, so cancellation tiers, reminders and deadlines stay in the same tier.
// No imports: the browser tests (apps/web/e2e) use this file too.

const DAY_MS = 86_400_000;

/** A calendar date (YYYY-MM-DD) moved by a number of days. */
export const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Today's calendar date in Brisbane. */
export const today = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(new Date());

const untilMidnight = async (offsetHours: number): Promise<void> => {
  const left = DAY_MS - ((Date.now() + offsetHours * 3_600_000) % DAY_MS);
  if (left <= 30_000) await new Promise((resolve) => setTimeout(resolve, left + 1_000));
};

// Task 25.3: for a test that counts days from today() and relies on the API reading that same day later, with no day to
// spare. In the last 30 seconds before midnight it waits for the new day; otherwise it returns at once.
export const clearOfMidnight = (): Promise<void> => untilMidnight(10);
/** The same for a rule that counts the UTC day. */
export const clearOfUtcMidnight = (): Promise<void> => untilMidnight(0);

// Read once, when a test file loads: the trip and every date counted from it then agree, even when the run passes midnight.
// Where a test needs the day it is at that moment, use today().
const loadedOn = today();

/** The calendar date a number of days from the Brisbane day the test file loaded on (negative for the past). */
export const daysFromToday = (days: number): string => addDays(loadedOn, days);

const raceDay = daysFromToday(172);

/** The sample trip: balance due, check-in, race day, check-out, and the year of its edition. */
export const trip = Object.freeze({
  balanceDue: daysFromToday(109),
  start: daysFromToday(170),
  raceDay,
  end: daysFromToday(173),
  year: Number(raceDay.slice(0, 4)),
});

/** The race day of an edition in another year: the sample race's month and day (29 February becomes the 28th). */
export const raceDayIn = (year: number): string => `${year}-${trip.raceDay.slice(5) === '02-29' ? '02-28' : trip.raceDay.slice(5)}`;

/** A date as the product writes it for people, e.g. "18 June 2027". */
export const longDate = (date: string): string => new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** A date in the short form the panel and the account pages show, e.g. "18 Apr 2027". */
export const mediumDate = (date: string): string => new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** The year of a calendar date. */
export const yearOf = (date: string): number => Number(date.slice(0, 4));
