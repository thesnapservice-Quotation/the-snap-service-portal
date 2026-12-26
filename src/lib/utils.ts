import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Quotation, EventItem, Service, QuotationVariation, PaymentDetails, PaymentScheduleMode, PaymentScheduleSplit, StudioExpense, ExpenseCategory } from './types';
import { generateSecureId } from './crypto';
import { DEFAULT_SERVICES } from './defaults';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Format numbers as PKR currency string (e.g. "Rs. 40,000")
 */
export function formatCurrency(amount: number | string | undefined | null): string {
  if (amount === undefined || amount === null || amount === '') return 'Rs. 0';
  const num = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (isNaN(num)) return 'Rs. 0';
  if (num < 0) {
    return `-Rs. ${Math.abs(num).toLocaleString('en-PK')}`;
  }
  return `Rs. ${num.toLocaleString('en-PK')}`;
}

/**
 * Format raw number input or parse string number
 */
export function parseAmount(val: string | number): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const cleaned = val.replace(/[^0-9.]/g, '');
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Format date string to display format (e.g., "12 Aug 2026")
 */
export function formatDate(dateString: string): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return dateString;
  return date.toLocaleDateString('en-PK', {
    timeZone: 'Asia/Karachi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Format date and time (e.g., "5 Oct 2026 • 2:20 AM")
 */
export function formatDateTime(dateString?: string): string {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return dateString;
  const d = date.toLocaleDateString('en-PK', {
    timeZone: 'Asia/Karachi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const t = date.toLocaleTimeString('en-PK', {
    timeZone: 'Asia/Karachi',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  return `${d} • ${t}`;
}

/**
 * Format event timing string for elegant display on quotation cards and calendars.
 * Converts shorthand like "Day", "Night", "Full day" into "Day Event", "Night Event", "Full Day".
 */
export function formatEventTiming(timing?: string): string {
  if (!timing) return '';
  const trimmed = timing.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();

  if (lower === 'day' || lower === 'day event') {
    return 'Day Event';
  }
  if (lower === 'night' || lower === 'night event') {
    return 'Night Event';
  }
  if (lower === 'full day' || lower === 'fullday' || lower === 'full-day' || lower === 'full day event') {
    return 'Full Day';
  }

  return trimmed;
}

/**
 * Extract sequence integer from Quotation Number (e.g. "SS-2026-105" -> 105)
 */
export function extractQuotationSeq(quotationNumber?: string): number {
  if (!quotationNumber) return 0;
  const cleaned = quotationNumber.replace(/^#/, '').trim();
  const match = cleaned.match(/(\d+)$/);
  if (match) {
    return parseInt(match[1], 10);
  }
  const digits = cleaned.replace(/\D/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

/**
 * Sort quotations Date-wise (Newest created quotation at the top).
 * 1. Primary: Immutable createdAt timestamp (latest created quotation first).
 * 2. Secondary: Client Quotation Date (descending).
 * 3. Fallback: Quotation sequence number descending.
 * Does NOT sort by updatedAt, so editing a quotation will NEVER change its fixed position in the list.
 */
export function sortQuotationsByNumber(quotes: Quotation[]): Quotation[] {
  return [...quotes].sort((a, b) => {
    // 1. Primary: Sort by CreatedAt timestamp (Newest quotation created at the top)
    const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeA !== timeB) {
      return timeB - timeA;
    }

    // 2. Secondary: Client Quotation Date (descending)
    const dateA = a.client?.quotationDate || '';
    const dateB = b.client?.quotationDate || '';
    if (dateA !== dateB) {
      return dateB.localeCompare(dateA);
    }

    // 3. Fallback: Quotation Sequence number
    const seqA = extractQuotationSeq(a.quotationNumber);
    const seqB = extractQuotationSeq(b.quotationNumber);
    if (seqA !== seqB) {
      return seqB - seqA;
    }

    return (b.quotationNumber || '').localeCompare(a.quotationNumber || '');
  });
}

/**
 * Extracts the earliest event date of a quotation in YYYY-MM-DD format.
 * If no dates on events array, parses client.eventDates or client.quotationDate.
 */
export function getQuotationEarliestEventDate(q: Quotation): string {
  if (!q) return '9999-99-99';

  const dates: string[] = [];
  (q.events || []).forEach((e) => {
    if (e.eventDate && e.eventDate.trim()) {
      dates.push(e.eventDate.trim());
    }
  });

  if (dates.length > 0) {
    dates.sort();
    return dates[0];
  }

  if (q.client?.eventDates) {
    const matches = q.client.eventDates.match(/\d{4}-\d{2}-\d{2}/g);
    if (matches && matches.length > 0) {
      matches.sort();
      return matches[0];
    }
    const parsed = new Date(q.client.eventDates);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString().split('T')[0];
    }
  }

  if (q.client?.quotationDate) {
    return q.client.quotationDate.split('T')[0];
  }

  if (q.createdAt) {
    return q.createdAt.split('T')[0];
  }

  return '9999-99-99';
}

/**
 * Sort wedding quotations Event-Wise for Deliverables & Post-Production:
 * Quotations whose event dates happened earlier are placed first!
 * (e.g. Aug 27 -> Sep 12 -> Oct 9 -> Nov 20 -> Dec 25)
 */
export function sortDeliverableQuotations(quotes: Quotation[]): Quotation[] {
  return [...quotes].sort((a, b) => {
    const dateA = getQuotationEarliestEventDate(a);
    const dateB = getQuotationEarliestEventDate(b);
    if (dateA !== dateB) {
      return dateA.localeCompare(dateB);
    }
    const seqA = extractQuotationSeq(a.quotationNumber);
    const seqB = extractQuotationSeq(b.quotationNumber);
    return seqA - seqB;
  });
}

/**
 * Sort wedding quotations for the Studio Calendar & Master Schedule:
 * 1. Confirmed Upcoming Weddings (earliest upcoming date first)
 * 2. Unconfirmed / Inquired Upcoming Weddings (earliest upcoming date first)
 * 3. Dates Pending / TBD Weddings (newest quotation sequence first)
 * 4. Past / Covered Weddings (dates have passed -> sent to the very bottom)
 */
export function sortCalendarQuotations(quotes: Quotation[]): Quotation[] {
  const today = getTodayDateString();

  return [...quotes].sort((a, b) => {
    const getDates = (q: Quotation) => {
      const dates = (q.events || [])
        .map((e) => e.eventDate)
        .filter((d): d is string => Boolean(d && d.trim().length > 0))
        .sort();
      return {
        hasDates: dates.length > 0,
        earliest: dates[0] || '',
        latest: dates[dates.length - 1] || '',
      };
    };

    const aInfo = getDates(a);
    const bInfo = getDates(b);

    const aIsConfirmed = a.status === 'confirmed';
    const bIsConfirmed = b.status === 'confirmed';

    const aIsPast = aInfo.hasDates && aInfo.latest < today;
    const bIsPast = bInfo.hasDates && bInfo.latest < today;

    const getRank = (info: { hasDates: boolean; earliest: string; latest: string }, isConfirmed: boolean, isPast: boolean) => {
      if (info.hasDates && isPast) return 4;
      if (!info.hasDates) return 3;
      if (isConfirmed) return 1;
      return 2;
    };

    const aRank = getRank(aInfo, aIsConfirmed, aIsPast);
    const bRank = getRank(bInfo, bIsConfirmed, bIsPast);

    if (aRank !== bRank) {
      return aRank - bRank;
    }

    // Inside Rank 1 (Confirmed Upcoming) & Rank 2 (Unconfirmed Upcoming):
    // Strict chronological date sequence (earliest event date ascending)
    if (aRank === 1 || aRank === 2) {
      const cmp = aInfo.earliest.localeCompare(bInfo.earliest);
      if (cmp !== 0) return cmp;
      return extractQuotationSeq(b.quotationNumber) - extractQuotationSeq(a.quotationNumber);
    }

    // Inside Rank 3 (Dates Pending / TBD):
    // Sequence descending (newest quotation first)
    if (aRank === 3) {
      return extractQuotationSeq(b.quotationNumber) - extractQuotationSeq(a.quotationNumber);
    }

    // Inside Rank 4 (Past / Covered):
    // Most recently covered events first, older ones below
    if (aRank === 4) {
      const cmp = bInfo.latest.localeCompare(aInfo.latest);
      if (cmp !== 0) return cmp;
      return extractQuotationSeq(b.quotationNumber) - extractQuotationSeq(a.quotationNumber);
    }

    return 0;
  });
}

/**
 * Pricing formula for video editing:
 * - 2000 for single camera
 * - 2500 for single camera with drone
 * - 2500 for double camera
 * - 3000 for double camera with drone
 */
export function computeDefaultVideoEditingCost(
  videoCount: number,
  droneCount: number
): { tierDescription: string; cost: number } {
  if (videoCount <= 0) return { tierDescription: 'No Video Coverage', cost: 0 };
  if (videoCount === 1) {
    if (droneCount >= 1) return { tierDescription: 'Single Camera + Drone', cost: 2500 };
    return { tierDescription: 'Single Camera', cost: 2000 };
  }
  // 2 or more videographers
  if (droneCount >= 1) return { tierDescription: 'Double Camera + Drone', cost: 3000 };
  return { tierDescription: 'Double Camera', cost: 2500 };
}

/**
 * Safely retrieve active studio configured services with fallback to defaults
 */
export function getStoredServicesFallback(srvs?: Service[]): Service[] {
  if (srvs && srvs.length > 0) return srvs;
  if (typeof window !== 'undefined') {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('snap_service_services')) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) return parsed;
          }
        }
      }
    } catch {}
  }
  return DEFAULT_SERVICES;
}

