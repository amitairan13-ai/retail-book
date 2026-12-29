// The language files: each opens, all have the same English lines, and no amount or name can go
// missing (every {0} in the English line is in its translation too).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const DIR = new URL('../../web/public/i18n/', import.meta.url);
const CODES = ['hi', 'mr', 'gu', 'ta', 'te'];
const SCRIPT: Record<string, string> = { hi: 'Devanagari', mr: 'Devanagari', gu: 'Gujarati', ta: 'Tamil', te: 'Telugu' };
const files: Record<string, Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, JSON.parse(readFileSync(new URL(`${c}.json`, DIR), 'utf8'))]));
const slots = (s: string) => [...new Set(s.match(/\{\d/g) || [])].sort().join();

test('every language has the same lines', () => {
  const english = Object.keys(files.hi!);
  assert.ok(english.length > 300);
  for (const c of CODES) assert.deepEqual(Object.keys(files[c]!), english, c);
});

test('every translation keeps its amounts and names, and is in its own script', () => {
  for (const c of CODES) {
    assert.equal(Object.keys(files[c]!['@months']!).length, 12, c);
    const own = new RegExp(`\\p{Script=${SCRIPT[c]}}`, 'u');
    const others = Object.values(SCRIPT).filter((s) => s !== SCRIPT[c]);
    const foreign = new RegExp(`[${others.map((s) => `\\p{Script=${s}}`).join('')}]`, 'u');
    for (const [en, out] of Object.entries(files[c]!)) {
      if (en === '@months') continue;
      assert.equal(typeof out, 'string');
      assert.ok(out.trim(), `${c}: "${en}" is empty`);
      assert.equal(slots(out), slots(en), `${c}: "${en}"`);
      assert.ok(own.test(out) || en === 'UPI ID', `${c}: "${en}" is not translated`);
      assert.ok(!foreign.test(out), `${c}: "${en}" has letters of another language`);
      assert.ok(!/[<>]/.test(out), `${c}: "${en}" has HTML in it`);
    }
  }
});
