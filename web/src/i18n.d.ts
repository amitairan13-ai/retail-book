export type Lang = 'en' | 'hi' | 'mr' | 'gu' | 'ta' | 'te';
export const LANGS: [Lang, string][];
export function init(): void;
/** Resolves true when switched, false when the words couldn't be loaded (no internet). */
export function setLanguage(code: string, opts?: { remember?: boolean }): Promise<boolean>;
export function saved(): Lang;
export function translate(text: string): string;
export function current(): Lang;
export function onChange(fn: (lang: Lang) => void): () => void;