/**
 * Default internal cost for album printing based on album name / type
 */
export function getDefaultAlbumUnitCost(name: string, srvs?: Service[]): number {
  const n = (name || '').toLowerCase();
  const srvsList = getStoredServicesFallback(srvs);

  if (srvsList && srvsList.length > 0) {
    const matched = srvsList.find(
      (s) => s.name.toLowerCase().includes(n) || n.includes(s.name.toLowerCase())
    );
    if (matched?.defaultInternalCost) return matched.defaultInternalCost;
  }
  if (n.includes('krizma')) return 8000;
  if (n.includes('family')) return 5000;
  if (n.includes('couple')) return 5000;
  if (n.includes('extra')) return 4000;
  return 5000;
}

/**
 * Universal Single Source of Truth for Quotation Internal Cost:
 * Used across Quotations Registry, Profit Compare, Financial Analytics, and Studio Expenses Ledger.
 *
 * Grand Total Cost = Event Crew Cost + Video Editing Cost + Album Cost + Additional Expenses (MANUAL ONLY, NEVER AUTO-ADDED)
 */
export function calculateQuotationInternalCost(q: Quotation, srvs?: Service[]): number {
  if (!q) return 0;

  const currentEvents = q.events || [];
  const breakdown = q.internalAnalysis?.eventBreakdown || [];
  const isAnalysisValid = Boolean(
    q.internalAnalysis?.totalInternalCost !== undefined &&
    q.internalAnalysis.totalInternalCost > 0 &&
    breakdown.length > 0 &&
    breakdown.length === currentEvents.length
  );

  // 1. If internalAnalysis was specifically customized and saved, use it as authoritative IF consistent with current events
  if (isAnalysisValid && q.internalAnalysis?.totalInternalCost !== undefined) {
    return q.internalAnalysis.totalInternalCost;
  }

  const srvsList = getStoredServicesFallback(srvs);

  // 2. Services / Shooting Team Crew Cost
  const servicesCost = currentEvents.reduce((eSum, evt) => {
    return eSum + (evt.services || []).reduce((sSum, s) => {
      if (s.crewBreakdown && s.crewBreakdown.length > 0) {
        return sSum + s.crewBreakdown.reduce((cSum, c) => cSum + (Number(c.cost) || 0), 0);
      }
      const matched = srvsList.find(
        (srv) => (s.serviceId && srv.id === s.serviceId) || (s.serviceName && srv.name.toLowerCase() === s.serviceName.toLowerCase())
      );
      const unitCost = s.internalCostPerUnit !== undefined && s.internalCostPerUnit !== null
        ? s.internalCostPerUnit
        : (matched?.defaultInternalCost ?? 5000);

      return sSum + (s.quantity || 1) * unitCost;
    }, 0);
  }, 0);

  // 3. Day-by-Day Video Editing Cost
  const existingVideoBreakdown = isAnalysisValid ? (q.internalAnalysis?.videoEditingBreakdown || []) : [];
  const videoCost = currentEvents.reduce((sum, evt) => {
    const existing = existingVideoBreakdown.find((v) => v.eventId === evt.id);
    if (existing && existing.cost !== undefined) {
      return sum + existing.cost;
    }
    const vQty = (evt.services || [])
      .filter((s) => {
        const name = s.serviceName.toLowerCase();
        return name.includes('video') || name.includes('videographer') || name.includes('cinematograph');
      })
      .reduce((sSum, s) => sSum + (s.quantity || 1), 0);
    const dQty = (evt.services || [])
      .filter((s) => s.serviceName.toLowerCase().includes('drone'))
      .reduce((sSum, s) => sSum + (s.quantity || 1), 0);
    return sum + computeDefaultVideoEditingCost(vQty, dQty).cost;
  }, 0);

  // 4. Album Printing Cost (from package inclusions)
  const existingAlbumBreakdown = isAnalysisValid ? (q.internalAnalysis?.albumBreakdown || []) : [];
  const albumCost = (q.inclusions || [])
    .filter((i) => i.included && (i.name.toLowerCase().includes('album') || i.name.toLowerCase().includes('book')))
    .reduce((sum, inc) => {
      const existing = existingAlbumBreakdown.find((a) => a.id === inc.id);
      if (existing && existing.totalCost !== undefined) {
        return sum + existing.totalCost;
      }
      const qty = inc.quantity || 1;
      const unitCost = existing?.unitCost ?? getDefaultAlbumUnitCost(inc.name, srvsList);
      return sum + qty * unitCost;
    }, 0);

  // 5. Additional Non-Service Expenses (clean, without auto-injected dummy transport)
  const rawAdditional = q.additionalExpenses || q.internalAnalysis?.additionalExpenses || [];
  const cleanAdditional = rawAdditional.filter(
    (e) => !(e.id === 'exp-1' && e.description === 'Transport & Logistics' && e.amount === 3000)
  );
  const additionalCost = cleanAdditional.reduce((sum, exp) => sum + (Number(exp.amount) || 0), 0);

  return servicesCost + videoCost + albumCost + additionalCost;
}

export interface QuotationCostBreakdown {
  eventCoverageCost: number; // Shooting crew services + travel/logistics
  deliverablesCost: number;   // Video editing + Album printing
  totalInternalCost: number;  // eventCoverageCost + deliverablesCost
  netProfit: number;          // sellingPrice - totalInternalCost
  sellingPrice: number;       // grandTotal
}

