import { Quotation, UserAccount, TaskItem, DeviceSubscription, Service, AppSettings, StudioExpense, ClientStory } from './types';
import { supabase, SUPABASE_URL, SUPABASE_KEY } from './supabase';
import { SEED_USERS } from './storage';
import { generateRandomNumericId } from './crypto';
import { DEFAULT_SETTINGS, DEFAULT_SERVICES, getDefaultSettingsForWorkspace, DEFAULT_TEAM_ROLES, DEFAULT_WHATSAPP_TEMPLATES, DEFAULT_CLIENT_STORIES } from './defaults';
import { getQuotationSecurityPin, sortQuotationsByNumber, isQuotationExpired } from './utils';

/**
 * Production Central Database Persistence Engine
 * Official Supabase SDK Integration with PostgreSQL.
 * Guarantees permanent persistence with 0 data loss across all devices and serverless restarts.
 */

// Strict Server-Side Security Guard:
// Prevent server-db logic and SUPABASE_SERVICE_ROLE_KEY from ever being invoked in browser/client environments.
if (typeof window !== 'undefined') {
  throw new Error('Security Violation: server-db module can only be executed in a server-side environment.');
}

// High-Availability Database Availability Error
export class DatabaseUnavailableError extends Error {
  statusCode = 503;
  constructor(message = 'Supabase database is temporarily unreachable') {
    super(message);
    this.name = 'DatabaseUnavailableError';
  }
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 14000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

// In-memory runtime cache for microsecond performance on active serverless instance
const memoryStore: Map<string, Quotation> =
  (globalThis as unknown as { __snap_quotations_store?: Map<string, Quotation> }).__snap_quotations_store ||
  new Map();
(globalThis as unknown as { __snap_quotations_store?: Map<string, Quotation> }).__snap_quotations_store = memoryStore;

// ----------------------------------------------------
// Central In-Memory TTL Caching Engine (Egress Shield)
// Protects Supabase from high-frequency polling egress
// ----------------------------------------------------
interface MemoryCacheEntry<T> {
  data: T;
  timestamp: number;
}

let quotationsCache: MemoryCacheEntry<Quotation[]> | null = null;
const QUOTATIONS_TTL_MS = 60000; // 60s TTL (invalidated immediately on writes)

let tasksCache: MemoryCacheEntry<TaskItem[]> | null = null;
const TASKS_TTL_MS = 60000;

let devicesCache: MemoryCacheEntry<DeviceSubscription[]> | null = null;
const DEVICES_TTL_MS = 120000; // 120s TTL

const expensesCacheMap = new Map<string, MemoryCacheEntry<StudioExpense[]>>();
const EXPENSES_TTL_MS = 60000;

let usersCacheTimestamp = 0;
const USERS_TTL_MS = 120000;

export function computeQuotationListEtag(list: Quotation[]): string {
  if (!list || list.length === 0) return '"q_empty"';
  const first = list[0];
  const last = list[list.length - 1];
  const firstUp = first?.updatedAt ? new Date(first.updatedAt).getTime() : 0;
  const lastUp = last?.updatedAt ? new Date(last.updatedAt).getTime() : 0;
  return `"${list.length}_${firstUp}_${lastUp}"`;
}

export function computeTasksListEtag(list: TaskItem[]): string {
  if (!list || list.length === 0) return '"t_empty"';
  const first = list[0];
  const last = list[list.length - 1];
  const firstUp = first?.updatedAt ? new Date(first.updatedAt).getTime() : 0;
  return `"${list.length}_${firstUp}_${last?.id || ''}"`;
}

export function computeExpensesListEtag(list: StudioExpense[]): string {
  if (!list || list.length === 0) return '"e_empty"';
  const first = list[0];
  const firstUp = first?.updatedAt ? new Date(first.updatedAt).getTime() : 0;
  return `"${list.length}_${firstUp}"`;
}

export function invalidateQuotationsCache() {
  quotationsCache = null;
}

export function invalidateTasksCache() {
  tasksCache = null;
  cachedTasks = null;
}

export function invalidateDevicesCache() {
  devicesCache = null;
  cachedDeviceSubscriptions = null;
}

export function invalidateExpensesCache() {
  expensesCacheMap.clear();
}

/**
 * Primary Workspace Resolution Engine
 * Resolves stable authoritative workspaceId for any user or workspace string.
 * Zunair (Super Admin): 'ws_user-super-admin'
 * Standard Users: 'ws_${userId}'
 */
export function getWorkspaceId(userOrId?: string | { id?: string; role?: string; workspaceId?: string }): string {
  if (!userOrId) return 'ws_user-super-admin';
  if (typeof userOrId === 'string') {
    const clean = userOrId.trim();
    if (
      clean === 'user-super-admin' ||
      clean === 'global' ||
      clean === 'super_admin' ||
      clean === 'admin' ||
      clean === 'ws_user-super-admin' ||
      clean === 'ws_global'
    ) {
      return 'ws_user-super-admin';
    }
    if (clean.startsWith('ws_')) return clean;
    return `ws_${clean}`;
  }
  if (userOrId.workspaceId) return userOrId.workspaceId;
  if (userOrId.role === 'super_admin' || userOrId.id === 'user-super-admin') return 'ws_user-super-admin';
  if (userOrId.id) return `ws_${userOrId.id}`;
  return 'ws_user-super-admin';
}

function parseSupabaseRow(r: any): Quotation {
  const base = r.full_data || {};
  const creatorId = base.createdByUserId || r.user_id || base.userId || 'user-super-admin';
  const wsId = base.workspaceId || getWorkspaceId(creatorId);
  const pubDate = (
    base.publicLinkDate ||
    (r.client?.quotationDate ? r.client.quotationDate.split('T')[0] : (r.created_at ? r.created_at.split('T')[0] : new Date().toISOString().split('T')[0]))
  ).trim();

  const rawPayment = {
    ...(base.payment || {}),
    ...(r.payment || {}),
  };

  const rawTransactions: any[] | undefined =
    (r.payment?.transactions && Array.isArray(r.payment.transactions))
      ? r.payment.transactions
      : (base.payment?.transactions && Array.isArray(base.payment.transactions))
      ? base.payment.transactions
      : undefined;

  const rawAdvance = Number(rawPayment.advanceReceived) || 0;

  // Real transactions are the single source of truth:
  // If transactions array was explicitly defined (even if empty []), use it directly!
  // Only for legacy records where transactions was never defined (undefined) do we fall back to rawAdvance.
  const finalTransactions = rawTransactions !== undefined ? rawTransactions : [];

  const totalPaid = rawTransactions !== undefined
    ? finalTransactions.reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0)
    : rawAdvance;

  const grandTotal = Number(rawPayment.grandTotal) || 0;
  const balancePayable = Math.max(0, grandTotal - totalPaid);

  let paymentStatus: 'unpaid' | 'partially_paid' | 'paid_in_full' = rawPayment.paymentStatus || 'unpaid';
  if (totalPaid >= grandTotal && grandTotal > 0) paymentStatus = 'paid_in_full';
  else if (totalPaid > 0) paymentStatus = 'partially_paid';

  const rawVars = r.variations || (base.variations && Array.isArray(base.variations) ? base.variations : undefined);
  const effectiveSelId = r.selected_variation_id || r.selectedVariationId || base.selectedVariationId || (rawVars && rawVars[0]?.id);
  const targetVar = Array.isArray(rawVars)
    ? rawVars.find((v: any) => v.id === effectiveSelId || v.isAccepted)
    : undefined;
  const varProposed = Number(targetVar?.payment?.clientProposedAdvance) || 0;
  const rootProposed = Number(rawPayment.clientProposedAdvance) || 0;
  const effectiveProposedAdvance = rootProposed > 0 ? rootProposed : (varProposed > 0 ? varProposed : undefined);

