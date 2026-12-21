import { computed, reactive, shallowRef, triggerRef, type ShallowRef } from 'vue';
import type { AppInfo, Compaction, Conversation, FileProposal, LoopReport, PermissionRequest, MessageTemplate, QueuedInput, GenerationState, Id, Message, MessageAuthor, MessageDelta, Project, Provider, ProviderPreset, ServerStatus, Settings, UpdateState, ConversationAttention, QuickControlStatus } from '@monolith/contracts';
import { api, host } from '../api.ts';
import type { EngineProblem, RendererInfo } from '../../../shared/bridge.ts';

/**
 * État de l'interface : un cache d'affichage alimenté par les événements du moteur.
 * Le moteur reste la source de vérité ; aucune règle métier n'est dupliquée ici.
 */
export const store = reactive({
  /** État des mises à jour (bouton en haut à droite quand une version est disponible). */
  update: null as UpdateState | null,
  ready: false,
  fatal: null as string | null,
  /** Moteur arrêté et plus relancé automatiquement (code de sortie) : affiché avec un bouton de relance. */
  engineProblem: null as EngineProblem | null,
  info: null as AppInfo | null,
  renderer: null as RendererInfo | null,
  settings: null as Settings | null,
  projects: [] as Project[],
  providers: [] as Provider[],
  presets: [] as ProviderPreset[],
  conversations: new Map<Id, Conversation>(),
  generations: new Map<Id, GenerationState>(),
  /** Compactages manuels en cours (/compact, menu) : affichés dans la conversation jusqu'à leur fin. */
  compacting: new Set<Id>(),
  activeId: null as Id | null,
  loadingMessages: false,
  queues: new Map<Id, QueuedInput[]>(),
  compactions: new Map<Id, Compaction[]>(),
  templates: [] as MessageTemplate[],
  /** Erreurs signalées par le moteur hors d'un appel (ex. élément de file non envoyé). */
  engineErrors: [] as { code: string; message: string }[],
  /** Demandes d'autorisation en attente (la première est affichée). */
  permissionRequests: [] as PermissionRequest[],
  loopReports: [] as LoopReport[],
  proposals: new Map<Id, FileProposal[]>(),
  /** Connexion au serveur Monolith (configuration imposée, espace, propositions de partage). */
  server: null as ServerStatus | null,
  /** Contrôle rapide : disponible (bouton de la barre latérale) et demande en cours. */
  quick: null as QuickControlStatus | null,
  /**
   * Conversations terminées pendant qu'on ne les regardait pas (identifiant → heure de fin), jusqu'à
   * leur ouverture : alimente la carte « À reprendre » de la barre latérale. Gardé d'un lancement à l'autre.
   */
  finishedUnseen: new Map<Id, number>(),
});

const FINISHED_KEY = 'mh.finishedUnseen';
function loadFinished(): Map<Id, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(FINISHED_KEY) ?? '[]') as unknown;
    return new Map(Array.isArray(raw) ? raw.filter((e): e is [Id, number] => Array.isArray(e) && typeof e[0] === 'number' && typeof e[1] === 'number') : []);
  } catch {
    return new Map();
  }
}
function saveFinished(): void {
  try {
    localStorage.setItem(FINISHED_KEY, JSON.stringify([...store.finishedUnseen]));
  } catch {
    // Stockage indisponible : la carte reste juste pour cette session.
  }
}
/** Retire des conversations terminées non vues (ouverture, nouvelle génération, suppression, « marquer comme vue »). */
export function markSeen(ids: Iterable<Id>): void {
  let changed = false;
  for (const id of ids) changed = store.finishedUnseen.delete(id) || changed;
  if (changed) saveFinished();
}
function markFinished(id: Id): void {
  const c = store.conversations.get(id);
  if (!c || c.parentId !== null || c.sideOf != null) return;
  if (id === store.activeId && document.hasFocus()) return;
  store.finishedUnseen.set(id, Date.now());
  saveFinished();
}
// Conversation affichée quand la fenêtre reprend le focus : elle est vue.
window.addEventListener('focus', () => {
  if (store.activeId !== null) markSeen([store.activeId]);
});

/** Message humain écrit sur ce poste (sans auteur, ou auteur = utilisateur connecté au serveur). */
export function isMine(author: MessageAuthor | null | undefined): boolean {
  return !author || author.id === store.server?.user?.id;
}

