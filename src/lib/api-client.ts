import { Quotation, StudioExpense } from './types';

/**
 * REST API Client for Central Production Database Operations
 * Enforces strict conditional ETag support (HTTP 304) to eliminate bandwidth & egress.
 */

const CLIENT_FETCH_TIMEOUT_MS = 15000;

async function clientFetchWithTimeout(input: RequestInfo | URL, init?: RequestInit, timeoutMs = CLIENT_FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

const quotationsCacheMap = new Map<string, { etag: string | null; data: Quotation[] }>();

export async function apiFetchQuotations(workspaceId?: string): Promise<Quotation[] | null> {
  const cacheKey = workspaceId || '__all__';
  const entry = quotationsCacheMap.get(cacheKey);
  try {
    const timestamp = Date.now();
    const url = workspaceId
      ? `/api/quotations?workspaceId=${encodeURIComponent(workspaceId)}&_t=${timestamp}`
      : `/api/quotations?_t=${timestamp}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache',
    };
    if (entry?.etag) {
      headers['If-None-Match'] = entry.etag;
    }

    const res = await clientFetchWithTimeout(url, {
      cache: 'no-cache',
      headers,
    });

    if (res.status === 304 && entry) {
      // 304 Not Modified: 0 payload bytes transferred
      return entry.data;
    }

    if (res.ok) {
      const etag = res.headers.get('ETag');
      const data = await res.json();
      if (data && Array.isArray(data.quotations)) {
        quotationsCacheMap.set(cacheKey, { etag, data: data.quotations });
        return data.quotations;
      }
    }
  } catch (e) {
    console.error('API Fetch Quotations Error:', e);
  }
  return null;
}

export async function apiFetchQuotationById(id: string): Promise<Quotation | null> {
  if (!id) return null;
  try {
    const timestamp = Date.now();
    const url = `/api/quotations/${encodeURIComponent(id)}?_t=${timestamp}`;

    const res = await fetch(url, {
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
      },
    });
    if (res.ok) {
      quotationsCacheMap.clear();
      const data = await res.json();
      if (data && data.quotation) {
        return data.quotation;
      }
    }
  } catch (e) {
    console.error('API Fetch Quotation By ID Error:', e);
  }
  return null;
}

export async function apiFetchPublicQuotationWithStatus(
  date: string,
  quotationNumber: string,
  pin: string
): Promise<{ quotation: Quotation | null; dbOffline: boolean }> {
  if (!date || !quotationNumber || !pin) return { quotation: null, dbOffline: false };
  const timestamp = Date.now();
  const url = `/api/portal/resolve?date=${encodeURIComponent(date)}&quotationNumber=${encodeURIComponent(quotationNumber)}&pin=${encodeURIComponent(pin)}&_t=${timestamp}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await clientFetchWithTimeout(url, {
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          'Pragma': 'no-cache',
        },
      });
      if (res.ok) {
        quotationsCacheMap.clear();
        const data = await res.json();
        return { quotation: (data && data.quotation) ? (data.quotation as Quotation) : null, dbOffline: false };
      }
      if (res.status === 404 || res.status === 400) {
        return { quotation: null, dbOffline: false };
      }
      // Transient 500/503 -> retry once
      if (attempt === 0) continue;
      return { quotation: null, dbOffline: true };
    } catch (e) {
      console.error('API Fetch Public Quotation Error:', e);
      if (attempt === 0) continue;
      return { quotation: null, dbOffline: true };
    }
  }
  return { quotation: null, dbOffline: true };
}

export async function apiFetchPublicQuotation(date: string, quotationNumber: string, pin: string): Promise<Quotation | null> {
  const res = await apiFetchPublicQuotationWithStatus(date, quotationNumber, pin);
  return res.quotation;
}

export async function apiSaveQuotationWithStatus(quotation: Quotation): Promise<{ quotation: Quotation; synced: boolean }> {
  try {
    const res = await clientFetchWithTimeout('/api/quotations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      },
      body: JSON.stringify(quotation),
    });
    if (res.ok) {
      quotationsCacheMap.clear();
      const data = await res.json();
      if (data && data.quotation) {
        return { quotation: data.quotation as Quotation, synced: true };
      }
    }
  } catch (e) {
    console.error('API Save Quotation Error:', e);
  }
  return { quotation, synced: false };
}

