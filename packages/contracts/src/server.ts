import type { MessagePart, MessageStatus, ModelCapabilities, ProviderKind } from './model.ts';
import type { MessageDelta } from './api.ts';
import type { PermissionPolicy } from './tools.ts';

// Serveur Monolith : contrats communs au serveur, au moteur (client) et aux interfaces.
// Les identifiants d'utilisateur, d'espace et de fournisseur partagé sont ceux du serveur.

/** Protocole client-serveur : incrémenté à chaque changement incompatible de l'API ou du WebSocket. */
export const SERVER_PROTOCOL = 1;
/** Plus ancien protocole du pair (client ou serveur) que cette version accepte. */
export const SERVER_PROTOCOL_MIN = 1;
export const SERVER_DEFAULT_PORT = 5800;

export type ServerRole = 'admin' | 'member';
export type SpaceRole = 'manager' | 'member';

/** Skill géré par le serveur : imposé (l'utilisateur ne peut pas le changer) ou proposé (appliqué une fois, modifiable). */
export type SkillPolicy = 'forced-off' | 'default-off' | 'default-on' | 'forced-on';
export const SKILL_POLICIES: SkillPolicy[] = ['forced-off', 'default-off', 'default-on', 'forced-on'];

/** Clés utilisées pour les modèles : partagées du serveur (relais), personnelles du poste, ou les deux. */
export type KeyMode = 'shared' | 'own' | 'both';
export const KEY_MODES: KeyMode[] = ['shared', 'own', 'both'];

/** Valeur imposée, ou proposée (appliquée une fois au poste, modifiable ensuite). */
export interface ValuePolicy<T> {
  mode: 'forced' | 'default';
  value: T;
}

/** Règle d'autorisation imposée par le serveur : évaluée avant les règles du poste. */
export interface PolicyRule {
  /** Nom d'outil exact, ou `*`. */
  tool: string;
  /** Famille d'outils, ou `*`. */
  family: string;
  /** Motif de ressource (glob de chemin, commande, hôte) ; vide = toute ressource. */
  resource: string;
  decision: 'allow' | 'deny' | 'ask';
}

/**
 * Configuration proposée ou imposée aux postes. Définie par espace et par utilisateur : celle de
 * l'utilisateur s'applique par-dessus celle de son espace actif (champ par champ, skill par skill).
 */
export interface ServerPolicy {
  /** Skills gérés ; un skill absent reste libre. */
  skills: Record<string, SkillPolicy>;
  /** Politique d'autorisation des outils ; null : libre (ou héritée de l'espace). */
  permissionPolicy: ValuePolicy<PermissionPolicy> | null;
  /** Règles d'autorisation imposées. Celles de l'utilisateur passent avant celles de l'espace. */
  rules: PolicyRule[];
  /** null : hérité de l'espace (au niveau de l'espace : les deux). */
  keyMode: KeyMode | null;
  /**
   * Modèles partagés proposés : `<fournisseur>:<modèle>`, `<fournisseur>:*` ou `*` (tous) ; null : hérité
   * de l'espace (au niveau de l'espace : tous).
   */
  models: string[] | null;
}

export const EMPTY_POLICY: ServerPolicy = { skills: {}, permissionPolicy: null, rules: [], keyMode: null, models: null };

/** Politique résultante pour un utilisateur dans son espace actif. */
export interface EffectivePolicy {
  skills: Record<string, SkillPolicy>;
  permissionPolicy: ValuePolicy<PermissionPolicy> | null;
  rules: PolicyRule[];
  keyMode: KeyMode;
  models: string[];
}

/** Nettoie une politique reçue (API ou base) : valeurs inconnues retirées. */
export function cleanPolicy(raw: unknown): ServerPolicy {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof ServerPolicy, unknown>>;
  const skills: Record<string, SkillPolicy> = {};
  if (p.skills && typeof p.skills === 'object') {
    for (const [k, v] of Object.entries(p.skills as Record<string, unknown>)) {
      if (/^[\w:.-]{1,80}$/.test(k) && SKILL_POLICIES.includes(v as SkillPolicy)) skills[k] = v as SkillPolicy;
    }
  }
  const POLICIES: PermissionPolicy[] = ['deny_all', 'ask', 'rules', 'auto', 'allow_all'];
  const pp = p.permissionPolicy as ValuePolicy<PermissionPolicy> | null | undefined;
  const permissionPolicy = pp && (pp.mode === 'forced' || pp.mode === 'default') && POLICIES.includes(pp.value) ? { mode: pp.mode, value: pp.value } : null;
  const rules: PolicyRule[] = [];
  if (Array.isArray(p.rules)) {
    for (const r of p.rules.slice(0, 200) as Partial<PolicyRule>[]) {
      if (!r || typeof r !== 'object' || !['allow', 'deny', 'ask'].includes(r.decision as string)) continue;
      const text = (v: unknown, def: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 400) : def);
      rules.push({ tool: text(r.tool, '*'), family: text(r.family, '*'), resource: typeof r.resource === 'string' ? r.resource.trim().slice(0, 400) : '', decision: r.decision as PolicyRule['decision'] });
    }
  }
  const keyMode = KEY_MODES.includes(p.keyMode as KeyMode) ? (p.keyMode as KeyMode) : null;
  const models = Array.isArray(p.models) ? [...new Set((p.models as unknown[]).filter((m): m is string => typeof m === 'string' && /^(\*|\d+:.+)$/.test(m)).map((m) => m.slice(0, 300)))].slice(0, 2000) : null;
  return { skills, permissionPolicy, rules, keyMode, models };
}

