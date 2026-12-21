<script lang="ts">
import { reactive as moduleReactive } from 'vue';
import type { Id as ModuleId } from '@monolith/contracts';
import { api as moduleApi } from '../api.ts';

/** Conversations dont un envoi se prépare (le composant d'édition est partagé entre conversations). */
const sendingIds = moduleReactive(new Set<ModuleId>());
/** Serveurs MCP en cours de connexion : affichés pendant un envoi qui les attend. */
const mcpConnecting = moduleReactive<string[]>([]);
moduleApi.on('mcp.changed', ({ servers }) => mcpConnecting.splice(0, mcpConnecting.length, ...servers.filter((s) => s.status === 'connecting').map((s) => s.name)));
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import Popover from 'primevue/popover';
import Menu from 'primevue/menu';
import { useToast } from 'primevue/usetoast';
import { ATTACHMENT_LIMITS, REASONING_ORDER, selectableLevels, type AttachmentRef, type Conversation, type ContextUsage, type ConversationPatch, type ReasoningLevel, type CustomSkill, type SkillInfo } from '@monolith/contracts';
import { api, errorCode, errorMessage, host } from '../api.ts';
import { messagesOf, openConversation, providerById, store } from '../stores/app.ts';
import { attachPaths, uploadFiles, formatSize } from '../lib/attachments.ts';
import { chatActions } from '../lib/chat-actions.ts';
import { throughput } from '../lib/format.ts';
import ModelPicker from './ModelPicker.vue';
import QuickSettings from './QuickSettings.vue';
import ContextRing from './ContextRing.vue';
import AttachmentChip from './AttachmentChip.vue';
import TemplatesDialog from './TemplatesDialog.vue';
import VoiceControls from './VoiceControls.vue';

const props = defineProps<{ conversation: Conversation }>();
const emit = defineEmits<{ sent: []; 'open-goal': [] }>();
const { t, te } = useI18n();
const toast = useToast();
const actions = chatActions(toast);

const text = ref(props.conversation.draft);
const attachments = ref<AttachmentRef[]>([...props.conversation.draftAttachments]);
const textarea = ref<HTMLTextAreaElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const expanded = ref(false);
const expandedArea = ref<HTMLTextAreaElement | null>(null);
const lines = computed(() => text.value.split('\n').length);
const generating = computed(() => props.conversation.generating);
const hasContent = computed(() => text.value.trim().length > 0 || attachments.value.length > 0);
/** Copie d'une conversation partagée par un autre poste : l'IA y répond depuis le poste du propriétaire. */
const guest = computed(() => props.conversation.collab?.role === 'participant');
const sharingEnded = computed(() => guest.value && !!props.conversation.collab?.ended);
const canSend = computed(() => hasContent.value && !sending.value && !sharingEnded.value);
/** Pourquoi le bouton d'envoi est grisé (infobulle) : null s'il est utilisable. */
const blockedReason = computed(() => {
  if (sharingEnded.value) return t('serverClient.collab.ended');
  if (sending.value) return props.conversation.mode === 'agent' ? t('composer.sendBlocked.sendingAgent') : t('composer.sendBlocked.sending');
  if (!hasContent.value) return t('composer.sendBlocked.empty');
  return null;
});
const MAX_VISIBLE_LINES = 10;
/** Conversation d'un sous-agent : le message n'est envoyé qu'à lui, rappelé au-dessus de la saisie. */
const parentOf = computed(() => (props.conversation.parentId !== null ? (store.conversations.get(props.conversation.parentId) ?? null) : null));

/**
 * Texte lu à chaque saisie, y compris pendant une composition (IME, dictée, suggestions de texte de
 * Windows) : `v-model` attend la fin de la composition, le bouton restait grisé sur un texte visible.
 */
function onInput(e: Event) {
  const el = e.target as HTMLTextAreaElement;
  text.value = el.value;
  caret.value = el.selectionStart ?? el.value.length;
}

