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

/**
 * Strict calendar date validation for YYYY-MM-DD strings. Rejects impossible
 * dates like 2026-02-31 that would otherwise pass a regex and fail only after
 * the form has already moved on.
 */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return false;
  }
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  );
}