/**
 * 2-Stage Cost & Profit Breakdown according to Compare Quotation Profit:
 * Stage 1: Event Coverage Main Expenses (Shoot day crew services + travel/logistics)
 * Stage 2: Deliverables Expenses (Album printing + Video editing, conducted at final stage)
 */
export function getQuotationCostBreakdown(q: Quotation, srvs?: Service[]): QuotationCostBreakdown {
  if (!q) {
    return {
      eventCoverageCost: 0,
      deliverablesCost: 0,
      totalInternalCost: 0,
      netProfit: 0,
      sellingPrice: 0,
    };
  }

  const srvsList = getStoredServicesFallback(srvs);
  const currentEvents = q.events || [];

  const isAnalysisValid = Boolean(
    q.internalAnalysis?.totalInternalCost !== undefined &&
    q.internalAnalysis.totalInternalCost > 0
  );

  // 1. Services / Shooting Team Crew Cost
  let servicesCost = 0;
  if (isAnalysisValid && q.internalAnalysis?.eventBreakdown && q.internalAnalysis.eventBreakdown.length > 0) {
    servicesCost = q.internalAnalysis.eventBreakdown.reduce((sum, e) => sum + (Number(e.internalCost) || 0), 0);
  } else {
    servicesCost = currentEvents.reduce((eSum, evt) => {
      return eSum + (evt.services || []).reduce((sSum, s) => {
        if (s.crewBreakdown && s.crewBreakdown.length > 0) {
          return sSum + s.crewBreakdown.reduce((cSum, c) => cSum + (Number(c.cost) || 0), 0);
        }
        const matched = srvsList.find(
          (srv) => (s.serviceId && srv.id === s.serviceId) || (s.serviceName && srv.name.toLowerCase() === s.serviceName.toLowerCase())
        );
        const unitCost = s.internalCostPerUnit !== undefined && s.internalCostPerUnit !== null
          ? s.internalCostPerUnit
          : (matched?.defaultInternalCost ?? 5000);
        return sSum + (s.quantity || 1) * unitCost;
      }, 0);
    }, 0);
  }

  // 2. Day-by-Day Video Editing Cost
  const existingVideoBreakdown = isAnalysisValid ? (q.internalAnalysis?.videoEditingBreakdown || []) : [];
  const videoCost = currentEvents.reduce((sum, evt) => {
    const existing = existingVideoBreakdown.find((v) => v.eventId === evt.id);
    if (existing && existing.cost !== undefined) {
      return sum + existing.cost;
    }
    const vQty = (evt.services || [])
      .filter((s) => {
        const name = s.serviceName.toLowerCase();
        return name.includes('video') || name.includes('videographer') || name.includes('cinematograph');
      })
      .reduce((sSum, s) => sSum + (s.quantity || 1), 0);
    const dQty = (evt.services || [])
      .filter((s) => s.serviceName.toLowerCase().includes('drone'))
      .reduce((sSum, s) => sSum + (s.quantity || 1), 0);
    return sum + computeDefaultVideoEditingCost(vQty, dQty).cost;
  }, 0);

  // 3. Album Printing Cost
  const existingAlbumBreakdown = isAnalysisValid ? (q.internalAnalysis?.albumBreakdown || []) : [];
  const albumCost = (q.inclusions || [])
    .filter((i) => i.included && (i.name.toLowerCase().includes('album') || i.name.toLowerCase().includes('book')))
    .reduce((sum, inc) => {
      const existing = existingAlbumBreakdown.find((a) => a.id === inc.id);
      if (existing && existing.totalCost !== undefined) {
        return sum + existing.totalCost;
      }
      const qty = inc.quantity || 1;
      const unitCost = existing?.unitCost ?? getDefaultAlbumUnitCost(inc.name, srvsList);
      return sum + qty * unitCost;
    }, 0);

  // 4. Additional Non-Service Expenses
  const rawAdditional = q.additionalExpenses || q.internalAnalysis?.additionalExpenses || [];
  const cleanAdditional = rawAdditional.filter(
    (e) => !(e.id === 'exp-1' && e.description === 'Transport & Logistics' && e.amount === 3000)
  );
  const additionalCost = cleanAdditional.reduce((sum, exp) => sum + (Number(exp.amount) || 0), 0);

  const eventCoverageCost = servicesCost + additionalCost;
  const deliverablesCost = videoCost + albumCost;
  const totalInternalCost = eventCoverageCost + deliverablesCost;

  const sellingPrice = q.payment?.grandTotal || currentEvents.reduce((sum, e) => sum + (Number(e.price) || 0), 0);
  const netProfit = Math.max(0, sellingPrice - totalInternalCost);

  return {
    eventCoverageCost,
    deliverablesCost,
    totalInternalCost,
    netProfit,
    sellingPrice,
  };
}

/**
 * Universal Single Source of Truth for Quotation Net Profit:
 * Selling Price - Total Internal Cost
 */
export function calculateQuotationNetProfit(q: Quotation, srvs?: Service[]): number {
  if (!q) return 0;
  const sellingPrice = q.payment?.grandTotal || (q.events || []).reduce((sum, e) => sum + (Number(e.price) || 0), 0);
  const cost = calculateQuotationInternalCost(q, srvs);
  return sellingPrice - cost;
}

/**
 * Format today's date in YYYY-MM-DD for input[type="date"]
 */
export function getTodayDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Extract all event dates from a quotation in YYYY-MM-DD sorted order.
 */
export function getQuotationEventDates(q: Quotation): string[] {
  if (!q) return [];
  const dateSet = new Set<string>();

  // 1. From individual events
  (q.events || []).forEach((e) => {
    if (e.eventDate && e.eventDate.trim().length >= 10) {
      const match = e.eventDate.trim().match(/\d{4}-\d{2}-\d{2}/);
      if (match) dateSet.add(match[0]);
    }
  });

  // 2. From client.eventDates string fallback
  if (dateSet.size === 0 && q.client?.eventDates) {
    const matches = q.client.eventDates.match(/\d{4}-\d{2}-\d{2}/g);
    if (matches && matches.length > 0) {
      matches.forEach((m) => dateSet.add(m));
    } else {
      // Try parsing English date strings like "5th Oct 2026" or "5 Oct 2026"
      const clean = q.client.eventDates.replace(/(\d+)(st|nd|rd|th)/gi, '$1');
      const d = new Date(clean);
      if (!isNaN(d.getTime())) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        dateSet.add(`${y}-${m}-${day}`);
      }
    }
  }

  return Array.from(dateSet).sort();
}

/**
 * Format events into a clean, concise date display string.
 * - Single event or all events on same date: "9 Oct 2026"
 * - Multi-day events: "9 Oct 2026 - 10 Oct 2026"
 * - Intelligent fallback to client's manual eventDates string
 */
export function formatQuotationEventsDateRange(
  events?: EventItem[],
  fallbackString?: string
): string {
  const evts = events || [];
  const validDates = evts
    .map((e) => (e.eventDate ? e.eventDate.trim() : ''))
    .filter((d) => d.length >= 8);

  // 1. If individual events have dates configured, format directly from events
  if (validDates.length > 0) {
    const sortedUniqueDates = Array.from(new Set(validDates)).sort();
    if (sortedUniqueDates.length === 1) {
      return formatDate(sortedUniqueDates[0]);
    }
    const first = formatDate(sortedUniqueDates[0]);
    const last = formatDate(sortedUniqueDates[sortedUniqueDates.length - 1]);
    return `${first} - ${last}`;
  }

  // 2. If no event dates on items, check fallbackString
  if (fallbackString && fallbackString.trim().length > 0) {
    const trimmed = fallbackString.trim();
    // If single event package and fallback string contains a range separator (e.g. "9 Oct 2026 - 10 Oct 2026")
    if (evts.length === 1 && /[-–—]|\bto\b/i.test(trimmed)) {
      const parts = trimmed.split(/\s*[-–—]\s*|\s+to\s+/i);
      if (parts.length > 0) {
        let firstPart = parts[0].trim();
        // If first part is missing year (e.g. "9 Oct" from "9 Oct - 10 Oct 2026"), borrow year from the end
        const yearMatch = trimmed.match(/\b(20\d{2})\b/);
        if (yearMatch && !firstPart.includes(yearMatch[1])) {
          firstPart = `${firstPart} ${yearMatch[1]}`;
        }
        return firstPart;
      }
    }
    return trimmed;
  }

  return 'As Discussed';
}

