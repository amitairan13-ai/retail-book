import { z } from 'zod';
import { badRequest } from './errors.js';

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const fields = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    const first = fields[0];
    throw badRequest(first ? `${first.field ? first.field + ': ' : ''}${first.message}` : 'Invalid input', fields);
  }
  return result.data;
}

// Shared field rules.
export const uuid = z.uuid();
export const mobile = z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number');
export const password = z.string().min(8, 'Password must be at least 8 characters').max(128);
export const name = z.string().trim().min(1, 'Required').max(120);
export const paise = z.number().int('Amount must be in whole paise').min(0).max(1_000_000_000_00); // up to Rs 1 crore per field
export const qty = z.number().int('Quantity must be a whole number').min(1).max(100_000);
export const gstin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^\d{2}[A-Z0-9]{13}$/, 'GSTIN must be 15 characters, starting with the 2-digit state code');
export const storeCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,4}$/, 'Store code must be 2 to 4 letters or digits');
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const optionalText = (max: number) => z.string().trim().max(max).default('');
export const page = z.coerce.number().int().min(1).max(10_000).default(1);
export const pageSize = z.coerce.number().int().min(1).max(200).default(50);
