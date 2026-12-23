/**
 * Local-calendar date helpers.
 *
 * Business dates (invoice_date, expiry comparisons, dashboard day buckets,
 * report defaults) must follow the shop's local calendar. Using
 * `toISOString().slice(0, 10)` returns the UTC date, which is wrong for IST
 * (UTC+5:30) between 00:00 and 05:30 local time.
 */

export function toLocalDateIso(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function localDaysAgoIso(
  days: number,
  from: Date = new Date()
): string {
  const safeDays = Number.isFinite(days) ? Math.trunc(days) : 0;
  return toLocalDateIso(
    new Date(from.getFullYear(), from.getMonth(), from.getDate() - safeDays)
  );
}

export function firstDayOfLocalMonthIso(from: Date = new Date()): string {
  return toLocalDateIso(new Date(from.getFullYear(), from.getMonth(), 1));
}
