<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Toast from 'primevue/toast';
import ConfirmDialog from 'primevue/confirmdialog';
import Button from 'primevue/button';
import type { ServerInfo } from '@monolith/contracts';
import { get, post, setUnauthorizedHandler } from './api.ts';
import { go, isAdmin, refreshMe, state } from './state.ts';
import LoginView from './views/LoginView.vue';
import SetupView from './views/SetupView.vue';
import DashboardView from './views/DashboardView.vue';
import UsersView from './views/UsersView.vue';
import SpacesView from './views/SpacesView.vue';
import SpaceDetail from './views/SpaceDetail.vue';
import ProvidersView from './views/ProvidersView.vue';
import KnowledgeView from './views/KnowledgeView.vue';
import CollabView from './views/CollabView.vue';
import MaintenanceView from './views/MaintenanceView.vue';
import ServiceView from './views/ServiceView.vue';
import AuditView from './views/AuditView.vue';
import AccountView from './views/AccountView.vue';

const menuOpen = ref(false);

async function boot(): Promise<void> {
  try {
    state.info = await get<ServerInfo>('/api/server/info');
  } catch {
    state.info = null;
  }
  if (state.info && !state.info.setupRequired) await refreshMe();
  state.ready = true;
}

setUnauthorizedHandler(() => {
  state.me = null;
});

onMounted(boot);

const nav = computed(() => {
  const admin = isAdmin();
  const items = [
    { path: '/', icon: 'pi pi-chart-bar', label: 'Tableau de bord', show: admin },
    { path: '/users', icon: 'pi pi-users', label: 'Utilisateurs', show: admin },
    { path: '/spaces', icon: 'pi pi-th-large', label: 'Espaces', show: true },
    { path: '/providers', icon: 'pi pi-key', label: 'Fournisseurs partagés', show: admin },
    { path: '/knowledge', icon: 'pi pi-book', label: 'Base commune', show: admin },
    { path: '/collab', icon: 'pi pi-comments', label: 'Conversations', show: admin },
    { path: '/maintenance', icon: 'pi pi-cog', label: 'Serveur', show: admin },
    { path: '/service', icon: 'pi pi-power-off', label: 'Service', show: admin },
    { path: '/audit', icon: 'pi pi-history', label: 'Journal', show: admin },
  ];
  return items.filter((i) => i.show);
});

const view = computed(() => {
  const r = state.route;
  if (r.startsWith('/spaces/')) return 'space';
  const map: Record<string, string> = { '/': isAdmin() ? 'dashboard' : 'spaces', '/users': 'users', '/spaces': 'spaces', '/providers': 'providers', '/knowledge': 'knowledge', '/collab': 'collab', '/maintenance': 'maintenance', '/service': 'service', '/audit': 'audit', '/account': 'account' };
  return map[r] ?? 'spaces';
});

const spaceId = computed(() => Number(state.route.split('/')[2]) || 0);
const activePath = computed(() => (state.route.startsWith('/spaces/') ? '/spaces' : state.route));

async function logout(): Promise<void> {
  await post('/api/auth/logout').catch(() => undefined);
  state.me = null;
  go('/');
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
</script>

<template>
  <Toast position="bottom-right" />
  <ConfirmDialog />
  <div v-if="!state.ready" class="boot"><i class="pi pi-spin pi-spinner" /></div>
  <div v-else-if="!state.info" class="boot">
    <div class="card">Serveur injoignable. Rechargez la page.</div>
  </div>
  <SetupView v-else-if="state.info.setupRequired" @done="boot" />
  <LoginView v-else-if="!state.me" @done="refreshMe" />
  <div v-else class="shell" :class="{ open: menuOpen }">
    <aside class="side">
      <div class="brand">
        <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true"><rect x="9" y="3" width="14" height="26" rx="3" fill="#5b5bd6" /><rect x="12" y="7" width="8" height="2" rx="1" fill="#fff" opacity=".8" /></svg>
        <div>
          <div class="brand-name">{{ state.info.name }}</div>
          <div class="muted small">Version {{ state.info.version }}</div>
        </div>
      </div>
      <nav>
        <a v-for="item in nav" :key="item.path" :href="`#${item.path}`" :class="{ active: activePath === item.path }" @click="menuOpen = false">
          <i :class="item.icon" />
          <span>{{ item.label }}</span>
        </a>
      </nav>
      <div class="spacer" />
      <a href="#/account" class="me" :class="{ active: state.route === '/account' }" @click="menuOpen = false">
        <span class="avatar" :style="{ background: state.me.user.color }">{{ initials(state.me.user.name) }}</span>
        <span class="me-text">
          <span>{{ state.me.user.name }}</span>
          <span class="muted small">{{ state.me.user.role === 'admin' ? 'Administrateur' : 'Responsable d’espace' }}</span>
        </span>
      </a>
      <Button label="Se déconnecter" icon="pi pi-sign-out" severity="secondary" text size="small" @click="logout" />
    </aside>
    <main class="main">
      <button class="menu-btn" aria-label="Menu" @click="menuOpen = !menuOpen"><i class="pi pi-bars" /></button>
      <DashboardView v-if="view === 'dashboard'" />
      <UsersView v-else-if="view === 'users'" />
      <SpacesView v-else-if="view === 'spaces'" />
      <SpaceDetail v-else-if="view === 'space'" :key="spaceId" :space-id="spaceId" />
      <ProvidersView v-else-if="view === 'providers'" />
      <KnowledgeView v-else-if="view === 'knowledge'" />
      <CollabView v-else-if="view === 'collab'" />
      <MaintenanceView v-else-if="view === 'maintenance'" />
      <ServiceView v-else-if="view === 'service'" />
      <AuditView v-else-if="view === 'audit'" />
      <AccountView v-else-if="view === 'account'" />
    </main>
  </div>
</template>

<style scoped>
.boot {
  height: 100%;
  display: grid;
  place-items: center;
  font-size: 22px;
  color: var(--muted);
}
.shell {
  display: grid;
  grid-template-columns: 250px 1fr;
  height: 100%;
}
.side {
  background: var(--side);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding: 16px 12px;
  gap: 14px;
  overflow-y: auto;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 8px 8px;
}
.brand-name {
  font-weight: 650;
}
nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
nav a,
.me {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--text);
  text-decoration: none;
}
nav a:hover,
.me:hover {
  background: var(--hover);
}
nav a.active,
.me.active {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--text);
  font-weight: 550;
}
nav a .pi {
  color: var(--muted);
  width: 18px;
}
nav a.active .pi {
  color: var(--accent);
}
.me-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.main {
  overflow-y: auto;
  position: relative;
}
.menu-btn {
  display: none;
}
@media (max-width: 860px) {
  .shell {
    grid-template-columns: 1fr;
  }
  .side {
    position: fixed;
    inset: 0 auto 0 0;
    width: 260px;
    z-index: 20;
    transform: translateX(-100%);
    transition: transform 0.15s ease;
  }
  .shell.open .side {
    transform: none;
    box-shadow: 0 0 40px rgb(0 0 0 / 0.25);
  }
  .menu-btn {
    display: inline-grid;
    place-items: center;
    position: sticky;
    top: 10px;
    left: 10px;
    margin: 10px 0 -40px 10px;
    width: 36px;
    height: 36px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    z-index: 5;
  }
}
</style>