export async function apiSaveQuotation(quotation: Quotation): Promise<Quotation> {
  const res = await apiSaveQuotationWithStatus(quotation);
  return res.quotation;
}

export async function apiDeleteQuotation(id: string): Promise<boolean> {
  try {
    const res = await clientFetchWithTimeout(`/api/quotations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (res.ok) {
      quotationsCacheMap.clear();
    }
    return res.ok;
  } catch (e) {
    console.error('API Delete Quotation Error:', e);
    return false;
  }
}

import { AppSettings } from './types';

export async function apiFetchSettings(workspaceId?: string): Promise<AppSettings | null> {
  try {
    const timestamp = Date.now();
    const url = workspaceId
      ? `/api/settings?workspaceId=${encodeURIComponent(workspaceId)}&_t=${timestamp}`
      : `/api/settings?_t=${timestamp}`;
    const res = await fetch(url, {
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.bank) {
        return data as AppSettings;
      }
    }
  } catch (e) {
    console.error('API Fetch Settings Error:', e);
  }
  return null;
}

export async function apiSaveSettings(settings: AppSettings, workspaceId?: string): Promise<AppSettings> {
  try {
    const url = workspaceId ? `/api/settings?workspaceId=${encodeURIComponent(workspaceId)}` : '/api/settings';
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      },
      body: JSON.stringify({ settings, workspaceId }),
    });
    if (res.ok) {
      const data = await res.json();
      return data;
    }
  } catch (e) {
    console.error('API Save Settings Error:', e);
  }
  return settings;
}

import { Service } from './types';

export async function apiFetchServices(workspaceId?: string): Promise<Service[]> {
  try {
    const timestamp = Date.now();
    const url = workspaceId
      ? `/api/services?workspaceId=${encodeURIComponent(workspaceId)}&_t=${timestamp}`
      : `/api/services?_t=${timestamp}`;
    const res = await fetch(url, {
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        return data as Service[];
      }
    }
  } catch (e) {
    console.error('API Fetch Services Error:', e);
  }
  return [];
}

export async function apiSaveServices(services: Service[], workspaceId?: string): Promise<Service[]> {
  try {
    const url = workspaceId ? `/api/services?workspaceId=${encodeURIComponent(workspaceId)}` : '/api/services';
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      },
      body: JSON.stringify({ services, workspaceId }),
    });
    if (res.ok) {
      const data = await res.json();
      return data;
    }
  } catch (e) {
    console.error('API Save Services Error:', e);
  }
  return services;
}

import { UserAccount } from './types';

export async function apiFetchUsers(): Promise<UserAccount[] | null> {
  try {
    const timestamp = Date.now();
    const res = await clientFetchWithTimeout(`/api/users?_t=${timestamp}`, {
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.users)) {
        return data.users as UserAccount[];
      }
    }
  } catch (e) {
    console.error('API Fetch Users Error:', e);
  }
  return null;
}

export async function apiSaveUserWithStatus(user: UserAccount): Promise<{ user: UserAccount; synced: boolean }> {
  try {
    const res = await clientFetchWithTimeout('/api/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      },
      body: JSON.stringify(user),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.user) {
        return { user: data.user, synced: true };
      }
    }
  } catch (e) {
    console.error('API Save User Error:', e);
  }
  return { user, synced: false };
}

export async function apiSaveUser(user: UserAccount): Promise<UserAccount> {
  const res = await apiSaveUserWithStatus(user);
  return res.user;
}

export async function apiDeleteUser(userId: string): Promise<UserAccount[] | null> {
  try {
    const res = await clientFetchWithTimeout(`/api/users?id=${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.users)) {
        return data.users as UserAccount[];
      }
    }
  } catch (e) {
    console.error('API Delete User Error:', e);
  }
  return null;
}

import { TaskItem } from './types';

const tasksCacheMap = new Map<string, { etag: string | null; data: TaskItem[] }>();

