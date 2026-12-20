// Offline billing at the counter.
//
// - The item list for the store is kept on the device (IndexedDB), so scanning and search work
//   without internet.
// - A sale made while offline goes into an "outbox" on the device with its own request key and a
//   provisional number (OFF-<device>-<n>) that is printed on the receipt.
// - The outbox uploads by itself when the internet is back. The server treats the request key as
//   "already done" on a retry, so a bill can never be counted twice.
// - Nothing here ever deletes or overwrites data on the server: the device only adds bills.

import { ApiError, get, post, qs } from './api';

export interface CatalogItem {
  id: string;
  productName: string;
  brand?: string;
  category?: string;
  size: string;
  colour: string;
  sku: string;
  barcode: string;
  hsn: string;
  unit: 'pc' | 'm';
  gstRateBp: number;
  pricePaise: number;
  mrpPaise: number;
  maxDiscountBp: number;
  stock: number;
}

interface Catalog {
  storeId: string;
  fetchedAt: string;
  variants: CatalogItem[];
}

export interface OutboxBill {
  key: string;
  orgId: string;
  userId: string;
  storeId: string;
  deviceRef: string;
  createdAt: string;
  body: Record<string, unknown>;
  /** Bill shaped like the server's, so the same receipt can be printed. */
  receipt: Record<string, unknown>;
  status: 'pending' | 'failed';
  error?: string;
  attempts: number;
}

export interface SyncState {
  online: boolean;
  syncing: boolean;
  pending: number;
  failed: number;
  lastError: string | null;
}

const DB_NAME = 'rb-offline';
const KV = 'kv';
const OUTBOX = 'outbox';

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('This browser cannot store bills offline.'));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(KV)) d.createObjectStore(KV);
        if (!d.objectStoreNames.contains(OUTBOX)) d.createObjectStore(OUTBOX, { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Could not open offline storage.'));
      req.onblocked = () => reject(new Error('Close other Retail Book tabs and try again.'));
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        let result: T;
        if (req) req.onsuccess = () => (result = req.result);
        // Resolve only once the write is really on disk.
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error ?? new Error('Offline storage error.'));
        tx.onabort = () => reject(tx.error ?? new Error('Offline storage is full. Upload pending bills first.'));
      }),
  );
}

const kvGet = <T>(k: string) => run<T | undefined>(KV, 'readonly', (s) => s.get(k) as IDBRequest<T | undefined>);
const kvSet = (k: string, v: unknown) => run<IDBValidKey>(KV, 'readwrite', (s) => s.put(v, k));

/** A failure that means "no internet / server unreachable", not "the server said no". */
export function isNetworkError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504);
}

// ---------- status for the top bar ----------

const state: SyncState = { online: typeof navigator === 'undefined' ? true : navigator.onLine, syncing: false, pending: 0, failed: 0, lastError: null };
const listeners = new Set<(s: SyncState) => void>();
function emit(patch: Partial<SyncState>) {
  Object.assign(state, patch);
  const snap = { ...state };
  for (const l of listeners) l(snap);
}
export function onSyncState(fn: (s: SyncState) => void): () => void {
  listeners.add(fn);
  fn({ ...state });
  return () => listeners.delete(fn);
}
export function markOffline() {
  if (state.online) emit({ online: false });
}
export function markOnline() {
  if (!state.online) emit({ online: true });
}

// ---------- item list on the device ----------

const memo = new Map<string, { catalog: Catalog; byCode: Map<string, CatalogItem> }>();

function index(catalog: Catalog) {
  const byCode = new Map<string, CatalogItem>();
  for (const v of catalog.variants) {
    if (v.barcode) byCode.set(v.barcode, v);
    if (v.sku) byCode.set(`sku:${v.sku.toUpperCase()}`, v);
  }
  const entry = { catalog, byCode };
  memo.set(catalog.storeId, entry);
  return entry;
}