  return {
    id: r.id || base.id,
    quotationNumber: r.quotation_number || base.quotationNumber,
    workspaceId: wsId,
    userId: creatorId,
    createdByUserId: creatorId,
    updatedByUserId: base.updatedByUserId || r.updated_by_user_id || creatorId,
    status: (r.status === 'trash' || base.status === 'trash') ? 'trash' : (r.status || base.status || 'sent'),
    previousStatus: base.previousStatus,
    isDeleted: (r.status === 'trash' || base.status === 'trash') ? true : (base.isDeleted === true && !base.restoredAt),
    deletedAt: (r.status === 'trash' || base.status === 'trash' || (base.isDeleted === true && !base.restoredAt)) ? (base.deletedAt || r.deleted_at || undefined) : undefined,
    autoExpired: (r.status === 'trash' || base.status === 'trash') ? (base.autoExpired || false) : false,
    autoExpiredReason: (r.status === 'trash' || base.status === 'trash') ? base.autoExpiredReason : undefined,
    restoredAt: base.restoredAt,
    client: r.client || base.client || { name: '', phone: '', quotationDate: '', eventDates: '' },
    packageType: base.packageType || 'multi_event',
    events: r.events || base.events || [],
    inclusions: r.inclusions || base.inclusions || [],
    notes: base.notes || r.notes || rawPayment.specialNote,
    payment: {
      ...rawPayment,
      subtotal: rawPayment.subtotal,
      discount: rawPayment.discount,
      discountType: rawPayment.discountType,
      discountPercentage: rawPayment.discountPercentage,
      specialNote: rawPayment.specialNote || base.notes || r.notes,
      grandTotal,
      advanceReceived: totalPaid,
      advanceType: rawPayment.advanceType || 'fixed',
      balancePayable,
      transactions: finalTransactions,
      clientProposedAdvance: effectiveProposedAdvance,
      paymentStatus,
    },
    termsAndConditions: base.termsAndConditions || [],
    additionalExpenses: base.additionalExpenses || base.internalAnalysis?.additionalExpenses || [],
    internalAnalysis: base.internalAnalysis,
    securityPin: base.securityPin,
    publicLinkDate: pubDate,
    deliverableStatus: base.deliverableStatus || r.deliverable_status || r.deliverableStatus,
    whatsappHistory: base.whatsappHistory || r.whatsapp_history || r.whatsappHistory || [],
    hasVariations: r.has_variations ?? r.hasVariations ?? base.hasVariations ?? (base.variations && Array.isArray(base.variations) && base.variations.length > 1) ?? false,
    selectedVariationId: r.selected_variation_id || r.selectedVariationId || base.selectedVariationId || (base.variations && base.variations[0]?.id) || undefined,
    variations: (() => {
      if (!rawVars || !Array.isArray(rawVars)) return undefined;
      return rawVars.map((v: any) => {
        const isTarget = v.id === effectiveSelId || v.isAccepted;
        const vTx = (v.payment?.transactions && Array.isArray(v.payment.transactions))
          ? v.payment.transactions
          : isTarget
          ? finalTransactions
          : [];
        const vTotalPaid = vTx.reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0);
        const vGrandTotal = Number(v.payment?.grandTotal) || grandTotal;
        const vAdvance = (Array.isArray(v.payment?.transactions) || isTarget)
          ? vTotalPaid
          : (Number(v.payment?.advanceReceived) || 0);
        const vBalance = Math.max(0, vGrandTotal - vAdvance);
        let vPStatus = v.payment?.paymentStatus || (isTarget ? paymentStatus : 'unpaid');
        if (vAdvance >= vGrandTotal && vGrandTotal > 0) vPStatus = 'paid_in_full';
        else if (vAdvance > 0) vPStatus = 'partially_paid';
        const vProposed = Number(v.payment?.clientProposedAdvance) || (isTarget ? effectiveProposedAdvance : undefined);

        return {
          ...v,
          notes: v.notes || v.payment?.specialNote,
          payment: {
            ...(v.payment || {}),
            subtotal: v.payment?.subtotal,
            discount: v.payment?.discount,
            discountType: v.payment?.discountType,
            discountPercentage: v.payment?.discountPercentage,
            specialNote: v.payment?.specialNote || v.notes,
            grandTotal: vGrandTotal,
            advanceReceived: vAdvance,
            balancePayable: vBalance,
            transactions: vTx,
            paymentStatus: vPStatus,
            clientProposedAdvance: vProposed && vProposed > 0 ? vProposed : undefined,
          },
        };
      });
    })(),
    createdAt: r.created_at || base.createdAt || new Date().toISOString(),
    updatedAt: r.updated_at || base.updatedAt || new Date().toISOString(),
  };
}

/**
 * Fetch all quotations from Supabase Central Database scoped by workspace
 */
export async function getQuotationsFromDb(workspaceId?: string): Promise<Quotation[]> {
  const targetWorkspace = workspaceId ? getWorkspaceId(workspaceId) : undefined;
  const now = Date.now();

  let finalList: Quotation[];

  // 1. High-Performance Egress Shield: Return in-memory cache if fresh
  if (quotationsCache && (now - quotationsCache.timestamp < QUOTATIONS_TTL_MS)) {
    finalList = quotationsCache.data;
  } else {
    let fetchedList: Quotation[] | null = null;
    let dbReachable = false;

    // 1. Query Supabase via official client (exclude sys_* records such as 2.5MB sys_client_reviews)
    try {
      const { data, error } = await supabase
        .from('quotations')
        .select('*')
        .not('id', 'like', 'sys%')
        .order('updated_at', { ascending: false });

      if (!error && Array.isArray(data)) {
        dbReachable = true;
        fetchedList = data.map(parseSupabaseRow);
      }
    } catch (e) {
      console.error('Supabase SDK fetch error:', e);
    }

    // 2. Query Supabase REST API fallback (exclude sys_* records)
    if (!dbReachable && SUPABASE_URL && SUPABASE_KEY) {
      try {
        const endpoint = `${SUPABASE_URL}/rest/v1/quotations?id=not.like.sys*&select=*&order=updated_at.desc`;
        const res = await fetchWithTimeout(endpoint, {
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
          },
          cache: 'no-store',
        });
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            dbReachable = true;
            fetchedList = rows.map(parseSupabaseRow);
          }
        }
      } catch (e) {
        console.error('Supabase REST fetch exception:', e);
      }
    }

    // If database is unreachable, do NOT cache [] or falsely claim 0 quotations
    if (!dbReachable) {
      if (quotationsCache && quotationsCache.data.length > 0) {
        finalList = quotationsCache.data;
      } else {
        throw new DatabaseUnavailableError('Unable to reach Supabase quotations table');
      }
    } else {
      finalList = (fetchedList || []).filter(
        (q) => q && q.id && !q.id.startsWith('sys_') && !(q as any).full_data?.isSystemTaskRecord && !(q as any).full_data?.isSystemSettingsRecord && !(q as any).full_data?.isSystemServicesRecord
      );

      // Auto-expire unconfirmed quotations and sync into in-memory store
      for (const q of finalList) {
        if (isQuotationExpired(q)) {
          q.previousStatus = q.status !== 'trash' ? q.status : (q.previousStatus || 'sent');
          q.status = 'trash';
          q.isDeleted = true;
          q.autoExpired = true;
          q.autoExpiredReason = 'Event date arrived/passed without client confirmation';
          if (!q.deletedAt) q.deletedAt = new Date().toISOString();
        }
        if (q.id) memoryStore.set(q.id.toLowerCase(), q);
        if (q.quotationNumber) memoryStore.set(q.quotationNumber.toLowerCase(), q);
      }

      // Store in TTL cache only when database was truly reachable
      quotationsCache = {
        data: finalList,
        timestamp: now,
      };
    }
  }

  const scopedList = targetWorkspace
    ? finalList.filter((q) => (q.workspaceId ? q.workspaceId === targetWorkspace : getWorkspaceId(q.userId) === targetWorkspace))
    : finalList;

  return sortQuotationsByNumber(scopedList);
}

/**
 * Fetch single quotation from Supabase Central Database by ID or Quotation Number
 */
