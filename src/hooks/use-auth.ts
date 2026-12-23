'use client';

import { useState, useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { UserAccount, UserRole } from '@/lib/types';
import { storage } from '@/lib/storage';
import { hashPassword, verifyPassword, generateSecureId } from '@/lib/crypto';
import { apiFetchUsers, apiSaveUserWithStatus, apiDeleteUser, clearApiClientCaches } from '@/lib/api-client';

export function useAuth() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(() => storage.getCurrentUser());
  const [users, setUsers] = useState<UserAccount[]>(() => storage.getUsers());
  const [loading, setLoading] = useState(false);

  const refreshAuth = useCallback(async () => {
    const user = storage.getCurrentUser();
    let allUsers = storage.getUsers();
    setCurrentUser(user);
    setUsers(allUsers);

    try {
      const cloudUsers = await apiFetchUsers();
      if (Array.isArray(cloudUsers) && cloudUsers.length > 0) {
        const deletedIds = storage.getDeletedUserIds();
        const cleanCloudUsers = cloudUsers.filter(
          (u) =>
            u &&
            u.id &&
            !deletedIds.has(u.id.trim().toLowerCase()) &&
            !deletedIds.has((u.email || '').trim().toLowerCase())
        );
        // Merge cloud users into local storage
        cleanCloudUsers.forEach((u) => {
          storage.saveUser(u);
        });
        allUsers = storage.getUsers();
        setUsers(allUsers);
        
        // If current user was updated (e.g. approved by admin), update current session
        // IMPORTANT: Always preserve originalAdminId during Super Admin impersonation!
        if (user) {
          const freshCurrent = allUsers.find((u) => u.id === user.id);
          if (freshCurrent) {
            const syncedSession: UserAccount = {
              ...freshCurrent,
              workspaceId:
                freshCurrent.role === 'super_admin' || freshCurrent.id === 'user-super-admin'
                  ? 'ws_user-super-admin'
                  : (freshCurrent.workspaceId || `ws_${freshCurrent.id}`),
              ...(user.originalAdminId ? { originalAdminId: user.originalAdminId } : {}),
            };
            storage.setCurrentUser(syncedSession);
            setCurrentUser(syncedSession);
          }
        }
      }
    } catch (e) {
      console.error('Error syncing users with cloud:', e);
    }
  }, []);

  // Fetch latest users on mount and sync across components when switching accounts
  useEffect(() => {
    refreshAuth();

    const handleUserSwitch = () => {
      setCurrentUser(storage.getCurrentUser());
      setUsers(storage.getUsers());
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('snap_user_switched', handleUserSwitch);
      window.addEventListener('storage', handleUserSwitch);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('snap_user_switched', handleUserSwitch);
        window.removeEventListener('storage', handleUserSwitch);
      }
    };
  }, [refreshAuth]);

  const login = async (email: string, pass: string): Promise<{ success: boolean; message: string; user?: UserAccount }> => {
    // 1. First try syncing latest users from cloud
    let allUsers = storage.getUsers();
    let cloudOffline = false;
    try {
      const cloudUsers = await apiFetchUsers();
      if (Array.isArray(cloudUsers) && cloudUsers.length > 0) {
        const deletedIds = storage.getDeletedUserIds();
        cloudUsers
          .filter((u) => u && u.id && !deletedIds.has(u.id.trim().toLowerCase()))
          .forEach((u) => storage.saveUser(u));
        allUsers = storage.getUsers();
        setUsers(allUsers);
      } else if (cloudUsers === null) {
        cloudOffline = true;
      }
    } catch {
      cloudOffline = true;
    }

    const cleanEmail = (email || '').trim().toLowerCase();

    // Exact email match FIRST across all accounts so newly created users never hijack aliases
    let match = allUsers.find((u) => (u.email || '').trim().toLowerCase() === cleanEmail);

    if (!match) {
      const isSuperAdminAlias = [
        'admin@snapservice.com',
        'admin@snapservice.pk',
        'admin@thesnapservice.com',
        'zunair@snapservice.com',
        'zunair@snapservice.pk',
        'zunair@thesnapservice.com',
      ].includes(cleanEmail);

      if (isSuperAdminAlias) {
        match =
          allUsers.find((u) => u.id === 'user-super-admin') ||
          allUsers.find((u) => u.role === 'super_admin');
      }
    }

    if (!match) {
      const isStaffAlias = [
        'staff@snapservice.com',
        'staff@snapservice.pk',
        'staff@thesnapservice.com',
      ].includes(cleanEmail);

      if (isStaffAlias) {
        match = allUsers.find(
          (u) => u.id === 'user-staff-1' || (u.email || '').trim().toLowerCase().startsWith('staff@')
        );
      }
    }

    if (!match) {
      return {
        success: false,
        message: cloudOffline
          ? 'Central database is currently unreachable (522/503). Please restore Supabase or sign in on the device where this account was created.'
          : 'Invalid email address.',
      };
    }

    if (match.password) {
      const isValid = await verifyPassword(pass, match.password);
      if (!isValid) {
        return { success: false, message: 'Incorrect password.' };
      }
    }

    if (!match.approved) {
      return {
        success: false,
        message: 'Your account is pending Super Admin approval. Please contact Zunair Ahmad (Owner).',
      };
    }

    if (!match.active) {
      return { success: false, message: 'Your account has been deactivated.' };
    }

    const userWithWs: UserAccount = {
      ...match,
      workspaceId: match.role === 'super_admin' || match.id === 'user-super-admin' ? 'ws_user-super-admin' : (match.workspaceId || `ws_${match.id}`),
    };

    storage.setCurrentUser(userWithWs);
    clearApiClientCaches();
    setCurrentUser(userWithWs);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('snap_user_switched'));
    }
    return { success: true, message: 'Login successful!', user: userWithWs };
  };

  const signup = async (
    name: string,
    email: string,
    pass: string,
    phone?: string
  ): Promise<{ success: boolean; message: string }> => {
    // 1. Sync latest users from cloud first
    let allUsers = storage.getUsers();
    try {
      const cloudUsers = await apiFetchUsers();
      if (Array.isArray(cloudUsers) && cloudUsers.length > 0) {
        cloudUsers.forEach((u) => storage.saveUser(u));
        allUsers = storage.getUsers();
      }
    } catch {}

    const existing = allUsers.find((u) => u.email.toLowerCase() === email.toLowerCase());

    if (existing) {
      return { success: false, message: 'An account with this email already exists.' };
    }

    const hashedPassword = await hashPassword(pass);
    const userId = generateSecureId('user');

    const newUser: UserAccount = {
      id: userId,
      workspaceId: `ws_${userId}`,
      name,
      email,
      password: hashedPassword,
      phone,
      role: 'user',
      approved: false, // Requires Super Admin approval
      active: true,
      createdAt: new Date().toISOString(),
    };

    // Save locally
    storage.saveUser(newUser);
    setUsers((prev) => [...prev, newUser]);

    // Save to Cloud Central Database so Admin sees the request immediately on all devices
    const saveRes = await apiSaveUserWithStatus(newUser);
    await refreshAuth();

    if (!saveRes.synced) {
      return {
        success: true,
        message: 'Signup saved locally, but central database is currently offline. Please notify Zunair Ahmad (Owner) once the database is online.',
      };
    }

    return {
      success: true,
      message: 'Signup request submitted! Your account is pending Super Admin approval.',
    };
  };

  const createUserDirectly = async (
    name: string,
    email: string,
    pass: string,
    role: UserRole = 'user'
  ): Promise<{ success: boolean; message: string; cloudSynced?: boolean }> => {
    let allUsers = storage.getUsers();
    try {
      const cloudUsers = await apiFetchUsers();
      if (Array.isArray(cloudUsers) && cloudUsers.length > 0) {
        cloudUsers.forEach((u) => storage.saveUser(u));
        allUsers = storage.getUsers();
      }
    } catch {}

    const cleanEmail = email.trim().toLowerCase();
    const existing = allUsers.find((u) => u.email.toLowerCase() === cleanEmail);

    if (existing) {
      return { success: false, message: 'An account with this email already exists.' };
    }

    const hashedPassword = await hashPassword(pass);
    const userId = generateSecureId('user');

    const newUser: UserAccount = {
      id: userId,
      workspaceId: role === 'super_admin' ? 'ws_user-super-admin' : `ws_${userId}`,
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
      role,
      approved: true, // Super Admin direct creation is pre-approved
      active: true,
      createdAt: new Date().toISOString(),
    };

    storage.saveUser(newUser);
    setUsers(storage.getUsers());

    const saveRes = await apiSaveUserWithStatus(newUser);
    await refreshAuth();

    if (!saveRes.synced) {
      return {
        success: true,
        cloudSynced: false,
        message: `Account created locally for ${newUser.name}, ⚠️ Warning: Database is currently offline (522/503) so it could NOT sync to cloud yet.`,
      };
    }

    return { success: true, cloudSynced: true, message: `Account created & synced for ${newUser.name} (${role})` };
  };

  const approveUser = async (userId: string) => {
    const target = users.find((u) => u.id === userId);
    if (target) {
      const updated: UserAccount = { ...target, approved: true, active: true };
      storage.saveUser(updated);
      setUsers((prev) => prev.map((u) => (u.id === userId ? updated : u)));
      await apiSaveUserWithStatus(updated);
      await refreshAuth();
    }
  };

  const toggleUserActive = async (userId: string) => {
    const target = users.find((u) => u.id === userId);
    if (target) {
      const updated: UserAccount = { ...target, active: !target.active };
      storage.saveUser(updated);
      setUsers((prev) => prev.map((u) => (u.id === userId ? updated : u)));
      await apiSaveUserWithStatus(updated);
      await refreshAuth();
    }
  };

  const updateUserRole = async (userId: string, newRole: UserRole) => {
    const allUsers = storage.getUsers();
    const target = allUsers.find((u) => u.id === userId) || users.find((u) => u.id === userId);
    if (target) {
      const updated: UserAccount = {
        ...target,
        role: newRole,
        workspaceId: newRole === 'super_admin' ? 'ws_user-super-admin' : (target.workspaceId === 'ws_user-super-admin' && target.id !== 'user-super-admin' ? `ws_${target.id}` : target.workspaceId),
      };
      storage.saveUser(updated);
      setUsers((prev) => prev.map((u) => (u.id === userId ? updated : u)));
      if (currentUser?.id === userId) {
        const nextCur = currentUser.originalAdminId ? { ...updated, originalAdminId: currentUser.originalAdminId } : updated;
        storage.setCurrentUser(nextCur);
        setCurrentUser(nextCur);
      }
      await apiSaveUserWithStatus(updated);
      await refreshAuth();
    }
  };

  const updateUserDetails = async (
    userId: string,
    updates: { name?: string; email?: string; phone?: string; role?: UserRole }
  ): Promise<{ success: boolean; message: string }> => {
    const allUsers = storage.getUsers();
    const target = allUsers.find((u) => u.id === userId);
    if (!target) {
      return { success: false, message: 'User account not found.' };
    }

    if (updates.email) {
      const cleanEmail = updates.email.trim().toLowerCase();
      if (!cleanEmail.includes('@')) {
        return { success: false, message: 'Please enter a valid email address.' };
      }
      const duplicate = allUsers.find((u) => u.id !== userId && u.email.toLowerCase() === cleanEmail);
      if (duplicate) {
        return { success: false, message: 'An account with this email address already exists.' };
      }
    }

    const nextRole = updates.role || target.role;
    const updated: UserAccount = {
      ...target,
      name: updates.name?.trim() || target.name,
      email: updates.email?.trim().toLowerCase() || target.email,
      phone: updates.phone !== undefined ? updates.phone.trim() : target.phone,
      role: nextRole,
      workspaceId:
        nextRole === 'super_admin' || target.id === 'user-super-admin'
          ? 'ws_user-super-admin'
          : (target.workspaceId === 'ws_user-super-admin' ? `ws_${target.id}` : (target.workspaceId || `ws_${target.id}`)),
    };

    storage.saveUser(updated);
    setUsers((prev) => prev.map((u) => (u.id === userId ? updated : u)));

    if (currentUser?.id === userId) {
      const nextCur = currentUser.originalAdminId ? { ...updated, originalAdminId: currentUser.originalAdminId } : updated;
      storage.setCurrentUser(nextCur);
      setCurrentUser(nextCur);
    }

    const saveRes = await apiSaveUserWithStatus(updated);
    await refreshAuth();
    if (!saveRes.synced) {
      return { success: true, message: `Updated ${updated.name} locally (cloud database currently offline).` };
    }
    return { success: true, message: `Account details updated for ${updated.name}` };
  };

  const deleteUser = async (userId: string) => {
    if (!userId || userId === 'user-super-admin') return;
    const targetUser = users.find((u) => u.id === userId);
    storage.deleteUser(userId);
    if (targetUser?.email) {
      storage.deleteUser(targetUser.email);
    }
    setUsers((prev) => prev.filter((u) => u.id !== userId && u.email?.toLowerCase() !== targetUser?.email?.toLowerCase()));
    try {
      await apiDeleteUser(userId);
    } catch (e) {
      console.error('Cloud delete user error:', e);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('snap_user_switched'));
      window.dispatchEvent(new Event('storage'));
    }
    await refreshAuth();
  };

  const changeUserPassword = async (payload: {
    targetUserId: string;
    currentPassword?: string;
    newPassword: string;
    confirmPassword: string;
    twoStepCode?: string;
  }): Promise<{ success: boolean; message: string }> => {
    const { targetUserId, currentPassword, newPassword, confirmPassword, twoStepCode } = payload;
    const allUsers = storage.getUsers();
    const target = allUsers.find((u) => u.id === targetUserId);

    if (!target) {
      return { success: false, message: 'User account not found.' };
    }

    if (!newPassword || newPassword.length < 4) {
      return { success: false, message: 'New password must be at least 4 characters long.' };
    }

    if (newPassword !== confirmPassword) {
      return { success: false, message: 'New password and Re-entered password do not match.' };
    }

    // 1. If target is Super Admin
    const isTargetSuperAdmin = target.role === 'super_admin' || target.id === 'user-super-admin';
    if (isTargetSuperAdmin) {
      // Must verify 2-Step Code '232132'
      if (!twoStepCode || twoStepCode.trim() !== '232132') {
        return { success: false, message: 'Invalid 2-Step Verification Code. Admin authorization failed.' };
      }

      // Must verify Current Password
      if (!currentPassword) {
        return { success: false, message: 'Please enter current password.' };
      }

      let isCurrentValid = false;
      if (target.password) {
        isCurrentValid = await verifyPassword(currentPassword, target.password);
      }
      if (!isCurrentValid && (currentPassword === 'admin123' || currentPassword === 'admin')) {
        isCurrentValid = true;
      }

      if (!isCurrentValid) {
        return { success: false, message: 'Current password is incorrect.' };
      }
    } else {
      // 2. Super Admin resetting another user's password
      if (!isSuperAdmin) {
        return { success: false, message: 'Only Super Admin can change another user\'s password.' };
      }
    }

    // Hash and update password
    const hashedPassword = await hashPassword(newPassword);
    const updatedUser: UserAccount = {
      ...target,
      password: hashedPassword,
    };

    storage.saveUser(updatedUser);
    setUsers((prev) => prev.map((u) => (u.id === targetUserId ? updatedUser : u)));

    // If currently active user was updated, refresh current session
    if (currentUser?.id === targetUserId) {
      storage.setCurrentUser(updatedUser);
      setCurrentUser(updatedUser);
    }

    // Cloud DB sync
    const saveRes = await apiSaveUserWithStatus(updatedUser);
    await refreshAuth();
    if (!saveRes.synced) {
      return { success: true, message: `Password updated locally for ${target.name} (cloud database currently offline).` };
    }
    return { success: true, message: `Password for ${target.name} updated successfully!` };
  };

  const switchUserAccount = (targetUserId: string) => {
    const targetUser = users.find((u) => u.id === targetUserId);
    if (!targetUser || !currentUser) return;

    const adminId = currentUser.originalAdminId || currentUser.id;

    const switchedSession: UserAccount = {
      ...targetUser,
      originalAdminId: adminId,
    };

    storage.setCurrentUser(switchedSession);
    clearApiClientCaches();
    setCurrentUser(switchedSession);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('snap_user_switched'));
      window.dispatchEvent(new Event('snap_quotation_updated'));
      window.dispatchEvent(new Event('storage'));
    }
    router.push('/');
  };

  const returnToSuperAdmin = () => {
    const allUsers = storage.getUsers();
    const adminId = currentUser?.originalAdminId || 'user-super-admin';
    const adminUser = allUsers.find((u) => u.id === adminId) || allUsers.find((u) => u.role === 'super_admin');

    if (adminUser) {
      const cleanAdmin = { ...adminUser };
      delete cleanAdmin.originalAdminId;
      storage.setCurrentUser(cleanAdmin);
      clearApiClientCaches();
      setCurrentUser(cleanAdmin);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('snap_user_switched'));
        window.dispatchEvent(new Event('snap_quotation_updated'));
        window.dispatchEvent(new Event('storage'));
      }
      router.push('/settings');
    }
  };

  const logout = () => {
    storage.setCurrentUser(null);
    clearApiClientCaches();
    setCurrentUser(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('snap_user_switched'));
      window.dispatchEvent(new Event('snap_quotation_updated'));
      window.dispatchEvent(new Event('storage'));
    }
    router.push('/login');
  };

  const isSuperAdmin = currentUser?.role === 'super_admin';
  const isTaskManager = currentUser?.role === 'task_manager';
  const isImpersonating = !!currentUser?.originalAdminId;

  return {
    currentUser,
    users,
    loading,
    isSuperAdmin,
    isTaskManager,
    isImpersonating,
    login,
    signup,
    createUserDirectly,
    approveUser,
    updateUserRole,
    updateUserDetails,
    toggleUserActive,
    deleteUser,
    changeUserPassword,
    switchUserAccount,
    returnToSuperAdmin,
    logout,
    refreshAuth,
  };
}