async function loadCatalog(storeId: string) {
  const hit = memo.get(storeId);
  if (hit) return hit;
  const c = await kvGet<Catalog>(`catalog:${storeId}`).catch(() => undefined);
  return c && Array.isArray(c.variants) ? index(c) : null;
}

const refreshing = new Map<string, Promise<void>>();
/** Downloads the store's item list. Quietly does nothing when offline. */
export function refreshCatalog(storeId: string, maxAgeMs = 5 * 60_000): Promise<void> {
  const running = refreshing.get(storeId);
  if (running) return running;
  const p = (async () => {
    const cur = await loadCatalog(storeId);
    if (cur && Date.now() - new Date(cur.catalog.fetchedAt).getTime() < maxAgeMs) return;
    try {
      const r = await get<Catalog & { capped: boolean }>(`/variants/catalog${qs({ storeId })}`);
      const catalog: Catalog = { storeId: r.storeId, fetchedAt: r.fetchedAt, variants: r.variants.map((v) => ({ ...v, stock: Number(v.stock) || 0 })) };
      await kvSet(`catalog:${storeId}`, catalog).catch(() => undefined);
      index(catalog);
      markOnline();
    } catch (err) {
      if (isNetworkError(err)) markOffline();
    }
  })().finally(() => refreshing.delete(storeId));
  refreshing.set(storeId, p);
  return p;
}

export async function catalogInfo(storeId: string): Promise<{ count: number; fetchedAt: string } | null> {
  const c = await loadCatalog(storeId);
  return c ? { count: c.catalog.variants.length, fetchedAt: c.catalog.fetchedAt } : null;
}

export async function findOffline(storeId: string, code: string): Promise<CatalogItem | null> {
  const c = await loadCatalog(storeId);
  if (!c) return null;
  return c.byCode.get(code) ?? c.byCode.get(`sku:${code.toUpperCase()}`) ?? null;
}

