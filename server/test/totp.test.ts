import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, newTotpSecret, totpCode, verifyTotp, currentStep } from '../src/admin/totp.js';

describe('authenticator codes (RFC 6238)', () => {
  // RFC 6238 test vector: secret "12345678901234567890", SHA-1, 8 digits -> last 6 digits match.
  const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC test vectors', () => {
    expect(totpCode(rfcSecret, Math.floor(59 / 30))).toBe('287082');
    expect(totpCode(rfcSecret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpCode(rfcSecret, Math.floor(1234567890 / 30))).toBe('005924');
    expect(totpCode(rfcSecret, Math.floor(2000000000 / 30))).toBe('279037');
  });
  it('round-trips base32', () => {
    const buf = Buffer.from([0, 1, 2, 250, 251, 255, 7, 9]);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
  });
  it('accepts one step of clock drift, nothing more, and rejects junk', () => {
    const s = newTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    const now = Date.now();
    const step = currentStep(now);
    expect(verifyTotp(s, totpCode(s, step), now)).toBe(step);
    expect(verifyTotp(s, totpCode(s, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(s, totpCode(s, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(s, totpCode(s, step - 3), now)).toBeNull();
    expect(verifyTotp(s, 'abcdef', now)).toBeNull();
    expect(verifyTotp(s, '12345', now)).toBeNull();
  });
});