/**
 * Check if an unconfirmed quotation has expired and should automatically move to Trash.
 *
 * Strict Rules:
 * 1. Confirmed and completed quotations MUST NEVER expire ("jo confirmed qoutations hain woh na delete hoon kisi surat me bhi").
 * 2. Already trashed or deleted quotations are skipped.
 * 3. Quotations with a recent manual restoration (grace period of 4 hours) are protected.
 * 4. Quotations without any event dates (TBD / pending) do not expire.
 * 5. If earliest event date < today: Expired (date has passed without client confirmation).
 * 6. If earliest event date === today:
 *    - If created before today: Expired (event day has arrived without booking confirmation).
 *    - If created today: Protected for the current day.
 */
export function isQuotationExpired(q: Quotation, todayStr?: string): boolean {
  if (!q) return false;

  // Rule 1: Confirmed or completed quotations are 100% immune from auto-expiry
  if (q.status === 'confirmed' || q.status === 'completed') {
    return false;
  }

  // Rule 1b: Bookings with verified transactions or advance received are confirmed bookings and 100% immune
  const totalPaid = (q.payment?.transactions || []).reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  if (totalPaid > 0 || (Number(q.payment?.advanceReceived) || 0) > 0) {
    return false;
  }
  if (q.variations && q.variations.some((v) => v.isAccepted || (v.payment?.transactions?.length || 0) > 0 || (Number(v.payment?.advanceReceived) || 0) > 0)) {
    return false;
  }

  // Rule 2: Already trashed or deleted
  if (q.status === 'trash' || q.isDeleted) {
    return false;
  }

  // Rule 3: Grace period after manual restoration from trash (7 days)
  if (q.restoredAt) {
    const restoredTime = new Date(q.restoredAt).getTime();
    if (!isNaN(restoredTime) && Date.now() - restoredTime < 7 * 24 * 60 * 60 * 1000) {
      return false;
    }
  }

  const today = todayStr || getTodayDateString();
  const dates = getQuotationEventDates(q);

  // Rule 4: No dates specified (TBD / pending)
  if (dates.length === 0) {
    return false;
  }

  const earliestDate = dates[0];

  // Rule 5: Earliest event date has already passed
  if (earliestDate < today) {
    return true;
  }

  // Rule 6: Earliest event date is TODAY
  if (earliestDate === today) {
    const createdDate = (q.createdAt || q.client?.quotationDate || '').slice(0, 10);
    // If quotation was created on a previous day and still unconfirmed on the event day
    if (createdDate && createdDate < today) {
      return true;
    }
  }

  return false;
}

/**
 * Format Pakistani phone numbers for WhatsApp API (e.g. "03211234567" -> "923211234567")
 */
export function formatWhatsAppPhone(phone: string): string {
  let cleaned = (phone || '').replace(/[^0-9]/g, '');
  if (cleaned.startsWith('0')) {
    cleaned = '92' + cleaned.slice(1);
  }
  return cleaned;
}

/**
 * Encode quotation object into lightweight URL-safe string
 */
export function encodeQuotationData(quotation: Quotation): string {
  try {
    const compact = {
      id: quotation.id,
      qN: quotation.quotationNumber,
      uId: quotation.userId,
      st: quotation.status,
      cA: quotation.createdAt,
      uA: quotation.updatedAt,
      cl: quotation.client,
      pT: quotation.packageType,
      ev: quotation.events,
      inc: quotation.inclusions,
      pay: quotation.payment,
      tC: quotation.termsAndConditions,
    };
    const jsonStr = JSON.stringify(compact);
    if (typeof window !== 'undefined' && window.btoa) {
      return encodeURIComponent(window.btoa(encodeURIComponent(jsonStr)));
    }
  } catch (e) {
    console.error('Error encoding quotation data', e);
  }
  return '';
}

/**
 * Decode quotation object from URL-safe string
 */
export function decodeQuotationData(encodedStr: string): Quotation | null {
  try {
    if (!encodedStr) return null;
    const jsonStr = decodeURIComponent(window.atob(decodeURIComponent(encodedStr)));
    const parsed = JSON.parse(jsonStr);
    if (parsed) {
      return {
        id: parsed.id || generateSecureId('quote'),
        quotationNumber: parsed.qN || 'SS-2026',
        userId: parsed.uId || 'user-super-admin',
        status: parsed.st || 'sent',
        createdAt: parsed.cA || new Date().toISOString(),
        updatedAt: parsed.uA || new Date().toISOString(),
        client: parsed.cl || { name: '', phone: '', quotationDate: '', eventDates: '' },
        packageType: parsed.pT || 'multi_event',
        events: parsed.ev || [],
        inclusions: parsed.inc || [],
        payment: parsed.pay || { grandTotal: 0, advanceReceived: 0, advanceType: 'fixed', balancePayable: 0 },
        termsAndConditions: parsed.tC || [],
      };
    }
  } catch (e) {
    console.error('Error decoding quotation data', e);
  }
  return null;
}

/**
 * Ultra-Compact Quotation Serialization for Short Links
 */
export function compactQuotationData(q: Quotation): string {
  try {
    const compactObj = {
      i: q.id,
      n: q.quotationNumber,
      u: q.userId,
      s: q.status,
      c: {
        n: q.client?.name || '',
        p: q.client?.phone || '',
        d: q.client?.quotationDate || '',
        e: q.client?.eventDates || '',
      },
      e: (q.events || []).map((evt) => [
        evt.id,
        evt.name,
        evt.eventDate || '',
        evt.guestCount || 0,
        evt.price || 0,
        (evt.services || []).map((srv) => [srv.serviceId, srv.serviceName, srv.quantity]),
        evt.venue || '',
        evt.timing || '',
      ]),
      m: [
        q.payment?.grandTotal || 0,
        q.payment?.advanceReceived || 0,
        q.payment?.balancePayable || 0,
        q.payment?.advanceType || 'fixed',
        ...(q.payment?.paymentSchedule ? [q.payment.paymentSchedule] : []),
      ],
      t: q.termsAndConditions || [],
      k: (q.inclusions || []).map((inc) => [
        inc.id,
        inc.name,
        inc.included ? 1 : 0,
        inc.quantity !== undefined ? inc.quantity : 1,
        inc.price !== undefined ? inc.price : 0,
      ]),
    };

    const jsonStr = JSON.stringify(compactObj);
    if (typeof window !== 'undefined' && window.btoa) {
      return encodeURIComponent(window.btoa(encodeURIComponent(jsonStr)));
    }
  } catch (e) {
    console.error('Error compacting quotation data', e);
  }
  return '';
}

/**
 * Decompact quotation object from ultra-compact string
 */
