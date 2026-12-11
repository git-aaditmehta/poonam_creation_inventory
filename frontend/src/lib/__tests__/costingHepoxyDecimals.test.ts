import { describe, it, expect } from 'vitest';
import {
  allowsDecimalQuantity,
  normalizeQuantity,
  lineCost,
  formatQuantity,
  calculateJewelryCost,
  roundTo2,
} from '../costingEngine';

/** Exact answer in whole paise: (hundredths of a unit × paise) / 100, rounded half up — done with BigInt */
const exactPaise = (qHundredths: number, pricePaise: number): number => {
  const prod = BigInt(qHundredths) * BigInt(pricePaise);
  return Number((prod + 50n) / 100n);
};

describe('Hepoxy decimals (agreed 2026-12-11)', () => {
  it('only hepoxy allows decimals', () => {
    for (const id of ['hepoxy', 'Hepoxy', ' HEPOXY ', 'hepoxys']) expect(allowsDecimalQuantity(id)).toBe(true);
    for (const id of ['kundan_stone', 'ad_stone', 'mop', 'epoxy', '', null, undefined]) expect(allowsDecimalQuantity(id)).toBe(false);
  });

  it('accepts up to 2 decimals for hepoxy', () => {
    const ok: [string | number, number][] = [
      ['0.50', 0.5], ['0.5', 0.5], ['0.15', 0.15], ['0.45', 0.45], ['1.50', 1.5], ['1', 1], ['5', 5],
      ['0.01', 0.01], [' 2.25 ', 2.25], [0.3, 0.3], [0.1 + 0.2, 0.3], ['', 1], ['100000', 100000],
    ];
    for (const [input, want] of ok) {
      const r = normalizeQuantity(input, true);
      expect(r.valid, String(input)).toBe(true);
      expect(r.quantity, String(input)).toBe(want);
    }
  });

  it('refuses bad hepoxy amounts with a clear message', () => {
    for (const bad of ['0.505', '0.001', '0', '0.00', '-1', '-0.5', 'abc', 'Infinity', '1e9', '100000.01']) {
      const r = normalizeQuantity(bad, true);
      expect(r.valid, bad).toBe(false);
      expect(r.error, bad).toBeTruthy();
    }
  });

  it('other materials stay whole numbers', () => {
    expect(normalizeQuantity('1.5').valid).toBe(false);
    expect(normalizeQuantity('0.50').valid).toBe(false);
    expect(normalizeQuantity('3').quantity).toBe(3);
    expect(normalizeQuantity('').quantity).toBe(1);
  });

  it('the agreed example: 1 g entry at ₹40, 0.50 → ₹20', () => {
    expect(lineCost(0.5, 40)).toBe(20);
    expect(lineCost(0.15, 40)).toBe(6);
    expect(lineCost(0.45, 40)).toBe(18);
    expect(lineCost(1.5, 40)).toBe(60);
    expect(lineCost(5, 40)).toBe(200);
  });

  it('half-paisa cases round up, never down by float error', () => {
    expect(lineCost(0.15, 0.1)).toBe(0.02); // 0.015
    expect(lineCost(0.05, 0.1)).toBe(0.01); // 0.005
    expect(lineCost(0.45, 33.33)).toBe(15); // 14.9985
    expect(lineCost(1.15, 1.1)).toBe(1.27); // 1.265
    expect(lineCost(0.07, 0.5)).toBe(0.04); // 0.035
  });

  it('every amount 0.01–100.00 × many prices equals exact decimal maths', () => {
    const prices: number[] = [];
    for (let p = 1; p <= 1000; p++) prices.push(p); // ₹0.01 … ₹10.00
    for (let p = 1005; p <= 100000; p += 995) prices.push(p); // up to ₹1000
    prices.push(4000, 3333, 9999, 12345, 99999, 1000000); // ₹40, ₹33.33, … ₹10,000
    let checked = 0;
    for (let q = 1; q <= 10000; q++) {
      const qty = q / 100;
      for (const pp of prices) {
        const got = Math.round(lineCost(qty, pp / 100) * 100);
        if (got !== exactPaise(q, pp)) throw new Error(`wrong: ${qty} × ₹${pp / 100} gave ${got} paise, exact ${exactPaise(q, pp)}`);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10_000_000);
  });

  it('whole amounts cost exactly what they cost before the change', () => {
    for (let q = 1; q <= 500; q++) {
      for (let pp = 0; pp <= 5000; pp += 7) {
        const price = pp / 100;
        expect(lineCost(q, price)).toBe(roundTo2(q * price));
      }
    }
  });

  it('a design with hepoxy 0.50 and stones adds up', () => {
    const calc = calculateJewelryCost(10, 5, [
      { categoryId: 'hepoxy', materialId: 'h1', materialName: '1', quantity: 0.5, unitCost: 40, weight: 1 },
      { categoryId: 'kundan_stone', materialId: 's1', materialName: 'KS 3', quantity: 3, unitCost: 2.5 },
      { categoryId: 'hepoxy', materialId: 'h1', materialName: '1', quantity: '0.15', unitCost: 40, weight: 1 },
    ]);
    expect(calc.validationErrors).toEqual([]);
    expect(calc.materials.map((m) => m.quantity)).toEqual([0.5, 3, 0.15]);
    expect(calc.materials.map((m) => m.extendedCost)).toEqual([20, 7.5, 6]);
    expect(calc.weightCost).toBe(50);
    expect(calc.materialsCost).toBe(33.5);
    expect(calc.totalCost).toBe(83.5);
  });

  it('a decimal on a stone line is reported, not silently costed', () => {
    const calc = calculateJewelryCost(10, 5, [
      { categoryId: 'kundan_stone', materialId: 's1', materialName: 'KS 3', quantity: 1.5, unitCost: 2 },
    ]);
    expect(calc.validationErrors.length).toBe(1);
    expect(calc.isComplete).toBe(false);
  });

  it('amounts display cleanly', () => {
    expect(formatQuantity(0.5, 'hepoxy')).toBe('0.50');
    expect(formatQuantity(1, 'hepoxy')).toBe('1.00');
    expect(formatQuantity(3, 'kundan_stone')).toBe('3');
  });
});

describe('Hepoxy amounts tidy to 2 decimals (agreed 2026-12-12)', () => {
  it('pads to 2 decimals without changing the value', async () => {
    const { tidyHepoxyText } = await import('../costingEngine');
    const cases: [string, string][] = [
      ['1.5', '1.50'], ['1.7', '1.70'], ['2', '2.00'], ['0.5', '0.50'], ['.5', '0.50'], ['1.', '1.00'],
      ['0.45', '0.45'], ['1.50', '1.50'], [' 3.1 ', '3.10'], ['100000', '100000.00'],
    ];
    for (const [input, want] of cases) {
      expect(tidyHepoxyText(input), input).toBe(want);
      expect(Number(tidyHepoxyText(input)), input).toBe(Number(input));
    }
  });
  it('leaves wrong text as typed so the box stays red', async () => {
    const { tidyHepoxyText } = await import('../costingEngine');
    for (const bad of ['', '.', '1.255', 'abc', '1.2.3', '-1']) expect(tidyHepoxyText(bad), bad).toBe(bad);
  });
});