/** Réglage imposé par le serveur : skill (forcé activé ou désactivé) ou politique d'autorisation. */
export function serverLock(key: string): boolean {
  const policy = store.server?.configured ? store.server.policy : null;
  if (!policy) return false;
  if (key === 'permissions.policy') return policy.permissionPolicy?.mode === 'forced';
  const state = policy.skills[key];
  return state === 'forced-on' || state === 'forced-off';
}

/** Messages par conversation ouverte. `shallowRef` : on déclenche le rendu explicitement. */
const messageCache = new Map<Id, ShallowRef<Message[]>>();
/** Conversations dont les messages ont été lus depuis le moteur (une entrée vide du cache ne suffit pas). */
const loadedIds = new Set<Id>();

export function messagesOf(conversationId: Id) {
  let ref = messageCache.get(conversationId);
  if (!ref) {
    ref = shallowRef<Message[]>([]) as ShallowRef<Message[]>;
    messageCache.set(conversationId, ref);
  }
  return ref;
}

export const activeConversation = computed(() => (store.activeId !== null ? (store.conversations.get(store.activeId) ?? null) : null));

/**
 * Index des conversations (par projet et par conversation parente), calculé une fois par changement
 * de structure. La barre latérale interroge cet index pour chaque ligne : sans lui, chaque ligne
 * parcourait toutes les conversations à chaque événement du moteur.
 * Les listes inchangées sont réutilisées telles quelles : les lignes concernées ne se redessinent pas.
 */
interface ConversationIndex {
  roots: Map<Id | null, Conversation[]>;
  activeRoots: Map<Id | null, Conversation[]>;
  children: Map<Id, Conversation[]>;
  /** Discussions latérales par conversation principale (la plus récente d'abord). */
  sides: Map<Id, Conversation[]>;
}
const NONE: Conversation[] = [];
let previousIndex: ConversationIndex | null = null;
function stable<K>(next: Map<K, Conversation[]>, previous: Map<K, Conversation[]> | undefined): Map<K, Conversation[]> {
  if (!previous) return next;
  for (const [key, list] of next) {
    const old = previous.get(key);
    if (old && old.length === list.length && old.every((c, i) => c === list[i])) next.set(key, old);
  }
  return next;
}
const conversationIndex = computed<ConversationIndex>(() => {
  const roots = new Map<Id | null, Conversation[]>();
  const children = new Map<Id, Conversation[]>();
  const sides = new Map<Id, Conversation[]>();
  const add = <K>(map: Map<K, Conversation[]>, key: K, c: Conversation) => {
    const list = map.get(key);
    if (list) list.push(c);
    else map.set(key, [c]);
  };
  for (const c of store.conversations.values()) {
    if (c.sideOf != null) add(sides, c.sideOf, c);
    else if (c.parentId === null) add(roots, c.projectId, c);
    else add(children, c.parentId, c);
  }
  const activeRoots = new Map<Id | null, Conversation[]>();
  for (const [key, list] of roots) {
    list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.sortOrder - b.sortOrder || b.id - a.id);
    activeRoots.set(key, list.filter((c) => !c.archived));
  }
  for (const list of children.values()) list.sort((a, b) => a.id - b.id);
  for (const list of sides.values()) list.sort((a, b) => b.id - a.id);
  previousIndex = {
    roots: stable(roots, previousIndex?.roots),
    activeRoots: stable(activeRoots, previousIndex?.activeRoots),
    children: stable(children, previousIndex?.children),
    sides: stable(sides, previousIndex?.sides),
  };
  return previousIndex;
});

/** Conversations d'un projet (hors sous-agents), dans l'ordre de la barre latérale. Liste partagée : ne pas la modifier. */
export function conversationsIn(projectId: Id | null, includeArchived: boolean): Conversation[] {
  const index = conversationIndex.value;
  return (includeArchived ? index.roots : index.activeRoots).get(projectId) ?? NONE;
}

/** Ce qui attend l'utilisateur dans cette conversation ou l'un de ses sous-agents. */
export function attentionOf(id: Id): ConversationAttention | null {
  const own = store.conversations.get(id)?.attention ?? null;
  if (own) return own;
  for (const c of subagentsOf(id)) {
    const a = attentionOf(c.id);
    if (a) return a;
  }
  return null;
}

/** Élément de la carte « À reprendre » : conversation qui attend l'utilisateur, ou terminée sans avoir été vue. */
export interface SurfacedConversation {
  conversation: Conversation;
  attention: ConversationAttention | null;
  finishedAt: number | null;
}

