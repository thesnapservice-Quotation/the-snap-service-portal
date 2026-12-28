'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { StudioExpense, ExpenseCategory } from '@/lib/types';
import { storage, reconcilePostMigrationItems, buildRecoverySyncToken } from '@/lib/storage';
import { apiFetchExpenses, apiSaveExpenseWithStatus, apiDeleteExpenseWithStatus, clearApiClientCaches } from '@/lib/api-client';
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
  const mutatingCountRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const lastFetchAtRef = useRef(0);
  const isRecoveringRef = useRef(false);
  const mutationQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  // Enqueue expense mutations strictly in sequence so rapid delete/save clicks never race
  const enqueueMutation = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    mutatingCountRef.current += 1;
    const next = mutationQueueRef.current.then(fn, fn);
    mutationQueueRef.current = next.then(
      () => undefined,
      () => undefined
    );
    return next.finally(() => {
      mutatingCountRef.current = Math.max(0, mutatingCountRef.current - 1);
    });
  }, []);

  // Load from cloud as authoritative; skip during active mutations so optimistic UI never flickers
  const refreshExpenses = useCallback(async (isSilent = false) => {
    if (mutatingCountRef.current > 0) return;

    const reqSeq = ++refreshSeqRef.current;
    if (!isSilent && isInitialMount.current) {
      setLoading(true);
    }
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (mutatingCountRef.current === 0 && reqSeq === refreshSeqRef.current) {
          setExpenses(getWorkspaceLocalExpenses(activeWorkspace));
        }
        return;
      }

      const cloud = await apiFetchExpenses(activeWorkspace);
      // Abort if a mutation started or a newer refresh superseded this fetch
      if (mutatingCountRef.current > 0 || reqSeq !== refreshSeqRef.current) return;

      if (Array.isArray(cloud)) {
        storage.ensurePreMigrationBackup();
        const deletedIds = storage.getDeletedExpenseIds();
        const filteredCloud = deletedIds.size > 0
          ? cloud.filter((e) => !e.id || !deletedIds.has(e.id.trim().toLowerCase()))
          : cloud;
        const localWs = getWorkspaceLocalExpenses(activeWorkspace);
        const syncedSaveKeys = storage.getRecoveredSyncKeys('zlgbd_exp_save');
        const { merged, toRecover } = reconcilePostMigrationItems({
          cloudItems: filteredCloud,
          localItems: localWs,
          deletedIds,
          syncedKeys: syncedSaveKeys,
        });
        storage.setWorkspaceExpenses(activeWorkspace, merged, true);
        setExpenses(merged);

        const syncedDelKeys = storage.getRecoveredSyncKeys('zlgbd_exp_del');
        const pendingDeletes = deletedIds.size > 0
          ? cloud.filter((e) => e.id && deletedIds.has(e.id.trim().toLowerCase()) && !syncedDelKeys.has(e.id.trim().toLowerCase()))
          : [];

        if ((toRecover.length > 0 || pendingDeletes.length > 0) && !isRecoveringRef.current) {
          isRecoveringRef.current = true;
          enqueueMutation(async () => {
            try {
              for (const exp of pendingDeletes) {
                const res = await apiDeleteExpenseWithStatus(exp.id, activeWorkspace);
                if (res.synced) {
                  storage.markRecoveredSyncKey('zlgbd_exp_del', exp.id.trim().toLowerCase());
                }
              }
              for (const exp of toRecover) {
                const tokenBefore = buildRecoverySyncToken(exp);
                const res = await apiSaveExpenseWithStatus(exp);
                if (res.synced) {
                  storage.markRecoveredSyncKey('zlgbd_exp_save', tokenBefore);
                  storage.markRecoveredSyncKey('zlgbd_exp_save', buildRecoverySyncToken(res.expense));
                }
              }
            } finally {
              isRecoveringRef.current = false;
            }
          });
        }
      } else {
        setExpenses(getWorkspaceLocalExpenses(activeWorkspace));
      }
    } catch (e) {
      console.error('Error refreshing expenses:', e);
      if (mutatingCountRef.current === 0 && reqSeq === refreshSeqRef.current) {
        setExpenses(getWorkspaceLocalExpenses(activeWorkspace));
      }
    } finally {
      lastFetchAtRef.current = Date.now();
      isInitialMount.current = false;
      setLoading(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    refreshExpenses(false);

    const handleLocalUpdate = () => {
      if (mutatingCountRef.current > 0) return;
      refreshExpenses(true);
    };

    const handleStorageEvent = (e: StorageEvent) => {
      if (e.key && e.key !== 'snap_service_expenses_v1' && e.key !== 'snap_service_current_user') return;
      if (mutatingCountRef.current > 0) return;
      refreshExpenses(true);
    };

    const handleUserSwitch = () => {
      clearApiClientCaches();
      refreshExpenses(false);
    };

    const handleFocusRefresh = () => {
      if (mutatingCountRef.current > 0) return;
      if (Date.now() - lastFetchAtRef.current < 45000) return;
      refreshExpenses(true);
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        handleFocusRefresh();
      }
    };

    window.addEventListener('snap_expenses_updated', handleLocalUpdate);
    window.addEventListener('storage', handleStorageEvent);
    window.addEventListener('snap_user_switched', handleUserSwitch);
    window.addEventListener('focus', handleFocusRefresh);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('snap_expenses_updated', handleLocalUpdate);
      window.removeEventListener('storage', handleStorageEvent);
      window.removeEventListener('snap_user_switched', handleUserSwitch);
      window.removeEventListener('focus', handleFocusRefresh);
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

      // 1. Optimistic Local Save (silent so hook does not trigger premature GET)
      storage.saveExpense(newExpense, true);
      setExpenses((prev) => [newExpense, ...prev.filter((e) => e.id !== newExpense.id)]);

      // 2. Serialized Cloud Save
      await enqueueMutation(async () => {
        const { synced, expenses: cloudList } = await apiSaveExpenseWithStatus(newExpense);
        if (synced) {
          setSyncWarning('');
          if (cloudList && mutatingCountRef.current <= 1) {
            const deletedIds = storage.getDeletedExpenseIds();
            const clean = deletedIds.size > 0
              ? cloudList.filter((e) => !e.id || !deletedIds.has(e.id.trim().toLowerCase()))
              : cloudList;
            storage.setWorkspaceExpenses(activeWorkspace, clean, true);
            setExpenses(clean);
          }
        } else {
          setSyncWarning('Saved on this device only — cloud database sync failed. Check your connection and refresh/resave.');
        }
      });

      return newExpense;
    },
    [activeWorkspace, enqueueMutation]
  );

  // Update existing expense
  const updateExpense = useCallback(
    async (expense: StudioExpense) => {
      const updated = {
        ...expense,
        workspaceId: expense.workspaceId || activeWorkspace,
        updatedAt: new Date().toISOString(),
      };

      storage.saveExpense(updated, true);
      setExpenses((prev) =>
        prev.map((e) => (e.id === updated.id ? updated : e))
      );

      await enqueueMutation(async () => {
        const { synced, expenses: cloudList } = await apiSaveExpenseWithStatus(updated);
        if (synced) {
          setSyncWarning('');
          if (cloudList && mutatingCountRef.current <= 1) {
            const deletedIds = storage.getDeletedExpenseIds();
            const clean = deletedIds.size > 0
              ? cloudList.filter((e) => !e.id || !deletedIds.has(e.id.trim().toLowerCase()))
              : cloudList;
            storage.setWorkspaceExpenses(activeWorkspace, clean, true);
            setExpenses(clean);
          }
        } else {
          setSyncWarning('Updated on this device only — cloud database sync failed.');
        }
      });

      return updated;
    },
    [activeWorkspace, enqueueMutation]
  );

  // Delete expense (tombstoned + serialized so clicking delete never flickers back)
  const deleteExpense = useCallback(
    async (id: string) => {
      storage.deleteExpense(id, true);
      setExpenses((prev) => prev.filter((e) => e.id !== id));

      const synced = await enqueueMutation(async () => {
        const res = await apiDeleteExpenseWithStatus(id, activeWorkspace);
        if (res.synced) {
          setSyncWarning('');
          // Authoritatively clear tombstone once cloud confirmed deletion and apply remaining list if queue drained
          if (res.expenses && mutatingCountRef.current <= 1) {
            const deletedIds = storage.getDeletedExpenseIds();
            const clean = res.expenses.filter(
              (e) => e.id !== id && (!e.id || !deletedIds.has(e.id.trim().toLowerCase()))
            );
            storage.setWorkspaceExpenses(activeWorkspace, clean, true);
            setExpenses(clean);
          }
        } else {
          setSyncWarning('Deleted locally only — cloud delete failed. Please check connection.');
        }
        return res.synced;
      });

      return synced;
    },
    [activeWorkspace, enqueueMutation]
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