// ---------- Brouillon par conversation (texte et pièces jointes) ----------
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pendingDraft: { id: number; draft: string; attachmentIds: number[] } | null = null;
function flushDraft() {
  clearTimeout(saveTimer);
  if (!pendingDraft) return;
  const d = pendingDraft;
  pendingDraft = null;
  void api.call('conversations.saveDraft', { id: d.id, draft: d.draft, attachmentIds: d.attachmentIds }).catch(() => {
    // Moteur arrêté pendant l'enregistrement : le brouillon affiché est réenregistré, pas remplacé par l'ancien.
    if (!pendingDraft && props.conversation.id === d.id && text.value === d.draft) scheduleDraft();
  });
  const c = store.conversations.get(d.id);
  if (c) {
    c.draft = d.draft;
    c.draftAttachments = attachments.value.filter((a) => d.attachmentIds.includes(a.id));
  }
}
function scheduleDraft() {
  pendingDraft = { id: props.conversation.id, draft: text.value, attachmentIds: attachments.value.map((a) => a.id) };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushDraft, 400);
}
// Après la mise à jour du DOM : un texte vidé par programme (envoi, éditeur agrandi) est mesuré vide.
watch(
  text,
  () => {
    scheduleDraft();
    autoSize();
  },
  { flush: 'post' },
);
watch(attachments, scheduleDraft, { deep: true });
watch(
  () => props.conversation.id,
  async () => {
    flushDraft();
    loadDraft();
    await nextTick();
    autoSize();
    textarea.value?.focus();
  },
);
// Brouillon remplacé par le moteur (« Reprendre ici »).
watch(
  () => [props.conversation.draft, props.conversation.draftAttachments.map((a) => a.id).join(',')] as const,
  () => {
    // Envoi en cours : le texte affiché reste, même si le moteur redémarre pendant l'envoi.
    if (pendingDraft || sending.value) return;
    if (props.conversation.draft !== text.value || props.conversation.draftAttachments.length !== attachments.value.length) loadDraft();
  },
);
function loadDraft() {
  text.value = props.conversation.draft;
  attachments.value = [...props.conversation.draftAttachments];
  pendingDraft = null;
}
onBeforeUnmount(flushDraft);
window.addEventListener('beforeunload', flushDraft);
onBeforeUnmount(() => window.removeEventListener('beforeunload', flushDraft));

function autoSize() {
  const el = textarea.value;
  if (!el) return;
  el.style.height = 'auto';
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 22;
  const max = lineHeight * MAX_VISIBLE_LINES + 16;
  const next = `${Math.min(el.scrollHeight, max)}px`;
  if (el.style.height !== next) el.style.height = next;
}

// ---------- Envoi : direct, en file ou transmis pendant la génération ----------
const sending = computed(() => sendingIds.has(props.conversation.id));
/** Envoi qui tarde (connexion des serveurs MCP, démarrage de Chrome) : indiqué au-dessus de la barre d'outils. */
const slowSend = ref(false);
let slowTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  sending,
  (on) => {
    clearTimeout(slowTimer);
    slowSend.value = false;
    if (on) slowTimer = setTimeout(() => (slowSend.value = true), 800);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearTimeout(slowTimer));
const preparing = computed(() => (mcpConnecting.length ? t('composer.preparingMcp', { names: mcpConnecting.join(', ') }) : t('composer.preparing')));

async function send(mode: 'send' | 'queue' | 'steer' = generating.value ? 'queue' : 'send') {
  if (!canSend.value) return;
  // L'envoi appartient à sa conversation : l'utilisateur peut en ouvrir une autre pendant qu'il se prépare.
  const id = props.conversation.id;
  const sentText = text.value;
  const sentAttachments = attachments.value;
  const here = () => props.conversation.id === id;
  sendingIds.add(id);
  try {
    clearTimeout(saveTimer);
    pendingDraft = null;
    // « /canvas <demande> » : impose le mode Canvas et envoie la demande, sans la commande.
    const canvas = canvasAvailable.value ? /^\/canvas\s+(\S[\s\S]*)$/.exec(sentText) : null;
    if (canvas && !props.conversation.canvas) await api.call('conversations.update', { id, patch: { canvas: true } });
    const r = await api.call('chat.send', { conversationId: id, input: { text: canvas?.[1] ?? sentText, attachmentIds: sentAttachments.map((a) => a.id), mode } });
    if (here()) {
      text.value = '';
      attachments.value = [];
      pendingDraft = null;
      clearTimeout(saveTimer);
      expanded.value = false;
    }
    const c = store.conversations.get(id);
    if (c) {
      c.draft = '';
      c.draftAttachments = [];
    }
    if (r.status === 'queued') toast.add({ severity: 'info', summary: t('queue.added'), life: 2000 });
    if (r.status === 'steered') toast.add({ severity: 'info', summary: t('queue.steered'), life: 3000 });
    if (here()) emit('sent');
  } catch (e) {
    const code = errorCode(e);
    toast.add({ severity: 'error', summary: t('chat.sendFailed'), detail: `${te(`errors.${code}`) ? t(`errors.${code}`) + ' — ' : ''}${errorMessage(e)}`, life: 7000 });
    // Message non envoyé : gardé comme brouillon (un moteur relancé recharge la conversation).
    if (here()) scheduleDraft();
    // Conversation quittée entre-temps : le message non envoyé reste son brouillon.
    const c = store.conversations.get(id);
    if (!here() && c) {
      c.draft = sentText;
      c.draftAttachments = sentAttachments;
      void api.call('conversations.saveDraft', { id, draft: sentText, attachmentIds: sentAttachments.map((a) => a.id) }).catch(() => undefined);
    }
  } finally {
    sendingIds.delete(id);
    await nextTick();
    if (here()) textarea.value?.focus();
  }
}