/** Politique de l'espace actif, puis celle de l'utilisateur par-dessus. */
export function mergePolicies(space: ServerPolicy | null, user: ServerPolicy | null): EffectivePolicy {
  const s = space ?? EMPTY_POLICY;
  const u = user ?? EMPTY_POLICY;
  return {
    skills: { ...s.skills, ...u.skills },
    permissionPolicy: u.permissionPolicy ?? s.permissionPolicy,
    rules: [...u.rules, ...s.rules],
    keyMode: u.keyMode ?? s.keyMode ?? 'both',
    models: u.models ?? s.models ?? ['*'],
  };
}

/** Un modèle partagé est proposé par la politique. */
export function modelAllowed(models: readonly string[], providerId: number, modelId: string): boolean {
  return models.includes('*') || models.includes(`${providerId}:*`) || models.includes(`${providerId}:${modelId}`);
}

/** Valeur effective d'un skill : imposée, proposée ou libre (null). */
export function skillForced(state: SkillPolicy | undefined): boolean | null {
  return state === 'forced-on' ? true : state === 'forced-off' ? false : null;
}

/** Compatibilité de ce poste avec un serveur (et inversement), d'après leurs protocoles. */
export type ServerCompatibility = 'ok' | 'client-too-old' | 'server-too-old';

export function serverCompatibility(peer: { protocol: number; protocolMin: number }, own = { protocol: SERVER_PROTOCOL, protocolMin: SERVER_PROTOCOL_MIN }): ServerCompatibility {
  if (peer.protocol < own.protocolMin) return 'server-too-old';
  if (own.protocol < peer.protocolMin) return 'client-too-old';
  return 'ok';
}

/** Informations publiques du serveur (sans authentification). */
export interface ServerInfo {
  name: string;
  version: string;
  protocol: number;
  protocolMin: number;
  /** Aucun administrateur : la page d'initialisation est ouverte. */
  setupRequired: boolean;
  /** Dernière version publiée connue du serveur (null : inconnue, vérification désactivée ou hors ligne). */
  latestVersion: string | null;
}

/** Poste qui se connecte : application, version et protocole (connus du serveur, affichés dans l'administration). */
export interface ClientIdentity {
  app: 'desktop' | 'cli' | 'web';
  version: string;
  platform: string;
  protocol: number;
}

export interface ServerUser {
  id: number;
  email: string;
  name: string;
  role: ServerRole;
  disabled: boolean;
  /** Couleur de l'utilisateur (bulles des conversations à plusieurs). */
  color: string;
  createdAt: string;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
}

export interface Space {
  id: number;
  name: string;
  description: string;
  color: string;
  memberCount: number;
  createdAt: string;
}

/** Espace vu par un membre : son rôle dedans. */
export interface MySpace {
  id: number;
  name: string;
  description: string;
  color: string;
  role: SpaceRole;
}

export interface SpaceMember {
  userId: number;
  name: string;
  email: string;
  color: string;
  role: SpaceRole;
  addedAt: string;
}

/** Types de connexion partageables : leurs requêtes passent par le relais du serveur, qui ajoute la clé. */
export const SHAREABLE_KINDS: ProviderKind[] = ['openai-compatible', 'deepseek', 'anthropic', 'gemini'];

export interface SharedModel {
  id: string;
  label: string;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  capabilities: ModelCapabilities;
}

/** Fournisseur partagé vu par un poste : la clé reste sur le serveur. */
export interface SharedProviderInfo {
  id: number;
  name: string;
  kind: ProviderKind;
  preset: string;
  models: SharedModel[];
}

