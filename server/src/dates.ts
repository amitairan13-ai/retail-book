// India runs on IST (UTC+5:30, no daylight saving). Business days and the financial
// year (1 April to 31 March) are always worked out in IST, whatever the server clock says.

const IST_OFFSET_MS = 330 * 60 * 1000;

/** Returns 'YYYY-MM-DD' for the IST calendar day of an instant. */
export function istDate(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Financial year code, e.g. '2627' for 1 Apr 2026 to 31 Mar 2027. */
export function financialYear(d: Date): string {
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1; // month 3 = April
  return `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
}

/** UTC instant at which an IST day ('YYYY-MM-DD') starts. */
export function istDayStart(day: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    throw new Error(`invalid date: ${day}`);
  }
  return new Date(Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS);
}

/** [start, end) instants covering IST days from..to inclusive. */
export function istRange(from: string, to: string): { start: Date; end: Date } {
  const start = istDayStart(from);
  const end = new Date(istDayStart(to).getTime() + 24 * 3600 * 1000);
  if (end <= start) throw new Error('"to" date is before "from" date');
  return { start, end };
}
