import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HarnessError, effectiveAgentSettings, type AgentMode, type Conversation, type ConversationBudget, type Id, type ReasoningLevel, type SubagentItem, type SubagentPreset } from '@monolith/contracts';
import type { ConversationService } from '../services/conversations.ts';
import type { MessageService } from '../services/messages.ts';
import type { ResourceService } from '../services/resources.ts';
import type { SettingsService } from '../services/settings.ts';
import type { GenerationRunner } from '../generation/runner.ts';
import { transcriptText } from '../generation/prompt.ts';
import { repoRoot, runGit } from '../tools/git.ts';
import type { ToolContext, ToolDefinition } from '../tools/types.ts';
import type { Logger } from '../log/logger.ts';

const ORDER: AgentMode[] = ['plan', 'propose', 'execute'];

export interface SubagentTask {
  title: string;
  instructions: string;
  preset?: string;
  worktree?: boolean;
  /** Budget fixé par le modèle parent (plafonné par les réglages personnalisés s'il y en a). */
  maxRounds?: number;
  maxOutputTokens?: number;
  timeoutSec?: number;
  /** Autre modèle activé (identifiant), sinon celui du parent ; niveau de réflexion, sinon celui du parent. */
  model?: string;
  reasoningLevel?: ReasoningLevel;
}

/** Budget d'un sous-agent : celui demandé par le parent, plafonné par les réglages personnalisés (0 : aucune limite). */
function budgetFor(task: SubagentTask, s: { maxRounds: number; maxOutputTokens: number; timeoutSec: number }): ConversationBudget {
  const pick = (asked: number | undefined, cap: number) => {
    const a = typeof asked === 'number' && Number.isFinite(asked) && asked > 0 ? Math.round(asked) : 0;
    if (!cap) return a;
    return a ? Math.min(a, cap) : cap;
  };
  return { maxRounds: pick(task.maxRounds, s.maxRounds), maxOutputTokens: pick(task.maxOutputTokens, s.maxOutputTokens), timeoutSec: pick(task.timeoutSec, s.timeoutSec) };
}

/**
 * Sous-agents : chaque tâche devient une conversation enfant exécutée par le moteur normal
 * (outils, autorisations, détection de boucle), avec un budget, un mode jamais plus permissif
 * que celui du parent, et éventuellement un worktree Git dédié. L'annulation du parent se propage.
 */
export class SubagentService {
  constructor(
    private readonly deps: {
      conversations: ConversationService;
      messages: MessageService;
      resources: ResourceService;
      settings: SettingsService;
      generation: () => GenerationRunner;
      worktreesDir: string;
      logger: Logger;
      /** Serveurs MCP activés ou coupés pour une conversation (repris par ses sous-agents). */
      mcp?: { conversation(id: Id): { serverId: Id; enabled: boolean }[]; setConversation(id: Id, serverId: Id, enabled: boolean): void };
      /** Modèle activé par son identifiant (autre modèle demandé par le parent). */
      findModel?: (model: string, preferProviderId: Id | null) => { providerId: Id; model: string } | null;
    },
  ) {}

  private async prepareWorktree(parentRoot: string | undefined, childId: Id, title: string): Promise<{ path: string; branch: string }> {
    if (!parentRoot) throw new HarnessError('invalid_argument', 'Aucun dossier pour créer un worktree.');
    const repo = await repoRoot(parentRoot);
    if (!repo) throw new HarnessError('invalid_argument', 'Worktree impossible : la première ressource n’est pas un dépôt Git.');
    mkdirSync(this.deps.worktreesDir, { recursive: true });
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'tache';
    const branch = `monolith/sub-${childId}-${slug}`;
    const path = join(this.deps.worktreesDir, `sub-${childId}`);
    const r = await runGit(repo, ['worktree', 'add', '-b', branch, path, 'HEAD'], { timeoutMs: 120_000 });
    if (r.code !== 0) throw new HarnessError('internal', `git worktree add a échoué : ${(r.stderr || r.stdout).trim()}`);
    return { path, branch };
  }

