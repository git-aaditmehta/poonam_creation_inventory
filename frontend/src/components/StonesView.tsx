import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  Plus,
  Edit2,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  X,
  Gem,
  IndianRupee,
} from 'lucide-react';
import { api } from '../api';
import { localDb } from '../lib/localDb';
import { isLowStock } from '../utils/lowStock';
import { ITEM_KEY_SQL, itemKey } from '../utils/itemId';
import type { StoneItem, User } from '../types';
import { ItemHistoryModal } from './ItemHistory';
import { History as HistoryIcon } from 'lucide-react';
import { useToast } from '../context/ToastContext';
import { blockIfOffline, OFFLINE_TITLE } from '../utils/offlineGuard';
import { GeneratePdfButton } from './GeneratePdfButton';
import { emitSyncStatus } from './SyncStatusBar';
import { parseFriendlyError, errorText } from '../utils/friendlyErrors';
import { NumberInput } from './NumberInput';
import { saveItemEdit, editMessage } from '../lib/itemEdit';
import { TopPager, scrollToListTop } from './TopPager';

interface StonesViewProps {
  user: User;
  onQuickOperate?: (category: 'stones', item: StoneItem) => void;
}

export const StonesView: React.FC<StonesViewProps> = ({ user, onQuickOperate }) => {
  const [historyItem, setHistoryItem] = useState<{ id: string; item_id: string } | null>(null);
  const isOwner = user.role === 'owner';
  const { showToast } = useToast();

  const [items, setItems] = useState<StoneItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const listTopRef = useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [valuation, setValuation] = useState<number | null>(null);

  // Modals
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [activeItem, setActiveItem] = useState<StoneItem | null>(null);

  // Forms
  const [formItemId, setFormItemId] = useState('');
  const [formQty, setFormQty] = useState<number | ''>('');
  const [formThreshold, setFormThreshold] = useState<number | ''>('');
  const [formCost, setFormCost] = useState<number | ''>('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // quiet = a background refresh after a sync: update the list in place (no spinner), so the page never jumps to
  // the top while someone is scrolled down (2026-11-24)
  const fetchItems = useCallback(async (forceCloud = false, quiet = false) => {
    if (!quiet) setIsLoading(true);
    try {
      if (!forceCloud) {
        // Read from local SQLite (instant, sub-millisecond)
        const res = await localDb.getItemsPaginated<StoneItem>('stones', page, 30, search.trim() || undefined);
        if (res.total > 0 || !navigator.onLine) {
          setItems(res.items);
          setTotal(res.total);
          setTotalPages(res.totalPages || 1);
          setIsLoading(false);
          return;
        }
      }

      // Fallback to cloud API if local DB returned 0 items or forceCloud requested
      const apiRes = await api.inventory.listStones({ page, limit: 30, search: search.trim() || undefined });
      setItems(apiRes.items);
      setTotal(apiRes.total);
      setTotalPages(apiRes.totalPages || 1);

      // Cache cloud items in local SQLite
      if (apiRes.items.length > 0) {
        await localDb.bulkUpsert('stones', apiRes.items);
      }
    } catch (err: any) {
      // Fallback to local DB if cloud API fails
      try {
        const res = await localDb.getItemsPaginated<StoneItem>('stones', page, 30, search.trim() || undefined);
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages || 1);
      } catch {
        showToast('error', 'Failed to load Kundan stones', errorText(err));
      }
    } finally {
      setIsLoading(false);
    }
  }, [page, search, showToast]);

  const fetchValuation = useCallback(async (forceCloud = false) => {
    if (!isOwner) return;
    try {
      if (!forceCloud) {
        const val = await localDb.getValuation('stones');
        if (val > 0 || !navigator.onLine) {
          setValuation(val);
          return;
        }
      }
      const res = await api.inventory.getValuation('stones');
      setValuation(res.total_value);
    } catch {
      try {
        const val = await localDb.getValuation('stones');
        setValuation(val);
      } catch { /* ignore */ }
    }
  }, [isOwner]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  useEffect(() => {
    fetchValuation();
  }, [fetchValuation]);

  // Re-fetch when local data changes (from sync)
  useEffect(() => {
    const handler = () => { fetchItems(false, true); fetchValuation(); };
    window.addEventListener('localdb-change', handler);
    return () => window.removeEventListener('localdb-change', handler);
  }, [fetchItems, fetchValuation]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockIfOffline(showToast, 'Adding an item')) return;
    const trimmedId = formItemId.trim();
    if (!trimmedId || formQty === '' || formThreshold === '' || formCost === '') {
      const friendly = parseFriendlyError('Validation: Please fill all required fields', { categoryName: 'Kundan Stone' });
      showToast('error', friendly.title, `${friendly.message} ${friendly.solution}`);
      return;
    }

    // Fast local duplicate check (<1ms)
    try {
      // Same item if the ID differs only in capitals, spaces or dashes ("PS 365" = "ps-365")
      const existing = await localDb.get<{ item_id: string }>(
        `SELECT item_id FROM stones WHERE ${ITEM_KEY_SQL} = ? AND is_deleted = 0`,
        [itemKey(trimmedId)]
      );
      if (existing) {
        showToast(
          'error',
          'Item ID already in use',
          `"${trimmedId}" already exists${existing.item_id !== trimmedId ? ` as "${existing.item_id}"` : ''} in Kundan Stone. IDs that differ only in capitals, spaces or dashes are the same item. To change its quantity, use Stock Operations.`
        );
        return;
      }
    } catch { /* proceed */ }

    const clientId = 'stone_' + crypto.randomUUID();
    const qtyNum = Number(formQty);
    const thresholdNum = Number(formThreshold);
    const costNum = Number(formCost);
    const nowIso = new Date().toISOString();

    const newItem: StoneItem = {
      id: clientId,
      item_id: trimmedId,
      quantity: qtyNum,
      unit: 'PC',
      low_stock_threshold: thresholdNum,
      cost_price: isOwner ? costNum : 0,
      cost_price_cents: isOwner ? Math.round(costNum * 100) : 0,
      is_low_stock: qtyNum < thresholdNum,
      created_at: nowIso,
      updated_at: nowIso,
    };

    // 1. Optimistic local insert (<2ms)
    try {
      await localDb.upsertItem('stones', newItem);
      setItems((prev) => [newItem, ...prev.filter((i) => i.id !== clientId)]);
      setTotal((t) => t + 1);

      if (isOwner) {
        const newTotalVal = await localDb.getValuation('stones');
        setValuation(newTotalVal);
      }
    } catch (dbErr) {
      console.warn('[Stones] Local insert error:', dbErr);
    }

    // 2. Instant UI feedback (<5ms modal close)
    showToast('success', 'Stone Item Added', `${trimmedId} added. Saving to the cloud…`);
    setIsCreateOpen(false);
    resetForm();

    // 3. Notify Sync Status Bar
    emitSyncStatus({
      state: 'syncing',
      title: 'Saving to Cloud',
      message: `Uploading ${trimmedId}...`,
      itemId: trimmedId,
      category: 'Kundan Stone',
    });

    // 4. Background Cloudflare sync (non-blocking)
    (async () => {
      try {
        const res = await api.inventory.createItem('stones', {
          item_id: trimmedId,
          quantity: qtyNum,
          unit: 'PC',
          low_stock_threshold: thresholdNum,
          cost_price: costNum,
        });

        // Harmonize authoritative ID if different
        if (res?.id && res.id !== clientId) {
          await localDb.deleteItem('stones', clientId);
          const authoritativeItem = { ...newItem, id: res.id, ...(res.item || {}) };
          await localDb.upsertItem('stones', authoritativeItem);
          setItems((prev) => prev.map((i) => (i.id === clientId ? authoritativeItem : i)));
        }

        emitSyncStatus({
          state: 'synced',
          title: 'Saved to Cloud',
          message: `${trimmedId} is backed up to Cloudflare D1.`,
          itemId: trimmedId,
          category: 'Kundan Stone',
        });
      } catch (err: any) {
        const friendly = parseFriendlyError(err, { categoryName: 'Kundan Stone', itemId: trimmedId });

        if (friendly.isOffline) {
          // Internet dropped while saving: nothing reached the cloud, so take the item back off this screen
          // (items are only ever created online — no false "saved locally" promise)
          await localDb.deleteItem('stones', clientId);
          setItems((prev) => prev.filter((i) => i.id !== clientId));
          setTotal((t) => Math.max(0, t - 1));
          emitSyncStatus({
            state: 'error',
            title: OFFLINE_TITLE,
            message: `${trimmedId} was NOT saved: the internet connection dropped.`,
            solution: 'Connect to the internet and add it again. Stock in/out still works offline.',
            itemId: trimmedId,
            category: 'Kundan Stone',
          });
          showToast('warning', OFFLINE_TITLE, `${trimmedId} was not saved. Connect to the internet and add it again.`);
        } else {
          // Rollback on duplicate or invalid error
          await localDb.deleteItem('stones', clientId);
          setItems((prev) => prev.filter((i) => i.id !== clientId));
          setTotal((t) => Math.max(0, t - 1));

          if (isOwner) {
            const currentVal = await localDb.getValuation('stones');
            setValuation(currentVal);
          }

          emitSyncStatus({
            state: 'error',
            title: friendly.title,
            message: friendly.message,
            solution: friendly.solution,
            itemId: trimmedId,
            category: 'Kundan Stone',
            error: friendly,
          });
          showToast('error', friendly.title, `${friendly.message} ${friendly.solution}`);
        }
      }
    })();
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockIfOffline(showToast, 'Editing an item')) return;
    if (!activeItem) return;

    setIsSubmitting(true);
    try {
      const result = await saveItemEdit('stones', activeItem, {
        item_id: formItemId,
        low_stock_threshold: Number(formThreshold),
        cost_price: Number(formCost),
      });
      const msg = editMessage(formItemId.trim(), result);
      showToast(result.changed.length ? 'success' : 'info', result.changed.length ? 'Stone Updated' : msg.title, msg.text);
      setIsEditOpen(false);
      fetchItems();
      fetchValuation();
    } catch (err: any) {
      const friendly = parseFriendlyError(err, { categoryName: 'Kundan Stone', itemId: formItemId.trim() });
      showToast('error', friendly.title, `${friendly.message} ${friendly.solution}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (item: StoneItem) => {
    if (blockIfOffline(showToast, 'Deleting an item')) return;
    if (!confirm(`Delete stone record ${item.item_id}?`)) return;

    try {
      await api.inventory.deleteItem('stones', item.id);
      await localDb.deleteItem('stones', item.id);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      setTotal((t) => Math.max(0, t - 1));
      if (isOwner) {
        const v = await localDb.getValuation('stones');
        setValuation(v);
      }
      showToast('success', 'Item Deleted', `${item.item_id} removed`);
    } catch (err: any) {
      const friendly = parseFriendlyError(err, { categoryName: 'Kundan Stone', itemId: item.item_id });
      showToast('error', friendly.title, `${friendly.message} ${friendly.solution}`);
    }
  };

  const openEditModal = (item: StoneItem) => {
    setActiveItem(item);
    setFormItemId(item.item_id);
    setFormThreshold(item.low_stock_threshold);
    setFormCost(item.cost_price || 0);
    setIsEditOpen(true);
  };

  const resetForm = () => {
    setFormItemId('');
    setFormQty('');
    setFormThreshold('');
    setFormCost('');
  };

  return (
    <div className="view-container">
      {/* Header */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          marginBottom: 24,
        }}
      >
        <div>
          <h2 style={{ fontSize: 22, fontWeight: 700 }}>Kundan Stone</h2>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Kundan stones, gemstone varieties, and settings (counted in pieces / PC).
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
          {isOwner && valuation !== null && (
            <div
              style={{
                background: 'var(--bg-surface-1)',
                border: '1px solid var(--border-medium)',
                borderRadius: 'var(--radius-md)',
                padding: '8px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <IndianRupee size={16} color="var(--teal-deep)" />
              <div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                  Kundan Stone Valuation
                </div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--teal-deep)' }} className="mono">
                  ₹{valuation.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </div>
              </div>
            </div>
          )}

          <GeneratePdfButton
            category="stones"
            categoryTitle="Kundan Stone"
            username={user.username}
            showToast={showToast}
          />

          {isOwner && (
            <button
              onClick={() => {
                resetForm();
                setIsCreateOpen(true);
              }}
              className="btn btn-primary"
            >
              <Plus size={16} /> New Kundan Stone
            </button>
          )}
        </div>
      </div>

      {/* Search Toolbar */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 20 }}>
        <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: 400 }}>
          <Search size={16} color="var(--text-muted)" style={{ position: 'absolute', left: 12, top: 11 }} />
          <input
            type="text"
            className="input"
            style={{ paddingLeft: 38 }}
            placeholder="Search Kundan Stone variety / ID..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          Showing <strong>{items.length}</strong> of <strong>{total}</strong> Kundan Stone varieties
        </div>
      </div>

      {/* Page switcher at the top-right (floats once scrolled) */}
      <TopPager page={page} totalPages={totalPages} onPageChange={setPage} anchorRef={listTopRef} />

      {/* Table */}
      {isLoading ? (
        <div style={{ textAlign: 'center', padding: '60px 0', color: 'var(--text-muted)' }}>
          <Loader2 size={32} className="animate-spin" style={{ margin: '0 auto 12px' }} />
          <div>Loading Kundan Stones inventory...</div>
        </div>
      ) : items.length === 0 ? (
        <div
          style={{
            textAlign: 'center',
            padding: '60px 20px',
            background: 'var(--bg-surface-1)',
            borderRadius: 'var(--radius-lg)',
            border: '1px dashed var(--border-medium)',
          }}
        >
          <Gem size={40} color="var(--text-muted)" style={{ margin: '0 auto 12px' }} />
          <h3 style={{ fontSize: 16 }}>No Kundan Stones Found</h3>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
            {search ? 'No match found.' : isOwner ? 'Add a Kundan Stone to get started.' : 'No Kundan Stones have been added yet.'}
          </p>
        </div>
      ) : (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Kundan Stone Variety / ID</th>
                <th>Current Stock</th>
                <th>Unit</th>
                {isOwner && <th>Cost Price (₹)</th>}
                <th>Min Threshold</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={item.id}
                  className={isLowStock(item) ? 'row-low-stock' : ''}
                >
                  <td>
                    <div style={{ fontWeight: 700, fontSize: 14 }} className="mono">
                      {item.item_id}
                    </div>
                  </td>
                  <td>
                    <span
                      role="button"
                      tabIndex={0}
                      title="Tap to see this item's stock history"
                      onClick={() => setHistoryItem({ id: item.id, item_id: item.item_id })}
                      onKeyDown={(e) => e.key === 'Enter' && setHistoryItem({ id: item.id, item_id: item.item_id })}
                      style={{
                        fontSize: 16,
                        fontWeight: 700,
                        cursor: 'pointer',
                        textDecoration: 'underline dotted',
                        textUnderlineOffset: 4,
                        color: item.is_low_stock ? 'var(--amber-text)' : 'var(--text-primary)',
                      }}
                      className="mono"
                    >
                      {item.quantity} <HistoryIcon size={12} style={{ verticalAlign: 'middle', opacity: 0.5 }} />
                    </span>
                  </td>
                  <td>
                    <span className="badge badge-gold">PC</span>
                  </td>
                  {isOwner && (
                    <td className="mono" style={{ color: 'var(--teal-deep)', fontWeight: 600 }}>
                      ₹{item.cost_price !== undefined ? item.cost_price.toFixed(2) : '—'}
                    </td>
                  )}
                  <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                    {item.low_stock_threshold}
                  </td>
                  <td>
                    {item.is_low_stock ? (
                      <span className="badge badge-amber" style={{ display: 'inline-flex', gap: 4 }}>
                        <AlertTriangle size={11} /> Low Stock
                      </span>
                    ) : (
                      <span className="badge badge-emerald" style={{ display: 'inline-flex', gap: 4 }}>
                        <CheckCircle2 size={11} /> In Stock
                      </span>
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      {onQuickOperate && (
                        <button
                          onClick={() => onQuickOperate('stones', item)}
                          className="btn btn-secondary"
                          style={{ padding: '5px 10px', fontSize: 12 }}
                        >
                          Adjust
                        </button>
                      )}
                      {isOwner && (
                        <>
                          <button
                            onClick={() => openEditModal(item)}
                            className="btn btn-secondary"
                            style={{ padding: '5px 8px' }}
                            title="Edit"
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            onClick={() => handleDelete(item)}
                            className="btn btn-danger"
                            style={{ padding: '5px 8px' }}
                            title="Delete"
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginTop: 24 }}>
          <button
            className="btn btn-secondary"
            disabled={page <= 1}
            onClick={() => { setPage((p) => Math.max(1, p - 1)); scrollToListTop(listTopRef.current); }}
          >
            Previous
          </button>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)', alignSelf: 'center' }}>
            Page {page} of {totalPages}
          </span>
          <button
            className="btn btn-secondary"
            disabled={page >= totalPages}
            onClick={() => { setPage((p) => Math.min(totalPages, p + 1)); scrollToListTop(listTopRef.current); }}
          >
            Next
          </button>
        </div>
      )}

      {/* Create Modal */}
      {isCreateOpen && (
        <div className="modal-backdrop">
          <div className="modal-content">
            <div className="modal-header">
              <h3 style={{ fontSize: 16, fontWeight: 700 }}>Add Kundan Stone Item</h3>
              <button
                onClick={() => setIsCreateOpen(false)}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleCreateSubmit}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">
                    Kundan Stone ID / Variety Name <span className="required">*</span>
                  </label>
                  <input
                    type="text"
                    className="input mono"
                    placeholder="e.g. RUBY-SYN-3MM"
                    value={formItemId}
                    onChange={(e) => setFormItemId(e.target.value)}
                    required
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group">
                    <label className="form-label">
                      Initial Quantity (Pieces) <span className="required">*</span>
                    </label>
                    <NumberInput
                      decimals={0}
                      className="input mono"
                      placeholder="e.g. 500"
                      value={formQty}
                      onValueChange={setFormQty}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label">Fixed Unit</label>
                    <input type="text" className="input mono" value="PC" disabled readOnly />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group">
                    <label className="form-label">
                      Low Stock Threshold <span className="required">*</span>
                    </label>
                    <NumberInput
                      decimals={0}
                      className="input mono"
                      placeholder="e.g. 50"
                      value={formThreshold}
                      onValueChange={setFormThreshold}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label">
                      Cost Price / PC (₹) <span className="required">*</span>
                    </label>
                    <NumberInput
                      decimals={2}
                      className="input mono"
                      placeholder="e.g. 4.50"
                      value={formCost}
                      onValueChange={setFormCost}
                      required
                    />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setIsCreateOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
                  {isSubmitting ? <Loader2 size={14} className="animate-spin" /> : 'Create Kundan Stone Item'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {isEditOpen && activeItem && (
        <div className="modal-backdrop">
          <div className="modal-content">
            <div className="modal-header">
              <h3 style={{ fontSize: 16, fontWeight: 700 }}>Edit {activeItem.item_id}</h3>
              <button
                onClick={() => setIsEditOpen(false)}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleEditSubmit}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label">Kundan Stone ID / Variety</label>
                  <input
                    type="text"
                    className="input mono"
                    value={formItemId}
                    onChange={(e) => setFormItemId(e.target.value)}
                    required
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group">
                    <label className="form-label">Low Stock Threshold</label>
                    <NumberInput
                      decimals={0}
                      className="input mono"
                      value={formThreshold}
                      onValueChange={setFormThreshold}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label">Cost Price / PC (₹)</label>
                    <NumberInput
                      decimals={2}
                      className="input mono"
                      value={formCost}
                      onValueChange={setFormCost}
                      required
                    />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setIsEditOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
                  {isSubmitting ? <Loader2 size={14} className="animate-spin" /> : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {historyItem && <ItemHistoryModal itemUuid={historyItem.id} title={`${historyItem.item_id} · stock history`} onClose={() => setHistoryItem(null)} />}
    </div>
  );
};