export function decompactQuotationData(str: string): Quotation | null {
  try {
    if (!str) return null;
    const jsonStr = decodeURIComponent(window.atob(decodeURIComponent(str)));
    const o = JSON.parse(jsonStr);
    if (!o) return null;

    type RawEventTuple = [string, string, string, number, number, [string, string, number][], string?, string?];
    type RawInclusionTuple = [string, string, number, number?, number?];

    return {
      id: o.i || generateSecureId('quote'),
      quotationNumber: o.n || 'SS-2026',
      userId: o.u || 'user-super-admin',
      status: o.s || 'sent',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      client: {
        name: o.c?.n || '',
        phone: o.c?.p || '',
        quotationDate: o.c?.d || '',
        eventDates: o.c?.e || '',
      },
      packageType: 'multi_event',
      events: ((o.e || []) as RawEventTuple[]).map((eArr, idx) => ({
        id: eArr[0] || `evt-${idx}`,
        name: eArr[1] || `Event ${idx + 1}`,
        dayNumber: idx + 1,
        eventDate: eArr[2] || '',
        guestCount: eArr[3] || 0,
        price: eArr[4] || 0,
        venue: eArr[6] || undefined,
        timing: eArr[7] || undefined,
        services: (eArr[5] || []).map((sArr, sIdx) => ({
          id: `srv-${idx}-${sIdx}`,
          serviceId: sArr[0] || 'srv-1',
          serviceName: sArr[1] || 'Photography',
          quantity: sArr[2] || 1,
        })),
      })),
      payment: {
        grandTotal: o.m?.[0] || 0,
        advanceReceived: o.m?.[1] || 0,
        balancePayable: o.m?.[2] || 0,
        advanceType: o.m?.[3] || 'fixed',
        ...(o.m?.[4] ? { paymentSchedule: o.m[4] as PaymentScheduleSplit } : {}),
      },
      termsAndConditions: o.t || [],
      inclusions: ((o.k || []) as RawInclusionTuple[]).map((kArr) => ({
        id: kArr[0],
        name: kArr[1],
        included: kArr[2] === 1,
        quantity: kArr[3] !== undefined ? kArr[3] : 1,
        price: kArr[4] !== undefined && kArr[4] > 0 ? kArr[4] : undefined,
      })),
    };
  } catch (e) {
    console.error('Error decompacting quotation data', e);
  }
  return null;
}

import { generateRandomNumericId } from './crypto';

/**
 * Retrieve or generate the security access code for a quotation
 * Preserves existing 4-8 digit numeric codes for backward compatibility.
 */
export function getQuotationSecurityPin(quotation: Quotation): string {
  if (quotation.securityPin && /^\d{4,8}$/.test(quotation.securityPin)) {
    return quotation.securityPin;
  }
  // Deterministic stable 6-digit hash fallback if no pin was persisted
  const key = (quotation.quotationNumber || quotation.id || '').toUpperCase().trim();
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash << 5) - hash + key.charCodeAt(i);
    hash |= 0;
  }
  const pinNum = Math.abs(hash % 900000) + 100000; // 100000 to 999999
  return pinNum.toString();
}

/**
 * Generate luxury personalized portal URL with format:
 * Website Link / {Quotation Creation Date} / {Quotation#} / {Random Global Unique 6-digit Code}
 * e.g. https://portal.thesnapservice.com/portal/2026-08-23/SS-2026-103/847291
 */
export function generatePortalUrl(quotation: Quotation, originUrl?: string): string {
  const baseUrl = originUrl || (typeof window !== 'undefined' ? window.location.origin : 'https://portal.thesnapservice.com');
  const cleanNumber = (quotation.quotationNumber || quotation.id || 'SS-2026-001').trim();
  
  // Format permanent immutable publicLinkDate (YYYY-MM-DD)
  const datePart = (
    quotation.publicLinkDate ||
    (quotation.client?.quotationDate ? quotation.client.quotationDate.split('T')[0] : (quotation.createdAt ? quotation.createdAt.split('T')[0] : new Date().toISOString().split('T')[0]))
  ).trim();

  const pin = getQuotationSecurityPin(quotation);

  return `${baseUrl}/portal/${datePart}/${cleanNumber}/${pin}`;
}

/**
 * Chronological Pakistani Wedding Event Sequence Ordering:
 * 1. Engagement / Baat Pakki (1)
 * 2. Nikkah / Mayun (2)
 * 3. Ubtan / Dholki / Haldi (3)
 * 4. Mehndi / Sangeet / Qawwali (4)
 * 5. Barat / Shaadi / Wedding Day / Rukhsati (5)
 * 6. Walima / Reception (6)
 * 7. Couple Shoot / Outdoor (7)
 * 8. Other Events (8)
 */
export function getEventOrderScore(name: string): number {
  const n = (name || '').toLowerCase();
  if (n.includes('engagement') || n.includes('baat pakki') || n.includes('ring')) return 1;
  if (n.includes('nikkah')) return 2;
  if (n.includes('mayun') || n.includes('ubtan') || n.includes('dholki') || n.includes('haldi')) return 3;
  if (n.includes('mehndi') || n.includes('mehendi') || n.includes('sangeet') || n.includes('qawwali') || n.includes('dance')) return 4;
  if (n.includes('barat') || n.includes('baraat') || n.includes('shaadi') || n.includes('shadi') || n.includes('wedding') || n.includes('rukhsati')) return 5;
  if (n.includes('walima') || n.includes('valima') || n.includes('reception') || n.includes('dinner')) return 6;
  if (n.includes('couple') || n.includes('shoot') || n.includes('outdoor') || n.includes('post')) return 7;
  return 8;
}

export function sortEventsInSequence(events: EventItem[]): EventItem[] {
  if (!events || !Array.isArray(events)) return [];
  return [...events]
    .sort((a, b) => {
      const scoreDiff = getEventOrderScore(a.name) - getEventOrderScore(b.name);
      if (scoreDiff !== 0) return scoreDiff;
      return (a.dayNumber || 0) - (b.dayNumber || 0);
    })
    .map((evt, idx) => ({ ...evt, dayNumber: idx + 1 }));
}

/**
 * Generate luxury personalized WhatsApp share URL with secure portal link
 */
export function generateWhatsAppShareUrl(quotation: Quotation, originUrl?: string): string {
  const phone = formatWhatsAppPhone(quotation.client?.phone || '');
  const portalUrl = generatePortalUrl(quotation, originUrl);

  const sortedEvents = sortEventsInSequence(quotation.events || []);
  const eventNames = sortedEvents.map((e) => e.name).join(', ');

  const hasDiscount = Boolean(quotation.payment?.discount && quotation.payment.discount > 0);
  const baseSubtotal = quotation.payment?.subtotal || ((quotation.payment?.grandTotal || 0) + (quotation.payment?.discount || 0));

  const pricingSnippet = hasDiscount
    ? `Package Total: ${formatCurrency(baseSubtotal)}\nSpecial Discount: -${formatCurrency(quotation.payment?.discount)}\nFinal Grand Total: ${formatCurrency(quotation.payment?.grandTotal)}`
    : `Grand Total: ${formatCurrency(quotation.payment?.grandTotal)}`;

  const rawNote = (quotation.payment?.specialNote || quotation.notes || '').trim();
  const cleanNote = rawNote.replace(/^(note\s*:\s*|note\s*-\s*)/i, '').trim() || rawNote;
  const noteSnippet = cleanNote ? `\nSpecial Note: ${cleanNote}` : '';

  const message = `THE SNAP SERVICE\n\nAssalam-o-Alaikum ${quotation.client?.name || 'Valued Client'},\nHere is your official wedding quotation (#${quotation.quotationNumber || 'SS-2026'}).\n\nEvents Covered: ${eventNames || 'Wedding Package'}\nEvent Dates: ${quotation.client?.eventDates || 'As Discussed'}\n${pricingSnippet}${noteSnippet}\nAdvance Paid: ${formatCurrency(quotation.payment?.advanceReceived)}\nBalance Payable: ${formatCurrency(quotation.payment?.balancePayable)}\n\nView Interactive Quotation & Lock Your Dates Online:\n${portalUrl}\n\nThank you for choosing The Snap Service.`;

  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}

