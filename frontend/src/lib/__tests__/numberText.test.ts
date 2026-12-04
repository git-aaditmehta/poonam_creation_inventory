import { describe, it, expect } from 'vitest';
import { acceptNumberText, numberFromText, numberTextProblem } from '../../utils/numberText';

describe('number boxes: what can be typed (never silently changed)', () => {
  it('digits and one dot are accepted as typed', () => {
    expect(acceptNumberText('100')).toBe('100');
    expect(acceptNumberText('')).toBe('');
    expect(acceptNumberText('12.')).toBe('12.');
    expect(acceptNumberText('12.5')).toBe('12.5');
    expect(acceptNumberText('.5')).toBe('.5');
    expect(acceptNumberText(' 250 ')).toBe('250'); // pasted with spaces around
  });
  it('anything else is refused, never reinterpreted', () => {
    for (const bad of ['-5', '1e3', '10a', '1.2.3', '1,000', '12,5', '1 000', '+3']) expect(acceptNumberText(bad)).toBeNull();
  });
  it('a dot in a whole-number box is an error (12.5 never becomes 125)', () => {
    expect(numberTextProblem('12.5', 0)).toMatch(/Whole numbers only/);
    expect(numberTextProblem('12.', 0)).toMatch(/Whole numbers only/);
    expect(numberTextProblem('125', 0)).toBeNull();
  });
  it('too many decimals is an error', () => {
    expect(numberTextProblem('15.125', 3)).toBeNull();
    expect(numberTextProblem('15.1255', 3)).toMatch(/At most 3/);
    expect(numberTextProblem('1250.99', 2)).toBeNull();
    expect(numberTextProblem('1250.999', 2)).toMatch(/At most 2/);
  });
  it('text → number', () => {
    expect(numberFromText('')).toBe('');
    expect(numberFromText('.')).toBe('');
    expect(numberFromText('100')).toBe(100);
    expect(numberFromText('12.')).toBe(12);
    expect(numberFromText('.5')).toBe(0.5);
    expect(numberFromText('007')).toBe(7);
  });
});
