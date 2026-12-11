import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  Plus,
  Image as ImageIcon,
  Upload,
  Edit2,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  X,
  IndianRupee,
  Package,
  ArrowUpDown,
  Layers,
  ZoomIn,
} from 'lucide-react';
import { api } from '../api';
import { localDb } from '../lib/localDb';
import { isLowStock } from '../utils/lowStock';
import { ITEM_KEY_SQL, itemKey } from '../utils/itemId';
import { JewelryCategoryChips } from './JewelryCategoryChips';
import { ItemHistory } from './ItemHistory';
import { jewelryCategoryWhere, useJewelryTypes, type JewelryCategory } from '../utils/jewelryCategory';
import type { PlatedJewelryItem, InventoryUnit, User } from '../types';
import { useToast } from '../context/ToastContext';
import { blockIfOffline, OFFLINE_TITLE } from '../utils/offlineGuard';
import { processJewelryImage } from '../utils/imageProcessor';
import { learnAfterUpload, learnResultMessage } from '../lib/dino/learnOnUpload';
import { GeneratePdfButton } from './GeneratePdfButton';
import { emitSyncStatus } from './SyncStatusBar';
import { parseFriendlyError, errorText } from '../utils/friendlyErrors';
import { cacheImageBlob } from '../lib/imageCache';
import { closeIdReader, isIdReaderOn, OCR_DOWNLOAD_MB, prepareIdReader, readIds, setIdReaderOn, type ReadBatchControl } from '../lib/ocr/idReader';
import { NumberInput } from './NumberInput';
import { saveItemEdit, editMessage } from '../lib/itemEdit';
import { TopPager, scrollToListTop } from './TopPager';

interface QueuedImage {
  id: string;
  file: File;
  name: string;
  previewUrl: string;
  status: 'pending' | 'saved' | 'error';
  savedItemId?: string;
  /** "Read ID from photo": waiting = being read; otherwise the result (ocrId set when read) */
  ocr?: 'waiting' | 'read' | 'no_text' | 'unreadable' | 'error';
  ocrId?: string;
}

interface PlatedJewelryViewProps {
  user: User;
  onQuickOperate?: (category: 'plated_jewelry', item: PlatedJewelryItem) => void;
}