export interface PaymentMilestones {
  stage1Amount: number;
  stage2Amount: number;
  stage3Amount: number;
  stage1Pct: number;
  stage2Pct: number;
  stage3Pct: number;
  plannedStage1Amount: number;
  plannedStage2Amount: number;
  plannedStage3Amount: number;
  grandTotal: number;
  advancePaid: number;
  balancePayable: number;
}

export const DEFAULT_PAYMENT_SCHEDULE: PaymentScheduleSplit = {
  mode: 'standard',
  advancePct: 50,
  afterEventPct: 25,
  beforeDeliveryPct: 25,
};

export const PAYMENT_SCHEDULE_PRESETS: Record<
  Exclude<PaymentScheduleMode, 'custom'>,
  { label: string; shortLabel: string; hint: string; schedule: PaymentScheduleSplit }
> = {
  standard: {
    label: 'Standard (50% / 25% / 25%)',
    shortLabel: '50% / 25% / 25%',
    hint: 'Default Studio Plan',
    schedule: DEFAULT_PAYMENT_SCHEDULE,
  },
  '50_50': {
    label: '50% Adv + 50% After Event',
    shortLabel: '50% / 50%',
    hint: 'Remaining all after event',
    schedule: { mode: '50_50', advancePct: 50, afterEventPct: 50, beforeDeliveryPct: 0 },
  },
  '25_75': {
    label: '25% Adv + 75% After Event',
    shortLabel: '25% / 75%',
    hint: 'Lower advance, balance after event',
    schedule: { mode: '25_75', advancePct: 25, afterEventPct: 75, beforeDeliveryPct: 0 },
  },
};

/**
 * Normalizes a quotation's payment schedule, defaulting to the studio standard (50 / 25 / 25).
 */
export function normalizePaymentSchedule(payment?: Partial<PaymentDetails> | null): PaymentScheduleSplit {
  const raw = payment?.paymentSchedule;
  if (!raw) return DEFAULT_PAYMENT_SCHEDULE;

  const p1 = Number(raw.advancePct);
  const p2 = Number(raw.afterEventPct);
  const p3 = Number(raw.beforeDeliveryPct);
  if (
    Number.isFinite(p1) && Number.isFinite(p2) && Number.isFinite(p3) &&
    p1 >= 0 && p2 >= 0 && p3 >= 0 &&
    Math.abs(p1 + p2 + p3 - 100) <= 0.01
  ) {
    return {
      mode: raw.mode || 'custom',
      advancePct: Math.round(p1),
      afterEventPct: Math.round(p2),
      beforeDeliveryPct: Math.max(0, 100 - Math.round(p1) - Math.round(p2)),
    };
  }

  return DEFAULT_PAYMENT_SCHEDULE;
}

export function isSamePaymentSchedule(a?: PaymentScheduleSplit | null, b?: PaymentScheduleSplit | null): boolean {
  const sa = a || DEFAULT_PAYMENT_SCHEDULE;
  const sb = b || DEFAULT_PAYMENT_SCHEDULE;
  return (
    sa.mode === sb.mode &&
    sa.advancePct === sb.advancePct &&
    sa.afterEventPct === sb.afterEventPct &&
    sa.beforeDeliveryPct === sb.beforeDeliveryPct
  );
}

const PAYMENT_TERM_LINE_PATTERNS = [
  /^\d+%\s+advance\s+to\s+confirm\s+booking\.?$/i,
  /^\d+%\s+after\s+event\s+completion\.?$/i,
  /^\d+%\s+before\s+final\s+delivery\.?$/i,
];

/**
 * Updates standard percentage lines in Terms & Conditions to stay aligned with the chosen payment schedule.
 */
export function syncTermsWithPaymentSchedule(
  terms: string[] | undefined,
  schedule: PaymentScheduleSplit
): string[] {
  const list = Array.isArray(terms) ? terms : [];
  const firstIdx = list.findIndex((line) => PAYMENT_TERM_LINE_PATTERNS.some((re) => re.test(line.trim())));
  if (firstIdx === -1) return list;

  const scheduleLines: string[] = [];
  if (schedule.advancePct > 0) scheduleLines.push(`${schedule.advancePct}% advance to confirm booking.`);
  if (schedule.afterEventPct > 0) scheduleLines.push(`${schedule.afterEventPct}% after event completion.`);
  if (schedule.beforeDeliveryPct > 0) scheduleLines.push(`${schedule.beforeDeliveryPct}% before final delivery.`);

  const result: string[] = [];
  let inserted = false;
  list.forEach((line, idx) => {
    const isPaymentLine = PAYMENT_TERM_LINE_PATTERNS.some((re) => re.test(line.trim()));
    if (isPaymentLine) {
      if (!inserted && idx === firstIdx) {
        result.push(...scheduleLines);
        inserted = true;
      }
    } else {
      result.push(line);
    }
  });
  return result;
}

/**
 * Calculates 3-Stage Milestone Payment Schedule with configurable splits and unpaid advance redistribution.
 * - Default baseline: 50% Advance, 25% After Event, 25% Before Final Delivery
 * - Stages configured at 0% remain 0 unless no later stage exists
 * - Sum of stage1Amount + stage2Amount + stage3Amount strictly equals Grand Total (when paid <= total)
 */
export function calculatePaymentMilestones(
  grandTotal: number,
  advanceReceived: number = 0,
  scheduleOrPct: PaymentScheduleSplit | number = DEFAULT_PAYMENT_SCHEDULE
): PaymentMilestones {
  const total = Math.max(0, Number(grandTotal) || 0);
  const paid = Math.max(0, Number(advanceReceived) || 0);

  const schedule: PaymentScheduleSplit = typeof scheduleOrPct === 'number'
    ? (scheduleOrPct > 0 && scheduleOrPct < 100
        ? {
            mode: 'custom',
            advancePct: scheduleOrPct,
            afterEventPct: Math.max(0, 75 - scheduleOrPct),
            beforeDeliveryPct: Math.min(25, 100 - scheduleOrPct),
          }
        : DEFAULT_PAYMENT_SCHEDULE)
    : normalizePaymentSchedule({ paymentSchedule: scheduleOrPct });

  const { advancePct: p1, afterEventPct: p2, beforeDeliveryPct: p3 } = schedule;

  // Allocate exact integer rupee amounts to non-zero stages so planned totals sum strictly to `total`
  let plannedStage1 = p1 > 0 ? Math.round((total * p1) / 100) : 0;
  let plannedStage2 = 0;
  let plannedStage3 = 0;

  if (p3 === 0 && p2 > 0) {
    plannedStage2 = Math.max(0, total - plannedStage1);
  } else if (p2 === 0 && p3 > 0) {
    plannedStage3 = Math.max(0, total - plannedStage1);
  } else if (p2 === 0 && p3 === 0) {
    plannedStage1 = total;
  } else {
    plannedStage3 = Math.round((total * p3) / 100);
    plannedStage2 = Math.max(0, total - plannedStage1 - plannedStage3);
  }

  let stage1Amount = plannedStage1;
  let stage2Amount = plannedStage2;
  let stage3Amount = plannedStage3;

  if (paid > 0 && paid <= plannedStage1) {
    const unpaidAdvance = plannedStage1 - paid;
    stage1Amount = paid;
    if (p2 > 0) {
      stage2Amount = plannedStage2 + unpaidAdvance;
      stage3Amount = plannedStage3;
    } else if (p3 > 0) {
      stage2Amount = 0;
      stage3Amount = plannedStage3 + unpaidAdvance;
    } else {
      stage2Amount = Math.max(0, total - paid);
      stage3Amount = 0;
    }
  } else if (paid > plannedStage1) {
    stage1Amount = paid;
    const remaining = Math.max(0, total - paid);
    const excess = paid - plannedStage1;
    if (p3 === 0) {
      stage2Amount = remaining;
      stage3Amount = 0;
    } else if (p2 === 0) {
      stage2Amount = 0;
      stage3Amount = remaining;
    } else {
      stage2Amount = Math.max(0, plannedStage2 - excess);
      stage3Amount = Math.max(0, remaining - stage2Amount);
    }
  }

  return {
    stage1Amount,
    stage2Amount,
    stage3Amount,
    stage1Pct: p1,
    stage2Pct: p2,
    stage3Pct: p3,
    plannedStage1Amount: plannedStage1,
    plannedStage2Amount: plannedStage2,
    plannedStage3Amount: plannedStage3,
    grandTotal: total,
    advancePaid: paid,
    balancePayable: Math.max(0, total - paid),
  };
}