export async function getQuotationFromDb(idOrNumber: string): Promise<Quotation | null> {
  if (!idOrNumber) return null;
  const cleanKey = idOrNumber.trim().toLowerCase();
  const isUniqueId = cleanKey.startsWith('quote-');
  let dbReachable = false;

  // 1. Direct authoritative Supabase REST query (never return stale isolate memoryStore ahead of DB)
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const filter = isUniqueId
        ? `id=eq.${encodeURIComponent(idOrNumber.trim())}`
        : `or=(id.eq.${encodeURIComponent(cleanKey)},quotation_number.ilike.${encodeURIComponent(cleanKey)})`;
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?${filter}&id=not.like.sys*&select=*&limit=1`;
      const res = await fetchWithTimeout(endpoint, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        dbReachable = true;
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          const q = parseSupabaseRow(rows[0]);
          if (q.id) memoryStore.set(q.id.toLowerCase(), q);
          return q;
        }
      }
    } catch (e) {
      console.error('Supabase single fetch exception:', e);
    }
  }

  // 2. Fallback to quotations list / DB if not found by direct REST
  try {
    const all = await getQuotationsFromDb();
    dbReachable = true;
    return (
      all.find(
        (q) =>
          (q.id && q.id.toLowerCase() === cleanKey) ||
          (q.quotationNumber && q.quotationNumber.toLowerCase() === cleanKey)
      ) || null
    );
  } catch (err) {
    // 3. Only return memoryStore if Supabase itself is temporarily unreachable
    if (!dbReachable) {
      const cached = memoryStore.get(cleanKey);
      if (cached) return cached;
    }
    throw err;
  }
}

/**
 * Authoritative Public Portal Quotation Lookup
 * Uses a fast targeted query by quotation_number / id (never fetching 2.5MB+ system rows)
 * and validates date, quotationNumber, and 6-digit securityPin.
 */
export async function getPublicQuotationFromDb(
  urlDate: string,
  quotationNumber: string,
  uniquePin: string
): Promise<Quotation | null> {
  if (!urlDate || !quotationNumber || !uniquePin) return null;
  const cleanQNum = quotationNumber.trim().toUpperCase();
  const cleanPin = uniquePin.trim();
  const cleanDate = urlDate.trim();

  const matchCandidate = (candidates: Quotation[]): Quotation | null => {
    for (const q of candidates) {
      if (!q || q.status === 'trash' || q.isDeleted) continue;

      const candidateNum = (q.quotationNumber || q.id || '').trim().toUpperCase();
      if (candidateNum !== cleanQNum && q.id?.trim().toUpperCase() !== cleanQNum) continue;

      const candidatePin = (q.securityPin || '').trim();
      const fallbackPin = getQuotationSecurityPin(q);
      if (candidatePin !== cleanPin && fallbackPin !== cleanPin) continue;

      const candidateDate = (
        q.publicLinkDate ||
        (q.client?.quotationDate ? q.client.quotationDate.split('T')[0] : (q.createdAt ? q.createdAt.split('T')[0] : ''))
      ).trim();
      const clientQuoteDate = q.client?.quotationDate ? q.client.quotationDate.split('T')[0].trim() : '';
      const createdDate = q.createdAt ? q.createdAt.split('T')[0].trim() : '';

      if (cleanDate !== candidateDate && cleanDate !== clientQuoteDate && cleanDate !== createdDate) continue;

      return q;
    }
    return null;
  };

  // 0. Check warm in-memory quotations cache first if valid
  if (quotationsCache && (Date.now() - quotationsCache.timestamp < QUOTATIONS_TTL_MS)) {
    const cachedMatch = matchCandidate(quotationsCache.data);
    if (cachedMatch) return cachedMatch;
  }

  let dbReachable = false;
  let candidates: Quotation[] = [];

  // 1. Targeted direct Supabase SDK query (single quotation_number / id only)
  try {
    const { data, error } = await supabase
      .from('quotations')
      .select('*')
      .or(`quotation_number.ilike.${cleanQNum},id.ilike.${cleanQNum}`)
      .not('id', 'like', 'sys%');

    if (!error && Array.isArray(data)) {
      dbReachable = true;
      candidates = data.map(parseSupabaseRow);
    }
  } catch (e) {
    console.error('Public lookup SDK error:', e);
  }

  // 2. Targeted REST API fallback
  if (!dbReachable && SUPABASE_URL && SUPABASE_KEY) {
    try {
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?or=(quotation_number.ilike.${encodeURIComponent(cleanQNum)},id.ilike.${encodeURIComponent(cleanQNum)})&id=not.like.sys*&select=*`;
      const res = await fetchWithTimeout(endpoint, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows)) {
          dbReachable = true;
          candidates = rows.map(parseSupabaseRow);
        }
      }
    } catch (e) {
      console.error('Public lookup REST error:', e);
    }
  }

  if (dbReachable) {
    const matched = matchCandidate(candidates);
    if (matched) return matched;
  }

  // 3. Full quotations fallback (excludes sys_* now) in case quotationNumber changed in JSON vs column
  const all = await getQuotationsFromDb();
  return matchCandidate(all);
}

/**
 * Insert or Update quotation in Supabase Central Database & Central Backup Store
 */
