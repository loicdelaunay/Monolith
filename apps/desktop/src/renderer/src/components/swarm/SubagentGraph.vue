<script setup lang="ts">
import { modelName } from '@monolith/contracts';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Conversation, Id, Message, SubagentItem, ToolCallRecord } from '@monolith/contracts';
import { host } from '../../api.ts';
import { ensureMessages, messagesOf, openConversation, providerById, store, subagentsOf } from '../../stores/app.ts';
import { uiState } from '../../ui-state.ts';
import ProviderLogo from '../ProviderLogo.vue';
import RoleAvatar, { ROLE_COLORS, roleKind, type RoleKind } from './RoleAvatar.vue';

/**
 * Sous-agents d'une conversation en direct, en graphe : l'orchestrateur au centre, ses sous-agents
 * autour (leurs propres sous-agents plus loin). Chaque nœud montre le rôle, le modèle qui travaille
 * et ce qu'il fait en ce moment ; les liens montrent les échanges réels : une tâche confiée par le
 * parent, un rapport rendu à la fin. Les sous-agents ne communiquent pas entre eux.
 */
const props = defineProps<{ rootId: Id; mode: 'dialog' | 'window' }>();
const { t, te, locale } = useI18n();
/** Dialogue agrandi à toute la fenêtre. */
const maximized = ref(false);

type Status = 'running' | 'waiting' | 'done' | 'error' | 'cancelled' | 'budget' | 'interrupted' | 'idle';
interface TreeItem {
  conv: Conversation;
  parentId: Id | null;
  depth: number;
}

