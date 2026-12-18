import { checkProxy } from '../tools/web-http.ts';
import { DEFAULT_SETTINGS, HarnessError, PERMISSION_POLICIES, POCKET_TTS_VOICES, type PermissionPolicy, SETTINGS_BOUNDS, type Settings, type SettingsPatch, type SettingsSection, sanitizeCustomThemes, sanitizeShortcuts, type SubagentPreset } from '@monolith/contracts';
import type { Database } from '../storage/database.ts';
import type { EventBus } from '../events.ts';

const clone = <T>(v: T): T => structuredClone(v);

/**
 * Réglages typés : une ligne par section. Les clés inconnues sont ignorées, les types
 * vérifiés contre les valeurs par défaut et les bornes appliquées.
 */
export class SettingsService {
  private cache: Settings | null = null;
  /**
   * Réglages imposés par le serveur Monolith (skills, politique d'autorisation) : appliqués à la lecture,
   * jamais enregistrés sur le poste (ils disparaissent avec la connexion).
   */
  enforce: ((s: Settings) => void) | null = null;
  /** Retire d'une modification les valeurs imposées (la fenêtre de réglages renvoie tout, valeurs imposées comprises). */
  protect: ((patch: SettingsPatch, stored: Settings) => void) | null = null;

  constructor(
    private readonly db: Database,
    private readonly events: EventBus,
  ) {}

  get(): Settings {
    const s = this.stored();
    this.enforce?.(s);
    return s;
  }

  /** Configuration imposée modifiée : les interfaces relisent les réglages. */
  enforcedChanged(): void {
    this.events.emit('settings.changed', this.get());
  }

  /** Réglages enregistrés sur le poste, sans ce qu'impose le serveur. */
  stored(): Settings {
    if (this.cache) return clone(this.cache);
    const rows = this.db.all<{ key: string; value_json: string }>('SELECT key, value_json FROM settings');
    const stored = new Map(rows.map((r) => [r.key, r.value_json]));
    const result = clone(DEFAULT_SETTINGS);
    for (const section of Object.keys(DEFAULT_SETTINGS) as SettingsSection[]) {
      const raw = stored.get(section);
      if (!raw) continue;
      try {
        this.merge(result, section, JSON.parse(raw) as Record<string, unknown>);
      } catch {
        /* section corrompue : valeurs par défaut */
      }
    }
    this.cache = result;
    return clone(result);
  }

