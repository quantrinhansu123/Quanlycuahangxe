import { supabase } from '../lib/supabase';
import { VIEW_PERMISSION_STORAGE_KEY, VIEW_PERMISSIONS_UPDATED_EVENT, type ViewPermissionKey } from './viewPermissions';
import { readRequest } from '../lib/readRequest';

export type PermissionMap = Record<string, ViewPermissionKey[]>;
let saveVersion = 0;
export const getPermissionSaveVersion = () => saveVersion;

export async function loadSharedPermissions(signal?: AbortSignal): Promise<PermissionMap> {
  const { data, error } = await readRequest('app_view_permissions', requestSignal =>
    supabase.rpc('get_app_view_permissions').abortSignal(requestSignal), signal);
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Dữ liệu phân quyền không hợp lệ');
  return data as PermissionMap;
}

export function cacheSharedPermissions(permissions: PermissionMap): void {
  const previous = localStorage.getItem(VIEW_PERMISSION_STORAGE_KEY);
  const backupKey = `${VIEW_PERMISSION_STORAGE_KEY}_before_shared`;
  if (previous && !localStorage.getItem(backupKey)) localStorage.setItem(backupKey, previous);
  localStorage.setItem(VIEW_PERMISSION_STORAGE_KEY, JSON.stringify(permissions));
  window.dispatchEvent(new Event(VIEW_PERMISSIONS_UPDATED_EVENT));
}

export async function saveSharedPermissions(permissions: PermissionMap): Promise<void> {
  const { error } = await supabase.rpc('save_app_view_permissions', { p_permissions: permissions });
  if (error) throw error;
  saveVersion++;
  cacheSharedPermissions(permissions);
}