export async function searchOffline(storeId: string, q: string, limit = 20): Promise<CatalogItem[]> {
  const c = await loadCatalog(storeId);
  if (!c) return [];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out: CatalogItem[] = [];
  for (const v of c.catalog.variants) {
    const hay = `${v.productName} ${v.brand ?? ''} ${v.size} ${v.colour} ${v.sku} ${v.barcode}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) {
      out.push(v);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Item groups for the chips above the bill (from each item's category), most items first. */
export async function listCategories(storeId: string, max = 12): Promise<string[]> {
  const c = await loadCatalog(storeId);
  if (!c) return [];
  const n = new Map<string, number>();
  for (const v of c.catalog.variants) {
    const k = (v.category ?? '').trim();
    if (k) n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([k]) => k);
}

export async function itemsInCategory(storeId: string, category: string, limit = 40): Promise<CatalogItem[]> {
  const c = await loadCatalog(storeId);
  if (!c) return [];
  return c.catalog.variants.filter((v) => v.category === category).slice(0, limit);
}

/** Keeps the on-device stock roughly right after an offline sale. */
async function takeLocalStock(storeId: string, lines: { variantId: string; qty: number }[]) {
  const c = await loadCatalog(storeId);
  if (!c) return;
  const byId = new Map(c.catalog.variants.map((v) => [v.id, v]));
  for (const l of lines) {
    const v = byId.get(l.variantId);
    if (v) v.stock -= l.qty;
  }
  await kvSet(`catalog:${storeId}`, c.catalog).catch(() => undefined);
}

// ---------- outbox ----------

export function deviceId(): string {
  let id = localStorage.getItem('rb.deviceId');
  if (!id || !/^[A-Z0-9]{4}$/.test(id)) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0]!;
    id = n.toString(36).toUpperCase().padStart(4, '0').slice(-4);
    localStorage.setItem('rb.deviceId', id);
  }
  return id;
}

export function nextDeviceRef(): string {
  const n = (Number(localStorage.getItem('rb.offlineSeq')) || 0) + 1;
  localStorage.setItem('rb.offlineSeq', String(n));
  return `OFF-${deviceId()}-${n}`;
}

export const listOutbox = () => run<OutboxBill[]>(OUTBOX, 'readonly', (s) => s.getAll() as IDBRequest<OutboxBill[]>).then((r) => (r ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
export const getOutbox = (key: string) => run<OutboxBill | undefined>(OUTBOX, 'readonly', (s) => s.get(key) as IDBRequest<OutboxBill | undefined>);

async function countOutbox() {
  const all = await listOutbox().catch(() => [] as OutboxBill[]);
  emit({ pending: all.filter((b) => b.status === 'pending').length, failed: all.filter((b) => b.status === 'failed').length });
  return all;
}

/** Saves an offline bill on the device. Throws if it could not be saved (the cashier must know). */
export async function queueBill(bill: Omit<OutboxBill, 'status' | 'attempts'>, lines: { variantId: string; qty: number }[]) {
  await run(OUTBOX, 'readwrite', (s) => s.put({ ...bill, status: 'pending', attempts: 0 }));
  await takeLocalStock(bill.storeId, lines);
  await countOutbox();
}

/** Where an uploaded offline bill went, so its receipt link can open the real bill. */
export const syncedBillId = (key: string) => kvGet<string>(`synced:${key}`).catch(() => undefined);

export async function retryFailed(key: string) {
  const b = await getOutbox(key);
  if (b) await run(OUTBOX, 'readwrite', (s) => s.put({ ...b, status: 'pending', error: undefined }));
  await countOutbox();
  return syncOutbox();
}

export async function discardOutbox(key: string) {
  await run(OUTBOX, 'readwrite', (s) => s.delete(key));
  await countOutbox();
}

let current: { orgId: string; userId: string } | null = null;
let syncing: Promise<void> | null = null;

/** Uploads waiting bills, oldest first. Safe to call any time, from anywhere. */
export function syncOutbox(): Promise<void> {
  if (syncing) return syncing;
  syncing = (async () => {
    const who = current;
    if (!who) return;
    const all = await countOutbox();
    const todo = all.filter((b) => b.status === 'pending' && b.orgId === who.orgId);
    if (!todo.length) return;
    emit({ syncing: true });
    try {
      for (const b of todo) {
        try {
          const res = await post<{ bill: { id: string } }>('/bills', b.body);
          await kvSet(`synced:${b.key}`, res.bill.id).catch(() => undefined);
          await run(OUTBOX, 'readwrite', (s) => s.delete(b.key));
          emit({ lastError: null });
          markOnline();
        } catch (err) {
          if (isNetworkError(err) || (err instanceof ApiError && (err.status === 401 || err.status === 429 || err.status >= 500))) {
            // Still offline, logged out or the server is busy: keep everything and try later.
            if (isNetworkError(err)) markOffline();
            emit({ lastError: err instanceof Error ? err.message : String(err) });
            break;
          }
          // The server refused this bill. Keep it on the device and show it to the owner.
          const message = err instanceof Error ? err.message : String(err);
          await run(OUTBOX, 'readwrite', (s) => s.put({ ...b, status: 'failed', error: message, attempts: b.attempts + 1 }));
        }
      }
    } finally {
      await countOutbox();
      emit({ syncing: false });
    }
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

let started = false;
/** Called once a user is logged in: uploads now, when the internet returns, and every 30 s. */
export function startOfflineSync(who: { orgId: string; userId: string }) {
  current = who;
  void syncOutbox();
  if (started) return;
  started = true;
  window.addEventListener('online', () => {
    markOnline();
    void syncOutbox();
  });
  window.addEventListener('offline', () => markOffline());
  setInterval(() => {
    if (state.pending > 0) void syncOutbox();
  }, 30_000);
}

export function stopOfflineSync() {
  current = null;
}

export async function pendingCount(): Promise<number> {
  const all = await countOutbox();
  return all.length;
}
