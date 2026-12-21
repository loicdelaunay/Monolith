import type { AgentMode, ConversationMode, Id, ReasoningLevel, ResponseStyle } from './model.ts';

/** Raccourci clavier : applique un fournisseur, un modèle, un mode et/ou un niveau de réflexion. */
export interface ShortcutItem {
  id: string;
  /** Combinaison normalisée, ex. « Alt+1 », « Ctrl+Shift+K ». */
  keys: string;
  label: string;
  providerId: Id | null;
  model: string | null;
  mode: ConversationMode | null;
  agentMode: AgentMode | null;
  reasoningLevel: ReasoningLevel | null;
}
import type { PermissionPolicy, SubagentPreset } from './tools.ts';
import type { UpdateMode } from './updates.ts';
import type { CustomTheme } from './theme.ts';
import type { DecisionSource } from './decision.ts';

export type Language = 'system' | 'fr' | 'en';
export type ThemeMode = 'system' | 'light' | 'dark';
export type ReasoningDisplay = 'none' | 'collapsed' | 'expanded';
export type Density = 'compact' | 'comfortable';
/** Taille du modèle Whisper local (reconnaissance vocale). */
export type WhisperSize = 'tiny' | 'base' | 'small';
/** Contrôle du bureau Windows : automatique (UI Automation d'abord), UI Automation seule, ou saisie physique. */
export type DesktopInputMode = 'auto' | 'uia' | 'legacy';
/** Navigateur piloté par l'IA : intégré à Monolith, ou Chrome du poste via Chrome DevTools MCP. */
export type BrowserBackend = 'embedded' | 'chrome';