  /** Lance les tâches (parallélisme borné) et renvoie un rapport par sous-agent. */
  async run(ctx: ToolContext, tasks: SubagentTask[]): Promise<SubagentItem[]> {
    const s = effectiveAgentSettings(this.deps.settings.get(), null).subagents;
    const parent = this.deps.conversations.get(ctx.conversationId);
    if (parent.depth >= s.maxDepth) throw new HarnessError('permission_denied', `Profondeur maximale de délégation atteinte (${s.maxDepth}).`);
    if (!tasks.length) throw new HarnessError('invalid_argument', 'Aucune tâche à déléguer.');
    if (tasks.length > 12) throw new HarnessError('invalid_argument', '12 tâches maximum par délégation.');
    const items: SubagentItem[] = tasks.map((t) => ({ conversationId: 0, title: t.title.slice(0, 120), role: '', status: 'running', worktree: null, summary: '' }));
    const publish = () => ctx.progress({ kind: 'subagents', items: items.map((i) => ({ ...i })) });
    publish();

    let next = 0;
    const worker = async () => {
      while (next < tasks.length && !ctx.signal.aborted) {
        const index = next++;
        await this.runOne(ctx, parent, tasks[index]!, items[index]!, s, publish).catch((e: Error) => {
          items[index]!.status = ctx.signal.aborted ? 'cancelled' : 'error';
          items[index]!.summary = e.message;
          publish();
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(s.maxParallel, tasks.length) }, worker));
    for (const i of items) if (i.status === 'running') i.status = 'cancelled';
    publish();
    return items;
  }

  private async runOne(ctx: ToolContext, parent: Conversation, task: SubagentTask, item: SubagentItem, s: ReturnType<SettingsService['get']>['subagents'], publish: () => void): Promise<void> {
    const preset: SubagentPreset | undefined = s.presets.find((p) => p.id === task.preset || p.name.toLowerCase() === task.preset?.toLowerCase()) ?? s.presets[0];
    // Le sous-agent n'est jamais plus permissif que son parent.
    const parentMode = parent.mode === 'chat' ? 'plan' : parent.agentMode;
    const mode = ORDER[Math.min(ORDER.indexOf(preset?.agentMode ?? 'plan'), ORDER.indexOf(parentMode))]!;
    // Même modèle, réflexion, contexte, skills et autorisations que le parent, sauf modèle choisi dans le
    // préréglage ou demandé par le parent pour cette tâche.
    const asked = task.model ? (this.deps.findModel?.(task.model, parent.providerId) ?? null) : null;
    const providerId = asked?.providerId ?? preset?.providerId ?? parent.providerId;
    const model = asked?.model ?? (preset?.providerId ? preset.model : parent.model);
    const budget = budgetFor(task, s);
    const child = this.deps.conversations.create(parent.projectId, `↳ ${task.title}`.slice(0, 200), { providerId, model, reasoningLevel: task.reasoningLevel ?? parent.reasoningLevel }, {
      titleSource: 'user',
      parent: { id: parent.id, depth: parent.depth + 1, role: preset?.name ?? 'général', budget },
    });
    this.deps.conversations.update(child.id, { mode: 'agent', agentMode: mode, ...(parent.forcedSkills.length ? { forcedSkills: parent.forcedSkills } : {}) });
    for (const o of this.deps.mcp?.conversation(parent.id) ?? []) this.deps.mcp!.setConversation(child.id, o.serverId, o.enabled);
    item.conversationId = child.id;
    item.role = preset?.name ?? 'général';
    publish();

    // Ressources : celles du parent, ou un worktree Git dédié.
    const parentScope = this.deps.resources.scope(parent.id).info;
    if (task.worktree) {
      item.worktree = await this.prepareWorktree(parentScope.roots[0], child.id, task.title);
      this.deps.resources.setCustom(child.id, [item.worktree.path]);
      publish();
    } else if (parentScope.mode === 'custom') {
      this.deps.resources.setCustom(child.id, parentScope.roots.filter((r) => r !== parentScope.privateDir), parentScope.files);
    }

    const generation = this.deps.generation();
    const prompt = [preset?.instructions, `Tâche : ${task.title}`, task.instructions, item.worktree ? `Tu travailles dans un worktree Git dédié (${item.worktree.path}, branche ${item.worktree.branch}) : tes modifications n’affectent pas le dossier principal.` : ''].filter(Boolean).join('\n\n');
    await generation.send(child.id, { text: prompt });
    const onAbort = () => generation.cancel(child.id);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = budget.timeoutSec
      ? setTimeout(() => {
          timedOut = true;
          generation.cancel(child.id);
        }, budget.timeoutSec * 1000)
      : undefined;
    try {
      const final = await generation.waitFor(child.id);
      const last = this.deps.messages.list(child.id).filter((m) => m.role === 'assistant').at(-1);
      const budgetHit = last?.parts.some((p) => p.type === 'notice' && p.code.startsWith('budget_'));
      item.status = timedOut || budgetHit ? 'budget' : final === 'complete' ? 'done' : final === 'cancelled' ? 'cancelled' : final === 'error' ? 'error' : 'interrupted';
      const report = last ? transcriptText(last).trim() : '';
      item.summary = (timedOut ? `Délai du sous-agent dépassé (${budget.timeoutSec} s). ` : '') + (report.length > 6000 ? `${report.slice(0, 6000)}…` : report || '(aucun rapport)');
      if (item.worktree) {
        const st = await runGit(item.worktree.path, ['status', '--porcelain']);
        const changed = st.stdout.split('\n').filter(Boolean).length;
        item.summary += `\n\n[Worktree ${item.worktree.path} — branche ${item.worktree.branch} — ${changed} fichier(s) modifié(s) non commités]`;
      }
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onAbort);
      publish();
    }
  }