export const PlatedJewelryView: React.FC<PlatedJewelryViewProps> = ({ user, onQuickOperate }) => {
  const [showItemHistory, setShowItemHistory] = useState(false);
  const isOwner = user.role === 'owner';
  const { showToast } = useToast();

  const [items, setItems] = useState<PlatedJewelryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const listTopRef = useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = useState('');
  // Jewelry-type chips: always start on All (not remembered)
  const [jewelryCat, setJewelryCat] = useState<JewelryCategory | null>(null);
  const jewelryTypes = useJewelryTypes(); // a type added by the owner shows up here at once
  const [catCounts, setCatCounts] = useState<Record<string, number> | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [valuation, setValuation] = useState<number | null>(null);

  // Modals state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [activeItem, setActiveItem] = useState<PlatedJewelryItem | null>(null);
  const [detailItem, setDetailItem] = useState<PlatedJewelryItem | null>(null);
  const detailId = detailItem?.id;
  useEffect(() => setShowItemHistory(false), [detailId]); // a newly opened design starts with its history hidden
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // Form states
  const [formItemId, setFormItemId] = useState('');
  const [formQty, setFormQty] = useState<number | ''>('');
  const [formUnit, setFormUnit] = useState<InventoryUnit>('PC');
  const [formThreshold, setFormThreshold] = useState<number | ''>('');
  const [formCost, setFormCost] = useState<number | ''>('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Batch image queue for creation
  const [imageQueue, setImageQueue] = useState<QueuedImage[]>([]);
  const [currentQueueIndex, setCurrentQueueIndex] = useState(0);

  // "Read ID from photo" (off by default; agreed design: read all queued photos first, then close the engine)
  const [idReaderOn, setIdReaderOnState] = useState(isIdReaderOn);
  const [idReaderStatus, setIdReaderStatus] = useState<string | null>(null);
  const idReadControlRef = useRef<ReadBatchControl | null>(null);
  /** The ID last filled in from a photo (replaced when moving on only if the field still holds exactly that) */
  const autoFilledIdRef = useRef<string | null>(null);
  /** The person typed in the ID field for the current photo: never overwrite it */
  const userEditedIdRef = useRef(false);

  // Standalone image upload modal (for existing items)
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewThumb, setPreviewThumb] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isUploadOpen, setIsUploadOpen] = useState(false);

  // quiet = a background refresh after a sync: update the list in place (no spinner), so the page never jumps to
  // the top while someone is scrolled down (2026-11-24)
  const fetchItems = useCallback(async (forceCloud = false, quiet = false) => {
    if (!quiet) setIsLoading(true);
    const catFilter = jewelryCat ? jewelryCategoryWhere(jewelryCat) : undefined;
    // Chip counts come from this phone's copy (instant, offline); never block the list on them
    const counts = await localDb.countByJewelryCategory('plated_jewelry').catch(() => null);
    // No numbers until this phone's copy has data (a first load is served from the cloud): never show false zeros
    setCatCounts(counts && counts.all > 0 ? counts : null);
    try {
      if (!forceCloud) {
        // Read from local SQLite (instant)
        const res = await localDb.getItemsPaginated<PlatedJewelryItem>('plated_jewelry', page, 30, search.trim() || undefined, catFilter);
        // With a chip selected, an empty result is real when this phone has items at all (no cloud round trip)
        if (res.total > 0 || !navigator.onLine || (catFilter && (counts?.all ?? 0) > 0)) {
          setItems(res.items);
          setTotal(res.total);
          setTotalPages(res.totalPages || 1);
          setIsLoading(false);
          return;
        }
      }

      // Fallback to cloud API if local DB returned 0 items or forceCloud requested
      const res = await api.inventory.listPlated({ page, limit: 30, search: search.trim() || undefined, category: jewelryCat || undefined });
      setItems(res.items);
      setTotal(res.total);
      setTotalPages(res.totalPages || 1);

      if (res.items.length > 0) {
        await localDb.bulkUpsert('plated_jewelry', res.items);
      }
    } catch (err: any) {
      try {
        const res = await localDb.getItemsPaginated<PlatedJewelryItem>('plated_jewelry', page, 30, search.trim() || undefined, catFilter);
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages || 1);
      } catch {
        showToast('error', 'Failed to load items', errorText(err));
      }
    } finally {
      setIsLoading(false);
    }
  }, [page, search, jewelryCat, jewelryTypes, showToast]);

  const fetchValuation = useCallback(async (forceCloud = false) => {
    if (!isOwner) return;
    try {
      if (!forceCloud) {
        const val = await localDb.getValuation('plated_jewelry');
        if (val > 0 || !navigator.onLine) {
          setValuation(val);
          return;
        }
      }
      const res = await api.inventory.getValuation('plated-jewelry');
      setValuation(res.total_value);
    } catch {
      try {
        const val = await localDb.getValuation('plated_jewelry');
        setValuation(val);
      } catch { /* ignore */ }
    }
  }, [isOwner]);

  useEffect(() => { fetchItems(); }, [fetchItems]);
  useEffect(() => { fetchValuation(); }, [fetchValuation]);

  // Re-fetch when local data changes (from sync)
  useEffect(() => {
    const handler = () => { fetchItems(false, true); fetchValuation(); };
    window.addEventListener('localdb-change', handler);
    return () => window.removeEventListener('localdb-change', handler);
  }, [fetchItems, fetchValuation]);

  const READY_KEY = 'read_id_engine_ready';
  const engineReady = () => {
    try {
      return localStorage.getItem(READY_KEY) === '1';
    } catch {
      return false;
    }
  };

  /** Reads the IDs of these queued photos in one batch (then the engine closes). */
  const startReadingIds = (items: QueuedImage[]) => {
    const todo = items.filter((q) => q.status !== 'saved' && !q.ocr);
    if (!todo.length) return;
    const keys = new Set(todo.map((q) => q.id));
    setImageQueue((prev) => prev.map((q) => (keys.has(q.id) ? { ...q, ocr: 'waiting' } : q)));
    const control: ReadBatchControl = { cancelled: false };
    idReadControlRef.current = control;
    let read = 0;
    readIds(
      todo.map((q) => ({ key: q.id, file: q.file })),
      (key, r) => {
        if (r.id) read++;
        setImageQueue((prev) =>
          prev.map((q) => (q.id === key ? { ...q, ocr: r.id !== null ? 'read' : r.reason, ocrId: r.id ?? undefined } : q))
        );
      },
      (done, total, phase) => {
        if (control.cancelled) return;
        setIdReaderStatus(
          phase === 'starting'
            ? `Starting the ID reader${engineReady() ? '' : ` (first time: downloading about ${OCR_DOWNLOAD_MB} MB)`}…`
            : `Reading IDs ${done} of ${total}…`
        );
      },
      control
    )
      .then(() => {
        if (control.cancelled) return;
        try {
          localStorage.setItem(READY_KEY, '1');
        } catch {
          /* ignore */
        }
        const missed = todo.length - read;
        setIdReaderStatus(
          `IDs read from ${read} of ${todo.length} photo(s)` +
            (missed ? `; ${missed} couldn't be read, type them in.` : '.')
        );
      })
      .catch((err) => {
        if (control.cancelled) return;
        setIdReaderStatus(null);
        setImageQueue((prev) => prev.map((q) => (keys.has(q.id) && q.ocr === 'waiting' ? { ...q, ocr: undefined } : q)));
        showToast(
          'error',
          "Couldn't start the ID reader",
          !navigator.onLine && !engineReady()
            ? `It needs internet once to download (about ${OCR_DOWNLOAD_MB} MB). Type the IDs in for now.`
            : `${errorText(err)} Type the IDs in for now.`
        );
      });
  };

  const stopReadingIds = () => {
    if (idReadControlRef.current) idReadControlRef.current.cancelled = true;
    idReadControlRef.current = null;
    closeIdReader(); // frees the engine's memory now
    setImageQueue((prev) => prev.map((q) => (q.ocr === 'waiting' ? { ...q, ocr: undefined } : q)));
  };

  const handleToggleIdReader = (on: boolean) => {
    setIdReaderOn(on);
    setIdReaderOnState(on);
    if (!on) {
      stopReadingIds();
      setIdReaderStatus('ID reader off. Its memory has been freed.');
      return;
    }
    const unread = imageQueue.filter((q) => q.status !== 'saved' && !q.ocr);
    if (unread.length) {
      startReadingIds(unread);
      return;
    }
    setIdReaderStatus(`Starting the ID reader${engineReady() ? '' : ` (first time: downloading about ${OCR_DOWNLOAD_MB} MB)`}…`);
    prepareIdReader()
      .then(() => {
        try {
          localStorage.setItem(READY_KEY, '1');
        } catch {
          /* ignore */
        }
        setIdReaderStatus('ID reader ready: IDs are filled in from the photos you add.');
      })
      .catch((err) => {
        setIdReaderOn(false);
        setIdReaderOnState(false);
        setIdReaderStatus(null);
        showToast(
          'error',
          "Couldn't start the ID reader",
          !navigator.onLine ? `It needs internet once to download (about ${OCR_DOWNLOAD_MB} MB).` : errorText(err)
        );
      });
  };

  // Pre-fill the Design Code of the photo being processed (never over what the person typed)
  useEffect(() => {
    userEditedIdRef.current = false;
  }, [currentQueueIndex]);
  useEffect(() => {
    const item = imageQueue[currentQueueIndex];
    if (!item || item.status === 'saved' || !item.ocrId || userEditedIdRef.current) return;
    const id = item.ocrId;
    setFormItemId((cur) => {
      if (cur === '' || cur === autoFilledIdRef.current) {
        autoFilledIdRef.current = id;
        return id;
      }
      return cur;
    });
  }, [imageQueue, currentQueueIndex]);
  // Leaving the screen stops reading and frees the engine
  useEffect(() => () => stopReadingIds(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleFilesSelected = (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const fileArray = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (fileArray.length === 0) {
      showToast('error', 'Invalid File', 'Please select valid image files');
      return;
    }

    const newItems: QueuedImage[] = fileArray.map((file, i) => ({
      id: `img_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 7)}`,
      file,
      name: file.name,
      previewUrl: URL.createObjectURL(file),
      status: 'pending',
    }));

    setImageQueue((prev) => {
      const combined = [...prev, ...newItems];
      return combined;
    });

    if (imageQueue.length === 0) {
      setCurrentQueueIndex(0);
    }
    if (idReaderOn) startReadingIds(newItems);
  };

  const handleRemoveFromQueue = (index: number) => {
    const itemToRemove = imageQueue[index];
    if (itemToRemove) {
      URL.revokeObjectURL(itemToRemove.previewUrl);
    }
    const newQueue = imageQueue.filter((_, i) => i !== index);
    setImageQueue(newQueue);
    if (currentQueueIndex >= newQueue.length) {
      setCurrentQueueIndex(Math.max(0, newQueue.length - 1));
    }
  };

  const handleSkipNext = () => {
    const nextUnsaved = imageQueue.findIndex(
      (item, idx) => idx > currentQueueIndex && item.status !== 'saved'
    );
    if (nextUnsaved !== -1) {
      setCurrentQueueIndex(nextUnsaved);
      setFormItemId('');
      setFormQty('');
      setFormThreshold('');
      setFormCost('');
      setFormUnit('PC');
    } else {
      const anyOther = imageQueue.findIndex(
        (item, idx) => idx !== currentQueueIndex && item.status !== 'saved'
      );
      if (anyOther !== -1) {
        setCurrentQueueIndex(anyOther);
        setFormItemId('');
        setFormQty('');
        setFormThreshold('');
        setFormCost('');
        setFormUnit('PC');
      }
    }
  };

  const resetCreateModal = () => {
    stopReadingIds();
    setIdReaderStatus(null);
    autoFilledIdRef.current = null;
    imageQueue.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    setImageQueue([]);
    setCurrentQueueIndex(0);
    setFormItemId('');
    setFormQty('');
    setFormUnit('PC');
    setFormThreshold('');
    setFormCost('');
    const createFileInput = document.getElementById('create-image-input') as HTMLInputElement | null;
    if (createFileInput) createFileInput.value = '';
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockIfOffline(showToast, 'Adding an item')) return;
    const trimmedId = formItemId.trim();
    if (!trimmedId || formQty === '' || formThreshold === '' || formCost === '') {
      const friendly = parseFriendlyError('Validation: Please fill all required fields', { categoryName: 'Plated Jewelry' });
      showToast('error', friendly.title, `${friendly.message} ${friendly.solution}`);
      return;
    }

    const currentQueued = imageQueue[currentQueueIndex];

    if (currentQueued && currentQueued.status === 'saved') {
      const nextUnsaved = imageQueue.findIndex((i) => i.status !== 'saved');
      if (nextUnsaved !== -1) {
        setCurrentQueueIndex(nextUnsaved);
        showToast('info', 'Already Saved', `Photo already saved as ${currentQueued.savedItemId}. Jumped to next.`);
      } else {
        showToast('info', 'Queue Complete', 'All queued photos have already been saved!');
      }
      return;
    }

    // Fast local duplicate check (<1ms)
    try {
      // Same item if the ID differs only in capitals, spaces or dashes ("PS 365" = "ps-365")
      const existing = await localDb.get<{ item_id: string }>(
        `SELECT item_id FROM plated_jewelry WHERE ${ITEM_KEY_SQL} = ? AND is_deleted = 0`,
        [itemKey(trimmedId)]
      );
      if (existing) {
        showToast(
          'error',
          'Item ID already in use',
          `"${trimmedId}" already exists${existing.item_id !== trimmedId ? ` as "${existing.item_id}"` : ''} in Plated Jewelry. IDs that differ only in capitals, spaces or dashes are the same item. To change its quantity, use Stock Operations.`
        );
        return;
      }
    } catch { /* proceed */ }

    const clientId = 'plated_' + crypto.randomUUID();
    const qtyNum = Number(formQty);
    const thresholdNum = Number(formThreshold);
    const costNum = Number(formCost);
    const nowIso = new Date().toISOString();

    // Instant local image processing (<15ms)
    let localThumbUrl = '';
    let processedImage: { fullBlob: Blob; thumbBlob: Blob; aiBlob: Blob | null; dinoInput: Float32Array | null; dinoProblem: 'no_jewelry' | 'failed' | null } | null = null;
    if (currentQueued) {
      try {
        processedImage = await processJewelryImage(currentQueued.file);
        const tempKey = `local_${clientId}`;
        localThumbUrl = await cacheImageBlob(tempKey, processedImage.thumbBlob);
      } catch (imgErr) {
        console.warn('[PlatedJewelry] Local image processing error:', imgErr);
        showToast(
          'warning',
          'Photo could not be read',
          `${trimmedId} will be saved without a photo (the file may be damaged or in an unsupported format such as HEIC). Open the item later and upload the photo as JPG or PNG.`
        );
      }
    }

    const newItem: PlatedJewelryItem = {
      id: clientId,
      item_id: trimmedId,
      quantity: qtyNum,
      unit: formUnit,
      low_stock_threshold: thresholdNum,
      cost_price: isOwner ? costNum : 0,
      cost_price_cents: isOwner ? Math.round(costNum * 100) : 0,
      is_low_stock: qtyNum < thresholdNum,
      thumb_key: localThumbUrl || undefined,
      image_key: localThumbUrl || undefined,
      created_at: nowIso,
      updated_at: nowIso,
    };

    // 1. Optimistic local insert (<2ms)
    try {
      await localDb.upsertItem('plated_jewelry', newItem);
      setItems((prev) => [newItem, ...prev.filter((i) => i.id !== clientId)]);
      setTotal((t) => t + 1);

      if (isOwner) {
        const newTotalVal = await localDb.getValuation('plated_jewelry');
        setValuation(newTotalVal);
      }
    } catch (dbErr) {
      console.warn('[PlatedJewelry] Local insert error:', dbErr);
    }

    // 2. Instant UI feedback & queue advance (<10ms)
    const savedId = trimmedId;
    showToast('success', 'Item Added', `${savedId} added. Saving to the cloud…`);

    if (imageQueue.length > 0) {
      const updatedQueue = imageQueue.map((item, idx) => {
        if (idx === currentQueueIndex) {
          return { ...item, status: 'saved' as const, savedItemId: savedId };
        }
        return item;
      });
      setImageQueue(updatedQueue);

      let nextIndex = updatedQueue.findIndex(
        (item, idx) => idx > currentQueueIndex && item.status !== 'saved'
      );
      if (nextIndex === -1) {
        nextIndex = updatedQueue.findIndex((item) => item.status !== 'saved');
      }

      if (nextIndex !== -1) {
        setCurrentQueueIndex(nextIndex);
        setFormItemId('');
        setFormQty('');
        setFormThreshold('');
        setFormCost('');
        setFormUnit('PC');
      } else {
        showToast('success', 'Batch Complete', `All ${imageQueue.length} items created successfully!`);
        setIsCreateOpen(false);
        resetCreateModal();
      }
    } else {
      setIsCreateOpen(false);
      resetCreateModal();
    }

    // 3. Notify Sync Status Bar
    emitSyncStatus({
      state: 'syncing',
      title: 'Saving to Cloud',
      message: `Uploading ${savedId}${processedImage ? ' with photo' : ''}...`,
      itemId: savedId,
      category: 'Plated Jewelry',
    });

    // 4. Background Cloudflare sync (non-blocking)
    (async () => {
      try {
        // Step A: Create the item in D1
        const result = await api.inventory.createItem('plated-jewelry', {
          item_id: trimmedId,
          quantity: qtyNum,
          unit: formUnit,
          low_stock_threshold: thresholdNum,
          cost_price: costNum,
        });

        const authoritativeId = result?.id || clientId;
        let uploadedThumbKey: string | undefined;
        let uploadedFullKey: string | undefined;

        // Step B: Upload image to R2 if we have processed image
        if (processedImage && authoritativeId) {
          try {
            const ext = processedImage.fullBlob.type === 'image/jpeg' ? 'jpg' : 'webp';
            const formData = new FormData();
            formData.append('item_id', authoritativeId);
            formData.append('full_image', processedImage.fullBlob, `full.${ext}`);
            formData.append('thumb_image', processedImage.thumbBlob, `thumb.${ext}`);
            if (processedImage.aiBlob) formData.append('ai_image', processedImage.aiBlob, 'ai.jpg'); // used once for AI, not stored
            const uploadRes = await api.images.upload(formData);
            uploadedFullKey = uploadRes.image_key;
            uploadedThumbKey = uploadRes.thumb_key;
            // Scan: learn this photo now, from the original's pixels (background; never blocks or fails the save)
            learnAfterUpload({
              itemUuid: authoritativeId,
              itemId: trimmedId,
              photoEtag: uploadRes.photo_etag,
              dinoInput: processedImage.dinoInput,
              dinoProblem: processedImage.dinoProblem,
            }).then((r) => {
              const m = learnResultMessage(r, trimmedId);
              if (m) showToast(m.type, m.title, m.message);
            });

            if (uploadedThumbKey) {
              await cacheImageBlob(uploadedThumbKey, processedImage.thumbBlob);
            }
          } catch (imgErr: any) {
            console.warn('[PlatedJewelry] Background image upload error:', imgErr);
            showToast(
              'warning',
              'Item saved, photo not uploaded',
              `${trimmedId} is saved, but its photo did not upload (${imgErr?.message || 'connection problem'}). Open the item and upload the photo again.`
            );
          }
        }

        // Step C: Harmonize authoritative item in SQLite and state
        const authoritativeItem: PlatedJewelryItem = {
          ...newItem,
          id: authoritativeId,
          ...(result?.item || {}),
          ...(uploadedThumbKey ? { thumb_key: uploadedThumbKey } : {}),
          ...(uploadedFullKey ? { image_key: uploadedFullKey } : {}),
        };

        if (authoritativeId !== clientId) {
          await localDb.deleteItem('plated_jewelry', clientId);
        }
        await localDb.upsertItem('plated_jewelry', authoritativeItem);

        setItems((prev) =>
          prev.map((i) => (i.id === clientId ? authoritativeItem : i))
        );

        emitSyncStatus({
          state: 'synced',
          title: 'Saved to Cloud',
          message: `${trimmedId} is backed up to Cloudflare D1 & R2.`,
          itemId: trimmedId,
          category: 'Plated Jewelry',
        });
      } catch (err: any) {
        const friendly = parseFriendlyError(err, { categoryName: 'Plated Jewelry', itemId: trimmedId });

        if (friendly.isOffline) {
          // Internet dropped while saving: nothing reached the cloud, so take the item back off this screen
          // (items are only ever created online — no false "saved locally" promise)
          await localDb.deleteItem('plated_jewelry', clientId);
          setItems((prev) => prev.filter((i) => i.id !== clientId));
          setTotal((t) => Math.max(0, t - 1));
          // The photo queue marked this photo "saved" optimistically: it was not, so flag it for a retry
          setImageQueue((prev) => prev.map((q) => (q.savedItemId === trimmedId && q.status === 'saved' ? { ...q, status: 'error' as const } : q)));
          emitSyncStatus({
            state: 'error',
            title: OFFLINE_TITLE,
            message: `${trimmedId} was NOT saved: the internet connection dropped.`,
            solution: 'Connect to the internet and add it again. Stock in/out still works offline.',
            itemId: trimmedId,
            category: 'Plated Jewelry',
          });
          showToast('warning', OFFLINE_TITLE, `${trimmedId} was not saved. Connect to the internet and add it again.`);
        } else {
          // Rollback on duplicate or invalid error
          await localDb.deleteItem('plated_jewelry', clientId);
          // The photo queue marked this photo "saved" optimistically: it was not, so flag it for a retry
          setImageQueue((prev) => prev.map((q) => (q.savedItemId === trimmedId && q.status === 'saved' ? { ...q, status: 'error' as const } : q)));
          setItems((prev) => prev.filter((i) => i.id !== clientId));
          setTotal((t) => Math.max(0, t - 1));

          if (isOwner) {
            const currentVal = await localDb.getValuation('plated_jewelry');
            setValuation(currentVal);
          }

          emitSyncStatus({
            state: 'error',
            title: friendly.title,
            message: friendly.message,
            solution: friendly.solution,
            itemId: trimmedId,
            category: 'Plated Jewelry',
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
      const result = await saveItemEdit('plated-jewelry', activeItem, {
        item_id: formItemId,
        unit: formUnit,
        low_stock_threshold: Number(formThreshold),
        cost_price: Number(formCost),
      });
      const msg = editMessage(formItemId.trim(), result);
      showToast(result.changed.length ? 'success' : 'info', msg.title, msg.text);
      setIsEditOpen(false);
      fetchItems();
      fetchValuation();
    } catch (err: any) {
      const friendly = parseFriendlyError(err, { categoryName: 'Plated Jewelry', itemId: formItemId.trim() });
      showToast('error', friendly.title, `${friendly.message} ${friendly.solution}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (item: PlatedJewelryItem) => {
    if (blockIfOffline(showToast, 'Deleting an item')) return;
    const stockMsg = item.quantity > 0 ? ` Note: still has ${item.quantity} ${item.unit} in stock.` : '';
    if (!confirm(`Are you sure you want to permanently delete ${item.item_id}?${stockMsg}`)) return;
    try {
      await api.inventory.deleteItem('plated-jewelry', item.id);
      await localDb.deleteItem('plated_jewelry', item.id);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      setTotal((t) => Math.max(0, t - 1));
      if (isOwner) {
        const v = await localDb.getValuation('plated_jewelry');
        setValuation(v);
      }
      showToast('success', 'Item Deleted', `${item.item_id} permanently removed`);
      setDetailItem(null);
    } catch (err: any) {
      const friendly = parseFriendlyError(err, { categoryName: 'Plated Jewelry', itemId: item.item_id });
      showToast('error', friendly.title, `${friendly.message} ${friendly.solution}`);
    }
  };

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setSelectedFile(file);
      const processed = await processJewelryImage(file, { scan: false }); // preview only
      setPreviewThumb(processed.thumbDataUrl);
    } catch (err: any) {
      showToast('error', 'Image Processing Failed', errorText(err));
    } finally {
      // Clear input value so selecting or capturing another photo with identical filename triggers onChange reliably on mobile
      e.target.value = '';
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockIfOffline(showToast, 'Uploading a photo')) return;
    if (!selectedFile || !activeItem) return;

    setIsUploading(true);
    try {
      const processed = await processJewelryImage(selectedFile);
      const ext = processed.fullBlob.type === 'image/jpeg' ? 'jpg' : 'webp';
      const formData = new FormData();
      formData.append('item_id', activeItem.id);
      formData.append('full_image', processed.fullBlob, `full.${ext}`);
      formData.append('thumb_image', processed.thumbBlob, `thumb.${ext}`);
      if (processed.aiBlob) formData.append('ai_image', processed.aiBlob, 'ai.jpg'); // used once for AI, not stored
      const uploadRes = await api.images.upload(formData);
      // Scan: learn the new photo now, from the original's pixels (background; never blocks or fails the upload)
      const learnedItemId = activeItem.item_id;
      learnAfterUpload({
        itemUuid: activeItem.id,
        itemId: learnedItemId,
        photoEtag: uploadRes.photo_etag,
        dinoInput: processed.dinoInput,
        dinoProblem: processed.dinoProblem,
      }).then((r) => {
        const m = learnResultMessage(r, learnedItemId);
        if (m) showToast(m.type, m.title, m.message);
      });
      showToast('success', 'Image Uploaded', `Image saved for ${activeItem.item_id}`);
      if (detailItem && detailItem.id === activeItem.id) {
        setDetailItem({
          ...detailItem,
          image_key: uploadRes.image_key,
          thumb_key: uploadRes.thumb_key,
          updated_at: new Date().toISOString(),
        });
      }
      setIsUploadOpen(false);
      setSelectedFile(null);
      setPreviewThumb(null);
      const fileInput = document.getElementById('image-file-input') as HTMLInputElement | null;
      if (fileInput) fileInput.value = '';
      fetchItems();
    } catch (err: any) {
      const friendly = parseFriendlyError(err, { categoryName: 'Plated Jewelry', itemId: activeItem.item_id });
      showToast('error', friendly.title === 'Please check the entry' ? 'Photo not uploaded' : friendly.title, `${friendly.message} ${friendly.solution}`);
    } finally {
      setIsUploading(false);
    }
  };

  const openEditModal = (item: PlatedJewelryItem) => {
    setActiveItem(item);
    setFormItemId(item.item_id);
    setFormUnit(item.unit);
    setFormThreshold(item.low_stock_threshold);
    setFormCost(item.cost_price || 0);
    setIsEditOpen(true);
  };

  const openUploadModal = (item: PlatedJewelryItem) => {
    setActiveItem(item);
    setSelectedFile(null);
    setPreviewThumb(null);
    setIsUploadOpen(true);
  };

  return (
    <div style={{ padding: '24px', maxWidth: '1400px', margin: '0 auto', width: '100%' }}>
      {/* Header Row */}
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
          <h2 style={{ fontSize: 20, fontWeight: 700 }}>Plated Jewelry</h2>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
            {total} designs in catalog
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          {isOwner && valuation !== null && (
            <div
              style={{
                background: 'var(--bg-surface-1)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                padding: '8px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                boxShadow: 'var(--shadow-sm)',
              }}
            >
              <IndianRupee size={15} color="var(--teal-deep)" />
              <div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Total Value
                </div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--teal-deep)' }} className="mono">
                  ₹{valuation.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </div>
              </div>
            </div>
          )}

          <GeneratePdfButton
            category="plated-jewelry"
            categoryTitle="Plated Jewelry"
            username={user.username}
            showToast={showToast}
          />

          {isOwner && (
            <button
              onClick={() => {
                resetCreateModal();
                setIsCreateOpen(true);
              }}
              className="btn btn-primary"
            >
              <Plus size={15} /> Add Item
            </button>
          )}
        </div>
      </div>

      {/* Search Bar */}
      <div
        style={{
          display: 'flex',
          gap: 12,
          alignItems: 'center',
          marginBottom: 20,
        }}
      >
        <div style={{ position: 'relative', flex: 1, maxWidth: 420 }}>
          <Search size={16} color="var(--text-muted)" style={{ position: 'absolute', left: 12, top: 11 }} />
          <input
            type="text"
            className="input"
            style={{ paddingLeft: 38 }}
            placeholder="Search by design code..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {items.length} of {total}
        </div>
      </div>

      <JewelryCategoryChips
        value={jewelryCat}
        counts={catCounts}
        onChange={(v) => {
          setJewelryCat(v);
          setPage(1);
        }}
      />

      {/* Page switcher at the top-right (floats once scrolled) */}
      <TopPager page={page} totalPages={totalPages} onPageChange={setPage} anchorRef={listTopRef} />

      {/* Grid */}
      {isLoading ? (
        <div style={{ textAlign: 'center', padding: '60px 0', color: 'var(--text-muted)' }}>
          <Loader2 size={28} className="animate-spin" style={{ margin: '0 auto 12px' }} />
          <div style={{ fontSize: 13 }}>Loading catalog...</div>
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
          <Package size={36} color="var(--text-muted)" style={{ margin: '0 auto 12px' }} />
          <h3 style={{ fontSize: 15, color: 'var(--text-primary)' }}>No Items Found</h3>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
            {search ? 'No designs match your search.' : 'Start by adding your first plated jewelry design.'}
          </p>
        </div>
      ) : (
        <div className="grid-cards">
          {items.map((item) => (
            <div
              key={item.id}
              className={`card ${isLowStock(item) ? 'card-low-stock' : ''}`}
              style={{ display: 'flex', flexDirection: 'column', cursor: 'pointer' }}
              onClick={() => setDetailItem(item)}
            >
              {/* Image */}
              <div
                style={{
                  position: 'relative',
                  aspectRatio: '4 / 4',
                  background: '#F9F8F5',
                  borderRadius: 'var(--radius-md)',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: 12,
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {item.thumb_key || item.image_key ? (
                  <img
                    src={api.images.getUrl(item.thumb_key || item.image_key, item.updated_at)}
                    alt={item.item_id}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'contain',
                      padding: 8,
                      imageRendering: 'auto',
                    }}
                    loading="lazy"
                  />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', color: 'var(--text-muted)' }}>
                    <ImageIcon size={28} />
                    <span style={{ fontSize: 10, marginTop: 4 }}>No Photo</span>
                  </div>
                )}

                {/* Low stock badge */}
                {isLowStock(item) ? (
                  <span
                    className="badge badge-amber"
                    style={{
                      position: 'absolute', top: 8, left: 8,
                      display: 'flex', gap: 3, alignItems: 'center', fontSize: 10,
                    }}
                  >
                    <AlertTriangle size={10} /> Low
                  </span>
                ) : null}
              </div>

              {/* Info Row */}
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }} className="mono">
                    {item.item_id}
                  </span>
                  <span className="badge badge-gold" style={{ fontSize: 10 }}>{item.unit}</span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, alignItems: 'baseline' }}>
                  <div>
                    <div
                      style={{
                        fontSize: 16, fontWeight: 700,
                        color: item.is_low_stock ? 'var(--amber-text)' : 'var(--text-primary)',
                      }}
                      className="mono"
                    >
                      {item.quantity} <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-muted)' }}>{item.unit}</span>
                    </div>
                  </div>
                  {isOwner && item.cost_price !== undefined && (
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--teal-deep)' }} className="mono">
                      ₹{item.cost_price.toFixed(2)}
                    </div>
                  )}
                </div>
              </div>

              {/* Quick Actions */}
              <div
                style={{
                  display: 'flex',
                  gap: 6,
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border-subtle)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                {onQuickOperate && (
                  <button
                    onClick={() => onQuickOperate('plated_jewelry', item)}
                    className="btn btn-secondary"
                    style={{ flex: 1, padding: '5px', fontSize: 11 }}
                  >
                    <ArrowUpDown size={12} /> Stock
                  </button>
                )}
                {isOwner && (
                  <>
                    <button
                      onClick={() => openUploadModal(item)}
                      className="btn btn-secondary"
                      style={{ padding: '5px 7px' }}
                      title="Upload image"
                    >
                      <Upload size={12} />
                    </button>
                    <button
                      onClick={() => openEditModal(item)}
                      className="btn btn-secondary"
                      style={{ padding: '5px 7px' }}
                      title="Edit details"
                    >
                      <Edit2 size={12} />
                    </button>
                    <button
                      onClick={() => handleDelete(item)}
                      className="btn btn-danger"
                      style={{ padding: '5px 7px' }}
                      title="Delete"
                    >
                      <Trash2 size={12} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginTop: 28, alignItems: 'center' }}>
          <button className="btn btn-secondary" disabled={page <= 1} onClick={() => { setPage((p) => Math.max(1, p - 1)); scrollToListTop(listTopRef.current); }}>
            Previous
          </button>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Page <strong>{page}</strong> of <strong>{totalPages}</strong>
          </span>
          <button className="btn btn-secondary" disabled={page >= totalPages} onClick={() => { setPage((p) => Math.min(totalPages, p + 1)); scrollToListTop(listTopRef.current); }}>
            Next
          </button>
        </div>
      )}

      {/* ==================== DETAIL PANEL ==================== */}
      {detailItem && (
        <div className="detail-overlay" onClick={() => setDetailItem(null)}>
          <div className={`detail-panel ${showItemHistory ? 'history-open' : ''}`} onClick={(e) => e.stopPropagation()}>
            {/* Floating Close Button */}
            <button
              onClick={() => setDetailItem(null)}
              className="detail-close-btn"
              aria-label="Close details"
              title="Close"
            >
              <X size={18} />
            </button>

            {/* Image Side */}
            <div
              className="detail-panel-image"
              style={{
                position: 'relative',
                cursor: detailItem.image_key || detailItem.thumb_key ? 'zoom-in' : 'default',
              }}
              onClick={() => {
                const fullUrl = api.images.getUrl(detailItem.image_key || detailItem.thumb_key, detailItem.updated_at);
                if (fullUrl) setLightboxUrl(fullUrl);
              }}
              title={detailItem.image_key || detailItem.thumb_key ? 'Click to view full screen high-resolution photo' : undefined}
            >
              {detailItem.image_key || detailItem.thumb_key ? (
                <>
                  <img
                    src={api.images.getUrl(detailItem.image_key || detailItem.thumb_key, detailItem.updated_at)}
                    alt={detailItem.item_id}
                  />
                  <div
                    style={{
                      position: 'absolute',
                      bottom: 12,
                      right: 12,
                      backgroundColor: 'rgba(0,0,0,0.65)',
                      color: '#fff',
                      borderRadius: 6,
                      padding: '4px 8px',
                      fontSize: 11,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      pointerEvents: 'none',
                      backdropFilter: 'blur(4px)',
                    }}
                  >
                    <ZoomIn size={12} /> High-Res
                  </div>
                </>
              ) : (
                <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                  <ImageIcon size={48} />
                  <div style={{ marginTop: 8, fontSize: 13 }}>No image uploaded</div>
                </div>
              )}
            </div>

            {/* Info Side */}
            <div className="detail-panel-info">
              {/* Header: Item ID + Badges */}
              <div className="detail-header-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <h2 className="mono detail-title">
                    {detailItem.item_id}
                  </h2>
                  <span className="badge badge-gold">{detailItem.unit}</span>
                  {detailItem.is_low_stock ? (
                    <span className="badge badge-amber" style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
                      <AlertTriangle size={10} /> Low Stock
                    </span>
                  ) : (
                    <span className="badge badge-emerald" style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
                      <CheckCircle2 size={10} /> In Stock
                    </span>
                  )}
                </div>
              </div>

              {/* Compact Metrics Strip */}
              <div className="detail-metrics-strip">
                <button
                  type="button"
                  className="detail-metric-item"
                  onClick={() => setShowItemHistory((v) => !v)}
                  title="Tap to see this design's stock history"
                  aria-expanded={showItemHistory}
                  style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
                >
                  <span className="detail-metric-label">Quantity · {showItemHistory ? 'hide history ▴' : 'history ▾'}</span>
                  <div className="mono detail-metric-value" style={{
                    color: detailItem.is_low_stock ? 'var(--amber-text)' : 'var(--text-primary)',
                    textDecoration: 'underline dotted',
                    textUnderlineOffset: 4,
                  }}>
                    {detailItem.quantity}
                  </div>
                </button>

                <div className="detail-metric-item">
                  <span className="detail-metric-label">Threshold</span>
                  <div className="mono detail-metric-value" style={{ color: 'var(--text-primary)' }}>
                    {detailItem.low_stock_threshold}
                  </div>
                </div>

                {isOwner && detailItem.cost_price !== undefined && (
                  <div className="detail-metric-item">
                    <span className="detail-metric-label">Cost Price</span>
                    <div className="mono detail-metric-value" style={{ color: 'var(--teal-deep)' }}>
                      ₹{detailItem.cost_price.toFixed(2)}
                    </div>
                  </div>
                )}
              </div>

              {/* This design's stock movements: hidden until the Quantity is tapped */}
              {showItemHistory && <ItemHistory key={detailItem.id} itemUuid={detailItem.id} startOpen />}

              {/* Actions */}
              <div className="detail-actions-row">
                {onQuickOperate && (
                  <button
                    onClick={() => {
                      setDetailItem(null);
                      onQuickOperate('plated_jewelry', detailItem);
                    }}
                    className="btn btn-primary"
                    style={{ flex: 1, height: 38 }}
                  >
                    <ArrowUpDown size={14} /> Adjust Stock
                  </button>
                )}
                {isOwner && (
                  <>
                    <button
                      onClick={() => {
                        setDetailItem(null);
                        openUploadModal(detailItem);
                      }}
                      className="btn btn-secondary"
                      style={{ height: 38, padding: '0 12px' }}
                      title="Upload Image"
                    >
                      <Upload size={14} />
                    </button>
                    <button
                      onClick={() => {
                        setDetailItem(null);
                        openEditModal(detailItem);
                      }}
                      className="btn btn-secondary"
                      style={{ height: 38, padding: '0 12px' }}
                      title="Edit Details"
                    >
                      <Edit2 size={14} />
                    </button>
                    <button
                      onClick={() => handleDelete(detailItem)}
                      className="btn btn-danger"
                      style={{ height: 38, padding: '0 12px' }}
                      title="Delete Item"
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox / High-Res Fullscreen Zoom */}
      {lightboxUrl && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(0, 0, 0, 0.92)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            cursor: 'zoom-out',
            backdropFilter: 'blur(8px)',
          }}
          onClick={() => setLightboxUrl(null)}
        >
          <button
            onClick={() => setLightboxUrl(null)}
            style={{
              position: 'absolute',
              top: 24,
              right: 24,
              backgroundColor: 'rgba(255, 255, 255, 0.15)',
              border: 'none',
              borderRadius: '50%',
              width: 40,
              height: 40,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              cursor: 'pointer',
              zIndex: 10000,
            }}
            title="Close Fullscreen"
          >
            <X size={20} />
          </button>
          <img
            src={lightboxUrl}
            alt="High-Res Jewelry Detail"
            style={{
              maxWidth: '92vw',
              maxHeight: '92vh',
              objectFit: 'contain',
              boxShadow: '0 20px 60px rgba(0,0,0,0.6)',
              borderRadius: 8,
              cursor: 'default',
            }}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* ==================== CREATE MODAL (with Multi-Image Queue) ==================== */}
      {isCreateOpen && (
        <div className="modal-backdrop">
          <div className="modal-content" style={{ maxWidth: 580 }}>
            <div className="modal-header">
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 700 }}>Add Plated Jewelry</h3>
                {imageQueue.length > 0 && (
                  <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    Batch Entry • Processing photo {currentQueueIndex + 1} of {imageQueue.length} ({imageQueue.filter((i) => i.status === 'saved').length} saved)
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsCreateOpen(false);
                  resetCreateModal();
                }}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleCreateSubmit}>
              <div className="modal-body">
                {/* Hidden Multi-file input */}
                <input
                  id="create-image-input"
                  type="file"
                  multiple
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />

                {/* Image Queue Section */}
                {imageQueue.length > 0 ? (
                  <div style={{ marginBottom: 18 }}>
                    {/* Queue Strip Header */}
                    <div
                      style={{
                        background: 'var(--bg-surface-2)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-md)',
                        padding: '12px 14px',
                        marginBottom: 12,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          marginBottom: 10,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Layers size={14} color="var(--teal-primary)" />
                          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
                            PHOTO QUEUE ({imageQueue.filter((i) => i.status === 'saved').length}/{imageQueue.length} SAVED)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => document.getElementById('create-image-input')?.click()}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--teal-primary)',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: 0,
                          }}
                        >
                          <Plus size={13} /> Add more photos
                        </button>
                      </div>

                      {/* Queue Carousel: Round box for each photo */}
                      <div
                        style={{
                          display: 'flex',
                          gap: 12,
                          overflowX: 'auto',
                          padding: '6px 4px 12px',
                          alignItems: 'center',
                        }}
                      >
                        {imageQueue.map((item, idx) => {
                          const isCurrent = idx === currentQueueIndex;
                          const isSaved = item.status === 'saved';

                          return (
                            <div
                              key={item.id}
                              onClick={() => setCurrentQueueIndex(idx)}
                              style={{
                                position: 'relative',
                                cursor: 'pointer',
                                flexShrink: 0,
                                textAlign: 'center',
                              }}
                              title={isSaved ? `Saved as ${item.savedItemId}` : item.name}
                            >
                              <div
                                style={{
                                  width: 50,
                                  height: 50,
                                  borderRadius: '50%',
                                  overflow: 'hidden',
                                  border: isCurrent
                                    ? '3px solid var(--teal-primary)'
                                    : isSaved
                                    ? '2px solid var(--emerald-text)'
                                    : '2px solid var(--border-medium)',
                                  boxShadow: isCurrent
                                    ? '0 0 0 4px rgba(13, 148, 136, 0.22), var(--shadow-sm)'
                                    : 'none',
                                  transform: isCurrent ? 'scale(1.12)' : 'scale(1)',
                                  transition: 'all 0.18s cubic-bezier(0.4, 0, 0.2, 1)',
                                  background: '#fff',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <img
                                  src={item.previewUrl}
                                  alt={item.name}
                                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                />
                              </div>

                              {/* Badges on round box */}
                              {isSaved ? (
                                <div
                                  style={{
                                    position: 'absolute',
                                    top: -2,
                                    right: -2,
                                    background: 'var(--emerald-text)',
                                    color: '#fff',
                                    borderRadius: '50%',
                                    width: 17,
                                    height: 17,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: 10,
                                    fontWeight: 800,
                                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                                  }}
                                >
                                  ✓
                                </div>
                              ) : isCurrent ? (
                                <div
                                  style={{
                                    position: 'absolute',
                                    bottom: -8,
                                    left: '50%',
                                    transform: 'translateX(-50%)',
                                    background: 'var(--teal-primary)',
                                    color: '#fff',
                                    borderRadius: 8,
                                    padding: '1px 5px',
                                    fontSize: 9,
                                    fontWeight: 700,
                                    letterSpacing: 0.5,
                                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  CURRENT
                                </div>
                              ) : (
                                <div
                                  style={{
                                    position: 'absolute',
                                    top: -2,
                                    left: -2,
                                    background: 'var(--bg-surface-3)',
                                    color: 'var(--text-secondary)',
                                    border: '1px solid var(--border-subtle)',
                                    borderRadius: '50%',
                                    width: 16,
                                    height: 16,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: 9,
                                    fontWeight: 600,
                                  }}
                                >
                                  {idx + 1}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Active photo display card */}
                    {imageQueue[currentQueueIndex] && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 14,
                          padding: '12px 14px',
                          background: 'var(--bg-surface-1)',
                          border: '1px solid var(--border-medium)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      >
                        <div
                          style={{
                            width: 64,
                            height: 64,
                            borderRadius: 'var(--radius-sm)',
                            background: '#fff',
                            border: '1px solid var(--border-subtle)',
                            overflow: 'hidden',
                            flexShrink: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <img
                            src={imageQueue[currentQueueIndex].previewUrl}
                            alt="Current preview"
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                              Photo {currentQueueIndex + 1} of {imageQueue.length}
                            </span>
                            {imageQueue[currentQueueIndex].status === 'saved' ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color: 'var(--emerald-text)',
                                  background: 'var(--emerald-bg)',
                                  padding: '2px 8px',
                                  borderRadius: 12,
                                }}
                              >
                                Saved as {imageQueue[currentQueueIndex].savedItemId} ✓
                              </span>
                            ) : (
                              <span
                                style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color: 'var(--teal-primary)',
                                  background: 'rgba(13, 148, 136, 0.1)',
                                  padding: '2px 8px',
                                  borderRadius: 12,
                                }}
                              >
                                Ready to Catalog
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: 'var(--text-muted)',
                              marginTop: 3,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {imageQueue[currentQueueIndex].name}
                          </div>
                        </div>
                        {imageQueue[currentQueueIndex].status !== 'saved' && (
                          <button
                            type="button"
                            onClick={() => handleRemoveFromQueue(currentQueueIndex)}
                            title="Remove this photo from queue"
                            style={{
                              background: 'none',
                              border: 'none',
                              color: 'var(--text-muted)',
                              cursor: 'pointer',
                              padding: 6,
                              borderRadius: 4,
                            }}
                          >
                            <Trash2 size={16} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  /* Empty state dropzone */
                  <div style={{ marginBottom: 18 }}>
                    <div
                      style={{
                        border: '2px dashed var(--border-medium)',
                        borderRadius: 'var(--radius-md)',
                        padding: '28px 16px',
                        textAlign: 'center',
                        cursor: 'pointer',
                        background: 'var(--bg-surface-2)',
                        transition: 'border-color 0.15s',
                      }}
                      onClick={() => document.getElementById('create-image-input')?.click()}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.currentTarget.style.borderColor = 'var(--teal-mid)';
                      }}
                      onDragLeave={(e) => {
                        e.currentTarget.style.borderColor = 'var(--border-medium)';
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.currentTarget.style.borderColor = 'var(--border-medium)';
                        handleFilesSelected(e.dataTransfer.files);
                      }}
                    >
                      <Upload size={28} color="var(--text-muted)" style={{ margin: '0 auto 8px' }} />
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                        Click or drag to add photos
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                        Select <strong>multiple photos at once</strong> to queue them for rapid entry
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                        Mobile camera & gallery supported • Auto-compressed to WebP
                      </div>
                    </div>
                  </div>
                )}

                {/* Fields */}
                <div className="form-group">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <label className="form-label" htmlFor="create-plated-id" style={{ marginBottom: 0 }}>
                      Design Code / Item ID <span className="required">*</span>
                    </label>
                    <label
                      style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}
                      title={`Fills the Design Code from the red ID printed on the photo. Downloads about ${OCR_DOWNLOAD_MB} MB once.`}
                    >
                      <input
                        type="checkbox"
                        checked={idReaderOn}
                        onChange={(e) => handleToggleIdReader(e.target.checked)}
                        aria-label="Read ID from photo"
                      />
                      Read ID from photo
                    </label>
                  </div>
                  <input
                    id="create-plated-id"
                    type="text"
                    className="input mono"
                    placeholder="e.g. PJ-RING-501"
                    value={formItemId}
                    onChange={(e) => {
                      userEditedIdRef.current = true;
                      setFormItemId(e.target.value);
                    }}
                    required
                    style={{ marginTop: 6 }}
                  />
                  {(() => {
                    const cur = imageQueue[currentQueueIndex];
                    if (!idReaderOn || !cur || cur.status === 'saved') return null;
                    let note: string | null = null;
                    if (cur.ocr === 'waiting') note = 'Reading the ID from this photo…';
                    else if (cur.ocrId && formItemId === cur.ocrId) note = 'Read from photo. Change it if it is wrong.';
                    else if ((cur.ocr === 'no_text' || cur.ocr === 'unreadable' || cur.ocr === 'error') && !formItemId)
                      note =
                        cur.ocr === 'no_text'
                          ? "No red ID found on this photo. Type it in."
                          : "Couldn't read the ID from this photo. Type it in.";
                    return note ? (
                      <div className="sj-small" role="status" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                        {note}
                      </div>
                    ) : null;
                  })()}
                  {idReaderStatus && (
                    <div role="status" style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                      {idReaderStatus}
                    </div>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="create-plated-qty">
                      Quantity <span className="required">*</span>
                    </label>
                    <NumberInput
                      decimals={0}
                      id="create-plated-qty"
                      className="input mono"
                      placeholder="e.g. 50"
                      value={formQty}
                      onValueChange={setFormQty}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="create-plated-unit">
                      Unit <span className="required">*</span>
                    </label>
                    <select
                      id="create-plated-unit"
                      className="select"
                      value={formUnit}
                      onChange={(e) => setFormUnit(e.target.value as InventoryUnit)}
                    >
                      <option value="PC">PC</option>
                      <option value="KGS">KGS</option>
                      <option value="SET">SET</option>
                      <option value="JODI">JODI</option>
                      <option value="GRMS">GRMS</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="create-plated-thresh">
                      Low Stock Threshold <span className="required">*</span>
                    </label>
                    <NumberInput
                      decimals={0}
                      id="create-plated-thresh"
                      className="input mono"
                      placeholder="e.g. 10"
                      value={formThreshold}
                      onValueChange={setFormThreshold}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="create-plated-cost">
                      Cost Price (₹) <span className="required">*</span>
                    </label>
                    <NumberInput
                      decimals={2}
                      id="create-plated-cost"
                      className="input mono"
                      placeholder="e.g. 1250.00"
                      value={formCost}
                      onValueChange={setFormCost}
                      required
                    />
                  </div>
                </div>
              </div>

              {/* Modal Footer with queue actions */}
              <div
                className="modal-footer"
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setIsCreateOpen(false);
                    resetCreateModal();
                  }}
                >
                  {imageQueue.length > 0 && imageQueue.some((i) => i.status === 'saved') ? 'Done / Close' : 'Cancel'}
                </button>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  {imageQueue.length > 1 && imageQueue.filter((i) => i.status !== 'saved').length > 1 && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleSkipNext}
                      title="Skip this photo for now and catalog it later"
                      style={{ fontSize: 13 }}
                    >
                      Skip Photo →
                    </button>
                  )}

                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={isSubmitting}
                    style={{ minWidth: 140 }}
                  >
                    {isSubmitting ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : imageQueue.length > 0 ? (
                      imageQueue[currentQueueIndex]?.status === 'saved' ? (
                        'Next Unsaved Photo →'
                      ) : imageQueue.filter((i) => i.status !== 'saved').length > 1 ? (
                        `Save & Next (${imageQueue.filter((i) => i.status === 'saved').length + 1}/${imageQueue.length}) →`
                      ) : (
                        `Save Final Item (${imageQueue.length}/${imageQueue.length})`
                      )
                    ) : (
                      'Create Item'
                    )}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== EDIT MODAL ==================== */}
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
                  <label className="form-label">Design Code / Item ID</label>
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
                    <label className="form-label">Unit</label>
                    <select className="select" value={formUnit} onChange={(e) => setFormUnit(e.target.value as InventoryUnit)}>
                      <option value="PC">PC</option>
                      <option value="KGS">KGS</option>
                      <option value="SET">SET</option>
                      <option value="JODI">JODI</option>
                      <option value="GRMS">GRMS</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Threshold</label>
                    <NumberInput decimals={0} className="input mono"
                      value={formThreshold}
                      onValueChange={setFormThreshold}
                      required
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">Cost Price (₹)</label>
                  <NumberInput decimals={2} className="input mono"
                    value={formCost}
                    onValueChange={setFormCost}
                    required
                  />
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Quantity adjustments must be done via Stock Operations.
                  </span>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsEditOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={isSubmitting}>
                  {isSubmitting ? <Loader2 size={14} className="animate-spin" /> : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== UPLOAD IMAGE MODAL ==================== */}
      {isUploadOpen && activeItem && (
        <div className="modal-backdrop">
          <div className="modal-content">
            <div className="modal-header">
              <h3 style={{ fontSize: 16, fontWeight: 700 }}>Upload Image — {activeItem.item_id}</h3>
              <button
                onClick={() => setIsUploadOpen(false)}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleUploadSubmit}>
              <div className="modal-body">
                <div
                  style={{
                    border: '2px dashed var(--border-medium)',
                    borderRadius: 'var(--radius-md)',
                    padding: '24px',
                    textAlign: 'center',
                    cursor: 'pointer',
                    background: 'var(--bg-surface-2)',
                    transition: 'border-color 0.15s',
                  }}
                  onClick={() => document.getElementById('image-file-input')?.click()}
                  onDragOver={(e) => { e.preventDefault(); e.currentTarget.style.borderColor = 'var(--teal-mid)'; }}
                  onDragLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border-medium)'; }}
                  onDrop={async (e) => {
                    e.preventDefault();
                    e.currentTarget.style.borderColor = 'var(--border-medium)';
                    const file = e.dataTransfer.files?.[0];
                    if (file && file.type.startsWith('image/')) {
                      try {
                        setSelectedFile(file);
                        const processed = await processJewelryImage(file, { scan: false }); // preview only
                        setPreviewThumb(processed.thumbDataUrl);
                      } catch (err: any) {
                        showToast('error', 'Image Processing Failed', errorText(err));
                      }
                    }
                  }}
                >
                  {previewThumb ? (
                    <div>
                      <img
                        src={previewThumb}
                        alt="Preview"
                        style={{
                          width: 120, height: 120,
                          objectFit: 'contain',
                          borderRadius: 'var(--radius-md)',
                          margin: '0 auto',
                          background: '#fff',
                          border: '1px solid var(--border-subtle)',
                        }}
                      />
                      <div style={{ fontSize: 12, color: 'var(--emerald-text)', marginTop: 8 }}>
                        Ready to upload — {selectedFile?.name}
                      </div>
                    </div>
                  ) : (
                    <div>
                      <Upload size={28} color="var(--text-muted)" style={{ margin: '0 auto 8px' }} />
                      <div style={{ fontSize: 13, fontWeight: 500 }}>Click to choose image</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                        Auto-compressed to WebP
                      </div>
                    </div>
                  )}
                  <input
                    id="image-file-input"
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleImageFileChange}
                  />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsUploadOpen(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={!selectedFile || isUploading}>
                  {isUploading ? <Loader2 size={14} className="animate-spin" /> : 'Upload Image'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