/**
 * Carte « À reprendre » (réglage chat.surfaceAttention) : d'abord ce qui attend une réponse, puis les
 * conversations terminées, de la plus récente à la plus ancienne. Archivées et sous-agents exclus
 * (l'attente d'un sous-agent remonte sur sa conversation principale).
 */
export const surfacedConversations = computed<SurfacedConversation[]>(() => {
  if (!store.settings?.chat.surfaceAttention) return [];
  const waiting: SurfacedConversation[] = [];
  const finished: SurfacedConversation[] = [];
  for (const c of store.conversations.values()) {
    if (c.parentId !== null || c.sideOf != null || c.archived) continue;
    const attention = attentionOf(c.id);
    const finishedAt = store.finishedUnseen.get(c.id) ?? null;
    if (attention) waiting.push({ conversation: c, attention, finishedAt });
    else if (finishedAt !== null && !c.generating) finished.push({ conversation: c, attention: null, finishedAt });
  }
  waiting.sort((a, b) => b.conversation.id - a.conversation.id);
  finished.sort((a, b) => b.finishedAt! - a.finishedAt!);
  return [...waiting, ...finished];
});

/** Attentes qui arrêtent le modèle tant que l'utilisateur n'a pas répondu (des propositions ne l'arrêtent pas). */
const BLOCKING: readonly ConversationAttention[] = ['permission', 'question', 'loop'];

/** Le modèle avance-t-il encore ? Une conversation qui ne fait qu'attendre des sous-agents bloqués n'avance pas. */
export function progressing(id: Id): boolean {
  const c = store.conversations.get(id);
  if (!c?.generating || (c.attention && BLOCKING.includes(c.attention))) return false;
  const running = subagentsOf(id).filter((s) => s.generating);
  return running.length === 0 || running.some((s) => progressing(s.id));
}

/** Discussions latérales d'une conversation (panneau de travail), la plus récente d'abord. Liste partagée : ne pas la modifier. */
export function sidesOf(mainId: Id): Conversation[] {
  return conversationIndex.value.sides.get(mainId) ?? NONE;
}

/** Sous-conversations des agents délégués par une conversation, dans l'ordre de création. Liste partagée : ne pas la modifier. */
export function subagentsOf(parentId: Id): Conversation[] {
  return conversationIndex.value.children.get(parentId) ?? NONE;
}

export async function loadMessages(conversationId: Id): Promise<void> {
  const ref = messagesOf(conversationId);
  store.loadingMessages = true;
  try {
    const [messages, queue, compactions, proposals] = await Promise.all([
      api.call('messages.list', { conversationId }),
      api.call('queue.list', { conversationId }),
      api.call('compactions.list', { conversationId }),
      api.call('proposals.list', { conversationId }),
    ]);
    ref.value = messages;
    loadedIds.add(conversationId);
    store.proposals.set(conversationId, proposals);
    store.queues.set(conversationId, queue);
    store.compactions.set(conversationId, compactions);
  } finally {
    store.loadingMessages = false;
  }
}

/**
 * Messages d'une conversation suivie hors du chat (vue des sous-agents) : lus une fois, puis tenus à
 * jour par les événements du moteur comme ceux de la conversation affichée.
 */
export async function ensureMessages(conversationId: Id): Promise<void> {
  if (loadedIds.has(conversationId) && messageCache.has(conversationId)) return;
  loadedIds.add(conversationId);
  const ref = messagesOf(conversationId);
  try {
    const listed = await api.call('messages.list', { conversationId });
    // Messages arrivés par les événements pendant la lecture : gardés s'ils manquent à la liste.
    const known = new Set(listed.map((m) => m.id));
    ref.value = [...listed, ...ref.value.filter((m) => !known.has(m.id))];
  } catch (e) {
    loadedIds.delete(conversationId);
    throw e;
  }
}

/**
 * Messages gardés en mémoire : la conversation affichée, celles qui travaillent et les dernières
 * ouvertes. Les autres sont libérées (elles sont relues à l'ouverture) : une longue session où l'on
 * passe par des dizaines de longues conversations ne garde pas tous leurs messages en mémoire.
 */