  update(patch: SettingsPatch): Settings {
    if (!patch || typeof patch !== 'object') throw new HarnessError('invalid_argument', 'Patch de réglages invalide');
    const next = this.stored();
    patch = structuredClone(patch);
    this.protect?.(patch, next);
    const touched: SettingsSection[] = [];
    for (const [section, values] of Object.entries(patch) as [SettingsSection, Record<string, unknown>][]) {
      if (!(section in DEFAULT_SETTINGS) || !values || typeof values !== 'object') continue;
      this.merge(next, section, values);
      touched.push(section);
    }
    if (touched.length === 0) return this.get();
    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const section of touched) {
        this.db.run(
          'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
          section,
          JSON.stringify(next[section]),
          now,
        );
      }
    });
    this.cache = next;
    const effective = this.get();
    this.events.emit('settings.changed', effective);
    return effective;
  }

  reset(section?: SettingsSection): Settings {
    if (section) {
      if (!(section in DEFAULT_SETTINGS)) throw new HarnessError('invalid_argument', `Section inconnue : ${section}`);
      this.db.run('DELETE FROM settings WHERE key = ?', section);
    } else {
      this.db.run('DELETE FROM settings');
    }
    this.cache = null;
    const s = this.get();
    this.events.emit('settings.changed', s);
    return s;
  }

  private merge(target: Settings, section: SettingsSection, values: Record<string, unknown>): void {
    const defaults = DEFAULT_SETTINGS[section] as Record<string, unknown>;
    const dest = target[section] as Record<string, unknown>;
    for (const [key, value] of Object.entries(values)) {
      if (!(key in defaults)) continue;
      const def = defaults[key];
      if (!compatible(def, value)) continue;
      let v = value;
      // Listes structurées : validées élément par élément.
      if (section === 'shortcuts' && key === 'items') v = sanitizeShortcuts(value);
      if (section === 'subagents' && key === 'presets') v = sanitizePresets(value);
      if (section === 'appearance' && key === 'customThemes') v = sanitizeCustomThemes(value);
      if (section === 'appearance' && (key === 'logoLight' || key === 'logoDark') && value !== null && !(typeof value === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= 360_000)) continue;
      if (section === 'appearance' && key === 'appName' && typeof value === 'string') v = value.trim().slice(0, 40);
      if (section === 'web' && key === 'searchProvider' && !['duckduckgo', 'searxng', 'none'].includes(String(value))) continue;
      if (section === 'web' && key === 'httpResponseMode' && !['smart', 'legacy'].includes(String(value))) continue;
      if (section === 'web' && key === 'httpProxyUrl' && typeof value === 'string') v = checkProxy(value);
      if (section === 'web' && key === 'httpUserAgent' && typeof value === 'string') v = value.replace(/[\r\n]/g, '').slice(0, 300);
      if (section === 'appearance' && key === 'backgroundAnimation' && !['none', 'gradient', 'aurora', 'particles'].includes(String(value))) continue;
      if (section === 'chat' && key === 'defaultMode' && !['chat', 'plan', 'propose', 'execute'].includes(String(value))) continue;
      if (section === 'browser' && key === 'backend' && !['embedded', 'chrome'].includes(String(value))) continue;
      if (section === 'browser' && key === 'chromePath' && typeof value === 'string') v = value.replace(/[\r\n"]/g, '').trim().slice(0, 500);
      if (section === 'desktop' && (key === 'keyboardMode' || key === 'mouseMode') && !['auto', 'uia', 'legacy'].includes(String(value))) continue;
      if (section === 'subagents' && key === 'mode' && !['auto', 'forced', 'off'].includes(String(value))) continue;
      if (section === 'permissions' && key === 'policy' && !PERMISSION_POLICIES.includes(value as PermissionPolicy)) continue;
      if (section === 'permissions' && key === 'validator' && !['none', 'lancet', 'model', 'decision'].includes(String(value))) continue;
      if (section === 'voice' && key === 'engine' && !['local', 'api'].includes(String(value))) continue;
      if (section === 'voice' && key === 'localModel' && !['tiny', 'base', 'small'].includes(String(value))) continue;
      if (section === 'voice' && key === 'language' && !(typeof value === 'string' && /^(auto|[a-z]{2,3})$/.test(value))) continue;
      if (section === 'voice' && (key === 'apiModel' || key === 'voiceName') && typeof value === 'string') v = value.replace(/[\r\n]/g, '').trim().slice(0, 120);
      if (section === 'decision' && key === 'source' && !['conversation', 'provider', 'baseten', 'local'].includes(String(value))) continue;
      if (section === 'decision' && (key === 'localUrl' || key === 'basetenModel' || key === 'localModel') && typeof value === 'string') v = value.replace(/[\r\n\s]/g, '').slice(0, 300);
      if (section === 'speech' && key === 'engine' && !['system', 'local', 'api'].includes(String(value))) continue;
      if (section === 'speech' && (key === 'localVoiceFr' || key === 'localVoiceEn') && !(POCKET_TTS_VOICES as readonly string[]).includes(String(value))) continue;
      if (section === 'speech' && (key === 'apiModel' || key === 'apiVoice') && typeof value === 'string') v = value.replace(/[\r\n]/g, '').trim().slice(0, 120);
      if (section === 'rag' && key === 'embeddingSource' && !['none', 'local', 'provider'].includes(String(value))) continue;
      if (section === 'updates' && key === 'mode' && !['off', 'notify', 'auto'].includes(String(value))) continue;
      const bounds = (SETTINGS_BOUNDS as Record<string, readonly [number, number]>)[`${section}.${key}`];
      if (bounds && typeof v === 'number') v = Math.min(bounds[1], Math.max(bounds[0], v));
      dest[key] = clone(v);
    }
  }
}

function compatible(def: unknown, value: unknown): boolean {
  if (value === undefined) return false;
  if (def === null) return value === null || typeof value === 'string' || typeof value === 'number';
  if (Array.isArray(def)) return Array.isArray(value);
  if (typeof def === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof def === typeof value;
}

/** Préréglages de sous-agents : identifiant unique, mode Agent valide, textes bornés. */
function sanitizePresets(value: unknown): SubagentPreset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: SubagentPreset[] = [];
  for (const raw of value.slice(0, 20)) {
    const p = (raw ?? {}) as Partial<SubagentPreset>;
    const id = typeof p.id === 'string' && /^[\w-]{1,40}$/.test(p.id) ? p.id : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(p.name ?? id).slice(0, 60),
      description: String(p.description ?? '').slice(0, 300),
      instructions: String(p.instructions ?? '').slice(0, 5000),
      agentMode: p.agentMode === 'propose' || p.agentMode === 'execute' ? p.agentMode : 'plan',
      providerId: typeof p.providerId === 'number' ? p.providerId : null,
      model: typeof p.model === 'string' && p.model ? p.model.slice(0, 200) : null,
    });
  }
  return out;
}