/**
 * Creates a clean QuotationVariation clone from existing quotation fields
 */
export function createVariationFromQuotation(
  q: Partial<Quotation>,
  name?: string,
  id?: string
): QuotationVariation {
  const eventsCount = q.events?.length || 1;
  const defaultName = name || (eventsCount === 1 ? 'Single Day Package' : `${eventsCount} Days Package`);
  const varId = id || `var_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  return {
    id: varId,
    name: defaultName,
    packageType: q.packageType || (eventsCount > 1 ? 'multi_event' : 'single_day'),
    events: q.events ? JSON.parse(JSON.stringify(q.events)) : [],
    inclusions: q.inclusions ? JSON.parse(JSON.stringify(q.inclusions)) : [],
    payment: q.payment ? JSON.parse(JSON.stringify(q.payment)) : {
      grandTotal: 0,
      advanceReceived: 0,
      advanceType: 'fixed',
      balancePayable: 0,
    },
    termsAndConditions: q.termsAndConditions ? [...q.termsAndConditions] : undefined,
    notes: q.notes,
    additionalExpenses: q.additionalExpenses ? JSON.parse(JSON.stringify(q.additionalExpenses)) : undefined,
    internalAnalysis: q.internalAnalysis ? JSON.parse(JSON.stringify(q.internalAnalysis)) : undefined,
    isAccepted: q.status === 'confirmed',
  };
}

/**
 * Returns the currently active or selected variation from a quotation
 */
export function getQuotationActiveVariation(q: Quotation): QuotationVariation {
  if (q.variations && q.variations.length > 0) {
    if (q.selectedVariationId) {
      const match = q.variations.find((v) => v.id === q.selectedVariationId);
      if (match) return match;
    }
    return q.variations[0];
  }
  return createVariationFromQuotation(q, 'Default Option', 'var_default');
}

/**
 * Merges an active variation's fields into the root quotation (events, inclusions, payment, internal analysis)
 * guaranteeing 100% backward compatibility for PDF generation, prints, and legacy handlers.
 */
export function mergeVariationIntoQuotation(
  q: Quotation,
  v: QuotationVariation
): Quotation {
  const currentVariations = q.variations && q.variations.length > 0
    ? q.variations.map((item) => (item.id === v.id ? { ...v } : item))
    : [{ ...v }];

  // Retain transactions from either variation or root quotation so payment receipts are NEVER lost!
  const rawTx = (v.payment?.transactions && Array.isArray(v.payment.transactions) && v.payment.transactions.length > 0)
    ? v.payment.transactions
    : (q.payment?.transactions && Array.isArray(q.payment.transactions) && q.payment.transactions.length > 0)
    ? q.payment.transactions
    : [];

  const totalPaid = rawTx.reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0);
  const vGrandTotal = Number(v.payment?.grandTotal) || 0;
  const effectiveAdvance = totalPaid > 0
    ? totalPaid
    : (Number(v.payment?.advanceReceived) || Number(q.payment?.advanceReceived) || 0);
  const balance = Math.max(0, vGrandTotal - effectiveAdvance);

  let pStatus: 'unpaid' | 'partially_paid' | 'paid_in_full' =
    v.payment?.paymentStatus || q.payment?.paymentStatus || 'unpaid';
  if (effectiveAdvance >= vGrandTotal && vGrandTotal > 0) pStatus = 'paid_in_full';
  else if (effectiveAdvance > 0) pStatus = 'partially_paid';

  const mergedPayment = {
    ...(q.payment || {}),
    ...(v.payment || {}),
    paymentSchedule: v.payment?.paymentSchedule ?? (q.variations && q.variations.length > 1 ? undefined : q.payment?.paymentSchedule),
    grandTotal: vGrandTotal,
    advanceReceived: effectiveAdvance,
    balancePayable: balance,
    transactions: rawTx,
    paymentStatus: pStatus,
    clientProposedAdvance: v.payment?.clientProposedAdvance || q.payment?.clientProposedAdvance || (effectiveAdvance > 0 ? effectiveAdvance : undefined),
  };

  const variationEvents = v.events || [];
  const dynamicEventDates = formatQuotationEventsDateRange(
    variationEvents,
    q.client?.eventDates
  );

  return {
    ...q,
    client: {
      ...q.client,
      eventDates: dynamicEventDates,
    },
    hasVariations: currentVariations.length > 1,
    selectedVariationId: v.id,
    variations: currentVariations,
    packageType: v.packageType,
    events: JSON.parse(JSON.stringify(v.events || [])),
    inclusions: JSON.parse(JSON.stringify(v.inclusions || [])),
    payment: mergedPayment,
    termsAndConditions: v.termsAndConditions ? [...v.termsAndConditions] : q.termsAndConditions,
    notes: v.notes !== undefined ? v.notes : q.notes,
    additionalExpenses: v.additionalExpenses ? JSON.parse(JSON.stringify(v.additionalExpenses)) : q.additionalExpenses,
    internalAnalysis: v.internalAnalysis ? JSON.parse(JSON.stringify(v.internalAnalysis)) : q.internalAnalysis,
  };
}

/**
 * Helper to compute selling price and profit ranges for multi-variation quotations on dashboard
 */
export function getQuotationPriceRangeDisplay(q: Quotation): {
  priceDisplay: string;
  profitDisplay: string;
  hasRange: boolean;
  count: number;
} {
  if (!q.variations || q.variations.length <= 1) {
    const price = q.payment?.grandTotal || 0;
    const profit = q.internalAnalysis?.netProfit ?? calculateQuotationNetProfit(q);
    return {
      priceDisplay: formatCurrency(price),
      profitDisplay: formatCurrency(profit),
      hasRange: false,
      count: q.variations?.length || 1,
    };
  }

  // If quotation is confirmed, show the confirmed variation's exact values
  if (q.status === 'confirmed' && q.selectedVariationId) {
    const active = q.variations.find((v) => v.id === q.selectedVariationId);
    if (active) {
      const price = active.payment?.grandTotal || 0;
      const profit = active.internalAnalysis?.netProfit ?? calculateQuotationNetProfit(mergeVariationIntoQuotation(q, active));
      return {
        priceDisplay: formatCurrency(price),
        profitDisplay: formatCurrency(profit),
        hasRange: false,
        count: q.variations.length,
      };
    }
  }

  // Multiple unconfirmed options: compute range
  const prices = q.variations.map((v) => v.payment?.grandTotal || 0);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);

  const priceDisplay = minPrice === maxPrice
    ? formatCurrency(minPrice)
    : `${formatCurrency(minPrice)} - ${formatCurrency(maxPrice)}`;

  const profits = q.variations.map((v) => {
    return v.internalAnalysis?.netProfit ?? calculateQuotationNetProfit(mergeVariationIntoQuotation(q, v));
  });
  const minProfit = Math.min(...profits);
  const maxProfit = Math.max(...profits);

  const profitDisplay = minProfit === maxProfit
    ? formatCurrency(minProfit)
    : `${formatCurrency(minProfit)} - ${formatCurrency(maxProfit)}`;

  return {
    priceDisplay,
    profitDisplay,
    hasRange: minPrice !== maxPrice,
    count: q.variations.length,
  };
}

/**
 * Extract timezone-safe YYYY-MM key from a date string.
 */
export function getYearMonthKey(dateStr?: string): string {
  if (!dateStr) return '';
  const match = String(dateStr).trim().match(/^(\d{4})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}`;
  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) return '';
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * Single Source of Truth for cash received on a quotation.
 */