const root = computed(() => store.conversations.get(props.rootId) ?? null);
const tree = computed<TreeItem[]>(() => {
  const r = root.value;
  if (!r) return [];
  const out: TreeItem[] = [{ conv: r, parentId: null, depth: 0 }];
  const walk = (id: Id, depth: number) => {
    for (const c of subagentsOf(id)) {
      out.push({ conv: c, parentId: id, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(r.id, 1);
  return out;
});
const byId = computed(() => new Map(tree.value.map((n) => [n.conv.id, n])));

// Messages de chaque nœud : lus à l'ouverture et à l'arrivée d'un sous-agent, puis tenus à jour par les événements.
watch(
  () => tree.value.map((n) => n.conv.id).join(','),
  () => {
    for (const n of tree.value) void ensureMessages(n.conv.id).catch(() => undefined);
  },
  { immediate: true },
);

const msgs = (id: Id): Message[] => messagesOf(id).value;
const lastAssistant = (id: Id): Message | null => {
  const list = msgs(id);
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.role === 'assistant') return list[i]!;
  return null;
};

/** Suivi de la délégation (statut et rapport de chaque sous-agent), tenu par l'outil du parent. */
const items = computed(() => {
  const map = new Map<Id, SubagentItem>();
  for (const n of tree.value) {
    for (const m of msgs(n.conv.id)) {
      for (const p of m.parts) if (p.type === 'tool' && p.call.display?.kind === 'subagents') for (const it of p.call.display.items) if (it.conversationId) map.set(it.conversationId, it);
    }
  }
  return map;
});

const BLOCKING = ['permission', 'question', 'loop'];
function statusOf(c: Conversation): Status {
  if (c.attention && BLOCKING.includes(c.attention)) return 'waiting';
  if (c.generating) return 'running';
  const item = items.value.get(c.id);
  if (item && item.status !== 'running') return item.status;
  const last = lastAssistant(c.id);
  if (!last) return 'idle';
  return last.status === 'complete' ? 'done' : last.status === 'streaming' ? 'running' : last.status;
}

const isRoot = (id: Id) => id === root.value?.id;
const kindOf = (n: TreeItem): RoleKind => roleKind(n.conv.role, n.parentId === null);
const nameOf = (n: TreeItem) => (n.parentId === null ? t('swarm.orchestrator') : n.conv.role || t('swarm.roles.general'));
const taskOf = (c: Conversation) => c.title.replace(/^↳\s*/, '');
const toolLabel = (call: Pick<ToolCallRecord, 'name'>) => (te(`tools.names.${call.name}`) ? t(`tools.names.${call.name}`) : call.name);
const toolLine = (call: ToolCallRecord) => `${toolLabel(call)}${call.target ? ` · ${call.target}` : ''}`;
/** Rapport d'un sous-agent sans les lignes d'appels d'outils de sa transcription. */
const cleanReport = (text: string) =>
  text
    .split('\n')
    .filter((l) => !/^\s*\[outil [^\]]*\]\s*$/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
const excerpt = (text: string, max = 120) => {
  const flat = text.replace(/[#*_`>|-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `…${flat.slice(-max)}` : flat;
};

/** Modèle qui travaille : celui de la dernière réponse, sinon celui de la conversation. */
function modelOf(c: Conversation): { preset: string | null; label: string; provider: string } {
  const snap = lastAssistant(c.id)?.snapshot ?? null;
  const providerId = snap?.providerId ?? c.providerId ?? store.settings?.chat.defaultProviderId ?? null;
  const modelId = snap?.model ?? (c.providerId !== null ? c.model : (store.settings?.chat.defaultModel ?? null));
  const p = providerById(providerId);
  const known = p?.models.find((m) => m.id === modelId);
  return { preset: p?.preset ?? null, label: (known ? modelName(known) : modelId) ?? t('swarm.modelUnknown'), provider: p?.name ?? snap?.providerName ?? '' };
}

/** Ce que fait le nœud en ce moment (ou son dernier état). */
function activityOf(n: TreeItem, status: Status): { icon: string; text: string } | null {
  const c = n.conv;
  if (status === 'waiting') return { icon: 'pi-exclamation-circle', text: t(`conversation.attention.${c.attention}`) };
  const last = lastAssistant(c.id);
  if (status === 'running') {
    if (!last || last.status !== 'streaming') return { icon: 'pi-hourglass', text: t('swarm.starting') };
    const running = subagentsOf(c.id).filter((s) => s.generating).length;
    const part = last.parts.at(-1);
    if (part?.type === 'tool') {
      if (part.call.name === 'delegate_tasks' && running) return { icon: 'pi-sitemap', text: t('swarm.waitingReports', { n: running }) };
      return ['running', 'pending', 'awaiting_permission'].includes(part.call.status) ? { icon: 'pi-wrench', text: toolLine(part.call) } : { icon: 'pi-lightbulb', text: t('swarm.reading', { tool: toolLabel(part.call) }) };
    }
    if (part?.type === 'text' && part.text.trim()) return { icon: 'pi-pencil', text: excerpt(part.text) };
    return { icon: 'pi-lightbulb', text: t('swarm.thinking') };
  }
  if (status === 'idle') return null;
  const report = cleanReport(items.value.get(c.id)?.summary ?? '');
  const text = report || (last ? last.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('') : '');
  return text.trim() ? { icon: status === 'done' ? 'pi-check' : 'pi-info-circle', text: excerpt(text.split('\n').find((l) => l.trim()) ?? text, 90) } : null;
}

// ---------- Disposition : orchestrateur au centre, sous-agents en couronnes ----------
const AV_ROOT = 64;
const AV = 48;
const NODE_W = 176;
interface Point {
  x: number;
  y: number;
  angle: number;
  sector: number;
}
const layout = computed(() => {
  const pos = new Map<Id, Point>();
  const list = tree.value;
  if (!list.length) return pos;
  pos.set(list[0]!.conv.id, { x: 0, y: 0, angle: 0, sector: Math.PI * 2 });
  const kidsOf = (id: Id) => list.filter((n) => n.parentId === id);
  const place = (id: Id, depth: number) => {
    const kids = kidsOf(id);
    const n = kids.length;
    if (!n) return;
    const p = pos.get(id)!;
    if (depth === 1) {
      const radius = Math.max(230, (n * 190) / (2 * Math.PI));
      kids.forEach((k, i) => {
        const a = -Math.PI / 2 + (i + 0.5) * ((2 * Math.PI) / n);
        pos.set(k.conv.id, { x: radius * Math.cos(a), y: radius * Math.sin(a), angle: a, sector: (2 * Math.PI) / n });
        place(k.conv.id, 2);
      });
    } else {
      const radius = Math.hypot(p.x, p.y) + 210;
      const step = Math.max(Math.min(p.sector, Math.PI) / n, 180 / radius);
      kids.forEach((k, i) => {
        const a = p.angle + (i - (n - 1) / 2) * step;
        pos.set(k.conv.id, { x: radius * Math.cos(a), y: radius * Math.sin(a), angle: a, sector: step });
        place(k.conv.id, depth + 1);
      });
    }
  };
  place(list[0]!.conv.id, 1);
  return pos;
});
/** Cadre du monde : nœuds (avatar centré sur le point, libellés dessous) avec une marge. */
const bounds = computed(() => {
  const pts = [...layout.value.values()];
  if (!pts.length) return { minX: 0, minY: 0, w: 1, h: 1 };
  const minX = Math.min(...pts.map((p) => p.x)) - NODE_W / 2 - 16;
  const maxX = Math.max(...pts.map((p) => p.x)) + NODE_W / 2 + 16;
  const minY = Math.min(...pts.map((p) => p.y)) - AV_ROOT / 2 - 24;
  const maxY = Math.max(...pts.map((p) => p.y)) + 150;
  return { minX, minY, w: maxX - minX, h: maxY - minY };
});
const local = (id: Id) => {
  const p = layout.value.get(id)!;
  return { x: p.x - bounds.value.minX, y: p.y - bounds.value.minY };
};

interface ViewNode {
  item: TreeItem;
  status: Status;
  kind: RoleKind;
  color: string;
  name: string;
  task: string;
  model: ReturnType<typeof modelOf>;
  activity: ReturnType<typeof activityOf>;
  x: number;
  y: number;
  size: number;
}
const nodes = computed<ViewNode[]>(() =>
  tree.value
    .filter((n) => layout.value.has(n.conv.id))
    .map((n) => {
      const status = statusOf(n.conv);
      const kind = kindOf(n);
      const { x, y } = local(n.conv.id);
      return { item: n, status, kind, color: ROLE_COLORS[kind], name: nameOf(n), task: taskOf(n.conv), model: modelOf(n.conv), activity: activityOf(n, status), x, y, size: n.parentId === null ? AV_ROOT : AV };
    }),
);

/** Liens parent → enfant, de bord d'avatar à bord d'avatar, légèrement courbés. */
interface Edge {
  id: Id;
  path: string;
  back: string;
  status: Status;
  label: string;
}
const edges = computed<Edge[]>(() =>
  nodes.value
    .filter((n) => n.item.parentId !== null && layout.value.has(n.item.parentId))
    .map((n) => {
      const a = local(n.item.parentId!);
      const b = { x: n.x, y: n.y };
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const ra = (isRoot(n.item.parentId!) ? AV_ROOT : AV) / 2 + 8;
      const rb = n.size / 2 + 8;
      const s = { x: a.x + ux * ra, y: a.y + uy * ra };
      const e = { x: b.x - ux * rb, y: b.y - uy * rb };
      const c = { x: (s.x + e.x) / 2 - uy * 22, y: (s.y + e.y) / 2 + ux * 22 };
      const f = (v: number) => v.toFixed(1);
      return { id: n.item.conv.id, path: `M${f(s.x)} ${f(s.y)} Q${f(c.x)} ${f(c.y)} ${f(e.x)} ${f(e.y)}`, back: `M${f(e.x)} ${f(e.y)} Q${f(c.x)} ${f(c.y)} ${f(s.x)} ${f(s.y)}`, status: n.status, label: `${n.task} · ${t(`swarm.status.${n.status}`)}` };
    }),
);

// ---------- Échanges animés : tâche confiée (vers l'enfant), rapport rendu (vers le parent) ----------
const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const packets = ref<{ key: number; path: string; kind: 'task' | 'report' }[]>([]);
let packetKey = 0;
function sendPacket(path: string, kind: 'task' | 'report') {
  if (reduceMotion) return;
  const key = ++packetKey;
  packets.value = [...packets.value, { key, path, kind }];
  setTimeout(() => (packets.value = packets.value.filter((p) => p.key !== key)), 1700);
}
const FINAL: Status[] = ['done', 'error', 'cancelled', 'budget', 'interrupted'];
let previous = new Map<Id, Status>();
watch(
  edges,
  (list) => {
    const next = new Map(list.map((e) => [e.id, e.status]));
    for (const e of list) {
      const before = previous.get(e.id);
      if (before === undefined && previous.size && (e.status === 'running' || e.status === 'waiting')) sendPacket(e.path, 'task');
      else if (before && !FINAL.includes(before) && FINAL.includes(e.status)) sendPacket(e.back, 'report');
    }
    previous = next;
  },
  { immediate: true },
);

// ---------- Fil des échanges et des actions ----------
interface FeedEvent {
  key: string;
  at: number;
  from: TreeItem;
  to: TreeItem | null;
  kind: 'task' | 'report' | 'tool';
  text: string;
  status: string | null;
}
const feed = computed<FeedEvent[]>(() => {
  const out: FeedEvent[] = [];
  for (const n of tree.value) {
    const list = msgs(n.conv.id);
    const parent = n.parentId !== null ? (byId.value.get(n.parentId) ?? null) : null;
    if (parent) {
      const first = list.find((m) => m.role === 'user');
      if (first) out.push({ key: `t${n.conv.id}`, at: Date.parse(first.createdAt), from: parent, to: n, kind: 'task', text: t('swarm.events.task', { title: taskOf(n.conv) }), status: null });
      const status = statusOf(n.conv);
      const last = lastAssistant(n.conv.id);
      if (FINAL.includes(status) && last) out.push({ key: `r${n.conv.id}`, at: Date.parse(last.completedAt ?? last.createdAt), from: n, to: parent, kind: 'report', text: t('swarm.events.report', { status: t(`swarm.status.${status}`) }), status });
    }
    for (const m of list) {
      if (m.role !== 'assistant') continue;
      for (const p of m.parts) {
        if (p.type !== 'tool' || p.call.name === 'delegate_tasks') continue;
        out.push({ key: `c${n.conv.id}-${m.id}-${p.call.id}`, at: Date.parse(p.call.startedAt ?? m.createdAt), from: n, to: null, kind: 'tool', text: toolLine(p.call), status: p.call.status });
      }
    }
  }
  return out.filter((e) => Number.isFinite(e.at)).sort((a, b) => b.at - a.at).slice(0, 80);
});
const time = (at: number) => new Date(at).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// ---------- Nœud sélectionné : détail à droite ----------
const selectedId = ref<Id | null>(null);
const selected = computed(() => nodes.value.find((n) => n.item.conv.id === selectedId.value) ?? nodes.value[0] ?? null);
const now = ref(Date.now());
const timer = setInterval(() => (now.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(timer));
const detail = computed(() => {
  const n = selected.value;
  if (!n) return null;
  const list = msgs(n.item.conv.id);
  const replies = list.filter((m) => m.role === 'assistant');
  const tools = replies.reduce((k, m) => k + m.parts.filter((p) => p.type === 'tool').length, 0);
  const tokens = replies.reduce((k, m) => k + (m.usage?.outputTokens ?? 0), 0);
  const start = list[0] ? Date.parse(list[0].createdAt) : null;
  const lastDone = replies.at(-1)?.completedAt;
  const end = n.item.conv.generating || !lastDone ? now.value : Date.parse(lastDone);
  const instructions = n.item.parentId !== null ? (list.find((m) => m.role === 'user')?.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('') ?? '') : '';
  const report = n.item.parentId !== null && FINAL.includes(n.status) ? cleanReport(items.value.get(n.item.conv.id)?.summary ?? '') : '';
  return { tools, tokens, seconds: start ? Math.max(0, Math.round((end - start) / 1000)) : 0, instructions, report, mode: n.item.conv.mode === 'agent' ? t(`modes.${n.item.conv.agentMode}`) : t('modes.chat'), worktree: items.value.get(n.item.conv.id)?.worktree ?? null };
});
const duration = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
function openNode(id: Id) {
  // Fenêtre à part : la conversation s'ouvre dans la fenêtre principale, la vue reste affichée.
  if (props.mode === 'window') {
    void host.openInMain(id);
    return;
  }
  close();
  void openConversation(id);
}
/** Vue détachée dans sa propre fenêtre ; le dialogue se ferme. */
async function popOut() {
  const r = root.value;
  if (!r) return;
  if (await host.openSwarmWindow(r.id, `${t('swarm.title')} — ${r.title}`).catch(() => false)) close();
}

const counts = computed(() => {
  const c = { running: 0, waiting: 0, done: 0, other: 0 };
  for (const n of nodes.value) {
    if (n.item.parentId === null) continue;
    if (n.status === 'running') c.running++;
    else if (n.status === 'waiting') c.waiting++;
    else if (n.status === 'done') c.done++;
    else c.other++;
  }
  return c;
});

// ---------- Vue : ajustement, zoom à la molette, déplacement en glissant ----------
const stage = ref<HTMLElement | null>(null);
const scale = ref(1);
const tx = ref(0);
const ty = ref(0);
let moved = false;
function fit() {
  const el = stage.value;
  if (!el) return;
  const b = bounds.value;
  // Bande du haut laissée à la légende.
  const top = 40;
  const s = Math.min(1.15, Math.min(el.clientWidth / b.w, (el.clientHeight - top) / b.h) * 0.94);
  scale.value = s;
  tx.value = (el.clientWidth - b.w * s) / 2;
  ty.value = top + (el.clientHeight - top - b.h * s) / 2;
  moved = false;
}
function zoomAt(factor: number, cx?: number, cy?: number) {
  const el = stage.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const px = cx === undefined ? r.width / 2 : cx - r.left;
  const py = cy === undefined ? r.height / 2 : cy - r.top;
  const next = Math.min(3, Math.max(0.2, scale.value * factor));
  const k = next / scale.value;
  tx.value = px - (px - tx.value) * k;
  ty.value = py - (py - ty.value) * k;
  scale.value = next;
  moved = true;
}
function onWheel(e: WheelEvent) {
  e.preventDefault();
  zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
}
let drag: { x: number; y: number; ox: number; oy: number } | null = null;
function onPointerDown(e: PointerEvent) {
  if ((e.target as HTMLElement).closest('.node')) return;
  drag = { x: e.clientX, y: e.clientY, ox: tx.value, oy: ty.value };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function onPointerMove(e: PointerEvent) {
  if (!drag) return;
  tx.value = drag.ox + e.clientX - drag.x;
  ty.value = drag.oy + e.clientY - drag.y;
  moved = true;
}
function onPointerUp() {
  drag = null;
}
// Nouveaux sous-agents : la vue se réajuste tant que l'utilisateur ne l'a pas déplacée.
watch(
  () => [bounds.value.w, bounds.value.h] as const,
  async () => {
    await nextTick();
    if (!moved) fit();
  },
);
let observer: ResizeObserver | null = null;
onMounted(async () => {
  await nextTick();
  fit();
  observer = new ResizeObserver(() => !moved && fit());
  if (stage.value) observer.observe(stage.value);
  window.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener('keydown', onKey);
});
function close() {
  if (props.mode === 'window') window.close();
  else uiState.subagentGraph = null;
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.mode === 'dialog') close();
  else if (e.key === '0' && !(e.target as HTMLElement | null)?.closest('input, textarea')) fit();
}
// Conversation supprimée pendant l'affichage (une fois la liste chargée, pour la fenêtre à part).
watch(root, (r) => !r && store.ready && close());
// Taille du dialogue changée : la vue se réajuste.
watch(maximized, async () => {
  await nextTick();
  fit();
});
</script>

<template>
  <Teleport to="body" :disabled="mode === 'window'">
    <div v-if="mode === 'dialog'" class="backdrop" @click="close" />
    <div v-if="root" class="swarm" :class="[mode, { maximized }]" :role="mode === 'dialog' ? 'dialog' : 'main'" :aria-modal="mode === 'dialog' ? 'true' : undefined" :aria-label="t('swarm.title')">
      <header class="bar">
        <div class="heading">
          <i class="pi pi-share-alt" />
          <strong>{{ t('swarm.title') }}</strong>
          <span class="mh-muted title" :title="root.title">{{ root.title }}</span>
        </div>
        <div class="counts" role="status">
          <span v-if="counts.running" class="count running"><span class="dot" />{{ t('swarm.counts.running', { n: counts.running }) }}</span>
          <span v-if="counts.waiting" class="count waiting"><span class="dot" />{{ t('swarm.counts.waiting', { n: counts.waiting }) }}</span>
          <span v-if="counts.done" class="count done"><span class="dot" />{{ t('swarm.counts.done', { n: counts.done }) }}</span>
          <span v-if="counts.other" class="count other"><span class="dot" />{{ t('swarm.counts.other', { n: counts.other }) }}</span>
        </div>
        <div class="tools">
          <button type="button" class="mh-icon-btn" :aria-label="t('diagram.zoomOut')" v-tooltip.bottom="t('diagram.zoomOut')" @click="zoomAt(0.8)"><i class="pi pi-search-minus" /></button>
          <button type="button" class="mh-icon-btn" :aria-label="t('diagram.zoomIn')" v-tooltip.bottom="t('diagram.zoomIn')" @click="zoomAt(1.25)"><i class="pi pi-search-plus" /></button>
          <button type="button" class="mh-icon-btn" :aria-label="t('diagram.fit')" v-tooltip.bottom="`${t('diagram.fit')} (0)`" @click="fit"><i class="pi pi-expand" /></button>
          <template v-if="mode === 'dialog'">
            <span class="sep" aria-hidden="true" />
            <button type="button" class="mh-icon-btn" :aria-label="t('swarm.popOut')" v-tooltip.bottom="t('swarm.popOut')" @click="popOut"><i class="pi pi-external-link" /></button>
            <button type="button" class="mh-icon-btn" :aria-pressed="maximized" :aria-label="maximized ? t('swarm.restore') : t('swarm.maximize')" v-tooltip.bottom="maximized ? t('swarm.restore') : t('swarm.maximize')" @click="maximized = !maximized"><i class="pi" :class="maximized ? 'pi-window-minimize' : 'pi-window-maximize'" /></button>
            <button type="button" class="mh-icon-btn" :aria-label="t('common.close')" v-tooltip.bottom="t('swarm.close')" @click="close"><i class="pi pi-times" /></button>
          </template>
        </div>
      </header>

      <div class="body">
        <div ref="stage" class="stage" :aria-label="t('swarm.graph')" role="group" @wheel="onWheel" @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerUp" @dblclick.self="fit">
          <div class="world" :style="{ width: `${bounds.w}px`, height: `${bounds.h}px`, transform: `translate(${tx}px, ${ty}px) scale(${scale})` }">
            <svg class="links" :width="bounds.w" :height="bounds.h" aria-hidden="true">
              <g v-for="e in edges" :key="e.id" class="link" :class="e.status">
                <path class="base" :d="e.path" />
                <path class="flow" :d="e.path"><title>{{ e.label }}</title></path>
              </g>
              <circle v-for="p in packets" :key="p.key" class="packet" :class="p.kind" r="5">
                <animateMotion dur="1.5s" fill="freeze" :path="p.path" />
              </circle>
            </svg>
            <button
              v-for="n in nodes"
              :key="n.item.conv.id"
              type="button"
              class="node"
              :class="[n.status, { root: n.item.parentId === null, selected: selected?.item.conv.id === n.item.conv.id }]"
              :style="{ left: `${n.x - NODE_W / 2}px`, top: `${n.y - n.size / 2 - 6}px`, width: `${NODE_W}px`, '--role': n.color }"
              :aria-label="`${n.name} — ${n.task} — ${t(`swarm.status.${n.status}`)}`"
              :aria-pressed="selected?.item.conv.id === n.item.conv.id"
              @click="selectedId = n.item.conv.id"
              @dblclick="openNode(n.item.conv.id)"
            >
              <span class="ring" :style="{ width: `${n.size + 12}px`, height: `${n.size + 12}px` }">
                <RoleAvatar :kind="n.kind" :size="n.size" />
                <span v-if="n.status !== 'running' && n.status !== 'idle'" class="mark" :class="n.status"><i class="pi" :class="{ done: 'pi-check', waiting: 'pi-exclamation', error: 'pi-times', budget: 'pi-gauge', interrupted: 'pi-pause', cancelled: 'pi-ban' }[n.status]" /></span>
              </span>
              <span class="name">{{ n.name }}</span>
              <span class="task" :title="n.task">{{ n.task }}</span>
              <span class="model" :title="n.model.provider ? `${n.model.provider} / ${n.model.label}` : n.model.label">
                <ProviderLogo v-if="n.model.preset" :preset="n.model.preset" :size="13" />
                <span>{{ n.model.label }}</span>
              </span>
              <span v-if="n.activity" class="activity" :title="n.activity.text"><i class="pi" :class="n.activity.icon" />{{ n.activity.text }}</span>
            </button>
          </div>
          <div class="legend" :title="t('swarm.legend.note')">
            <span><i class="sample flow" />{{ t('swarm.legend.flow') }}</span>
            <span><i class="sample done" />{{ t('swarm.legend.done') }}</span>
            <span><i class="sample waiting" />{{ t('swarm.legend.waiting') }}</span>
          </div>
          <p v-if="tree.length <= 1" class="empty mh-hint">{{ t('swarm.empty') }}</p>
        </div>

        <aside v-if="selected && detail" class="side" :aria-label="t('swarm.details')">
          <div class="who">
            <RoleAvatar :kind="selected.kind" :size="44" />
            <div class="who-text">
              <strong>{{ selected.name }}</strong>
              <div class="state" :class="selected.status"><span class="dot" />{{ t(`swarm.status.${selected.status}`) }}</div>
            </div>
          </div>
          <p class="side-title">{{ selected.task }}</p>
          <dl class="facts">
            <dt>{{ t('swarm.model') }}</dt>
            <dd class="model-line"><ProviderLogo v-if="selected.model.preset" :preset="selected.model.preset" :size="14" />{{ selected.model.label }}<span v-if="selected.model.provider" class="mh-muted"> · {{ selected.model.provider }}</span></dd>
            <dt>{{ t('modes.label') }}</dt>
            <dd>{{ detail.mode }}</dd>
            <dt>{{ t('swarm.duration') }}</dt>
            <dd>{{ duration(detail.seconds) }}</dd>
            <dt>{{ t('swarm.work') }}</dt>
            <dd>{{ t('swarm.toolsCount', { n: detail.tools }) }} · {{ t('swarm.tokens', { n: detail.tokens.toLocaleString(locale) }) }}</dd>
            <template v-if="detail.worktree">
              <dt>{{ t('swarm.worktree') }}</dt>
              <dd class="mono">{{ detail.worktree.branch }}</dd>
            </template>
          </dl>
          <section v-if="selected.activity" class="block">
            <h3>{{ selected.status === 'running' || selected.status === 'waiting' ? t('swarm.now') : t('swarm.last') }}</h3>
            <p class="now"><i class="pi" :class="selected.activity.icon" /> {{ selected.activity.text }}</p>
          </section>
          <section v-if="detail.instructions" class="block">
            <h3>{{ t('swarm.task') }}</h3>
            <pre class="text">{{ detail.instructions }}</pre>
          </section>
          <section v-if="detail.report" class="block">
            <h3>{{ t('swarm.report') }}</h3>
            <pre class="text">{{ detail.report }}</pre>
          </section>
          <button type="button" class="open" @click="openNode(selected.item.conv.id)"><i class="pi pi-comments" /> {{ mode === 'window' ? t('swarm.openInMain') : t('swarm.openConversation') }}</button>
        </aside>
      </div>

      <footer class="feed" :aria-label="t('swarm.feed')">
        <h3>{{ t('swarm.feed') }} <span class="mh-hint">{{ t('swarm.legend.note') }}</span></h3>
        <ol v-if="feed.length">
          <li v-for="e in feed" :key="e.key" :class="e.kind">
            <time>{{ time(e.at) }}</time>
            <RoleAvatar :kind="kindOf(e.from)" :size="18" />
            <strong>{{ nameOf(e.from) }}</strong>
            <template v-if="e.to">
              <i class="pi pi-arrow-right arrow" />
              <RoleAvatar :kind="kindOf(e.to)" :size="18" />
              <strong>{{ nameOf(e.to) }}</strong>
            </template>
            <span class="what" :class="e.status">{{ e.text }}</span>
          </li>
        </ol>
        <p v-else class="mh-hint">{{ t('swarm.feedEmpty') }}</p>
      </footer>
    </div>
  </Teleport>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 1149;
  background: rgb(0 0 0 / 35%);
}
.swarm {
  display: grid;
  grid-template-rows: auto 1fr auto;
  min-height: 0;
  background: var(--mh-bg);
  color: var(--mh-text);
}
.swarm.dialog {
  position: fixed;
  inset: max(24px, 5vh) max(24px, 5vw);
  z-index: 1150;
  overflow: hidden;
  border: 1px solid var(--mh-border);
  border-radius: 14px;
  box-shadow: 0 18px 60px rgb(0 0 0 / 30%);
}
.swarm.dialog.maximized {
  inset: 0;
  border: 0;
  border-radius: 0;
}
.swarm.window {
  flex: 1;
}
.sep {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  align-self: center;
  background: var(--mh-border);
}
.bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--mh-border);
}
.heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.heading .title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.counts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
}
.count {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border: 1px solid var(--mh-border);
  border-radius: 999px;
  font-size: 12px;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--mh-muted);
}
.running .dot {
  background: var(--mh-accent);
}
.waiting .dot {
  background: var(--mh-warning);
}
.done .dot {
  background: var(--mh-success);
}
.error .dot,
.budget .dot,
.interrupted .dot {
  background: var(--mh-danger);
}
.tools {
  display: flex;
  align-items: center;
  gap: 2px;
}
.body {
  display: grid;
  grid-template-columns: 1fr 320px;
  min-height: 0;
}
.stage {
  position: relative;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
  background:
    radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--mh-accent) 7%, transparent), transparent 60%),
    radial-gradient(color-mix(in srgb, var(--mh-text) 9%, transparent) 1px, transparent 1px) 0 0 / 22px 22px;
}
.stage:active {
  cursor: grabbing;
}
.world {
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
}
.links {
  position: absolute;
  inset: 0;
  overflow: visible;
}
.link .base {
  fill: none;
  stroke: color-mix(in srgb, var(--mh-text) 16%, transparent);
  stroke-width: 2;
}
.link .flow {
  fill: none;
  stroke: transparent;
  stroke-width: 2.5;
  stroke-linecap: round;
}
.link.running .flow {
  stroke: var(--mh-accent);
  stroke-dasharray: 2 10;
  animation: flow 0.9s linear infinite;
}
.link.waiting .flow {
  stroke: var(--mh-warning);
  stroke-dasharray: 2 10;
  animation: flow 2.4s linear infinite;
}
.link.done .base {
  stroke: color-mix(in srgb, var(--mh-success) 70%, transparent);
}
.link.error .base,
.link.budget .base,
.link.interrupted .base {
  stroke: color-mix(in srgb, var(--mh-danger) 60%, transparent);
  stroke-dasharray: 6 6;
}
@keyframes flow {
  to {
    stroke-dashoffset: -24;
  }
}
.packet.task {
  fill: var(--mh-accent);
}
.packet.report {
  fill: var(--mh-success);
}
.node {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 0 0 6px;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: var(--mh-text);
  font: inherit;
  text-align: center;
  cursor: pointer;
}
.node:focus-visible {
  outline: 2px solid var(--mh-accent);
  outline-offset: 2px;
}
.ring {
  position: relative;
  display: grid;
  place-items: center;
  margin-bottom: 4px;
  border-radius: 50%;
  background: var(--mh-bg);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--role) 35%, transparent);
  transition: box-shadow 0.2s;
}
.node.selected .ring {
  box-shadow:
    0 0 0 2px var(--role),
    0 0 0 7px color-mix(in srgb, var(--role) 22%, transparent);
}
.node.running .ring::before {
  content: '';
  position: absolute;
  inset: -5px;
  border: 2px dashed var(--role);
  border-radius: 50%;
  animation: spin 7s linear infinite;
}
.node.waiting .ring {
  box-shadow: 0 0 0 3px var(--mh-warning);
  animation: blink 1.6s ease-in-out infinite;
}
.node.cancelled .ring,
.node.idle .ring {
  opacity: 0.6;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes blink {
  50% {
    box-shadow: 0 0 0 6px color-mix(in srgb, var(--mh-warning) 35%, transparent);
  }
}
.mark {
  position: absolute;
  right: -2px;
  bottom: -2px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 2px solid var(--mh-bg);
  border-radius: 50%;
  background: var(--mh-muted);
  color: #fff;
  font-size: 10px;
}
.mark.done {
  background: var(--mh-success);
}
.mark.waiting {
  background: var(--mh-warning);
}
.mark.error,
.mark.budget,
.mark.interrupted {
  background: var(--mh-danger);
}
.name,
.task {
  padding: 0 6px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--mh-bg) 85%, transparent);
}
.name {
  font-weight: 600;
  font-size: 13px;
  color: var(--role);
}
.root .name {
  font-size: 14px;
}
.task,
.model,
.activity {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.task {
  font-size: 12.5px;
}
.model {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border: 1px solid var(--mh-border);
  border-radius: 999px;
  background: var(--mh-surface);
  color: var(--mh-muted);
  font-size: 11px;
}
.activity {
  display: block;
  margin-top: 3px;
  padding: 3px 8px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--role) 10%, var(--mh-surface));
  color: var(--mh-text);
  font-size: 11px;
}
.activity .pi {
  margin-right: 4px;
  font-size: 10px;
}
.legend {
  position: absolute;
  left: 12px;
  top: 10px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  max-width: calc(100% - 24px);
  padding: 6px 10px;
  border: 1px solid var(--mh-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--mh-surface) 92%, transparent);
  font-size: 11.5px;
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sample {
  display: inline-block;
  width: 22px;
  height: 0;
  border-top: 2px dashed var(--mh-accent);
}
.sample.done {
  border-top: 2px solid var(--mh-success);
}
.sample.waiting {
  border-top-color: var(--mh-warning);
}
.empty {
  position: absolute;
  inset: auto 0 50% 0;
  text-align: center;
}
.side {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding: 14px 16px;
  overflow-y: auto;
  border-left: 1px solid var(--mh-border);
  background: var(--mh-surface);
}
.who {
  display: flex;
  align-items: center;
  gap: 10px;
}
.who-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--mh-muted);
}
.side-title {
  margin: 0;
  font-weight: 600;
}
.facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 10px;
  margin: 0;
  font-size: 12.5px;
}
.facts dt {
  color: var(--mh-muted);
}
.facts dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
.model-line {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.mono {
  font-family: var(--mh-font-mono);
}
.block h3 {
  margin: 0 0 4px;
  font-size: 11.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--mh-muted);
}
.now {
  margin: 0;
  font-size: 12.5px;
}
.text {
  max-height: 180px;
  margin: 0;
  padding: 8px;
  overflow: auto;
  border: 1px solid var(--mh-border);
  border-radius: 8px;
  background: var(--mh-bg);
  font-family: var(--mh-font-ui);
  font-size: 12px;
  white-space: pre-wrap;
}
.open {
  position: sticky;
  bottom: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: auto;
  box-shadow: 0 -8px 12px var(--mh-surface);
  padding: 7px 12px;
  border: 1px solid var(--mh-border);
  border-radius: 10px;
  background: var(--mh-bg);
  color: var(--mh-text);
  font: inherit;
  cursor: pointer;
}
.open:hover {
  border-color: var(--mh-accent);
  color: var(--mh-accent);
}
.feed {
  max-height: 190px;
  padding: 8px 16px 10px;
  overflow-y: auto;
  border-top: 1px solid var(--mh-border);
}
.feed h3 .mh-hint {
  margin-left: 8px;
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
}
.feed h3 {
  margin: 0 0 6px;
  font-size: 11.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--mh-muted);
}
.feed ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
.feed li {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 2px 0;
  font-size: 12.5px;
}
.feed time {
  flex-shrink: 0;
  color: var(--mh-muted);
  font-variant-numeric: tabular-nums;
}
.feed strong {
  flex-shrink: 0;
  font-weight: 600;
}
.feed .arrow {
  font-size: 10px;
  color: var(--mh-muted);
}
.feed .what {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mh-muted);
}
.feed li.task .what,
.feed li.report .what {
  color: var(--mh-text);
}
.feed .what.error,
.feed .what.denied {
  color: var(--mh-danger);
}
@media (max-width: 860px) {
  .body {
    grid-template-columns: 1fr;
    grid-template-rows: 1fr auto;
  }
  .side {
    max-height: 30vh;
    border-left: 0;
    border-top: 1px solid var(--mh-border);
  }
  .feed {
    max-height: 20vh;
  }
  .feed h3 .mh-hint {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .link.running .flow,
  .link.waiting .flow,
  .node.running .ring::before,
  .node.waiting .ring {
    animation: none;
  }
}
</style>
