// The latest days a customer may have to pay (task 22.8). The one place that states the rule: a sale (approval, instant
// booking, quote acceptance), a move of the package and every page that shows a date read it from here.
import { addDays } from './engine';

/** The business time zone has no daylight saving (plan 0.1, assumption 1): the start of a day there is UTC+10. */
const startOfDay = (date: string): number => Date.parse(`${date}T00:00:00.000+10:00`);

/**
 * Nothing is due after the trip has left: the approval and the deposit end by the day before departure, the balance is due
 * by the day of departure. Dates as YYYY-MM-DD, Brisbane days; the approval ends at the last instant of its day.
 */
export const latestDeadlines = (departureDate: string): { approvalEnds: Date; deposit: string; balance: string } => ({
  approvalEnds: new Date(startOfDay(departureDate) - 1), deposit: addDays(departureDate, -1), balance: departureDate,
});

/** When an approval given at `at` ends: after the usual hours, or by the day before departure when those do not fit. */
export function approvalEndsAt(at: Date, hours: number, departureDate: string): Date {
  const latest = latestDeadlines(departureDate).approvalEnds;
  const usual = new Date(at.getTime() + hours * 3_600_000);
  return usual < latest ? usual : latest;
}

/**
 * When the balance of a booking is due: on the date of its package, or on the day it leaves if that comes first (extra
 * nights before the package bring a departure forward, not the package's date).
 */
export function balanceDueOn(balanceDueDate: string, departureDate: string): string {
  const latest = latestDeadlines(departureDate).balance;
  return balanceDueDate < latest ? balanceDueDate : latest;
}

/** The same price with the day its balance is really due, for whoever reads it. What is stored keeps the package's date. */
export const withBalanceDue = <T extends { balanceDueDate: string; departureDate: string }>(price: T): T => ({ ...price, balanceDueDate: balanceDueOn(price.balanceDueDate, price.departureDate) });
