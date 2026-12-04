import { describe, it, expect, vi } from 'vitest';
vi.mock('../../api', () => ({ api: {} }));
vi.mock('../localDb', () => ({ localDb: {} }));
import { changedFields, editMessage } from '../itemEdit';

const item = { id: 'x', item_id: 'NK 101', unit: 'PC', low_stock_threshold: 7, cost_price: 1250.5 };

describe('item edit: only what really changed is sent', () => {
  it('changing only the cost sends only the cost (an old limit on screen is never sent back)', () => {
    expect(changedFields(item, { item_id: 'NK 101', unit: 'PC', low_stock_threshold: 7, cost_price: 1100 })).toEqual({ cost_price: 1100 });
  });
  it('changing only the limit sends only the limit', () => {
    expect(changedFields(item, { item_id: 'NK 101', unit: 'PC', low_stock_threshold: 9, cost_price: 1250.5 })).toEqual({ low_stock_threshold: 9 });
  });
  it('nothing changed = nothing sent (₹1250.5 = ₹1250.50, spaces around the ID ignored)', () => {
    expect(changedFields(item, { item_id: ' NK 101 ', unit: 'PC', low_stock_threshold: 7, cost_price: 1250.50 })).toEqual({});
  });
  it('ID, unit, limit and cost together', () => {
    expect(changedFields(item, { item_id: 'NK 102', unit: 'SET', low_stock_threshold: 0, cost_price: 0 })).toEqual({ item_id: 'NK 102', unit: 'SET', low_stock_threshold: 0, cost_price: 0 });
  });
  it('an item without a cost (Raw) compares the cost as ₹0', () => {
    expect(changedFields({ id: 'r', item_id: 'R1', unit: 'PC', low_stock_threshold: 5 }, { item_id: 'R1', unit: 'PC', low_stock_threshold: 5 })).toEqual({});
  });
  it('plain messages', () => {
    expect(editMessage('NK 101', { changed: [], deviceUpdated: true }).title).toBe('Nothing changed');
    expect(editMessage('NK 101', { changed: ['low-stock limit', 'cost'], deviceUpdated: true }).text).toBe('NK 101: low-stock limit, cost saved.');
    expect(editMessage('NK 101', { changed: ['cost'], deviceUpdated: false }).text).toMatch(/saved in the cloud/);
  });
});
