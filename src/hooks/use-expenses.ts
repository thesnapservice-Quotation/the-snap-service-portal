'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { StudioExpense, ExpenseCategory } from '@/lib/types';
import { storage } from '@/lib/storage';
import { apiFetchExpenses, apiSaveExpenseWithStatus, apiDeleteExpense, clearApiClientCaches } from '@/lib/api-client';
import { useAuth } from './use-auth';
import { generateSecureId } from '@/lib/crypto';

function getWorkspaceLocalExpenses(workspaceId: string): StudioExpense[] {
  const targetWs = storage.resolveWorkspaceKey(workspaceId);
  return storage.getExpenses().filter((e) => {
    const eWs = e.workspaceId ? storage.resolveWorkspaceKey(e.workspaceId) : 'ws_user-super-admin';
    return eWs === targetWs;
  });
}

export function useExpenses() {
  const { currentUser } = useAuth();
  const activeWorkspace = currentUser?.workspaceId || (currentUser?.id ? `ws_${currentUser.id}` : 'ws_user-super-admin');

  const [expenses, setExpenses] = useState<StudioExpense[]>(() => {
    if (typeof window === 'undefined') return [];
    const u = storage.getCurrentUser();
    const initWs = u?.workspaceId || (u?.id ? `ws_${u.id}` : 'ws_user-super-admin');
    return getWorkspaceLocalExpenses(initWs);
  });
  const [loading, setLoading] = useState(true);
  const [syncWarning, setSyncWarning] = useState('');
  const isInitialMount = useRef(true);

  // Load from cloud as authoritative; fallback to local storage only if offline/error
  const refreshExpenses = useCallback(async (isSilent = false) => {
    if (!isSilent && isInitialMount.current) {
      setLoading(true);
    }
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setExpenses(getWorkspaceLocalExpenses(activeWorkspace));
        return;
      }

      const cloud = await apiFetchExpenses(activeWorkspace);
      if (Array.isArray(cloud)) {
        storage.setWorkspaceExpenses(activeWorkspace, cloud);
        setExpenses(cloud);
      } else {
        setExpenses(getWorkspaceLocalExpenses(activeWorkspace));
      }
    } catch (e) {
      console.error('Error refreshing expenses:', e);
      setExpenses(getWorkspaceLocalExpenses(activeWorkspace));
    } finally {
      isInitialMount.current = false;
      setLoading(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    refreshExpenses(false);

    const handleLocalUpdate = () => {
      refreshExpenses(true);
    };

    const handleUserSwitch = () => {
      clearApiClientCaches();
      refreshExpenses(false);
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshExpenses(true);
      }
    };

    window.addEventListener('snap_expenses_updated', handleLocalUpdate);
    window.addEventListener('storage', handleLocalUpdate);
    window.addEventListener('snap_user_switched', handleUserSwitch);
    window.addEventListener('focus', handleLocalUpdate);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('snap_expenses_updated', handleLocalUpdate);
      window.removeEventListener('storage', handleLocalUpdate);
      window.removeEventListener('snap_user_switched', handleUserSwitch);
      window.removeEventListener('focus', handleLocalUpdate);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refreshExpenses]);

  // Create new expense or team advance
  const addExpense = useCallback(
    async (payload: Omit<StudioExpense, 'id' | 'createdAt' | 'updatedAt' | 'workspaceId'>) => {
      const newExpense: StudioExpense = {
        ...payload,
        id: `exp-${Date.now()}-${generateSecureId().slice(0, 6)}`,
        workspaceId: activeWorkspace,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. Optimistic Local Save
      storage.saveExpense(newExpense);
      setExpenses((prev) => [newExpense, ...prev.filter((e) => e.id !== newExpense.id)]);

      // 2. Cloud Save
      const { synced } = await apiSaveExpenseWithStatus(newExpense);
      if (synced) {
        setSyncWarning('');
      } else {
        setSyncWarning('Saved on this device only — cloud database sync failed. Check your connection and refresh/resave.');
      }

      return newExpense;
    },
    [activeWorkspace]
  );

  // Update existing expense
  const updateExpense = useCallback(
    async (expense: StudioExpense) => {
      const updated = {
        ...expense,
        workspaceId: expense.workspaceId || activeWorkspace,
        updatedAt: new Date().toISOString(),
      };

      storage.saveExpense(updated);
      setExpenses((prev) =>
        prev.map((e) => (e.id === updated.id ? updated : e))
      );

      const { synced } = await apiSaveExpenseWithStatus(updated);
      if (synced) {
        setSyncWarning('');
      } else {
        setSyncWarning('Updated on this device only — cloud database sync failed.');
      }

      return updated;
    },
    [activeWorkspace]
  );

  // Delete expense
  const deleteExpense = useCallback(
    async (id: string) => {
      storage.deleteExpense(id);
      setExpenses((prev) => prev.filter((e) => e.id !== id));

      const synced = await apiDeleteExpense(id, activeWorkspace);
      if (synced) {
        setSyncWarning('');
      } else {
        setSyncWarning('Deleted locally only — cloud delete failed. Please check connection.');
      }

      return synced;
    },
    [activeWorkspace]
  );

  // Computed Summaries
  const totalExpenses = useMemo(() => {
    return expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  }, [expenses]);

  const totalTeamAdvances = useMemo(() => {
    return expenses
      .filter((e) => e.category === 'team_advance')
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  }, [expenses]);

  const expensesByPerson = useMemo(() => {
    const map: Record<string, { personName: string; total: number; count: number; expenses: StudioExpense[] }> = {};

    expenses.forEach((e) => {
      const name = (e.personName || '').trim();
      if (!name) return;
      const key = name.toLowerCase();

      if (!map[key]) {
        map[key] = {
          personName: name,
          total: 0,
          count: 0,
          expenses: [],
        };
      }

      map[key].total += Number(e.amount) || 0;
      map[key].count += 1;
      map[key].expenses.push(e);
    });

    return map;
  }, [expenses]);

  const expensesByCategory = useMemo(() => {
    const map: Partial<Record<ExpenseCategory, number>> = {};
    expenses.forEach((e) => {
      const cat = e.category || 'other';
      map[cat] = (map[cat] || 0) + (Number(e.amount) || 0);
    });
    return map;
  }, [expenses]);

  return {
    expenses,
    loading,
    syncWarning,
    clearSyncWarning: () => setSyncWarning(''),
    addExpense,
    updateExpense,
    deleteExpense,
    totalExpenses,
    totalTeamAdvances,
    expensesByPerson,
    expensesByCategory,
    refreshExpenses,
  };
}