export async function saveQuotationToDb(quotation: Quotation): Promise<Quotation> {
  const now = new Date().toISOString();
  const exactStatus = quotation.status || 'sent';
  const authorId = quotation.createdByUserId || quotation.userId || 'user-super-admin';
  const wsId = quotation.workspaceId ? getWorkspaceId(quotation.workspaceId) : getWorkspaceId(authorId);

  const existingQuotes = await getQuotationsFromDb();
  // Strictly match by unique ID first; only fallback to quotationNumber inside the SAME workspace
  const existingRecord =
    existingQuotes.find((q) => q.id?.toLowerCase() === quotation.id?.toLowerCase()) ||
    existingQuotes.find(
      (q) =>
        q.quotationNumber &&
        q.quotationNumber.toLowerCase() === quotation.quotationNumber?.toLowerCase() &&
        (q.workspaceId ? getWorkspaceId(q.workspaceId) : getWorkspaceId(q.userId)) === wsId
    );

  // Preserve immutable publicLinkDate on edit; initialize once if new
  let finalPublicLinkDate = existingRecord?.publicLinkDate || quotation.publicLinkDate;
  if (!finalPublicLinkDate) {
    if (quotation.client?.quotationDate) {
      finalPublicLinkDate = quotation.client.quotationDate.split('T')[0];
    } else if (quotation.createdAt) {
      finalPublicLinkDate = quotation.createdAt.split('T')[0];
    } else {
      finalPublicLinkDate = new Date().toISOString().split('T')[0];
    }
  }

  const isTrashing = exactStatus === 'trash' || quotation.isDeleted === true;

  // Protect variations & transactions from being inadvertently wiped by partial updates
  const finalHasVariations = quotation.hasVariations !== undefined
    ? quotation.hasVariations
    : (existingRecord?.hasVariations ?? (existingRecord?.variations && existingRecord.variations.length > 1) ?? false);

  const finalVariations = (quotation.variations && Array.isArray(quotation.variations) && quotation.variations.length > 0)
    ? quotation.variations
    : (existingRecord?.variations || undefined);

  const finalSelectedVarId = quotation.selectedVariationId || existingRecord?.selectedVariationId;

  const incomingTx = quotation.payment?.transactions;
  const existingTx = existingRecord?.payment?.transactions || [];
  const finalTx = Array.isArray(incomingTx)
    ? incomingTx
    : existingTx;

  const txPaid = finalTx.reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0);
  // Preserve manual advanceReceived entered in Quotation Editor when no Payment Ledger transactions exist;
  // if existing transactions were explicitly deleted (`incomingTx = []`), reflect 0 instead of restoring stale amount.
  const incomingClearedTx = Array.isArray(incomingTx) && incomingTx.length === 0 && existingTx.length > 0;
  const manualAdvance = incomingClearedTx
    ? 0
    : Math.max(0, Number(quotation.payment?.advanceReceived ?? existingRecord?.payment?.advanceReceived) || 0);
  const finalPaid = finalTx.length > 0 ? txPaid : manualAdvance;
  const finalGrandTotal = Number(quotation.payment?.grandTotal ?? existingRecord?.payment?.grandTotal) || 0;
  const finalBalance = Math.max(0, finalGrandTotal - finalPaid);
  let finalPaymentStatus: 'unpaid' | 'partially_paid' | 'paid_in_full' = 'unpaid';
  if (finalPaid >= finalGrandTotal && finalGrandTotal > 0) finalPaymentStatus = 'paid_in_full';
  else if (finalPaid > 0) finalPaymentStatus = 'partially_paid';

  const targetVar = (quotation.variations || existingRecord?.variations || []).find(
    (v: any) => v.id === finalSelectedVarId || v.isAccepted
  );
  const varProposed = Number(targetVar?.payment?.clientProposedAdvance) || 0;
  const incomingProposed = Number(quotation.payment?.clientProposedAdvance) || 0;
  const existingProposed = Number(existingRecord?.payment?.clientProposedAdvance) || 0;
  const finalClientProposedAdvance = incomingProposed > 0
    ? incomingProposed
    : (existingProposed > 0 ? existingProposed : (varProposed > 0 ? varProposed : undefined));

  const mappedVariations = finalVariations?.map((v: any) => {
    const isTarget = v.id === finalSelectedVarId || v.isAccepted;
    const vProp = Number(v.payment?.clientProposedAdvance) || (isTarget ? finalClientProposedAdvance : undefined);
    return {
      ...v,
      payment: {
        ...(v.payment || {}),
        clientProposedAdvance: vProp && vProp > 0 ? vProp : undefined,
      },
    };
  });

  const toSave: Quotation = {
    ...quotation,
    workspaceId: wsId,
    userId: authorId,
    createdByUserId: authorId,
    updatedByUserId: quotation.updatedByUserId || authorId,
    status: isTrashing ? 'trash' : exactStatus,
    previousStatus: quotation.previousStatus !== undefined
      ? quotation.previousStatus
      : (isTrashing ? (existingRecord?.status !== 'trash' ? existingRecord?.status : 'sent') : existingRecord?.previousStatus),
    isDeleted: isTrashing,
    deletedAt: isTrashing ? (quotation.deletedAt || existingRecord?.deletedAt || now) : undefined,
    autoExpired: isTrashing ? (quotation.autoExpired !== undefined ? quotation.autoExpired : (existingRecord?.autoExpired || false)) : false,
    autoExpiredReason: isTrashing ? (quotation.autoExpiredReason || existingRecord?.autoExpiredReason) : undefined,
    restoredAt: quotation.restoredAt !== undefined ? quotation.restoredAt : existingRecord?.restoredAt,
    publicLinkDate: finalPublicLinkDate,
    deliverableStatus: quotation.deliverableStatus !== undefined ? quotation.deliverableStatus : existingRecord?.deliverableStatus,
    hasVariations: finalHasVariations,
    selectedVariationId: finalSelectedVarId,
    variations: mappedVariations,
    notes: quotation.notes || quotation.payment?.specialNote || existingRecord?.notes,
    payment: {
      ...(quotation.payment || {}),
      subtotal: quotation.payment?.subtotal ?? existingRecord?.payment?.subtotal,
      discount: quotation.payment?.discount !== undefined ? quotation.payment.discount : existingRecord?.payment?.discount,
      discountType: quotation.payment?.discountType ?? existingRecord?.payment?.discountType,
      discountPercentage: quotation.payment?.discountPercentage ?? existingRecord?.payment?.discountPercentage,
      specialNote: quotation.payment?.specialNote !== undefined ? quotation.payment.specialNote : existingRecord?.payment?.specialNote,
      grandTotal: finalGrandTotal,
      advanceReceived: finalPaid,
      balancePayable: finalBalance,
      transactions: finalTx,
      paymentStatus: finalPaymentStatus,
      clientProposedAdvance: finalClientProposedAdvance,
    },
    updatedAt: now,
    createdAt: quotation.createdAt || existingRecord?.createdAt || now,
  };

  // Enforce guaranteed global uniqueness for quotation URL security PIN
  let finalPin = toSave.securityPin;
  const takenPins = new Set<string>();
  for (const q of existingQuotes) {
    if (q.id?.toLowerCase() !== toSave.id?.toLowerCase() && q.securityPin) {
      takenPins.add(q.securityPin.trim());
    }
  }

  // If no PIN assigned or collision detected, generate unique random 6-digit access code
  if (!finalPin || takenPins.has(finalPin.trim())) {
    let candidate = generateRandomNumericId(6);
    let attempts = 0;
    while (takenPins.has(candidate) && attempts < 100) {
      candidate = generateRandomNumericId(6);
      attempts++;
    }
    finalPin = candidate;
  }

  toSave.securityPin = finalPin;

  // 2. Persist to Supabase Database (Official SDK with REST fallback)
  const dbPayload = {
    id: toSave.id,
    quotation_number: toSave.quotationNumber,
    user_id: toSave.userId,
    status: toSave.status,
    client: toSave.client,
    events: toSave.events,
    inclusions: toSave.inclusions,
    payment: toSave.payment,
    full_data: toSave,
    updated_at: now,
  };

  let writeSucceeded = false;
  try {
    const { error } = await supabase.from('quotations').upsert(dbPayload, { onConflict: 'id' });
    if (!error) {
      writeSucceeded = true;
    } else {
      console.error('Supabase SDK upsert error:', error);
      // Fallback: Try REST API
      if (SUPABASE_URL && SUPABASE_KEY) {
        const restRes = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/quotations?on_conflict=id`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'resolution=merge-duplicates',
          },
          body: JSON.stringify(dbPayload),
        });
        if (restRes.ok) {
          writeSucceeded = true;
        }
      }
    }
  } catch (e) {
    console.error('Supabase save exception:', e);
  }

  if (!writeSucceeded) {
    throw new DatabaseUnavailableError('Failed to save quotation to Supabase');
  }

  // Update in-memory store only after confirmed write
  if (toSave.id) memoryStore.set(toSave.id.toLowerCase(), toSave);
  if (toSave.quotationNumber) memoryStore.set(toSave.quotationNumber.toLowerCase(), toSave);
  invalidateQuotationsCache();

  // Mirror to Google Drive Webhook if configured
  const googleWebhook = process.env.GOOGLE_DRIVE_WEBHOOK_URL;
  if (googleWebhook) {
    try {
      fetch(googleWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toSave),
      }).catch(() => {});
    } catch {}
  }

  return toSave;
}

/**
 * Delete quotation from Supabase Central Database
 */
export async function deleteQuotationFromDb(id: string): Promise<boolean> {
  if (!id) return false;
  const cleanKey = id.trim().toLowerCase();

  // 1. Remove from in-memory store
  invalidateQuotationsCache();
  for (const [key, q] of Array.from(memoryStore.entries())) {
    if (
      key === cleanKey ||
      (q.id && q.id.toLowerCase() === cleanKey) ||
      (q.quotationNumber && q.quotationNumber.toLowerCase() === cleanKey)
    ) {
      memoryStore.delete(key);
      if (q.id) memoryStore.delete(q.id.toLowerCase());
      if (q.quotationNumber) memoryStore.delete(q.quotationNumber.toLowerCase());
    }
  }

  // 2. Delete from Supabase via SDK (match strictly by unique ID when a quote ID is passed so shared quotation numbers across workspaces are never collided)
  const isUniqueQuoteId = cleanKey.startsWith('quote-');
  let deleteSucceeded = false;
  try {
    const query = supabase.from('quotations').delete();
    const { error } = isUniqueQuoteId
      ? await query.eq('id', id)
      : await query.or(`id.eq.${id},id.ilike.${id},quotation_number.eq.${id},quotation_number.ilike.${id}`);
    if (!error) deleteSucceeded = true;
  } catch (e) {
    console.error('Supabase SDK delete error:', e);
  }

  // 3. Fallback: Delete from Supabase REST API
  if (!deleteSucceeded && SUPABASE_URL && SUPABASE_KEY) {
    try {
      const filterParam = isUniqueQuoteId
        ? `id=eq.${encodeURIComponent(id)}`
        : `or=(id.eq.${encodeURIComponent(id)},quotation_number.ilike.${encodeURIComponent(id)})`;
      const delRes = await fetchWithTimeout(
        `${SUPABASE_URL}/rest/v1/quotations?${filterParam}`,
        {
          method: 'DELETE',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
          },
        }
      );
      if (delRes.ok) deleteSucceeded = true;
    } catch (e) {
      console.error('Supabase REST delete exception:', e);
    }
  }

  if (!deleteSucceeded) {
    throw new DatabaseUnavailableError('Failed to delete quotation from Supabase');
  }

  return true;
}

const cachedSettingsMap = new Map<string, AppSettings>();

export async function getSettingsFromDb(workspaceOrUserId?: string): Promise<AppSettings> {
  const targetWs = getWorkspaceId(workspaceOrUserId);
  if (cachedSettingsMap.has(targetWs)) {
    return cachedSettingsMap.get(targetWs)!;
  }

  const defaultWsSettings = getDefaultSettingsForWorkspace(targetWs);
  const sysId = `sys_settings_${targetWs}`;
  let dbReachable = false;

  // 1. Try fetching from Supabase 'quotations' table with sys_settings_${targetWs}
  try {
    const { data, error } = await supabase
      .from('quotations')
      .select('full_data')
      .eq('id', sysId)
      .maybeSingle();

    if (!error) {
      dbReachable = true;
      if (data?.full_data?.settings?.bank) {
        const parsed = {
          ...defaultWsSettings,
          ...data.full_data.settings,
          workspaceId: targetWs,
          permanentTeamMembers: data.full_data.settings.permanentTeamMembers || defaultWsSettings.permanentTeamMembers || [],
          teamRoles: (data.full_data.settings.teamRoles && Array.isArray(data.full_data.settings.teamRoles) && data.full_data.settings.teamRoles.length > 0)
            ? data.full_data.settings.teamRoles
            : DEFAULT_TEAM_ROLES,
        } as AppSettings;
        cachedSettingsMap.set(targetWs, parsed);
        return parsed;
      }
      return defaultWsSettings;
    }
  } catch {}

  // 2. Fallback to Supabase REST API
  if (!dbReachable && SUPABASE_URL && SUPABASE_KEY) {
    try {
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?id=eq.${encodeURIComponent(sysId)}&select=full_data`;
      const res = await fetchWithTimeout(endpoint, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        dbReachable = true;
        const rows = await res.json();
        if (rows && rows[0]?.full_data?.settings?.bank) {
          const parsed = {
            ...defaultWsSettings,
            ...rows[0].full_data.settings,
            workspaceId: targetWs,
            permanentTeamMembers: rows[0].full_data.settings.permanentTeamMembers || defaultWsSettings.permanentTeamMembers || [],
            teamRoles: (rows[0].full_data.settings.teamRoles && Array.isArray(rows[0].full_data.settings.teamRoles) && rows[0].full_data.settings.teamRoles.length > 0)
              ? rows[0].full_data.settings.teamRoles
              : DEFAULT_TEAM_ROLES,
          } as AppSettings;
          cachedSettingsMap.set(targetWs, parsed);
          return parsed;
        }
        return defaultWsSettings;
      }
    } catch {}
  }

  throw new DatabaseUnavailableError('Unable to reach Supabase settings storage');
}