async function stop() {
  await api.call('chat.cancel', { conversationId: props.conversation.id }).catch(() => undefined);
}

// ---------- Commandes « / » ----------
interface SlashCommand {
  name: string;
  icon: string;
  /** Description affichée (sinon composer.slash.<nom>). */
  hint?: string;
  run: () => unknown;
}
/** Change la conversation (mode, réflexion, orchestration) et le confirme. */
async function patchConversation(patch: ConversationPatch, done: string) {
  try {
    await api.call('conversations.update', { id: props.conversation.id, patch });
    toast.add({ severity: 'success', summary: done, life: 2500 });
  } catch (e) {
    toast.add({ severity: 'error', summary: errorMessage(e), life: 5000 });
  }
}
const MODE_COMMANDS = [
  { name: 'chat', icon: 'pi-comment', mode: 'chat' },
  { name: 'plan', icon: 'pi-search', mode: 'plan' },
  { name: 'proposal', icon: 'pi-file-edit', mode: 'propose' },
  { name: 'execute', icon: 'pi-play', mode: 'execute' },
] as const;
const EFFORTS: ReasoningLevel[] = ['auto', ...REASONING_ORDER.filter((l) => l !== 'on')];
/** Niveaux de réflexion proposés : ceux déclarés par le modèle quand ils sont connus, sinon tous. */
const effortLevels = computed<ReasoningLevel[]>(() => {
  const provider = store.providers.find((p) => p.id === props.conversation.providerId);
  const caps = provider?.models.find((m) => m.id === props.conversation.model)?.capabilities;
  const known = selectableLevels(caps);
  return known.length > 1 ? known : EFFORTS;
});
// Skills intégrés (Terminal, Navigateur, Web…) et personnalisés : /skill-<id> les impose dans la conversation.
const customSkills = ref<CustomSkill[]>([]);
const builtInSkills = ref<SkillInfo[]>([]);
watch(
  () => [props.conversation.id, props.conversation.projectId] as const,
  async ([, projectId]) => {
    [customSkills.value, builtInSkills.value] = await Promise.all([api.call('skills.custom', { projectId }).catch(() => []), api.call('skills.list').catch(() => [])]);
  },
  { immediate: true },
);
const skillLabel = (id: string) => (te(`skills.names.${id}`) ? t(`skills.names.${id}`) : id);
function toggleSkill(name: string) {
  const forced = props.conversation.forcedSkills.includes(name);
  const next = forced ? props.conversation.forcedSkills.filter((n) => n !== name) : [...props.conversation.forcedSkills, name];
  return patchConversation({ forcedSkills: next }, forced ? t('composer.slash.skillOff', { name }) : t('composer.slash.skillOn', { name }));
}

/** Canvas : repose sur les blocs interactifs, indisponible quand leur réglage est coupé. */
const canvasAvailable = computed(() => store.settings?.render.interactiveHtml ?? true);

const COMMANDS = computed<SlashCommand[]>(() => [
  { name: 'compact', icon: 'pi-compress', run: () => actions.compact(props.conversation.id) },
  { name: 'export', icon: 'pi-download', run: () => actions.exportMarkdown(props.conversation.id, false) },
  { name: 'fork', icon: 'pi-clone', run: () => actions.fork(props.conversation.id) },
  { name: 'goal', icon: 'pi-flag', run: () => emit('open-goal') },
  { name: 'template', icon: 'pi-bookmark', run: () => (templatesOpen.value = true) },
  ...MODE_COMMANDS.map((c) => ({
    name: c.name,
    icon: c.icon,
    hint: t('composer.slash.mode', { mode: t(`modes.${c.mode}`) }),
    run: () => patchConversation(c.mode === 'chat' ? { mode: 'chat' } : { mode: 'agent', agentMode: c.mode }, t('composer.slash.modeDone', { mode: t(`modes.${c.mode}`) })),
  })),
  ...effortLevels.value.map((level) => ({
    name: `effort-${level}`,
    icon: 'pi-sparkles',
    hint: t('composer.slash.effort', { level: t(`reasoningLevels.${level}`) }),
    run: () => patchConversation({ reasoningLevel: level }, t('composer.slash.effortDone', { level: t(`reasoningLevels.${level}`) })),
  })),
  ...builtInSkills.value
    .filter((k) => k.available)
    .map((k) => ({
      name: `skill-${k.id}`,
      icon: 'pi-bolt',
      hint: props.conversation.forcedSkills.includes(k.id) ? t('composer.slash.skillRemove', { description: skillLabel(k.id) }) : t('composer.slash.skillForce', { description: skillLabel(k.id) }),
      run: () => toggleSkill(k.id),
    })),
  ...customSkills.value.filter((k) => !builtInSkills.value.some((b) => b.id === k.name)).map((k) => ({
    name: `skill-${k.name}`,
    icon: 'pi-book',
    hint: props.conversation.forcedSkills.includes(k.name) ? t('composer.slash.skillRemove', { description: k.description }) : t('composer.slash.skillForce', { description: k.description }),
    run: () => toggleSkill(k.name),
  })),
  {
    name: 'orchestration',
    icon: 'pi-sitemap',
    hint: props.conversation.orchestration ? t('composer.slash.orchestrationOff') : t('composer.slash.orchestrationOn'),
    run: () =>
      props.conversation.orchestration
        ? patchConversation({ orchestration: false }, t('composer.slash.orchestrationDisabled'))
        : patchConversation({ orchestration: true, mode: 'agent', ...(props.conversation.mode === 'chat' ? { agentMode: 'propose' as const } : {}) }, t('composer.slash.orchestrationEnabled')),
  },
  ...(canvasAvailable.value
    ? [
        {
          name: 'canvas',
          icon: 'pi-palette',
          hint: props.conversation.canvas ? t('composer.slash.canvasOff') : t('composer.slash.canvasOn'),
          run: () => patchConversation({ canvas: !props.conversation.canvas }, props.conversation.canvas ? t('composer.slash.canvasDisabled') : t('composer.slash.canvasEnabled')),
        },
      ]
    : []),
]);
const slashIndex = ref(0);
const slashMatches = computed(() => {
  const v = text.value;
  if (!v.startsWith('/') || /\s/.test(v)) return [];
  const q = v.slice(1).toLowerCase();
  return COMMANDS.value.filter((c) => c.name.startsWith(q));
});
watch(slashMatches, () => (slashIndex.value = 0));
function runSlash(cmd: SlashCommand) {
  text.value = '';
  void cmd.run();
}