const KEEP_RECENT = 6;
const recent: Id[] = [];
/** Conversations affichées ailleurs que dans le chat (discussion latérale du panneau) : jamais libérées. */
const retained = new Map<Id, number>();
export function retainMessages(id: Id): () => void {
  retained.set(id, (retained.get(id) ?? 0) + 1);
  return () => {
    const n = (retained.get(id) ?? 1) - 1;
    if (n > 0) retained.set(id, n);
    else retained.delete(id);
  };
}
function releaseMessages(): void {
  for (const id of [...messageCache.keys()]) {
    if (id === store.activeId || recent.includes(id) || retained.has(id) || store.conversations.get(id)?.generating) continue;
    messageCache.delete(id);
    loadedIds.delete(id);
  }
}

export async function openConversation(id: Id | null): Promise<void> {
  store.activeId = id;
  if (id === null) return;
  markSeen([id]);
  const at = recent.indexOf(id);
  if (at !== -1) recent.splice(at, 1);
  recent.unshift(id);
  recent.length = Math.min(recent.length, KEEP_RECENT);
  releaseMessages();
  await loadMessages(id);
}

/** Copie dans `target` les champs de `next` qui ont changé (les objets identiques en contenu sont conservés). */
function mergeInto<T extends object>(target: T, next: T): void {
  for (const key of Object.keys(next) as (keyof T)[]) {
    const a = target[key];
    const b = next[key];
    if (a === b) continue;
    if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b)) continue;
    target[key] = b;
  }
}

function applyDelta(message: Message, d: MessageDelta): void {
  if (d.kind === 'part') {
    message.parts[d.partIndex] = { ...d.part };
  } else if (d.kind === 'text' || d.kind === 'reasoning') {
    const part = message.parts[d.partIndex];
    if (part && (part.type === 'text' || part.type === 'reasoning')) part.text += d.text;
  } else if (d.kind === 'status') {
    message.status = d.status;
  }
}

/** Fichier en cours d'écriture par le modèle : aperçu éphémère, absent du message enregistré. */
export interface ToolDraft {
  index: number;
  name: string;
  path: string | null;
  text: string;
}
export const toolDrafts = reactive(new Map<Id, ToolDraft[]>());

/** Version de rendu par message : incrémentée à chaque delta pour un rendu ciblé. */
export const messageVersions = reactive(new Map<Id, number>());

function bump(id: Id) {
  messageVersions.set(id, (messageVersions.get(id) ?? 0) + 1);
}

