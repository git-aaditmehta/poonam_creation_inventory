/**
 * Rules for typed numbers (2026-12-04). Every number box in the app is a plain text box, because a browser
 * "number" box changes its value by itself when the mouse wheel / trackpad scrolls over it or an arrow key is
 * pressed (a client's 100 was saved as 99). A text box never changes what was typed.
 *
 * Never reinterpret what was typed:
 *  - digits and ONE dot can be typed; spaces around a pasted number are trimmed;
 *  - anything else (letter, minus, comma, second dot) is refused — the box keeps what it had;
 *  - a dot in a whole-number box, or too many decimals, is NOT removed: the box shows it as an error and the
 *    form can't be saved until it is corrected (so "12.5" can never quietly become 125).
 */

/** The text to show, or null when this change must be refused. */
export function acceptNumberText(raw: string): string | null {
  const t = String(raw ?? '').trim();
  return /^\d*\.?\d*$/.test(t) ? t : null;
}

/** Why the typed text is not allowed in a box with `decimals` places (null = fine). */
export function numberTextProblem(t: string, decimals: number): string | null {
  const dot = t.indexOf('.');
  if (dot < 0) return null;
  if (decimals === 0) return 'Whole numbers only — no decimals.';
  if (t.length - dot - 1 > decimals) return `At most ${decimals} digits after the decimal point.`;
  return null;
}

/** Text → number for the screen's state: '' (empty or just a dot) or the number. */
export function numberFromText(t: string): number | '' {
  if (t === '' || t === '.') return '';
  const n = Number(t);
  return Number.isFinite(n) ? n : '';
}