export function getQuotationPaidAmount(q: Quotation): number {
  if (!q) return 0;
  const txTotal = (q.payment?.transactions || []).reduce(
    (sum, t) => sum + (Number(t.amount) || 0),
    0
  );
  if (txTotal > 0) return txTotal;
  return Number(q.payment?.advanceReceived) || 0;
}

/**
 * Resolve the effective accounting date for a quotation's realized profit entry:
 * uses latest recorded payment receipt date when available, falling back to event or quotation date.
 */
export function getQuotationEffectiveLedgerDate(q: Quotation): string {
  const txDates = (q.payment?.transactions || [])
    .map((t) => (t.date ? String(t.date).split('T')[0] : ''))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  if (txDates.length > 0) {
    return txDates[txDates.length - 1];
  }
  const eventDates = getQuotationEventDates(q);
  if (eventDates.length > 0) {
    return eventDates[0];
  }
  if (q.client?.quotationDate) {
    return String(q.client.quotationDate).split('T')[0];
  }
  if (q.createdAt) {
    return String(q.createdAt).split('T')[0];
  }
  return getTodayDateString();
}

export interface StudioFinancialSummary {
  confirmedQuotations: Quotation[];
  eventProfitEntries: StudioExpense[];
  totalRealizedProfit: number;
  projectedTotalProfit: number;
  totalClientCashReceived: number;
  operatingExpenses: StudioExpense[];
  operatingExpensesTotal: number;
  teamAdvances: StudioExpense[];
  teamAdvancesTotal: number;
  totalRecordedOutflows: number;
  studioRemainingBalance: number;
  projectedRemainingBalance: number;
  netCashAfterOutflows: number;
  coverageShortfall: number;
}

/**
 * Single Source of Truth reconciling confirmed/completed quotations and studio expenses.
 * Team advances (`team_advance`) are tracked separately from operating studio overhead so crew/editing
 * payouts already deducted inside quotation internal costs are not double-deducted from profit.
 */
export function computeStudioFinancialSummary(
  quotations: Quotation[],
  expenses: StudioExpense[],
  srvs?: Service[],
  filterYearMonth?: string
): StudioFinancialSummary {
  const allConfirmed = (quotations || []).filter(
    (q) => q.status === 'confirmed' || q.status === 'completed'
  );

  const scopedQuotations = filterYearMonth
    ? allConfirmed.filter((q) => getYearMonthKey(getQuotationEffectiveLedgerDate(q)) === filterYearMonth)
    : allConfirmed;

  const scopedExpenses = filterYearMonth
    ? (expenses || []).filter((e) => getYearMonthKey(e.date) === filterYearMonth)
    : (expenses || []);

  let totalRealizedProfit = 0;
  let projectedTotalProfit = 0;
  let totalClientCashReceived = 0;
  let coverageShortfall = 0;

  const eventProfitEntries: StudioExpense[] = scopedQuotations.map((q) => {
    const breakdown = getQuotationCostBreakdown(q, srvs);
    const paid = getQuotationPaidAmount(q);
    const dateStr = getQuotationEffectiveLedgerDate(q);
    const coverageCost = breakdown.eventCoverageCost;
    const isCoverageCleared = paid >= coverageCost;
    const coverageRemaining = Math.max(0, coverageCost - paid);

    const realizedProfit = isCoverageCleared
      ? Math.min(breakdown.netProfit, paid - coverageCost)
      : 0;

    totalRealizedProfit += realizedProfit;
    projectedTotalProfit += breakdown.netProfit;
    totalClientCashReceived += paid;
    coverageShortfall += coverageRemaining;

    const statusNote = isCoverageCleared
      ? `Paid: ${formatCurrency(paid)} (Coverage Expenses: ${formatCurrency(coverageCost)} Cleared • Asal Profit: ${formatCurrency(realizedProfit)})`
      : `Paid: ${formatCurrency(paid)} (Covering Event Costs: ${formatCurrency(coverageRemaining)} left to clear shoot expenses of ${formatCurrency(coverageCost)})`;

    return {
      id: `auto-profit-${q.id}`,
      workspaceId: q.workspaceId || 'ws_user-super-admin',
      amount: realizedProfit,
      category: 'event_profit' as ExpenseCategory,
      type: 'income',
      quotationId: q.id,
      quotationNumber: q.quotationNumber,
      clientName: q.client?.name,
      date: dateStr,
      personName: q.client?.name ? `${q.client.name}` : 'Confirmed Client',
      paymentMethod: 'bank_transfer',
      description: `Event Profit: ${q.client?.name || 'Client'} (${q.quotationNumber || 'SS-2026'}) — Package: ${formatCurrency(breakdown.sellingPrice)} − Coverage Costs: ${formatCurrency(coverageCost)} • ${statusNote}`,
      reference: q.quotationNumber,
      createdAt: q.createdAt || new Date().toISOString(),
      updatedAt: q.updatedAt || new Date().toISOString(),
    };
  });

  const operatingExpenses = scopedExpenses.filter((e) => e.category !== 'team_advance');
  const teamAdvances = scopedExpenses.filter((e) => e.category === 'team_advance');

  const operatingExpensesTotal = operatingExpenses.reduce(
    (sum, e) => sum + (Number(e.amount) || 0),
    0
  );
  const teamAdvancesTotal = teamAdvances.reduce(
    (sum, e) => sum + (Number(e.amount) || 0),
    0
  );
  const totalRecordedOutflows = operatingExpensesTotal + teamAdvancesTotal;

  const studioRemainingBalance = totalRealizedProfit - operatingExpensesTotal;
  const projectedRemainingBalance = projectedTotalProfit - operatingExpensesTotal;
  const netCashAfterOutflows = totalClientCashReceived - totalRecordedOutflows;

  return {
    confirmedQuotations: scopedQuotations,
    eventProfitEntries,
    totalRealizedProfit,
    projectedTotalProfit,
    totalClientCashReceived,
    operatingExpenses,
    operatingExpensesTotal,
    teamAdvances,
    teamAdvancesTotal,
    totalRecordedOutflows,
    studioRemainingBalance,
    projectedRemainingBalance,
    netCashAfterOutflows,
    coverageShortfall,
  };
}
