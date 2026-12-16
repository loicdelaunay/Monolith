import { reactive } from 'vue';
import type { MySpace, ServerInfo, ServerUser, Space } from '@monolith/contracts';
import { get } from './api.ts';

export interface Me {
  user: ServerUser;
  spaces: MySpace[];
  managedSpaces: Space[];
  server: ServerInfo;
}

export const state = reactive({
  ready: false,
  info: null as ServerInfo | null,
  me: null as Me | null,
  route: location.hash.slice(1) || '/',
});

window.addEventListener('hashchange', () => {
  state.route = location.hash.slice(1) || '/';
});

export function go(path: string): void {
  if (location.hash.slice(1) !== path) location.hash = path;
  state.route = path;
}

export async function refreshMe(): Promise<void> {
  try {
    state.me = await get<Me>('/api/me');
  } catch {
    state.me = null;
  }
}

export const isAdmin = (): boolean => state.me?.user.role === 'admin';