export interface Settings {
  general: {
    language: Language;
    /** Demander confirmation avant de supprimer une conversation. */
    confirmDelete: boolean;
  };
  chat: {
    defaultProviderId: Id | null;
    defaultModel: string | null;
    defaultReasoningLevel: ReasoningLevel;
    /** Nouvelle conversation : reprendre le dernier fournisseur / modèle / réflexion utilisé (sinon les valeurs par défaut ci-dessus). */
    rememberLastModel: boolean;
    /** Mode d'une nouvelle conversation : Chat, ou Agent en Plan / Proposition / Exécution. */
    defaultMode: 'chat' | AgentMode;
    responseStyle: ResponseStyle;
    reasoningDisplay: ReasoningDisplay;
    showThroughput: boolean;
    /** En-tête du bloc réflexion et outils : dernière étape (réflexion ou outil) au lieu du seul résumé. */
    activityLastStep: boolean;
    showContextUsage: boolean;
    codeLineNumbers: boolean;
    /** Instructions système globales ajoutées avant celles du projet. */
    customInstructions: string;
    /** Nommage automatique après la première réponse (requête dédiée, comptabilisée). */
    autoNaming: boolean;
    /** Connexion et modèle dédiés au nommage ; null : ceux de la conversation. */
    namingProviderId: Id | null;
    namingModel: string | null;
    /**
     * Orientation immédiate : un message transmis pendant la génération interrompt tout de suite l'étape en
     * cours (texte, outil) ; sinon il attend la fin de l'étape (frontière contrôlée).
     */
    immediateSteering: boolean;
    /**
     * Carte « À reprendre » en haut de la barre latérale : les conversations terminées pendant qu'on
     * ne les regardait pas, et celles qui attendent une réponse, y remontent jusqu'à leur ouverture.
     */
    surfaceAttention: boolean;
    /** « Auto intelligent » : connexion et modèle qui choisissent le niveau de réflexion ; null : ceux de la conversation. */
    smartReasoningProviderId: Id | null;
    smartReasoningModel: string | null;
    /** Compactage automatique avant envoi lorsque le contexte dépasse le seuil. */
    autoCompact: boolean;
    /** Seuil en pourcentage de la fenêtre de contexte (moins la réserve de sortie). */
    compactThreshold: number;
    /** Nombre de derniers échanges (question + réponse) toujours conservés intacts. */
    compactKeepTurns: number;
  };
  appearance: {
    mode: ThemeMode;
    theme: string;
    accent: string | null;
    uiFont: string;
    inputFont: string;
    replyFont: string;
    monoFont: string;
    readingSize: number;
    density: Density;
    zoom: number;
    userBubble: string | null;
    assistantBubble: string | null;
    toolBubble: string | null;
    /** Barre de titre personnalisée ; `system` force le cadre natif. */
    titleBar: 'custom' | 'system';
    /** Nom et logos affichés (vides : Monolith Harness). Logos : images data: ≤ 256 Ko. */
    appName: string;
    logoLight: string | null;
    logoDark: string | null;
    /** Animation de fond (désactivée par défaut ; respecte la réduction des animations du système). */
    backgroundAnimation: 'none' | 'gradient' | 'aurora' | 'particles';
    /** Thèmes créés par l'utilisateur ; `theme` peut désigner l'un d'eux (`custom-…`). */
    customThemes: CustomTheme[];
  };
  network: {
    retryMaxAttempts: number;
    retryBaseDelayMs: number;
    /** Retry ciblé : HTTP 400 dont le corps indique un JSON tronqué par une passerelle. */
    retryTruncatedJson400: boolean;
  };
  cli: {
    theme: string;
  };
  /** Modèle de décision (Réglages › Fonctions IA). Connexion : chat.smartReasoningProviderId / smartReasoningModel. */
  decision: {
    source: DecisionSource;
    /** Modèle Baseten (API) ; Elephant 9B par défaut. */
    basetenModel: string;
    /** Serveur local (POST /v1/systemone, même format que l'API Baseten) : Ollama ou serveur Elephant. */
    localUrl: string;
    /** Modèle demandé au serveur local (Ollama : nemotron-3.5-decision, d3.1-nano…) ; vide : Elephant. */
    localModel: string;
    /** Validateur du mode Automatique par le modèle de décision : probabilité de risque à partir de laquelle l'accord est demandé. */
    riskThreshold: number;
  };
  /** Reconnaissance vocale (bouton micro) et conversation vocale. */
  voice: {
    /** local : Whisper sur le poste (IA locale) ; api : transcription par une connexion compatible OpenAI. */
    engine: 'local' | 'api';
    localModel: WhisperSize;
    apiProviderId: Id | null;
    apiModel: string;
    /** Langue parlée (code ISO 639-1) ; auto : détectée. */
    language: string;
    /** Conversation vocale : envoi après ce silence (ms). */
    silenceMs: number;
    /** Conversation vocale : réponse lue à voix haute (synthèse vocale réglée dans `speech`). */
    readAloud: boolean;
    /** Voix du système pour la synthèse (nom) ; vide : voix par défaut du système pour la langue. */
    voiceName: string;
    /** Vitesse de lecture (tous les moteurs de synthèse). */
    rate: number;
  };
  /** Synthèse vocale : lecture des réponses à voix haute (conversation vocale, bouton « Écouter »). */
  speech: {
    /** system : voix du système ; local : Kyutai Pocket TTS sur le poste ; api : /audio/speech d'une connexion compatible OpenAI. */
    engine: 'system' | 'local' | 'api';
    /** Voix de Pocket TTS pour le français et pour l'anglais. */
    localVoiceFr: string;
    localVoiceEn: string;
    apiProviderId: Id | null;
    apiModel: string;
    apiVoice: string;
  };
  /** Contrôle rapide (Windows) : piloter l'ordinateur à la voix ou au clavier, comme OpenAI Skydive. */
  quickControl: {
    enabled: boolean;
    /** Modèle de raisonnement en renfort (facultatif) : découpe la demande, écrit le texte à saisir, reprend la main quand la décision hésite. */
    helperProviderId: Id | null;
    helperModel: string | null;
    /** Probabilité minimale pour agir sans renfort. */
    confidence: number;
    /** Pause annulable avant une action risquée (envoyer, supprimer, payer, publier), en secondes. */
    confirmDelaySec: number;
    /** Étapes maximum par demande (garde-fou). */
    maxSteps: number;
  };
  agent: {
    /** Tours d'outils maximum par réponse. */
    maxToolRounds: number;
    /** Délai d'attente d'une commande avant de la laisser en arrière-plan (s). */
    commandTimeoutSec: number;
    /** Taille maximale d'un résultat d'outil renvoyé au modèle (caractères). */
    maxResultChars: number;
    /** Lire les fichiers d'instructions (AGENTS.md, CLAUDE.md, .monolith/instructions.md) des racines et sous-dossiers. */
    readInstructionFiles: boolean;
    /**
     * « Personnaliser les réglages » : impose les limites ci-dessus et celles des sous-agents. Désactivé
     * (par défaut) : aucune limite de tours ni de délai, taille des résultats selon le contexte du modèle,
     * et le modèle parent fixe s'il le veut le budget de chaque sous-agent.
     */
    customLimits: boolean;
  };
  permissions: {
    policy: PermissionPolicy;
    /** Validateur du mode Automatique : LANCET Nano local (commandes) ou modèle d'une connexion ; none : tout est demandé. */
    /** decision : modèle de décision (probabilité que l'action soit risquée, comparée au seuil). */
    validator: 'none' | 'lancet' | 'model' | 'decision';
    validatorProviderId: Id | null;
    validatorModel: string | null;
  };
  loop: {
    enabled: boolean;
    /** Nombre de répétitions qui déclenche l'alerte. */
    threshold: number;
    /** Nombre de derniers appels comparés. */
    window: number;
    /** `exact` : arguments identiques ; `equivalent` : arguments normalisés (espaces, ordre des clés, casse). */
    match: 'exact' | 'equivalent';
  };
  skills: {
    /** Activation par skill (identifiant → actif). Désactiver retire l'accès au modèle, les données restent. */
    enabled: Record<string, boolean>;
    info: { date: boolean; system: boolean; conversation: boolean };
  };
  render: {
    mermaid: boolean;
    latex: boolean;
    /** Aperçus interactifs isolés des blocs HTML. */
    htmlPreview: boolean;
    /** Blocs HTML/CSS/JS écrits par le modèle, exécutés dans un cadre isolé du chat. */
    interactiveHtml: boolean;
    /** Badges de fichiers vérifiés pour les chemins cités. */
    fileBadges: boolean;
  };
  local: {
    /** Taille de contexte par défaut des modèles locaux (tokens). */
    contextSize: number;
    /** Couches sur le GPU : -1 = estimation automatique, 0 = CPU seul. */
    gpuLayers: number;
    /** Threads CPU : 0 = automatique. */
    threads: number;
    /** Arrêt du serveur local après N minutes d'inactivité (0 : jamais). */
    idleUnloadMin: number;
  };
  notifications: {
    /** Notifications système (centre de notifications du système). */
    system: boolean;
    sound: boolean;
    /** Fin de génération dans une conversation qui n'est pas affichée (ou fenêtre inactive). */
    onGeneration: boolean;
    onScheduled: boolean;
    onError: boolean;
  };
  maintenance: {
    /** Archiver les conversations inactives depuis N jours (0 : jamais). */
    autoArchiveDays: number;
    /** Supprimer les conversations archivées depuis N jours (0 : jamais). */
    autoDeleteArchivedDays: number;
    /** Supprimer les pièces jointes qui ne sont plus référencées. */
    cleanAttachments: boolean;
    /** Sauvegardes quotidiennes de la base conservées (0 : désactivées). */
    dailyBackups: number;
  };
  studio: {
    /** Connexion et modèle des outils dédiés (null : modèle par défaut du chat). */
    providerId: Id | null;
    model: string | null;
    imageProviderId: Id | null;
    imageModel: string | null;
    imageSize: string;
    /** Vision de secours : description des images par ce modèle quand celui de la conversation n'a pas la vision. */
    visionFallback: boolean;
    visionProviderId: Id | null;
    visionModel: string | null;
  };
  subagents: {
    /** auto : outil disponible ; forced : délégation demandée au modèle ; off : désactivés. */
    mode: 'auto' | 'forced' | 'off';
    maxDepth: number;
    maxParallel: number;
    /** Budget par sous-agent. */
    maxRounds: number;
    maxOutputTokens: number;
    timeoutSec: number;
    presets: SubagentPreset[];
  };
  memory: {
    /** Lecture initiale forcée : mémoires pertinentes injectées en début de génération. */
    forcedRead: boolean;
    forcedReadCount: number;
    /** Écriture forcée : extraction automatique de souvenirs après chaque réponse (requête dédiée). */
    forcedWrite: boolean;
    /** Nombre maximum de mémoires (0 : illimité). Au-delà, les plus anciennes de l'agent sont retirées. */
    maxItems: number;
  };
  web: {
    /** none : pas de moteur, l'agent n'utilise que le client HTTP intégré (comme la v1). */
    searchProvider: 'duckduckgo' | 'searxng' | 'none';
    searxngUrl: string;
    maxPageChars: number;
    /** Client HTTP intégré : réglages par défaut (modifiables par conversation avec web_http_configure). */
    httpUserAgent: string;
    httpProxyUrl: string;
    httpUseCookies: boolean;
    httpFollowRedirects: boolean;
    httpTimeoutSec: number;
    httpResponseMode: 'smart' | 'legacy';
    httpMaxResponseKb: number;
  };
  updates: {
    /** off : jamais de vérification automatique ; notify : signaler ; auto : télécharger et installer à la fermeture. */
    mode: UpdateMode;
    /** Intervalle entre deux vérifications automatiques (heures). */
    checkIntervalHours: number;
  };
  browser: {
    /** embedded : navigateur intégré (interface de bureau) ; chrome : Chrome du poste via Chrome DevTools MCP (comme la v1). */
    backend: BrowserBackend;
    /** Exécutable de Chrome (vide : Chrome stable détecté par Chrome DevTools MCP). */
    chromePath: string;
  };
  desktop: {
    /** Contrôle du clavier : auto = UI Automation d'abord ; uia = actions sémantiques seules ; legacy = saisie physique. */
    keyboardMode: DesktopInputMode;
    /** Contrôle de la souris (mêmes modes, réglés séparément). */
    mouseMode: DesktopInputMode;
    /** En mode automatique, l'IA peut choisir uia ou legacy à chaque appel ; un mode fixe n'est jamais contourné. */
    allowAiChoose: boolean;
    /** Repli Legacy automatique (mode automatique) : seulement sur échec de capacité avant toute action, autorisé à part. */
    legacyFallback: boolean;
  };
  rag: {
    /** Embeddings : MiniLM multilingue local, connexion compatible OpenAI, ou aucun (recherche lexicale seule). */
    embeddingSource: 'none' | 'local' | 'provider';
    /** Connexion et modèle d'embeddings (compatibles OpenAI). */
    embeddingProviderId: Id | null;
    embeddingModel: string | null;
    chunkLines: number;
    topK: number;
  };
  shortcuts: {
    items: ShortcutItem[];
    /** Ctrl+Shift+M : mode suivant ; Ctrl+Shift+R : niveau de réflexion suivant. */
    builtin: boolean;
  };
  layout: {
    panelOpen: boolean;
    panelTab: string;
    panelWidth: number;
    panelMaximized: boolean;
    sidebarWidth: number;
    sidebarCollapsed: boolean;
    collapsedProjects: Id[];
    showArchived: boolean;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  general: {
    language: 'system',
    confirmDelete: true,
  },
  chat: {
    defaultProviderId: null,
    defaultModel: null,
    defaultReasoningLevel: 'auto',
    rememberLastModel: true,
    defaultMode: 'propose',
    responseStyle: 'default',
    reasoningDisplay: 'collapsed',
    showThroughput: true,
    activityLastStep: true,
    showContextUsage: true,
    codeLineNumbers: true,
    customInstructions: '',
    autoNaming: true,
    namingProviderId: null,
    namingModel: null,
    immediateSteering: false,
    surfaceAttention: false,
    smartReasoningProviderId: null,
    smartReasoningModel: null,
    autoCompact: true,
    compactThreshold: 80,
    compactKeepTurns: 4,
  },
  appearance: {
    mode: 'system',
    theme: 'monolith',
    accent: null,
    uiFont: 'system',
    inputFont: 'system',
    replyFont: 'system',
    monoFont: 'default',
    readingSize: 15,
    density: 'comfortable',
    zoom: 1,
    userBubble: null,
    assistantBubble: null,
    toolBubble: null,
    titleBar: 'custom',
    appName: '',
    logoLight: null,
    logoDark: null,
    backgroundAnimation: 'none',
    customThemes: [],
  },
  network: {
    retryMaxAttempts: 3,
    retryBaseDelayMs: 800,
    retryTruncatedJson400: true,
  },
  cli: {
    theme: 'monolith',
  },
  voice: {
    engine: 'local',
    localModel: 'tiny',
    apiProviderId: null,
    apiModel: 'whisper-1',
    language: 'auto',
    silenceMs: 1200,
    readAloud: true,
    voiceName: '',
    rate: 1,
  },
  speech: {
    engine: 'system',
    localVoiceFr: 'estelle',
    localVoiceEn: 'alba',
    apiProviderId: null,
    apiModel: 'voxtral-mini-tts-2603',
    apiVoice: '',
  },
  quickControl: {
    enabled: true,
    helperProviderId: null,
    helperModel: null,
    confidence: 0.6,
    confirmDelaySec: 3,
    maxSteps: 40,
  },
  decision: {
    source: 'conversation',
    basetenModel: 'decision-models/baseten-elephant-9b-latest',
    localUrl: 'http://127.0.0.1:8765',
    localModel: '',
    riskThreshold: 0.3,
  },
  agent: {
    maxToolRounds: 40,
    commandTimeoutSec: 120,
    maxResultChars: 24_000,
    readInstructionFiles: true,
    customLimits: false,
  },
  permissions: {
    // Lecture dans la portée : automatique ; écriture, commandes, réseau : demande (sauf règle).
    policy: 'rules',
    validator: 'none',
    validatorProviderId: null,
    validatorModel: null,
  },
  loop: {
    enabled: true,
    threshold: 3,
    window: 12,
    match: 'equivalent',
  },
  skills: {
    enabled: {
      info: true,
      sources: true,
      editing: true,
      patch: true,
      terminal: true,
      questions: true,
      actions: true,
      planning: true,
      summary: true,
      review: true,
      design: false,
      git: true,
      browser: true,
      screenshots: false,
      media: true,
      keyboard: false,
      mouse: false,
      memory: true,
      web: true,
      file_index: false,
      rag: false,
      python: false,
      custom_skills: true,
      mcp: true,
      subagents: true,
      images: false,
      vision: true,
      assets: true,
      team: true,
    },
    info: { date: true, system: true, conversation: true },
  },
  render: {
    mermaid: true,
    latex: true,
    htmlPreview: true,
    interactiveHtml: true,
    fileBadges: true,
  },
  local: {
    contextSize: 8192,
    gpuLayers: -1,
    threads: 0,
    idleUnloadMin: 10,
  },
  notifications: {
    system: false,
    sound: false,
    onGeneration: true,
    onScheduled: true,
    onError: true,
  },
  maintenance: {
    autoArchiveDays: 0,
    autoDeleteArchivedDays: 0,
    cleanAttachments: true,
    dailyBackups: 3,
  },
  studio: {
    providerId: null,
    model: null,
    imageProviderId: null,
    imageModel: null,
    imageSize: '1024x1024',
    visionFallback: true,
    visionProviderId: null,
    visionModel: null,
  },
  subagents: {
    mode: 'auto',
    maxDepth: 1,
    maxParallel: 3,
    maxRounds: 25,
    maxOutputTokens: 40_000,
    timeoutSec: 900,
    presets: [
      { id: 'explorer', name: 'Explorateur', description: 'Recherche et synthèse dans les sources, sans modification', instructions: 'Explore les sources, cite les fichiers et lignes utiles, ne modifie rien.', agentMode: 'plan', providerId: null, model: null },
      { id: 'implementer', name: 'Implémenteur', description: 'Réalise une modification bien délimitée', instructions: 'Réalise la modification demandée, vérifie-la (tests si possible) et décris précisément ce qui a changé.', agentMode: 'execute', providerId: null, model: null },
      { id: 'reviewer', name: 'Relecteur', description: 'Relit un changement et signale les problèmes', instructions: 'Relis le travail indiqué, signale les erreurs, risques et oublis par ordre de gravité, sans modifier.', agentMode: 'plan', providerId: null, model: null },
    ],
  },
  memory: {
    forcedRead: false,
    forcedReadCount: 20,
    forcedWrite: false,
    maxItems: 500,
  },
  web: {
    searchProvider: 'duckduckgo',
    searxngUrl: '',
    maxPageChars: 40_000,
    httpUserAgent: 'Mozilla/5.0 (compatible; MonolithHarness/3)',
    httpProxyUrl: '',
    httpUseCookies: false,
    httpFollowRedirects: true,
    httpTimeoutSec: 30,
    httpResponseMode: 'smart',
    httpMaxResponseKb: 1024,
  },
  updates: {
    mode: 'notify',
    checkIntervalHours: 2,
  },
  browser: {
    backend: 'embedded',
    chromePath: '',
  },
  desktop: {
    keyboardMode: 'auto',
    mouseMode: 'auto',
    allowAiChoose: true,
    legacyFallback: false,
  },
  rag: {
    embeddingSource: 'none',
    embeddingProviderId: null,
    embeddingModel: null,
    chunkLines: 60,
    topK: 8,
  },
  shortcuts: {
    items: [],
    builtin: true,
  },
  layout: {
    panelOpen: false,
    panelTab: 'files',
    panelWidth: 520,
    panelMaximized: false,
    sidebarWidth: 280,
    sidebarCollapsed: false,
    collapsedProjects: [],
    showArchived: false,
  },
};

export type SettingsSection = keyof Settings;

/** Patch profond limité à deux niveaux (section → clé). */
export type SettingsPatch = { [S in SettingsSection]?: Partial<Settings[S]> };

/** Bornes appliquées par le moteur : une valeur hors bornes est ramenée dans l'intervalle. */
export const SETTINGS_BOUNDS = {
  'appearance.readingSize': [11, 24],
  'appearance.zoom': [0.7, 1.6],
  'network.retryMaxAttempts': [1, 8],
  'network.retryBaseDelayMs': [100, 10_000],
  'layout.sidebarWidth': [200, 520],
  'layout.panelWidth': [320, 1400],
  'chat.compactThreshold': [40, 95],
  'chat.compactKeepTurns': [1, 20],
  'decision.riskThreshold': [0.05, 0.95],
  'voice.silenceMs': [500, 5000],
  'voice.rate': [0.5, 2],
  'quickControl.confidence': [0.3, 0.95],
  'quickControl.confirmDelaySec': [0, 15],
  'quickControl.maxSteps': [5, 200],
  'agent.maxToolRounds': [1, 200],
  'agent.commandTimeoutSec': [5, 3600],
  'agent.maxResultChars': [2000, 200_000],
  'loop.threshold': [2, 20],
  'loop.window': [3, 100],
  'memory.forcedReadCount': [1, 100],
  'memory.maxItems': [0, 100_000],
  'updates.checkIntervalHours': [1, 168],
  'maintenance.autoArchiveDays': [0, 3650],
  'local.contextSize': [512, 262_144],
  'local.gpuLayers': [-1, 999],
  'local.threads': [0, 256],
  'local.idleUnloadMin': [0, 1440],
  'maintenance.autoDeleteArchivedDays': [0, 3650],
  'maintenance.dailyBackups': [0, 30],
  'subagents.maxDepth': [1, 3],
  'subagents.maxParallel': [1, 8],
  'subagents.maxRounds': [1, 200],
  'subagents.maxOutputTokens': [1000, 1_000_000],
  'subagents.timeoutSec': [30, 7200],
  'web.maxPageChars': [2000, 200_000],
  'web.httpTimeoutSec': [5, 300],
  'web.httpMaxResponseKb': [16, 4096],
  'rag.chunkLines': [10, 400],
  'rag.topK': [1, 50],
} as const satisfies Record<string, readonly [number, number]>;

/** Validateur effectif du mode Automatique (un modèle configuré avant l'option `validator` reste utilisé). */
export function effectiveValidator(p: Settings['permissions']): 'none' | 'lancet' | 'model' | 'decision' {
  if (p.validator !== 'none') return p.validator;
  return p.validatorProviderId !== null && p.validatorModel ? 'model' : 'none';
}

/** Source effective du modèle de décision (un modèle choisi avant la carte « Modèle de décision » reste utilisé). */
export function effectiveDecisionSource(s: Settings): Settings['decision']['source'] {
  if (s.decision.source === 'conversation' && s.chat.smartReasoningProviderId !== null && s.chat.smartReasoningModel) return 'provider';
  return s.decision.source;
}

/** Source effective des embeddings du RAG. */
export function effectiveEmbeddings(r: Settings['rag']): 'none' | 'local' | 'provider' {
  if (r.embeddingSource !== 'none') return r.embeddingSource;
  return r.embeddingProviderId !== null && r.embeddingModel ? 'provider' : 'none';
}

/** Profondeur de délégation maximale sans réglages personnalisés (garde-fou contre une récursion sans fin). */
export const SUBAGENT_DEPTH_CEILING = 5;
/** Tours d'outils « sans limite » : la détection de boucle et l'utilisateur arrêtent l'agent. */
export const UNLIMITED_ROUNDS = 1_000_000;

/**
 * Réglages effectivement appliqués aux agents et sous-agents. Avec « Personnaliser les réglages » : ceux
 * de l'utilisateur. Sinon : aucune limite de tours, de jetons ni de délai (le modèle parent fixe s'il le
 * veut le budget de chaque sous-agent), délai d'une commande par défaut avant passage en arrière-plan, et
 * taille des résultats d'outils proportionnelle à la fenêtre de contexte du modèle (8 %, 24 000 à 200 000
 * caractères).
 */
export function effectiveAgentSettings(s: Settings, contextWindow: number | null): Settings {
  if (s.agent.customLimits) return s;
  const resultChars = contextWindow ? Math.min(200_000, Math.max(24_000, Math.round(contextWindow * 4 * 0.08))) : DEFAULT_SETTINGS.agent.maxResultChars;
  return {
    ...s,
    agent: { ...s.agent, maxToolRounds: UNLIMITED_ROUNDS, commandTimeoutSec: DEFAULT_SETTINGS.agent.commandTimeoutSec, maxResultChars: resultChars },
    subagents: { ...s.subagents, maxDepth: SUBAGENT_DEPTH_CEILING, maxParallel: 12, maxRounds: 0, maxOutputTokens: 0, timeoutSec: 0 },
  };
}