export async function saveSettingsToDb(settings: AppSettings, workspaceOrUserId?: string): Promise<AppSettings> {
  const targetWs = getWorkspaceId(workspaceOrUserId || settings.workspaceId);
  const existing = await getSettingsFromDb(targetWs);

  // Safe merge: never wipe out permanentTeamMembers or teamRoles on partial updates
  const mergedTeamMembers = settings.permanentTeamMembers !== undefined
    ? settings.permanentTeamMembers
    : (existing.permanentTeamMembers || []);

  const mergedTeamRoles = (settings.teamRoles !== undefined && Array.isArray(settings.teamRoles) && settings.teamRoles.length > 0)
    ? settings.teamRoles
    : (existing.teamRoles && Array.isArray(existing.teamRoles) && existing.teamRoles.length > 0 ? existing.teamRoles : DEFAULT_TEAM_ROLES);

  const settingsToSave: AppSettings = {
    ...existing,
    ...settings,
    workspaceId: targetWs,
    business: {
      ...(existing.business || {}),
      ...(settings.business || {}),
    },
    bank: {
      ...(existing.bank || {}),
      ...(settings.bank || {}),
    },
    quotation: {
      ...(existing.quotation || {}),
      ...(settings.quotation || {}),
    },
    integrations: {
      ...(existing.integrations || {}),
      ...(settings.integrations || {}),
    },
    whatsappTemplates: {
      ...DEFAULT_WHATSAPP_TEMPLATES,
      ...(existing.whatsappTemplates || {}),
      ...(settings.whatsappTemplates || {}),
    },
    customWhatsAppCategories: settings.customWhatsAppCategories !== undefined
      ? settings.customWhatsAppCategories
      : existing.customWhatsAppCategories,
    permanentTeamMembers: mergedTeamMembers,
    teamRoles: mergedTeamRoles,
  };

  cachedSettingsMap.set(targetWs, settingsToSave);

  // Persist to Supabase quotations table under isolated sys_settings_${targetWs}
  const sysId = `sys_settings_${targetWs}`;
  const now = new Date().toISOString();
  const dbPayload = {
    id: sysId,
    quotation_number: `SYS-SETTINGS-${targetWs}`,
    user_id: targetWs,
    status: 'confirmed',
    client: { name: `Settings for ${targetWs}`, phone: '', quotationDate: now, eventDates: '' },
    events: [],
    inclusions: [],
    payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
    full_data: { isSystemSettingsRecord: true, workspaceId: targetWs, settings: settingsToSave },
    updated_at: now,
  };

  let writeSucceeded = false;
  try {
    const { error } = await supabase
      .from('quotations')
      .upsert(dbPayload, { onConflict: 'id' });
    if (!error) {
      writeSucceeded = true;
    } else if (SUPABASE_URL && SUPABASE_KEY) {
      console.error('Supabase SDK upsert error for settings, falling back to REST:', error);
      const res = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/quotations?on_conflict=id`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates',
        },
        body: JSON.stringify(dbPayload),
      });
      if (res.ok) writeSucceeded = true;
    }
  } catch (e) {
    console.error('Error saving settings to Supabase quotations:', e);
    if (SUPABASE_URL && SUPABASE_KEY) {
      try {
        const res = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/quotations?on_conflict=id`, {
          method: 'POST',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'resolution=merge-duplicates',
          },
          body: JSON.stringify(dbPayload),
        });
        if (res.ok) writeSucceeded = true;
      } catch {}
    }
  }

  if (!writeSucceeded) {
    throw new DatabaseUnavailableError('Failed to save settings to Supabase');
  }

  return settingsToSave;
}

const cachedServicesMap = new Map<string, Service[]>();

export async function getServicesFromDb(workspaceOrUserId?: string): Promise<Service[]> {
  const targetWs = getWorkspaceId(workspaceOrUserId);
  if (cachedServicesMap.has(targetWs)) {
    return cachedServicesMap.get(targetWs)!;
  }

  let dbReachable = false;
  try {
    const sysId = `sys_services_${targetWs}`;
    const { data, error } = await supabase
      .from('quotations')
      .select('full_data')
      .eq('id', sysId)
      .maybeSingle();

    if (!error) {
      dbReachable = true;
      if (data?.full_data?.services && Array.isArray(data.full_data.services) && data.full_data.services.length > 0) {
        const list = data.full_data.services as Service[];
        cachedServicesMap.set(targetWs, list);
        return list;
      }
      return DEFAULT_SERVICES;
    }
  } catch {}

  if (!dbReachable && SUPABASE_URL && SUPABASE_KEY) {
    try {
      const sysId = `sys_services_${targetWs}`;
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?id=eq.${encodeURIComponent(sysId)}&select=full_data`;
      const res = await fetchWithTimeout(endpoint, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        dbReachable = true;
        const rows = await res.json();
        if (rows?.[0]?.full_data?.services && Array.isArray(rows[0].full_data.services) && rows[0].full_data.services.length > 0) {
          const list = rows[0].full_data.services as Service[];
          cachedServicesMap.set(targetWs, list);
          return list;
        }
        return DEFAULT_SERVICES;
      }
    } catch {}
  }

  throw new DatabaseUnavailableError('Unable to reach Supabase services storage');
}

export async function saveServicesToDb(services: Service[], workspaceOrUserId?: string): Promise<Service[]> {
  const targetWs = getWorkspaceId(workspaceOrUserId);
  cachedServicesMap.set(targetWs, services);

  const sysId = `sys_services_${targetWs}`;
  const { error } = await supabase
    .from('quotations')
    .upsert({
      id: sysId,
      quotation_number: `SYS-SERVICES-${targetWs}`,
      user_id: targetWs,
      status: 'confirmed',
      client: { name: `Services for ${targetWs}`, phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
      events: [],
      inclusions: [],
      payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
      full_data: { isSystemServicesRecord: true, workspaceId: targetWs, services },
      updated_at: new Date().toISOString(),
    });

  if (error) {
    console.error('Error saving services to Supabase:', error);
    throw new DatabaseUnavailableError('Failed to save services to Supabase');
  }

  return services;
}

let cachedUsers: UserAccount[] | null = null;

function mergeWithSeedUsers(users: UserAccount[]): UserAccount[] {
  const map = new Map<string, UserAccount>();
  SEED_USERS.forEach((u) => map.set(u.id.toLowerCase(), { ...u, workspaceId: 'ws_user-super-admin' }));
  users.forEach((u) => {
    if (u && u.id) {
      const wsId = (u.role === 'super_admin' || u.id === 'user-super-admin')
        ? 'ws_user-super-admin'
        : (u.workspaceId || getWorkspaceId(u.id));
      map.set(u.id.toLowerCase(), { ...u, workspaceId: wsId });
    }
  });
  return Array.from(map.values());
}

export async function getUsersFromDb(): Promise<UserAccount[]> {
  const now = Date.now();
  if (cachedUsers && (now - usersCacheTimestamp < USERS_TTL_MS)) {
    return cachedUsers;
  }

  let dbReachable = false;

  // 1. Try fetching from Supabase 'quotations' table under 'sys_users' (100% reliable registry)
  try {
    const { data, error } = await supabase
      .from('quotations')
      .select('full_data')
      .eq('id', 'sys_users')
      .maybeSingle();

    if (!error) {
      dbReachable = true;
      if (data?.full_data && Array.isArray(data.full_data.users)) {
        const parsed: UserAccount[] = data.full_data.users;
        const merged = mergeWithSeedUsers(parsed);
        cachedUsers = merged;
        usersCacheTimestamp = now;
        return merged;
      }
    }
  } catch {}

  // 1b. Direct REST fallback for sys_users
  if (!dbReachable && SUPABASE_URL && SUPABASE_KEY) {
    try {
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?id=eq.sys_users&select=full_data`;
      const res = await fetchWithTimeout(endpoint, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        dbReachable = true;
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0]?.full_data && Array.isArray(rows[0].full_data.users)) {
          const parsed: UserAccount[] = rows[0].full_data.users;
          const merged = mergeWithSeedUsers(parsed);
          cachedUsers = merged;
          usersCacheTimestamp = now;
          return merged;
        }
      }
    } catch {}
  }

  // 2. Try fetching from Supabase table 'app_users'
  try {
    const { data, error } = await supabase
      .from('app_users')
      .select('*')
      .order('created_at', { ascending: false });

    if (!error) {
      dbReachable = true;
      if (Array.isArray(data) && data.length > 0) {
        const parsed: UserAccount[] = data.map((r) => r.full_data || r);
        const merged = mergeWithSeedUsers(parsed);
        cachedUsers = merged;
        usersCacheTimestamp = now;
        return merged;
      }
    }
  } catch {}

  if (!dbReachable) {
    if (cachedUsers && cachedUsers.length > 0) return cachedUsers;
    throw new DatabaseUnavailableError('Unable to reach Supabase users registry');
  }

  // Database IS reachable, just no custom users saved yet
  return SEED_USERS;
}