// ---------- Mentions « @conversation » : la conversation choisie est jointe (transcription) ----------
const caret = ref(0);
/** Mention refermée par Échap (position du « @ ») : la liste ne revient qu'avec une nouvelle mention. */
const mentionDismissed = ref(-1);
const mentionIndex = ref(0);
function syncCaret(e: Event) {
  caret.value = (e.target as HTMLTextAreaElement).selectionStart ?? text.value.length;
}
const fold = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const mention = computed(() => {
  if (guest.value) return null;
  const before = text.value.slice(0, caret.value);
  const m = /(?:^|\s)@([^\s@]{0,40})$/.exec(before);
  if (!m) return null;
  const start = before.length - m[1]!.length - 1;
  return start === mentionDismissed.value ? null : { start, query: m[1]! };
});
const mentionMatches = computed(() => {
  const m = mention.value;
  if (!m) return [];
  const q = fold(m.query);
  return [...store.conversations.values()]
    .filter((c) => c.id !== props.conversation.id && c.parentId === null && c.sideOf == null && !c.archived && fold(c.title).includes(q))
    .sort((a, b) => (b.lastMessageAt ?? b.updatedAt).localeCompare(a.lastMessageAt ?? a.updatedAt))
    .slice(0, 8);
});
watch(mentionMatches, () => (mentionIndex.value = 0));
const projectName = (id: number | null) => (id === null ? t('sidebar.personal') : (store.projects.find((p) => p.id === id)?.name ?? ''));
async function pickMention(c: Conversation) {
  const m = mention.value;
  if (!m) return;
  if (attachments.value.length >= ATTACHMENT_LIMITS.perMessage) return toast.add({ severity: 'warn', summary: t('composer.tooMany', { max: ATTACHMENT_LIMITS.perMessage }), life: 5000 });
  const label = `@${c.title.replace(/\s+/g, ' ').slice(0, 60)} `;
  const end = m.start + 1 + m.query.length;
  text.value = text.value.slice(0, m.start) + label + text.value.slice(end);
  const pos = m.start + label.length;
  caret.value = pos;
  void nextTick(() => {
    textarea.value?.focus();
    textarea.value?.setSelectionRange(pos, pos);
  });
  try {
    const ref = await api.call('conversations.reference', { id: c.id });
    attachments.value = [...attachments.value, ref];
  } catch (e) {
    toast.add({ severity: 'error', summary: t('composer.mentionFailed', { title: c.title }), detail: errorMessage(e), life: 6000 });
  }
}

