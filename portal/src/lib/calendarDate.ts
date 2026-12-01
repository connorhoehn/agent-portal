// A date-only value ('YYYY-MM-DD') names a calendar day, not an instant.
// `new Date('2026-11-30')` reads it as UTC midnight, so anywhere west of UTC
// it formats as the day before (AS-6: an evidence note captured on 30
// November showed "Nov 29" in US Eastern time). Read it as that day, here.

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A Date for a timestamp, or for a date-only value as local midnight of that calendar day. */
export function toCalendarAwareDate(value: string): Date {
  const day = DATE_ONLY.exec(value);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
}