/** Fournisseur partagé vu par l'administration. */
export interface SharedProviderAdmin extends SharedProviderInfo {
  baseUrl: string;
  enabled: boolean;
  hasKey: boolean;
  keyHint: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SharedProviderInput {
  name: string;
  kind: ProviderKind;
  preset?: string;
  baseUrl: string;
  enabled?: boolean;
  /** Absente : clé inchangée ; chaîne vide : clé retirée. */
  apiKey?: string;
  models?: SharedModel[];
}

/** Configuration d'un poste connecté, pour son espace actif. */
export interface ClientConfig {
  server: ServerInfo;
  user: ServerUser;
  spaces: MySpace[];
  activeSpaceId: number | null;
  policy: EffectivePolicy;
  /** Fournisseurs partagés et modèles proposés par la politique (vide si les clés partagées ne sont pas permises). */
  providers: SharedProviderInfo[];
  announcement: string | null;
}

export interface LoginResult {
  token: string;
  expiresAt: string;
  user: ServerUser;
}

// Base de connaissance : globale (`global`) et par espace (`space:<id>`), en lecture seule pour les postes.

export type KbRootId = 'global' | `space:${number}`;

export interface KbEntry {
  /** Chemin relatif à la racine, séparateur `/`. */
  path: string;
  dir: boolean;
  size: number;
  modifiedAt: string;
}

export interface KbRoot {
  id: KbRootId;
  label: string;
  entries: KbEntry[];
  /** Liste tronquée (trop de fichiers). */
  truncated: boolean;
}

export interface KbSearchHit {
  root: KbRootId;
  path: string;
  line: number;
  snippet: string;
}

// Mémoire serveur : informations partagées avec les membres d'un espace.

export interface ServerMemory {
  id: number;
  spaceId: number;
  title: string;
  content: string;
  tags: string[];
  authorId: number | null;
  authorName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ServerMemoryInput {
  spaceId: number;
  title: string;
  content: string;
  tags?: string[];
}

// Conversations à plusieurs : l'IA tourne chez le propriétaire, le serveur relaie et conserve les messages.

/** `every` : chaque message reçoit une réponse ; `mention` : seulement ceux qui mentionnent @IA. */
export type CollabAiMode = 'every' | 'mention';

/** Auteur d'un message humain d'une conversation à plusieurs. */
export interface MessageAuthor {
  id: number;
  name: string;
  color: string;
}

export interface CollabParticipant {
  userId: number;
  name: string;
  color: string;
  online: boolean;
}

export interface CollabConversation {
  id: string;
  spaceId: number;
  ownerId: number;
  ownerName: string;
  title: string;
  aiMode: CollabAiMode;
  participants: CollabParticipant[];
  /** Le propriétaire est connecté : l'IA peut répondre. */
  ownerOnline: boolean;
  closed: boolean;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  messageCount: number;
}

export interface CollabMessage {
  /** Identifiant serveur du message. */
  id: number;
  seq: number;
  role: 'user' | 'assistant' | 'system';
  author: MessageAuthor | null;
  parts: MessagePart[];
  status: MessageStatus;
  /** Modèle de la réponse (messages de l'IA). */
  model: string | null;
  /** Identifiant du message chez le propriétaire (null : message d'un participant pas encore repris). */
  ownerMessageId: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Message publié par le propriétaire (création ou mise à jour). */
export interface CollabPublish {
  ownerMessageId: number;
  role: 'user' | 'assistant' | 'system';
  /** Message d'un participant repris par le propriétaire : identifiant serveur d'origine. */
  serverId?: number | null;
  authorId?: number | null;
  parts: MessagePart[];
  status: MessageStatus;
  model: string | null;
}

export interface CollabCreateInput {
  spaceId: number;
  title: string;
  aiMode: CollabAiMode;
  participantIds: number[];
}

/** Mention de l'IA dans un message (mode `mention`). */
export function mentionsAi(text: string): boolean {
  return /(^|[\s(])@(ia|ai|assistant|monolith)\b/i.test(text);
}

// Statistiques.

/** Consommation déclarée par un poste (compteurs seulement, jamais le contenu). */
export interface ClientUsageEvent {
  /** Identifiant unique côté poste (évite les doublons si l'envoi est répété). */
  id: string;
  at: string;
  kind: string;
  providerKind: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
  status: string;
  spaceId: number | null;
}

export interface ClientSession {
  sessionId: number;
  userId: number;
  userName: string;
  app: string;
  version: string;
  platform: string;
  protocol: number;
  compatibility: ServerCompatibility;
  lastSeenAt: string;
  online: boolean;
}

export interface AnalyticsData {
  days: number;
  totals: {
    users: number;
    activeUsers: number;
    onlineUsers: number;
    spaces: number;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    relayRequests: number;
    collabConversations: number;
    collabMessages: number;
    memories: number;
    kbFiles: number;
    kbBytes: number;
  };
  daily: { day: string; requests: number; relayRequests: number; inputTokens: number; outputTokens: number; activeUsers: number }[];
  byModel: { model: string; providerKind: string; requests: number; inputTokens: number; outputTokens: number }[];
  byUser: { userId: number; name: string; requests: number; inputTokens: number; outputTokens: number; lastSeenAt: string | null }[];
  bySpace: { spaceId: number; name: string; members: number; requests: number; inputTokens: number; outputTokens: number }[];
  clients: ClientSession[];
}

export interface AuditEntry {
  id: number;
  at: string;
  actorId: number | null;
  actorName: string | null;
  action: string;
  target: string;
  detail: string;
}

export type ServerUpdateMode = 'off' | 'notify' | 'auto';

export interface ServerUpdateState {
  current: string;
  mode: ServerUpdateMode;
  checking: boolean;
  checkedAt: string | null;
  error: string | null;
  /** Version publiée plus récente (GitHub). */
  available: { version: string; url: string; notes: string; asset: string; size: number } | null;
  /** Exécutable déposé à côté du serveur (`<nom>.update`), installé sur action de l'administrateur. */
  local: { file: string; version: string | null; error: string | null } | null;
  /** Installation possible (exécutable autonome). */
  canApply: boolean;
  reason: string | null;
  installing: boolean;
}

// Installation du serveur comme service (démarrage automatique et relance s'il s'arrête).

export type ServicePlatform = 'windows' | 'linux' | 'macos' | 'other';
/** `system` : au démarrage de la machine (droits administrateur) ; `user` : à l'ouverture de la session de l'utilisateur. */
export type ServiceScope = 'user' | 'system';
export type ServiceAction = 'install' | 'uninstall' | 'start' | 'stop';

/** Ce que l'installation écrit et exécute (aussi pour une installation à la main, sans les droits). */
export interface ServicePlan {
  scope: ServiceScope;
  files: { path: string; content: string }[];
  install: string[];
  uninstall: string[];
  start: string[];
  stop: string[];
}

export interface ServiceStatus {
  platform: ServicePlatform;
  supported: boolean;
  /** Nom de la tâche planifiée, de l'unité systemd ou de l'agent launchd. */
  name: string;
  installed: boolean;
  installedScope: ServiceScope | null;
  /** État rapporté par le système (« Running », « active »…), quand il est connu. */
  state: string | null;
  /** Le serveur dispose des droits administrateur (nécessaires pour un démarrage avec la machine). */
  elevated: boolean;
  /** Ce serveur tourne déjà sous le service. */
  supervised: boolean;
  /** Exécutable autonome (sinon : Node et le bundle, déconseillé pour un service). */
  standalone: boolean;
  /** Commande lancée par le service. */
  command: string;
  logFile: string;
  warnings: string[];
  plans: ServicePlan[];
}

export interface ServiceActionResult {
  ok: boolean;
  dryRun: boolean;
  commands: string[];
  output: string;
  status: ServiceStatus;
  /** Ce serveur s'arrête pour laisser la place au service (la page se reconnecte au service). */
  handover: boolean;
}

/** Messages WebSocket envoyés par un poste. */
export type ClientWsMessage =
  | { type: 'hello'; token: string; client: ClientIdentity; spaceId: number | null }
  | { type: 'space'; spaceId: number | null }
  | { type: 'collab.subscribe'; id: string }
  | { type: 'collab.unsubscribe'; id: string }
  | { type: 'collab.publish'; id: string; message: CollabPublish }
  | { type: 'collab.delta'; id: string; ownerMessageId: number; deltas: MessageDelta[] }
  | { type: 'ping' };

/** Messages WebSocket envoyés par le serveur. */
export type ServerWsMessage =
  | { type: 'welcome'; userId: number; server: ServerInfo }
  | { type: 'config.changed' }
  | { type: 'memory.changed'; spaceId: number }
  | { type: 'kb.changed'; root: KbRootId }
  | { type: 'collab.changed'; conversation: CollabConversation }
  | { type: 'collab.removed'; id: string }
  | { type: 'collab.message'; id: string; message: CollabMessage }
  | { type: 'collab.delta'; id: string; messageId: number; deltas: MessageDelta[] }
  | { type: 'announcement'; text: string | null }
  | { type: 'restarting'; reason: string }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong' };

/** Couleurs attribuées aux utilisateurs (lisibles en clair et en sombre). */
export const USER_COLORS = ['#5b5bd6', '#0d9488', '#d97706', '#db2777', '#2563eb', '#16a34a', '#9333ea', '#dc2626', '#0891b2', '#ca8a04'];