function onKeydown(e: KeyboardEvent) {
  if (mentionMatches.value.length && !slashMatches.value.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = mentionMatches.value.length;
      mentionIndex.value = (mentionIndex.value + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      return;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
      e.preventDefault();
      void pickMention(mentionMatches.value[mentionIndex.value]!);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      mentionDismissed.value = mention.value?.start ?? -1;
      return;
    }
  }
  if (slashMatches.value.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = slashMatches.value.length;
      slashIndex.value = (slashIndex.value + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      return;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      runSlash(slashMatches.value[slashIndex.value]!);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      text.value = '';
      return;
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    // Pendant une génération : Entrée met en file, Alt+Entrée transmet à la prochaine frontière.
    void send(generating.value ? (e.altKey ? 'steer' : 'queue') : 'send');
  } else if (e.key === 'Escape' && generating.value) {
    e.preventDefault();
    void stop();
  }
}

// ---------- Pièces jointes : bouton, glisser-déposer, collage ----------
async function addFiles(files: File[]) {
  if (!files.length) return;
  const room = ATTACHMENT_LIMITS.perMessage - attachments.value.length;
  if (files.length > room) toast.add({ severity: 'warn', summary: t('composer.tooMany', { max: ATTACHMENT_LIMITS.perMessage }), life: 5000 });
  const { refs, errors } = await uploadFiles(files.slice(0, Math.max(0, room)));
  attachments.value = [...attachments.value, ...refs];
  for (const err of errors) toast.add({ severity: 'error', summary: t('composer.attachmentRejected'), detail: err, life: 8000 });
}
function onDrop(e: DragEvent) {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  void addFiles([...e.dataTransfer.files]);
}
function onPaste(e: ClipboardEvent) {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length === 0) return;
  e.preventDefault();
  void addFiles(files);
}
function onPick(e: Event) {
  const input = e.target as HTMLInputElement;
  void addFiles([...(input.files ?? [])]);
  input.value = '';
}
function removeAttachment(id: number) {
  attachments.value = attachments.value.filter((a) => a.id !== id);
}
/** Dossier du poste : copié par le moteur (dépendances, .git et caches exclus). */
async function attachFolder() {
  if (attachments.value.length >= ATTACHMENT_LIMITS.perMessage) return toast.add({ severity: 'warn', summary: t('composer.tooMany', { max: ATTACHMENT_LIMITS.perMessage }), life: 5000 });
  const path = await host.pickDirectory(t('composer.attachFolder'));
  if (!path) return;
  const { refs, errors } = await attachPaths([path]);
  attachments.value = [...attachments.value, ...refs];
  for (const err of errors) toast.add({ severity: 'error', summary: t('composer.attachmentRejected'), detail: err, life: 8000 });
}

// ---------- Voix : transcription en direct au curseur, conversation vocale envoyée ----------
/** Texte autour du curseur au début de la dictée : la transcription en direct s'écrit entre les deux. */
let dictationBase: { before: string; after: string } | null = null;
function startDictation() {
  const pos = textarea.value?.selectionStart ?? text.value.length;
  dictationBase = { before: text.value.slice(0, pos), after: text.value.slice(pos) };
}
/** Texte reconnu jusqu'ici (phrases validées et phrase en cours), affiché pendant qu'on parle. */
function liveDictation(spoken: string): number {
  if (!dictationBase) startDictation();
  const { before, after } = dictationBase!;
  const piece = spoken ? `${before && !/\s$/.test(before) ? ' ' : ''}${spoken}${after && !/^\s/.test(after) ? ' ' : ''}` : '';
  text.value = before + piece + after;
  return before.length + piece.length;
}
function insertDictation(spoken: string) {
  const end = liveDictation(spoken);
  dictationBase = null;
  void nextTick(() => {
    textarea.value?.focus();
    textarea.value?.setSelectionRange(end, end);
  });
}
async function sendVoice(spoken: string) {
  liveDictation(spoken);
  dictationBase = null;
  await nextTick();
  await send(generating.value ? 'queue' : 'send');
}

// ---------- Modèles de messages ----------
const templatesPop = ref<InstanceType<typeof Popover> | null>(null);
const templatesOpen = ref(false);
function insertTemplate(content: string) {
  templatesPop.value?.hide();
  const el = textarea.value;
  const pos = el?.selectionStart ?? text.value.length;
  text.value = text.value.slice(0, pos) + content + text.value.slice(pos);
  void nextTick(() => {
    el?.focus();
    el?.setSelectionRange(pos + content.length, pos + content.length);
  });
}

// ---------- Utilisation du contexte (réglage) ----------
const context = ref<ContextUsage | null>(null);
const showContext = computed(() => store.settings?.chat.showContextUsage ?? false);
async function refreshContext() {
  if (!showContext.value) return;
  context.value = await api.call('conversations.contextUsage', { id: props.conversation.id }).catch(() => null);
}
// Mis à jour aux événements utiles (fin de génération, changement de conversation ou de modèle), jamais en boucle.
watch(() => [props.conversation.id, props.conversation.generating, props.conversation.model, props.conversation.providerId, showContext.value, store.compactions.get(props.conversation.id)?.length], refreshContext, { immediate: true });