  /** Supprime le worktree d'un sous-agent (la branche est conservée). */
  async removeWorktree(conversationId: Id): Promise<void> {
    const c = this.deps.conversations.get(conversationId);
    if (c.parentId === null) throw new HarnessError('invalid_argument', 'Ce n’est pas un sous-agent');
    const path = join(this.deps.worktreesDir, `sub-${conversationId}`);
    if (!existsSync(path)) throw new HarnessError('not_found', 'Aucun worktree pour ce sous-agent');
    // Exécuté depuis le dépôt principal : un processus dont le dossier courant est le worktree empêcherait sa suppression.
    const common = await runGit(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const main = common.code === 0 ? dirname(common.stdout.trim()) : null;
    if (!main) throw new HarnessError('internal', 'Dépôt principal du worktree introuvable');
    const r = await runGit(main, ['worktree', 'remove', '--force', path], { timeoutMs: 60_000 });
    if (r.code !== 0) throw new HarnessError('internal', `git worktree remove a échoué : ${(r.stderr || r.stdout).trim()}`);
  }
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

export function delegateTool(service: () => SubagentService, presets: () => SubagentPreset[]): ToolDefinition {
  return {
    name: 'delegate_tasks',
    family: 'subagents',
    skill: 'subagents',
    description:
      'Confie des sous-tâches indépendantes à des sous-agents exécutés en parallèle (chacun avec son propre contexte) et renvoie leurs rapports. Chaque consigne doit être autonome. Par défaut, chaque sous-agent a le même modèle, la même réflexion, les mêmes skills et autorisations que vous, sans limite de tours ni de délai ; fixez au besoin un budget (max_rounds, max_output_tokens, timeout_sec), un autre modèle activé (model) ou un niveau de réflexion (reasoning). worktree=true : branche Git isolée pour les modifications.',
    parameters: obj(
      {
        tasks: {
          type: 'array',
          items: obj(
            {
              title: { type: 'string' },
              instructions: { type: 'string' },
              preset: { type: 'string', description: `Rôle : ${presets().map((p) => `${p.id} (${p.description})`).join(', ')}` },
              worktree: { type: 'boolean' },
              max_rounds: { type: 'integer', description: 'Tours d’outils maximum (absent : aucune limite)' },
              max_output_tokens: { type: 'integer', description: 'Jetons de sortie maximum (absent : aucune limite)' },
              timeout_sec: { type: 'integer', description: 'Délai maximum en secondes (absent : aucun)' },
              model: { type: 'string', description: 'Identifiant d’un autre modèle activé (absent : le vôtre)' },
              reasoning: { type: 'string', enum: ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'Niveau de réflexion (absent : le vôtre)' },
            },
            ['title', 'instructions'],
          ),
        },
      },
      ['tasks'],
    ),
    effects: ['interact'],
    target: (a) => ({ label: `${Array.isArray(a.tasks) ? a.tasks.length : 0} sous-agent(s)`, resources: [] }),
    async execute(args, ctx) {
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
      const tasks: SubagentTask[] = (Array.isArray(args.tasks) ? args.tasks : []).map((t: Record<string, unknown>) => ({
        title: String(t.title ?? 'Tâche'),
        instructions: String(t.instructions ?? ''),
        preset: typeof t.preset === 'string' ? t.preset : undefined,
        worktree: t.worktree === true,
        maxRounds: num(t.max_rounds),
        maxOutputTokens: num(t.max_output_tokens),
        timeoutSec: num(t.timeout_sec),
        model: typeof t.model === 'string' && t.model.trim() ? t.model.trim() : undefined,
        reasoningLevel: typeof t.reasoning === 'string' && ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(t.reasoning) ? (t.reasoning as ReasoningLevel) : undefined,
      }));
      const items = await service().run(ctx, tasks);
      const text = items.map((i, n) => `## ${n + 1}. ${i.title} — ${i.role} — ${i.status}\n${i.summary}`).join('\n\n');
      return { result: text, display: { kind: 'subagents', items }, status: items.every((i) => i.status === 'done') ? 'done' : 'error' };
    },
  };
}