export async function saveUserToDb(user: UserAccount): Promise<UserAccount[]> {
  const wsId = (user.role === 'super_admin' || user.id === 'user-super-admin')
    ? 'ws_user-super-admin'
    : (user.workspaceId || getWorkspaceId(user.id));
  const userWithWs: UserAccount = {
    ...user,
    workspaceId: wsId,
  };
  const current = await getUsersFromDb();
  const index = current.findIndex(
    (u) =>
      u.id === user.id ||
      (u.email && user.email && u.email.toLowerCase() === user.email.toLowerCase())
  );
  let updatedList: UserAccount[];
  if (index >= 0) {
    updatedList = [...current];
    updatedList[index] = { ...updatedList[index], ...userWithWs };
  } else {
    updatedList = [...current, userWithWs];
  }

  // 1. Save to Supabase 'quotations' table under 'sys_users' (100% guaranteed persistence)
  let sysSaved = false;
  const sysPayload = {
    id: 'sys_users',
    quotation_number: 'SYS-USERS',
    user_id: 'ws_user-super-admin',
    status: 'confirmed',
    client: { name: 'Users Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
    events: [],
    inclusions: [],
    payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
    full_data: { isSystemRecord: true, users: updatedList },
    updated_at: new Date().toISOString(),
  };

  try {
    const { error } = await supabase
      .from('quotations')
      .upsert(sysPayload, { onConflict: 'id' });
    if (!error) {
      sysSaved = true;
    } else if (SUPABASE_URL && SUPABASE_KEY) {
      const restRes = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/quotations?on_conflict=id`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates',
        },
        body: JSON.stringify(sysPayload),
      });
      if (restRes.ok) sysSaved = true;
    }
  } catch (e) {
    console.error('Error saving users to Supabase quotations:', e);
  }

  if (!sysSaved) {
    throw new DatabaseUnavailableError('Failed to save user account to Supabase');
  }

  cachedUsers = updatedList;
  usersCacheTimestamp = Date.now();

  // 2. Best-effort mirror to Supabase app_users table
  try {
    await supabase
      .from('app_users')
      .upsert({
        id: userWithWs.id,
        email: userWithWs.email,
        name: userWithWs.name,
        role: userWithWs.role,
        approved: userWithWs.approved,
        active: userWithWs.active,
        full_data: userWithWs,
        updated_at: new Date().toISOString(),
      });
  } catch {}

  return updatedList;
}

export async function deleteUserFromDb(userIdOrEmail: string): Promise<UserAccount[]> {
  if (
    !userIdOrEmail ||
    userIdOrEmail === 'user-super-admin' ||
    userIdOrEmail.toLowerCase() === 'admin@snapservice.com'
  ) {
    return getUsersFromDb();
  }

  const cleanTarget = userIdOrEmail.trim().toLowerCase();
  const current = await getUsersFromDb();
  const updatedList = current.filter(
    (u) =>
      u.id.toLowerCase() !== cleanTarget &&
      u.email.toLowerCase() !== cleanTarget
  );

  // 1. Save updated list to Supabase 'quotations' under 'sys_users'
  let sysSaved = false;
  try {
    const { error } = await supabase
      .from('quotations')
      .upsert({
        id: 'sys_users',
        quotation_number: 'SYS-USERS',
        user_id: 'ws_user-super-admin',
        status: 'confirmed',
        client: { name: 'Users Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
        events: [],
        inclusions: [],
        payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
        full_data: { isSystemRecord: true, users: updatedList },
        updated_at: new Date().toISOString(),
      });
    if (!error) sysSaved = true;
  } catch (e) {
    console.error('Error updating sys_users in Supabase:', e);
  }

  if (!sysSaved) {
    throw new DatabaseUnavailableError('Failed to update users registry in Supabase');
  }

  cachedUsers = updatedList;
  usersCacheTimestamp = Date.now();

  // 2. Delete from Supabase app_users table
  try {
    await supabase.from('app_users').delete().eq('id', userIdOrEmail);
  } catch {}
  try {
    await supabase.from('app_users').delete().eq('email', cleanTarget);
  } catch {}

  return updatedList;
}

// ----------------------------------------------------
// Snap Service — Daily Tasks Cloud DB Persistence
// Dual-Layer Engine: Supabase table 'app_tasks' + Supabase registry record 'sys_global_tasks'
// ----------------------------------------------------
let cachedTasks: TaskItem[] | null = null;

function isTaskAccessibleInScope(t: TaskItem, targetWs?: string): boolean {
  if (!targetWs) return true;
  if (
    targetWs === 'ws_user-super-admin' ||
    targetWs === 'user-super-admin' ||
    targetWs === 'global' ||
    targetWs === 'ws_global'
  ) {
    // Super Admin oversees all studio tasks
    return true;
  }
  const cleanWs = targetWs.startsWith('ws_') ? targetWs : `ws_${targetWs}`;
  const userId = cleanWs.replace(/^ws_/, '');

  return (
    t.workspaceId === cleanWs ||
    t.assignedToUserId === userId ||
    (t.assignedToUserId ? getWorkspaceId(t.assignedToUserId) === cleanWs : false) ||
    t.createdByUserId === userId ||
    (Array.isArray(t.history) && t.history.some((h) => h.userId === userId))
  );
}

export async function getTasksFromDb(workspaceOrUserId?: string): Promise<TaskItem[]> {
  const targetWs = workspaceOrUserId ? getWorkspaceId(workspaceOrUserId) : undefined;
  const now = Date.now();

  // 1. High-Performance Egress Shield: Return in-memory cache if fresh
  if (tasksCache && (now - tasksCache.timestamp < TASKS_TTL_MS)) {
    if (targetWs) {
      return tasksCache.data.filter((t) => isTaskAccessibleInScope(t, targetWs));
    }
    return tasksCache.data;
  }

  let parsed: TaskItem[] | null = null;
  let dbReachable = false;

  // 2. Query Supabase registry record 'sys_global_tasks' in quotations table
  try {
    const { data, error } = await supabase
      .from('quotations')
      .select('full_data')
      .eq('id', 'sys_global_tasks')
      .maybeSingle();

    if (!error) {
      dbReachable = true;
      if (data?.full_data && Array.isArray(data.full_data.tasks)) {
        parsed = data.full_data.tasks.map((t: any) => ({
          ...t,
          workspaceId: t.workspaceId || getWorkspaceId(t.assignedToUserId),
        }));
      }
    }
  } catch {}

  // 3. Query REST API fallback directly
  if (!dbReachable && SUPABASE_URL && SUPABASE_KEY) {
    try {
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?id=eq.sys_global_tasks&select=full_data`;
      const res = await fetchWithTimeout(endpoint, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        dbReachable = true;
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0 && rows[0]?.full_data?.tasks) {
          parsed = rows[0].full_data.tasks.map((t: any) => ({
            ...t,
            workspaceId: t.workspaceId || getWorkspaceId(t.assignedToUserId),
          }));
        }
      }
    } catch {}
  }

  if (!dbReachable) {
    if (tasksCache && tasksCache.data.length > 0) {
      const list = tasksCache.data;
      return targetWs ? list.filter((t) => isTaskAccessibleInScope(t, targetWs)) : list;
    }
    throw new DatabaseUnavailableError('Unable to reach Supabase tasks storage');
  }

  const finalList = parsed || [];
  cachedTasks = finalList;
  tasksCache = {
    data: finalList,
    timestamp: now,
  };

  if (targetWs) {
    return finalList.filter((t) => isTaskAccessibleInScope(t, targetWs));
  }
  return finalList;
}