function wireEvents(): void {
  api.on('settings.changed', (s) => (store.settings = s));
  api.on('projects.changed', ({ projects }) => (store.projects = projects));
  api.on('providers.changed', ({ providers }) => (store.providers = providers));
  api.on('conversation.changed', ({ conversation }) => {
    // Mise à jour en place : seuls les champs réellement modifiés réveillent l'interface (une conversation
    // qui travaille est signalée à chaque message ; la remplacer redessinait toute la barre latérale).
    const current = store.conversations.get(conversation.id);
    if (current) mergeInto(current, conversation);
    else store.conversations.set(conversation.id, conversation);
  });
  api.on('conversation.deleted', ({ id }) => {
    store.conversations.delete(id);
    markSeen([id]);
    messageCache.delete(id);
    loadedIds.delete(id);
    if (store.activeId === id) store.activeId = null;
  });
  api.on('conversations.reordered', ({ ids }) => {
    ids.forEach((id, i) => {
      const c = store.conversations.get(id);
      if (c) c.sortOrder = i + 1;
    });
  });
  api.on('message.added', ({ message }) => {
    const ref = messageCache.get(message.conversationId);
    if (!ref) return;
    if (ref.value.some((m) => m.id === message.id)) return;
    ref.value = [...ref.value, message];
  });
  api.on('message.updated', ({ message }) => {
    const ref = messageCache.get(message.conversationId);
    if (!ref) return;
    const index = ref.value.findIndex((m) => m.id === message.id);
    if (index === -1) return;
    const next = ref.value.slice();
    next[index] = message;
    ref.value = next;
    bump(message.id);
  });
  api.on('message.delta', ({ conversationId, messageId, deltas }) => {
    const ref = messageCache.get(conversationId);
    const message = ref?.value.find((m) => m.id === messageId);
    if (!message || !ref) return;
    for (const d of deltas) applyDelta(message, d);
    bump(messageId);
    triggerRef(ref);
  });
  api.on('tool.draft', ({ messageId, drafts }) => {
    if (!drafts) {
      toolDrafts.delete(messageId);
      return;
    }
    if (!toolDrafts.has(messageId)) toolDrafts.set(messageId, []);
    const list = toolDrafts.get(messageId)!;
    for (const d of drafts) {
      const draft = list.find((x) => x.index === d.index);
      if (draft) Object.assign(draft, { path: d.path, text: draft.text.slice(0, d.offset) + d.append });
      else list.push({ index: d.index, name: d.name, path: d.path, text: d.append });
    }
  });
  api.on('queue.changed', ({ conversationId, items }) => store.queues.set(conversationId, items));
  api.on('templates.changed', ({ templates }) => (store.templates = templates));
  api.on('compaction.added', ({ compaction }) => {
    const list = store.compactions.get(compaction.conversationId) ?? [];
    store.compactions.set(compaction.conversationId, [...list, compaction]);
  });
  api.on('conversation.messagesReset', ({ conversationId }) => {
    if (messageCache.has(conversationId)) void loadMessages(conversationId);
  });
  api.on('log.error', (e) => store.engineErrors.push(e));
  api.on('updates.changed', (state) => (store.update = state));
  api.on('server.changed', (status) => (store.server = status));
  api.on('quick.changed', (status) => (store.quick = status));
  api.on('permission.requested', (r) => store.permissionRequests.push(r));
  api.on('permission.resolved', ({ requestId }) => {
    store.permissionRequests = store.permissionRequests.filter((r) => r.requestId !== requestId);
  });
  api.on('loop.detected', (r) => store.loopReports.push(r));
  api.on('loop.resolved', ({ conversationId }) => {
    store.loopReports = store.loopReports.filter((r) => r.conversationId !== conversationId);
  });
  api.on('proposals.changed', ({ conversationId, proposals }) => store.proposals.set(conversationId, proposals));
  api.on('conversation.attention', ({ conversationId, attention }) => {
    const c = store.conversations.get(conversationId);
    if (c) c.attention = attention;
  });
  api.on('generation.state', (state) => {
    const c = store.conversations.get(state.conversationId);
    if (state.status === 'finished') {
      store.generations.delete(state.conversationId);
      if (c?.generating) markFinished(state.conversationId);
    } else {
      store.generations.set(state.conversationId, state);
      markSeen([state.conversationId]);
    }
    if (c) c.generating = state.status !== 'finished';
  });
}

export async function reloadAll(): Promise<void> {
  const [info, settings, projects, providers, presets, conversations, active, templates] = await Promise.all([
    api.call('app.info'),
    api.call('settings.get'),
    api.call('projects.list'),
    api.call('providers.list'),
    api.call('providers.presets'),
    api.call('conversations.list', { includeArchived: true, includeSubagents: true }),
    api.call('chat.active'),
    api.call('templates.list'),
  ]);
  store.permissionRequests = await api.call('permissions.pending');
  store.update = await api.call('updates.status').catch(() => null);
  store.server = await api.call('server.status').catch(() => null);
  store.quick = await api.call('quick.status').catch(() => null);
  Object.assign(store, { info, settings, projects, providers, presets, templates });
  store.conversations = new Map(conversations.map((c) => [c.id, c]));
  store.generations = new Map(active.map((g) => [g.conversationId, g]));
  // Conversations disparues ou reparties depuis le dernier lancement : retirées de « À reprendre ».
  if (store.finishedUnseen.size === 0) store.finishedUnseen = loadFinished();
  markSeen([...store.finishedUnseen.keys()].filter((id) => !store.conversations.has(id) || store.conversations.get(id)!.generating));
  if (store.activeId !== null) {
    if (store.conversations.has(store.activeId)) await loadMessages(store.activeId);
    else store.activeId = null;
  }
}

export async function initStore(): Promise<void> {
  wireEvents();
  host.onEngineProblem((problem) => (store.engineProblem = problem));
  // Moteur relancé après un arrêt inattendu : on relit tout depuis la base.
  host.onEngineRestarted(() => {
    store.engineProblem = null;
    void reloadAll();
  });
  // Conversation demandée depuis une fenêtre d'outil (vue des sous-agents détachée).
  host.onOpenConversation((id) => void openConversation(id));
  store.renderer = await host.info();
  store.engineProblem = store.renderer?.engineProblem ?? null;
  await reloadAll();
  store.ready = true;
}

export function providerById(id: Id | null | undefined): Provider | null {
  if (id === null || id === undefined) return null;
  return store.providers.find((p) => p.id === id) ?? null;
}