// ---------- Vitesse (réglage « Afficher le débit ») ----------
// Pendant la génération : estimation en direct (≈ 4 caractères par token) ; ensuite : débit mesuré de la dernière réponse.
const showSpeed = computed(() => store.settings?.chat.showThroughput ?? false);
const liveSpeed = ref<number | null>(null);
const lastSpeed = computed(() => {
  void generating.value;
  const last = [...messagesOf(props.conversation.id).value].reverse().find((m) => m.role === 'assistant' && m.status !== 'streaming');
  return last ? throughput(last) : null;
});
let speedTimer: ReturnType<typeof setInterval> | undefined;
watch(
  () => [generating.value, showSpeed.value, props.conversation.id] as const,
  ([gen, show]) => {
    clearInterval(speedTimer);
    liveSpeed.value = null;
    if (!gen || !show) return;
    // Vitesse en direct : réflexion, texte et arguments d'outils produits sur les 3 dernières secondes.
    // Pendant l'exécution d'un outil (rien de nouveau), la dernière vitesse mesurée reste affichée.
    const samples: { at: number; chars: number }[] = [];
    speedTimer = setInterval(() => {
      const m = messagesOf(props.conversation.id).value.at(-1);
      if (!m || m.role !== 'assistant' || m.status !== 'streaming') return;
      const chars = m.parts.reduce((n, p) => n + (p.type === 'text' || p.type === 'reasoning' ? p.text.length : p.type === 'tool' ? p.call.arguments.length : 0), 0);
      const at = performance.now();
      samples.push({ at, chars });
      while (samples.length > 1 && at - samples[0]!.at > 3000) samples.shift();
      const first = samples[0]!;
      const sec = (at - first.at) / 1000;
      if (sec >= 0.9 && chars > first.chars) liveSpeed.value = (chars - first.chars) / 4 / sec;
    }, 500);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearInterval(speedTimer));
const speed = computed(() => (generating.value ? liveSpeed.value : lastSpeed.value));

/** AI Info : panneau de travail ouvert sur le détail du contexte et des vitesses. */
function openAiInfo() {
  void api.call('settings.update', { layout: { panelOpen: true, panelTab: 'ai' } });
}

// ---------- Menu « + » : pièces jointes et modèles de messages ----------
const plusMenu = ref<InstanceType<typeof Menu> | null>(null);
const plusBtn = ref<HTMLElement | null>(null);
const plusItems = computed(() => [
  { label: t('composer.attach'), icon: 'pi pi-paperclip', command: () => fileInput.value?.click() },
  { label: t('composer.attachFolder'), icon: 'pi pi-folder', command: () => void attachFolder() },
  { label: t('templates.title'), icon: 'pi pi-bookmark', command: () => setTimeout(() => templatesPop.value?.show({ currentTarget: plusBtn.value } as unknown as Event, plusBtn.value ?? undefined), 0) },
]);

async function openExpanded() {
  expanded.value = true;
  await nextTick();
  expandedArea.value?.focus();
}

defineExpose({ focus: () => textarea.value?.focus() });
</script>

<template>
  <div class="composer" @dragover.prevent @drop="onDrop">
    <div v-if="parentOf" class="subagent-note" role="note">
      <i class="pi pi-sitemap" />
      <span>{{ t('composer.subagentNote', { role: conversation.role ?? t('swarm.roles.general'), parent: parentOf.title }) }}</span>
      <button type="button" class="link" @click="openConversation(parentOf.id)">{{ t('composer.subagentBack') }}</button>
    </div>
    <div class="box">
      <ul v-if="slashMatches.length" class="slash" role="listbox" :aria-label="t('composer.commands')">
        <li v-for="(cmd, i) in slashMatches" :key="cmd.name" role="option" :aria-selected="i === slashIndex" :class="{ active: i === slashIndex }" @mousedown.prevent="runSlash(cmd)">
          <i class="pi" :class="cmd.icon" />
          <span class="slash-name">/{{ cmd.name }}</span>
          <span class="mh-hint">{{ cmd.hint ?? t(`composer.slash.${cmd.name}`) }}</span>
        </li>
      </ul>

      <ul v-if="mentionMatches.length && !slashMatches.length" class="slash mention" role="listbox" :aria-label="t('composer.mentions')">
        <li v-for="(c, i) in mentionMatches" :key="c.id" role="option" :aria-selected="i === mentionIndex" :class="{ active: i === mentionIndex }" @mousedown.prevent="pickMention(c)">
          <i class="pi pi-comments" />
          <span class="slash-name">{{ c.title }}</span>
          <span class="mh-hint">{{ projectName(c.projectId) }}<template v-if="providerById(c.providerId)"> · {{ c.model }}</template></span>
        </li>
        <li class="mention-hint" aria-hidden="true">{{ t('composer.mentionHint') }}</li>
      </ul>

      <div v-if="attachments.length" class="chips">
        <AttachmentChip v-for="a in attachments" :key="a.id" :attachment="a" removable @remove="removeAttachment(a.id)" />
      </div>

      <textarea
        ref="textarea"
        :value="text"
        class="input"
        rows="1"
        :placeholder="generating ? (store.settings?.chat.immediateSteering ? t('composer.placeholderBusyImmediate') : t('composer.placeholderBusy')) : parentOf ? t('composer.placeholderSubagent') : t('chat.placeholder')"
        :aria-label="t('chat.placeholder')"
        spellcheck="true"
        @input="onInput"
        @keydown="onKeydown"
        @keyup="syncCaret"
        @click="syncCaret"
        @paste="onPaste"
      />
      <div v-if="slowSend" class="preparing" role="status"><i class="pi pi-spin pi-spinner" />{{ preparing }}</div>
      <button v-if="lines > MAX_VISIBLE_LINES" type="button" class="mh-icon-btn expand" :aria-label="t('chat.expand')" v-tooltip.left="t('chat.expand')" @click="openExpanded">
        <i class="pi pi-window-maximize" />
      </button>

      <div class="toolbar">
        <div class="left">
          <button v-if="!guest" ref="plusBtn" type="button" class="round-btn" :aria-label="t('composer.more')" aria-haspopup="menu" v-tooltip.top="t('composer.attachHint', { max: formatSize(ATTACHMENT_LIMITS.fileBytes), image: formatSize(ATTACHMENT_LIMITS.imageBytes) })" @click="plusMenu?.toggle($event)">
            <i class="pi pi-plus" />
          </button>
          <Menu ref="plusMenu" :model="plusItems" popup />
          <input ref="fileInput" type="file" multiple hidden @change="onPick" />
          <QuickSettings v-if="!guest" :conversation="conversation" />
          <VoiceControls v-if="!guest" :conversation="conversation" @start="startDictation" @live="liveDictation" @dictated="insertDictation" @send="sendVoice" />
        </div>
        <div class="right">
          <span class="meta">
            <button v-if="showSpeed && speed" type="button" class="stat" v-tooltip.top="`${generating ? t('chat.speedLive') : t('chat.speedLast')} — ${t('aiInfo.open')}`" @click="openAiInfo">
              <i class="pi pi-gauge" />{{ t('chat.throughput', { value: speed.toFixed(speed < 10 ? 1 : 0) }) }}
            </button>
            <ContextRing v-if="showContext && context" :usage="context" @open="openAiInfo" />
            <ModelPicker v-if="!guest" :conversation="conversation" />
          </span>
          <template v-if="generating">
            <!-- aria-disabled plutôt que disabled : l'infobulle explique pourquoi le bouton est grisé. -->
            <button type="button" class="round-btn" :aria-disabled="!canSend" :aria-label="t('queue.steer')" v-tooltip.top="blockedReason ?? t('queue.steerHint')" @click="send('steer')"><i class="pi pi-bolt" /></button>
            <button type="button" class="round-btn" :aria-disabled="!canSend" :aria-label="t('queue.enqueue')" v-tooltip.top="blockedReason ?? t('queue.enqueueHint')" @click="send('queue')"><i class="pi pi-list" /></button>
            <button type="button" class="send stop" :aria-label="t('chat.stop')" v-tooltip.top="t('chat.stop')" @click="stop"><i class="pi pi-stop" /></button>
          </template>
          <button v-else type="button" class="send" :aria-disabled="!canSend" :aria-label="t('chat.send')" :aria-description="blockedReason ?? undefined" v-tooltip.top="blockedReason ?? t('chat.send')" @click="send('send')">
            <i class="pi" :class="sending ? 'pi-spin pi-spinner' : 'pi-arrow-up'" />
          </button>
        </div>
      </div>
    </div>

    <Popover ref="templatesPop">
      <div class="templates">
        <button v-for="tpl in store.templates" :key="tpl.id" type="button" class="tpl" @click="insertTemplate(tpl.content)">
          <strong>{{ tpl.name }}</strong>
          <span class="mh-hint">{{ tpl.content.slice(0, 90) }}</span>
        </button>
        <p v-if="store.templates.length === 0" class="mh-hint">{{ t('templates.empty') }}</p>
        <Button :label="t('templates.manage')" icon="pi pi-cog" size="small" text @click="(templatesPop?.hide(), (templatesOpen = true))" />
      </div>
    </Popover>
    <TemplatesDialog v-model:visible="templatesOpen" :draft="text" @insert="insertTemplate" />

    <Dialog v-model:visible="expanded" modal maximizable :header="t('chat.expandedTitle')" :style="{ width: 'min(1100px, 94vw)', height: '86vh' }" :content-style="{ display: 'flex', flex: '1' }">
      <textarea ref="expandedArea" :value="text" class="expanded-input" @input="onInput" :aria-label="t('chat.expandedTitle')" @keydown.enter.ctrl.prevent="send()" />
      <template #footer>
        <span class="mh-hint">{{ t('composer.expandedHint') }}</span>
        <Button :label="t('chat.collapse')" severity="secondary" outlined @click="expanded = false" />
        <Button :label="generating ? t('queue.enqueue') : t('composer.sendShort')" :icon="sending ? 'pi pi-spin pi-spinner' : 'pi pi-arrow-up'" :class="{ blocked: !canSend }" :aria-disabled="!canSend" v-tooltip.top="blockedReason ?? undefined" @click="send()" />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.composer {
  padding: 0 20px 16px;
}
.box {
  position: relative;
  max-width: 900px;
  margin: 0 auto;
  border: 1px solid color-mix(in srgb, var(--mh-border) 60%, transparent);
  border-radius: 20px;
  background: color-mix(in srgb, var(--mh-text) 5%, var(--mh-surface));
  box-shadow: 0 2px 10px rgb(0 0 0 / 8%);
  transition: border-color var(--mh-transition);
}
.box:focus-within {
  border-color: color-mix(in srgb, var(--mh-accent) 40%, var(--mh-border));
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 12px 0;
}
.input {
  display: block;
  width: 100%;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  padding: 16px 44px 4px 20px;
  font-family: var(--mh-font-input);
  font-size: var(--mh-reading-size);
  line-height: 1.5;
  max-height: calc(1.5em * 10 + 20px);
  overflow-y: auto;
}
.input:focus-visible {
  outline: none;
}
.expand {
  position: absolute;
  top: 8px;
  right: 8px;
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 10px 10px 10px;
  flex-wrap: wrap;
}
.left,
.right,
.meta {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}
.left,
.meta {
  position: relative;
  top: 3px;
}
.meta {
  flex-wrap: wrap;
  justify-content: flex-end;
}
.right {
  margin-left: auto;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.round-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--mh-text);
  cursor: pointer;
  transition: background var(--mh-transition);
}
.round-btn:hover:not([aria-disabled='true']) {
  background: var(--mh-hover);
}
.round-btn[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.round-btn .pi-plus {
  font-size: 15px;
}
.send {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  margin-left: 6px;
  border: 0;
  border-radius: 50%;
  background: var(--mh-accent);
  color: var(--mh-accent-text);
  cursor: pointer;
  transition: opacity var(--mh-transition), transform var(--mh-transition);
}
.send:hover:not([aria-disabled='true']) {
  transform: scale(1.05);
}
.send[aria-disabled='true'] {
  opacity: 0.35;
  cursor: default;
}
/* Bouton du grand éditeur : même aspect grisé, l'infobulle reste disponible. */
.p-button.blocked {
  opacity: 0.45;
  cursor: default;
}
.subagent-note {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 900px;
  margin: 0 auto 6px;
  padding: 6px 12px;
  border: 1px solid color-mix(in srgb, var(--mh-warning) 45%, var(--mh-border));
  border-radius: 12px;
  background: color-mix(in srgb, var(--mh-warning) 10%, transparent);
  font-size: 12.5px;
}
.subagent-note span {
  flex: 1;
  min-width: 0;
}
.subagent-note .link {
  flex-shrink: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--mh-accent);
  font: inherit;
  cursor: pointer;
}
.subagent-note .link:hover {
  text-decoration: underline;
}
.preparing {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 14px 4px;
  font-size: 12px;
  color: var(--mh-muted);
}
.send.stop {
  background: var(--mh-text);
  color: var(--mh-bg);
}
button.stat {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 2px 4px;
  border-radius: 6px;
  cursor: pointer;
}
button.stat:hover {
  background: var(--mh-hover);
}
.stat {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-right: 4px;
  font-size: 12px;
  color: var(--mh-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.stat .pi {
  font-size: 11px;
}
.slash {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  right: 0;
  list-style: none;
  margin: 0;
  padding: 4px;
  background: var(--mh-elevated);
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  box-shadow: 0 6px 24px rgb(0 0 0 / 14%);
  z-index: 5;
}
.slash li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--mh-radius-sm);
  cursor: pointer;
}
.slash li.active {
  background: color-mix(in srgb, var(--mh-accent) 14%, transparent);
}
.slash-name {
  font-family: var(--mh-font-mono);
  font-size: 13px;
  min-width: 90px;
}
.mention .slash-name {
  font-family: inherit;
  font-weight: 550;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mention .mh-hint {
  margin-left: auto;
  flex: none;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.slash li.mention-hint {
  cursor: default;
  padding: 4px 10px 2px;
  font-size: 11.5px;
  color: var(--mh-muted);
  border-top: 1px solid var(--mh-border);
  border-radius: 0;
}
.templates {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: min(360px, 80vw);
}
.tpl {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  border: 0;
  background: transparent;
  padding: 8px;
  border-radius: var(--mh-radius-sm);
  text-align: left;
  cursor: pointer;
}
.tpl:hover {
  background: var(--mh-hover);
}
.expanded-input {
  flex: 1;
  width: 100%;
  resize: none;
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  padding: 14px 16px;
  background: var(--mh-surface);
  font-family: var(--mh-font-input);
  font-size: var(--mh-reading-size);
  line-height: 1.55;
}
@media (max-width: 760px) {
  .composer {
    padding: 0 10px 10px;
  }
}
</style>
