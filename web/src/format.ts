const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });

/** Paise to "₹1,234.50". */
export const money = (paise: number) => inr.format((paise ?? 0) / 100);
export const money0 = (paise: number) => inr0.format(Math.round((paise ?? 0) / 100));

/** "1,234.50" typed by a person -> 123450 paise. Returns null if it is not a valid amount. */
export function toPaise(input: string): number | null {
  const s = input.replace(/[,₹\s]/g, '');
  if (s === '') return 0;
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const [r, p = ''] = s.split('.');
  const n = Number(r) * 100 + Number((p + '00').slice(0, 2));
  return Number.isSafeInteger(n) ? n : null;
}

export const paiseToInput = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));

export const rate = (bp: number) => `${bp / 100}%`;

const dt = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const d = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
export const dateTime = (iso: string) => dt.format(new Date(iso));
export const dateOnly = (iso: string) => d.format(new Date(iso));

/** Today in IST as YYYY-MM-DD. */
export function todayIst(offsetDays = 0): string {
  const t = new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000);
  return t.toISOString().slice(0, 10);
}

export const variantLabel = (v: { size?: string; colour?: string }) => [v.size, v.colour].filter(Boolean).join(' / ');

export const roleName: Record<string, string> = { owner: 'Owner', manager: 'Store manager', cashier: 'Cashier' };
export const methodName: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', store_credit: 'Store credit', udhaar: 'Udhaar (on khata)', khata: 'Against khata' };