export async function apiFetchTasks(workspaceId?: string): Promise<TaskItem[] | null> {
  const cacheKey = workspaceId || '__all__';
  const entry = tasksCacheMap.get(cacheKey);
  try {
    const timestamp = Date.now();
    const url = workspaceId
      ? `/api/tasks?workspaceId=${encodeURIComponent(workspaceId)}&_t=${timestamp}`
      : `/api/tasks?_t=${timestamp}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (entry?.etag) {
      headers['If-None-Match'] = entry.etag;
    }

    const res = await clientFetchWithTimeout(url, {
      cache: 'no-cache',
      headers,
    });

    if (res.status === 304 && entry) {
      return entry.data;
    }

    if (res.ok) {
      const etag = res.headers.get('ETag');
      const data = await res.json();
      if (data && Array.isArray(data.tasks)) {
        tasksCacheMap.set(cacheKey, { etag, data: data.tasks });
        return data.tasks as TaskItem[];
      }
    }
  } catch (e) {
    console.error('API Fetch Tasks Error:', e);
  }
  return null;
}

export async function apiSaveTask(task: TaskItem): Promise<TaskItem> {
  try {
    const res = await clientFetchWithTimeout('/api/tasks', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      },
      body: JSON.stringify(task),
    });
    if (res.ok) {
      tasksCacheMap.clear();
      const data = await res.json();
      if (data && data.task) {
        return data.task;
      }
    }
  } catch (e) {
    console.error('API Save Task Error:', e);
  }
  return task;
}

export async function apiDeleteTask(id: string): Promise<boolean> {
  try {
    const res = await clientFetchWithTimeout(`/api/tasks?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (res.ok) {
      tasksCacheMap.clear();
    }
    return res.ok;
  } catch (e) {
    console.error('API Delete Task Error:', e);
    return false;
  }
}

// ----------------------------------------------------
// Studio Expenses & Team Advances API
// ----------------------------------------------------

const expensesCacheMap = new Map<string, { etag: string | null; data: StudioExpense[] }>();

export async function apiFetchExpenses(workspaceId?: string): Promise<StudioExpense[] | null> {
  const cacheKey = workspaceId || '__all__';
  try {
    const timestamp = Date.now();
    const url = workspaceId
      ? `/api/expenses?workspaceId=${encodeURIComponent(workspaceId)}&_t=${timestamp}`
      : `/api/expenses?_t=${timestamp}`;

    const res = await clientFetchWithTimeout(url, {
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      },
    });

    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.expenses)) {
        expensesCacheMap.set(cacheKey, { etag: null, data: data.expenses });
        return data.expenses as StudioExpense[];
      }
    }
  } catch (e) {
    console.error('API Fetch Expenses Error:', e);
  }
  return null;
}

export async function apiSaveExpenseWithStatus(expense: StudioExpense): Promise<{ expense: StudioExpense; synced: boolean; expenses: StudioExpense[] | null }> {
  try {
    const res = await clientFetchWithTimeout('/api/expenses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      },
      body: JSON.stringify(expense),
    });
    if (res.ok) {
      expensesCacheMap.clear();
      const data = await res.json();
      const list = data && Array.isArray(data.expenses) ? (data.expenses as StudioExpense[]) : null;
      if (data && data.expense) {
        return { expense: data.expense as StudioExpense, synced: true, expenses: list };
      }
      return { expense, synced: true, expenses: list };
    }
  } catch (e) {
    console.error('API Save Expense Error:', e);
  }
  return { expense, synced: false, expenses: null };
}

export async function apiSaveExpense(expense: StudioExpense): Promise<StudioExpense> {
  const res = await apiSaveExpenseWithStatus(expense);
  return res.expense;
}

export function clearApiClientCaches(): void {
  quotationsCacheMap.clear();
  tasksCacheMap.clear();
  expensesCacheMap.clear();
}

export async function apiDeleteExpenseWithStatus(id: string, workspaceId?: string): Promise<{ synced: boolean; expenses: StudioExpense[] | null }> {
  try {
    expensesCacheMap.clear();
    const url = workspaceId
      ? `/api/expenses?id=${encodeURIComponent(id)}&workspaceId=${encodeURIComponent(workspaceId)}&_t=${Date.now()}`
      : `/api/expenses?id=${encodeURIComponent(id)}&_t=${Date.now()}`;
    const res = await clientFetchWithTimeout(url, {
      method: 'DELETE',
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (res.ok) {
      expensesCacheMap.clear();
      const data = await res.json().catch(() => null);
      const list = data && Array.isArray(data.expenses) ? (data.expenses as StudioExpense[]) : null;
      return { synced: true, expenses: list };
    }
  } catch (e) {
    console.error('API Delete Expense Error:', e);
  }
  return { synced: false, expenses: null };
}

export async function apiDeleteExpense(id: string, workspaceId?: string): Promise<boolean> {
  const res = await apiDeleteExpenseWithStatus(id, workspaceId);
  return res.synced;
}
