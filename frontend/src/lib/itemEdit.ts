/**
 * Saving an item's Edit form (Plated, Raw, Kundan Stone, Foil) — fixed 2026-12-04.
 *
 * Before: the edit was saved in the cloud but this device's own copy (which the list and the Edit form read)
 * kept the old values until the next background sync (up to ~30 s). Reopening Edit in that gap and saving
 * another field sent the OLD values back and silently undid the first edit.
 *
 * Now:
 *  1. Only the fields that were really changed are sent, so an old value on screen can never overwrite a newer
 *     one in the cloud (e.g. changing only the cost sends only the cost).
 *  2. After the cloud accepts, the item is read back from the cloud and this device's copy is updated at once
 *     with exactly what the cloud saved (name, unit, low-stock limit, cost). The quantity is NOT touched here:
 *     it only ever changes through Stock Operations (a stock change still uploading must not be disturbed).
 */
import { api } from '../api';
import { localDb } from './localDb';
import { isLowStock } from '../utils/lowStock';

export type ItemPath = 'plated-jewelry' | 'raw-jewelry' | 'stones' | 'foil';
const TABLE: Record<ItemPath, string> = { 'plated-jewelry': 'plated_jewelry', 'raw-jewelry': 'raw_jewelry', stones: 'stones', foil: 'foil' };

export interface EditFields {
  item_id?: string;
  unit?: string;
  low_stock_threshold?: number;
  cost_price?: number;
}

const FIELD_NAME: Record<keyof EditFields, string> = { item_id: 'ID', unit: 'unit', low_stock_threshold: 'low-stock limit', cost_price: 'cost' };

/** Only what was really changed compared with the item the form was opened with. */
export function changedFields(before: Record<string, any>, next: EditFields): EditFields {
  const out: EditFields = {};
  if (next.item_id !== undefined && next.item_id.trim() !== String(before.item_id ?? '').trim()) out.item_id = next.item_id.trim();
  if (next.unit !== undefined && next.unit !== before.unit) out.unit = next.unit;
  if (next.low_stock_threshold !== undefined && Number(next.low_stock_threshold) !== Number(before.low_stock_threshold)) {
    out.low_stock_threshold = Number(next.low_stock_threshold);
  }
  // Money compared in paise (₹1250.5 = ₹1250.50)
  if (next.cost_price !== undefined && Math.round(Number(next.cost_price) * 100) !== Math.round(Number(before.cost_price ?? 0) * 100)) {
    out.cost_price = Number(next.cost_price);
  }
  return out;
}

export interface EditResult {
  /** Readable names of what was saved, e.g. ['low-stock limit', 'cost']; empty = nothing changed, nothing sent. */
  changed: string[];
  /** false: saved in the cloud, but this device could not read it back (it catches up at the next sync). */
  deviceUpdated: boolean;
}

/** Saves an edit (throws the cloud's error if refused, then nothing changed anywhere). */
export async function saveItemEdit(path: ItemPath, item: Record<string, any>, next: EditFields): Promise<EditResult> {
  const fields = changedFields(item, next);
  const keys = Object.keys(fields) as (keyof EditFields)[];
  if (!keys.length) return { changed: [], deviceUpdated: true };
  await api.inventory.updateItem(path, item.id, fields);
  const changed = keys.map((k) => FIELD_NAME[k]);
  try {
    const { item: fresh } = await api.inventory.getItem(path, item.id);
    const table = TABLE[path];
    const local = await localDb.query<{ quantity: number }>(`SELECT quantity FROM ${table} WHERE id = ?`, [item.id]);
    const qty = local[0]?.quantity ?? fresh.quantity;
    const patch: Record<string, any> = {
      item_id: fresh.item_id,
      unit: fresh.unit,
      low_stock_threshold: fresh.low_stock_threshold,
      is_low_stock: isLowStock({ quantity: qty, low_stock_threshold: fresh.low_stock_threshold }) ? 1 : 0,
      updated_at: fresh.updated_at,
    };
    if (fresh.cost_price !== undefined && fresh.cost_price !== null) patch.cost_price = fresh.cost_price;
    await localDb.updateFields(table, item.id, patch);
    window.dispatchEvent(new CustomEvent('localdb-change', { detail: { store: table } }));
    return { changed, deviceUpdated: true };
  } catch (e) {
    console.warn('[Edit] Saved in the cloud; could not refresh this device right away:', e);
    return { changed, deviceUpdated: false };
  }
}

/** The message after saving, in plain words. */
export function editMessage(code: string, r: EditResult): { title: string; text: string } {
  if (!r.changed.length) return { title: 'Nothing changed', text: `${code}: nothing was changed, so nothing was saved.` };
  const what = r.changed.join(', ');
  return {
    title: 'Item Updated',
    text: r.deviceUpdated
      ? `${code}: ${what} saved.`
      : `${code}: ${what} saved in the cloud. This screen shows it within a minute (it could not be refreshed right now).`,
  };
}