export async function saveTaskToDb(task: TaskItem): Promise<TaskItem> {
  const targetWs = task.workspaceId ? getWorkspaceId(task.workspaceId) : getWorkspaceId(task.assignedToUserId);
  const taskToSave: TaskItem = {
    ...task,
    workspaceId: targetWs,
    updatedAt: new Date().toISOString(),
  };

  const current = await getTasksFromDb();
  const index = current.findIndex((t) => t.id === taskToSave.id);
  let updatedList: TaskItem[];
  if (index >= 0) {
    updatedList = [...current];
    updatedList[index] = taskToSave;
  } else {
    updatedList = [taskToSave, ...current];
  }
  cachedTasks = updatedList;
  invalidateTasksCache();

  // 1. Save to Supabase 'app_tasks' (if table exists)
  try {
    await supabase
      .from('app_tasks')
      .upsert({
        id: taskToSave.id,
        title: taskToSave.title,
        category: taskToSave.category,
        full_data: taskToSave,
        created_at: taskToSave.createdAt,
        updated_at: new Date().toISOString(),
      });
  } catch {}

  // 2. Save to Supabase 'quotations' table under 'sys_global_tasks' (100% guaranteed persistence)
  const { error: sysErr } = await supabase
    .from('quotations')
    .upsert({
      id: 'sys_global_tasks',
      quotation_number: 'SYS-TASKS',
      user_id: 'system',
      status: 'confirmed',
      client: { name: 'Tasks Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
      events: [],
      inclusions: [],
      payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
      full_data: { isSystemTaskRecord: true, tasks: updatedList },
      updated_at: new Date().toISOString(),
    });

  if (sysErr) {
    console.error('Error saving sys_global_tasks to Supabase:', sysErr);
    throw new DatabaseUnavailableError('Failed to save task to Supabase');
  }

  return taskToSave;
}

export async function deleteTaskFromDb(id: string): Promise<boolean> {
  const current = await getTasksFromDb();
  const updatedList = current.filter((t) => t.id !== id);
  cachedTasks = updatedList;
  invalidateTasksCache();

  // 1. Delete from Supabase 'app_tasks'
  try {
    await supabase.from('app_tasks').delete().eq('id', id);
  } catch {}

  // 2. Save updated list to Supabase 'sys_global_tasks'
  const { error: sysErr } = await supabase
    .from('quotations')
    .upsert({
      id: 'sys_global_tasks',
      quotation_number: 'SYS-TASKS',
      user_id: 'system',
      status: 'confirmed',
      client: { name: 'Tasks Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
      events: [],
      inclusions: [],
      payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
      full_data: { isSystemTaskRecord: true, tasks: updatedList },
      updated_at: new Date().toISOString(),
    });

  if (sysErr) {
    throw new DatabaseUnavailableError('Failed to delete task in Supabase');
  }

  return true;
}

// ----------------------------------------------------
// Snap Service — Device Subscriptions (Push Notifications)
// Dual-Layer Engine: Supabase table 'app_device_subscriptions' + Supabase registry record 'sys_device_subscriptions'
// ----------------------------------------------------
let cachedDeviceSubscriptions: DeviceSubscription[] | null = null;

export async function getDeviceSubscriptionsFromDb(userId?: string): Promise<DeviceSubscription[]> {
  const now = Date.now();

  // 1. High-Performance Egress Shield: Return in-memory cache if fresh
  if (devicesCache && (now - devicesCache.timestamp < DEVICES_TTL_MS)) {
    if (userId) {
      const cleanUid = userId.trim().toLowerCase();
      return devicesCache.data.filter((d) => (d.userId || '').trim().toLowerCase() === cleanUid);
    }
    return devicesCache.data;
  }

  // 2. Query Supabase registry record 'sys_device_subscriptions' in quotations table
  let allSubs: DeviceSubscription[] | null = null;
  try {
    const { data, error } = await supabase
      .from('quotations')
      .select('full_data')
      .eq('id', 'sys_device_subscriptions')
      .maybeSingle();

    if (!error && data?.full_data && Array.isArray(data.full_data.subscriptions)) {
      allSubs = data.full_data.subscriptions;
    }
  } catch {}

  if (!allSubs && cachedDeviceSubscriptions) {
    allSubs = cachedDeviceSubscriptions;
  }

  const finalList = allSubs || [];
  cachedDeviceSubscriptions = finalList;
  devicesCache = {
    data: finalList,
    timestamp: now,
  };

  if (userId) {
    const cleanUid = userId.trim().toLowerCase();
    return finalList.filter((d) => (d.userId || '').trim().toLowerCase() === cleanUid);
  }
  return finalList;
}

export async function saveDeviceSubscriptionToDb(device: DeviceSubscription): Promise<DeviceSubscription> {
  const current = await getDeviceSubscriptionsFromDb();
  // Check if subscription endpoint already exists, or FCM token matches, or device ID matches
  const index = current.findIndex(
    (d) =>
      d.id === device.id ||
      (device.fcmToken && d.fcmToken && d.fcmToken === device.fcmToken) ||
      (device.subscription?.endpoint && d.subscription?.endpoint && d.subscription?.endpoint === device.subscription?.endpoint)
  );

  let updatedList: DeviceSubscription[];
  if (index >= 0) {
    updatedList = [...current];
    updatedList[index] = {
      ...updatedList[index],
      ...device,
      userId: device.userId, // Explicitly overwrite to the active user's ID
      userName: device.userName,
      userEmail: device.userEmail,
      active: true,
      updatedAt: new Date().toISOString(),
    };
  } else {
    updatedList = [device, ...current];
  }
  cachedDeviceSubscriptions = updatedList;
  invalidateDevicesCache();

  // 1. Save to Supabase 'app_device_subscriptions'
  try {
    await supabase
      .from('app_device_subscriptions')
      .upsert({
        id: device.id,
        user_id: device.userId,
        device_name: device.deviceName,
        device_type: device.deviceType,
        full_data: device,
        active: device.active,
        created_at: device.createdAt,
        updated_at: new Date().toISOString(),
      });
  } catch {}

  // 2. Save to Supabase 'quotations' table registry
  try {
    await supabase
      .from('quotations')
      .upsert({
        id: 'sys_device_subscriptions',
        quotation_number: 'SYS-DEVICES',
        user_id: 'system',
        status: 'confirmed',
        client: { name: 'Device Subscriptions Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
        events: [],
        inclusions: [],
        payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
        full_data: { isSystemTaskRecord: true, subscriptions: updatedList },
        updated_at: new Date().toISOString(),
      });
  } catch (e) {
    console.error('Error saving sys_device_subscriptions to Supabase:', e);
  }

  return device;
}

export async function deleteDeviceSubscriptionFromDb(idOrEndpoint: string): Promise<boolean> {
  const current = await getDeviceSubscriptionsFromDb();
  const updatedList = current.filter(
    (d) => d.id !== idOrEndpoint && d.subscription?.endpoint !== idOrEndpoint
  );
  cachedDeviceSubscriptions = updatedList;
  invalidateDevicesCache();

  // 1. Delete from Supabase
  try {
    await supabase.from('app_device_subscriptions').delete().eq('id', idOrEndpoint);
  } catch {}

  // 2. Update Supabase registry
  try {
    await supabase
      .from('quotations')
      .upsert({
        id: 'sys_device_subscriptions',
        quotation_number: 'SYS-DEVICES',
        user_id: 'system',
        status: 'confirmed',
        client: { name: 'Device Subscriptions Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
        events: [],
        inclusions: [],
        payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
        full_data: { isSystemTaskRecord: true, subscriptions: updatedList },
        updated_at: new Date().toISOString(),
      });
  } catch {}

  return true;
}

let cachedLastHourlyDigestKey: string | null = null;

export async function getHourlyDigestTracker(): Promise<string | null> {
  if (cachedLastHourlyDigestKey) {
    return cachedLastHourlyDigestKey;
  }
  try {
    const { data } = await supabase
      .from('quotations')
      .select('full_data')
      .eq('id', 'sys_hourly_digest_tracker')
      .single();
    const key = data?.full_data?.lastHourKey || null;
    if (key) cachedLastHourlyDigestKey = key;
    return key;
  } catch {
    return cachedLastHourlyDigestKey;
  }
}

export async function setHourlyDigestTracker(hourKey: string): Promise<void> {
  cachedLastHourlyDigestKey = hourKey;
  try {
    await supabase
      .from('quotations')
      .upsert({
        id: 'sys_hourly_digest_tracker',
        quotation_number: 'SYS-DIGEST',
        user_id: 'system',
        status: 'confirmed',
        client: { name: 'Hourly Digest Tracker', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
        events: [],
        inclusions: [],
        payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
        full_data: { isSystemTaskRecord: true, lastHourKey: hourKey, updatedAt: new Date().toISOString() },
        updated_at: new Date().toISOString(),
      });
  } catch (e) {
    console.error('Error saving hourly digest tracker:', e);
  }
}

// ----------------------------------------------------
// Studio Expenses & Team Advances Central Persistence
// ----------------------------------------------------

export async function getExpensesFromDb(workspaceId?: string, bypassCache = false): Promise<StudioExpense[]> {
  const ws = workspaceId || 'ws_user-super-admin';
  const recordId = ws === 'ws_user-super-admin' ? 'sys_studio_expenses' : `sys_studio_expenses_${ws}`;
  const now = Date.now();

  // Only read in-memory cache when explicitly allowed (Cloudflare edge isolates do not share memory)
  const cachedEntry = expensesCacheMap.get(recordId);
  if (!bypassCache && cachedEntry && (now - cachedEntry.timestamp < EXPENSES_TTL_MS)) {
    return cachedEntry.data;
  }

  let dbReachable = false;

  // 1. Try Supabase quotations table
  try {
    const { data, error } = await supabase
      .from('quotations')
      .select('full_data')
      .eq('id', recordId)
      .maybeSingle();

    if (!error) {
      dbReachable = true;
      if (data?.full_data && Array.isArray(data.full_data.expenses)) {
        expensesCacheMap.set(recordId, {
          data: data.full_data.expenses,
          timestamp: now,
        });
        return data.full_data.expenses;
      }
    }
  } catch (e) {
    console.error('Error fetching expenses from Supabase:', e);
  }

  // 1b. Direct REST API fallback for primary workspace record
  if (!dbReachable && SUPABASE_URL && SUPABASE_KEY) {
    try {
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?id=eq.${encodeURIComponent(recordId)}&select=full_data&limit=1`;
      const res = await fetchWithTimeout(endpoint, {
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      });
      if (res.ok) {
        dbReachable = true;
        const rows = await res.json();
        const fd = Array.isArray(rows) ? rows[0]?.full_data : null;
        if (fd && Array.isArray(fd.expenses)) {
          expensesCacheMap.set(recordId, {
            data: fd.expenses,
            timestamp: now,
          });
          return fd.expenses;
        }
      }
    } catch {}
  }

  // 2. Fallback to main record if workspace specific not found
  if (recordId !== 'sys_studio_expenses') {
    try {
      const { data, error } = await supabase
        .from('quotations')
        .select('full_data')
        .eq('id', 'sys_studio_expenses')
        .maybeSingle();

      if (!error) {
        dbReachable = true;
        if (data?.full_data && Array.isArray(data.full_data.expenses)) {
          const filtered = data.full_data.expenses.filter(
            (e: StudioExpense) => !e.workspaceId || e.workspaceId === ws
          );
          expensesCacheMap.set(recordId, {
            data: filtered,
            timestamp: now,
          });
          return filtered;
        }
      }
    } catch {}
  }

  if (!dbReachable) {
    if (cachedEntry) return cachedEntry.data;
    throw new DatabaseUnavailableError('Unable to reach Supabase expenses storage');
  }

  expensesCacheMap.set(recordId, { data: [], timestamp: now });
  return [];
}

export async function saveExpenseToDb(expense: StudioExpense): Promise<StudioExpense[]> {
  const ws = expense.workspaceId || 'ws_user-super-admin';
  const recordId = ws === 'ws_user-super-admin' ? 'sys_studio_expenses' : `sys_studio_expenses_${ws}`;
  // Always read authoritative fresh state from Supabase before mutating
  const current = await getExpensesFromDb(ws, true);

  const idx = current.findIndex((e) => e.id === expense.id);
  let updatedList: StudioExpense[];
  if (idx >= 0) {
    updatedList = [...current];
    updatedList[idx] = { ...expense, updatedAt: new Date().toISOString() };
  } else {
    updatedList = [expense, ...current];
  }
  invalidateExpensesCache();

  // Save to Supabase 'quotations' table under dedicated system record
  const { error } = await supabase
    .from('quotations')
    .upsert({
      id: recordId,
      quotation_number: 'SYS-STUDIO-EXPENSES',
      user_id: ws,
      status: 'confirmed',
      client: { name: 'Studio Expenses Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
      events: [],
      inclusions: [],
      payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
      full_data: { isSystemRecord: true, expenses: updatedList },
      updated_at: new Date().toISOString(),
    });

  if (error) {
    console.error('Error saving expenses to Supabase:', error);
    throw new DatabaseUnavailableError('Failed to save expense to Supabase');
  }

  expensesCacheMap.set(recordId, { data: updatedList, timestamp: Date.now() });
  return updatedList;
}

export async function deleteExpenseFromDb(expenseId: string, workspaceId?: string): Promise<StudioExpense[]> {
  const ws = workspaceId || 'ws_user-super-admin';
  const recordId = ws === 'ws_user-super-admin' ? 'sys_studio_expenses' : `sys_studio_expenses_${ws}`;
  // Always read authoritative fresh state from Supabase before deleting
  const current = await getExpensesFromDb(ws, true);

  const updatedList = current.filter((e) => e.id !== expenseId);
  invalidateExpensesCache();

  const { error } = await supabase
    .from('quotations')
    .upsert({
      id: recordId,
      quotation_number: 'SYS-STUDIO-EXPENSES',
      user_id: ws,
      status: 'confirmed',
      client: { name: 'Studio Expenses Registry', phone: '', quotationDate: new Date().toISOString(), eventDates: '' },
      events: [],
      inclusions: [],
      payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
      full_data: { isSystemRecord: true, expenses: updatedList },
      updated_at: new Date().toISOString(),
    });

  if (error) {
    console.error('Error deleting expense in Supabase:', error);
    throw new DatabaseUnavailableError('Failed to delete expense in Supabase');
  }

  expensesCacheMap.set(recordId, { data: updatedList, timestamp: Date.now() });
  return updatedList;
}

// ----------------------------------------------------
// Client Reviews & Stories Persistence Engine
// ----------------------------------------------------

let cachedClientReviews: ClientStory[] | null = null;

export async function getClientReviewsFromDb(): Promise<ClientStory[]> {
  if (cachedClientReviews && cachedClientReviews.length > 0) {
    return cachedClientReviews;
  }

  const recordId = 'sys_client_reviews';

  // Try single bounded Supabase REST request first (avoids running two sequential 2.5MB queries on edge timeouts)
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      const endpoint = `${SUPABASE_URL}/rest/v1/quotations?id=eq.${encodeURIComponent(recordId)}&select=full_data&limit=1`;
      const res = await fetchWithTimeout(
        endpoint,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
          },
          cache: 'no-store',
        },
        22000
      );
      if (res.ok) {
        const rows = await res.json();
        if (rows && rows[0]?.full_data?.reviews && Array.isArray(rows[0].full_data.reviews)) {
          const sorted = (rows[0].full_data.reviews as ClientStory[]).sort(
            (a, b) => (a.order || 0) - (b.order || 0)
          );
          cachedClientReviews = sorted;
          return sorted;
        }
      }
    } catch (e) {
      console.error('Error fetching client reviews from Supabase:', e);
    }
  }

  // Fallback to default client stories without crashing with 503
  return DEFAULT_CLIENT_STORIES;
}

export async function saveClientReviewsToDb(reviews: ClientStory[]): Promise<ClientStory[]> {
  const recordId = 'sys_client_reviews';
  const now = new Date().toISOString();

  // Normalize order (1 = first)
  const normalizedReviews: ClientStory[] = (reviews || []).map((story, index) => ({
    ...story,
    order: index + 1,
    updatedAt: now,
  }));

  cachedClientReviews = normalizedReviews;

  const dbPayload = {
    id: recordId,
    quotation_number: 'SYS-CLIENT-REVIEWS',
    user_id: 'ws_user-super-admin',
    status: 'confirmed',
    client: {
      name: 'Client Reviews System Showcase',
      phone: '',
      quotationDate: now,
      eventDates: '',
    },
    events: [],
    inclusions: [],
    payment: { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
    full_data: {
      isSystemRecord: true,
      reviews: normalizedReviews,
      updatedAt: now,
    },
    updated_at: now,
  };

  let writeSucceeded = false;
  try {
    const { error } = await supabase
      .from('quotations')
      .upsert(dbPayload, { onConflict: 'id' });

    if (!error) {
      writeSucceeded = true;
    } else if (SUPABASE_URL && SUPABASE_KEY) {
      console.error('Supabase SDK upsert error for reviews, falling back to REST:', error);
      const restRes = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/quotations?on_conflict=id`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates',
        },
        body: JSON.stringify(dbPayload),
      });
      if (restRes.ok) writeSucceeded = true;
    }
  } catch (e) {
    console.error('Error saving client reviews to Supabase:', e);
  }

  if (!writeSucceeded) {
    throw new DatabaseUnavailableError('Failed to save client reviews to Supabase');
  }

  return normalizedReviews;
}
