import type { DateStr } from '../../db/models';

/** Small statistics and wording helpers shared by the detectors. */

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

/** Confidence from a sample size: 0 at the minimum, close to 1 at three times
 *  it. A detector never runs below its minimum, so this only ranks. */
export function sampleConfidence(n: number, min: number): number {
  if (n < min) return 0;
  return clamp(0.5 + (0.5 * (n - min)) / (2 * min), 0.5, 1);
}

/** Pick one of several phrasings by the day, so the same advice doesn't read
 *  the same way every morning but stays put for the whole day. */
export function variant<T>(options: readonly T[], seed: string): T {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return options[Math.abs(h) % options.length]!;
}

/** "1h 30m", "45m", "2h": minutes as people say them. */
export function formatMinutes(min: number): string {
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}m`;
  return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

/** Round a suggested estimate to a number people would type. */
export function niceMinutes(min: number): number {
  if (min <= 10) return Math.max(5, Math.round(min / 5) * 5);
  if (min <= 60) return Math.round(min / 5) * 5;
  return Math.round(min / 15) * 15;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A title stripped to what repeats: lower-case, no dates, numbers or
 *  punctuation. "Pay rent (March)" and "pay rent - april" are the same chore. */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\b/g, ' ')
    .replace(/\b(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?\b/g, ' ')
    .replace(/[\d]+/g, ' ')
    .replace(/[^\p{L}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isDateStr(x: unknown): x is DateStr {
  return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
}
