/**
 * Modèle de décision : répond à des questions fermées (choix, oui/non, score) par des probabilités,
 * en une passe. Baseten Elephant (API Baseten ou serveur local avec GPU), ou n'importe quelle connexion
 * (réponse JSON). Sert à « Auto intelligent », au validateur du mode Automatique et au Contrôle rapide.
 */

/**
 * conversation : modèle de la conversation (pas de modèle dédié) ; provider : une connexion (réglages
 * chat.smartReasoningProviderId / smartReasoningModel) ; baseten : Elephant par l'API Baseten ; local :
 * serveur Elephant local (même format que l'API Baseten).
 */
export type DecisionSource = 'conversation' | 'provider' | 'baseten' | 'local';

export type DecisionQuestion =
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'noul'; instructions: string; criteria?: string }
  | { type: 'score'; instructions: string; criteria: string[] };

export type DecisionAnswer =
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number | null }
  | { type: 'noul'; noul: number }
  | { type: 'score'; score: number; probabilities: Record<string, number> };

/** État soumis : texte, objet JSON, ou conversation `{ messages }` (images en `image_url`). */
export type DecisionState = string | Record<string, unknown>;

export interface DecisionResult {
  answers: Record<string, DecisionAnswer>;
  /** elephant : probabilités calibrées du modèle de décision ; model : estimation par un modèle de chat. */
  by: 'elephant' | 'model';
  model: string;
  latencyMs: number;
}

export interface DecisionCheck {
  ok: boolean;
  at: string;
  latencyMs: number | null;
  error: string | null;
}

export interface DecisionStatus {
  source: DecisionSource;
  /** Un modèle de décision dédié est choisi (pas celui de la conversation). */
  dedicated: boolean;
  /** Nom affiché (« Elephant 9B — API Baseten », « Serveur local », « Connexion / modèle »). */
  label: string | null;
  /** Clé API Baseten enregistrée (chiffrée) et ses derniers caractères. */
  keySaved: boolean;
  keyHint: string | null;
  /** Dernier essai : le modèle dédié répond-il ? null : jamais essayé avec ces réglages. */
  check: DecisionCheck | null;
  /** Modèle dédié utilisable (Contrôle rapide) : essai réussi, ou connexion de chat pas encore essayée. */
  ready: boolean;
}

/** Carte graphique NVIDIA du poste (runtime local d'Elephant : CUDA). */
export interface DecisionGpu {
  available: boolean;
  name: string | null;
  memoryMb: number | null;
  /** Mémoire suffisante pour les poids BF16 (~18,8 Go) avec une marge. */
  enough: boolean;
  detail: string;
}

/** Reconnaissance vocale : moteur prêt ou non. */
export interface VoiceStatus {
  engine: 'local' | 'api';
  ready: boolean;
  label: string | null;
  detail: string | null;
}

/** Synthèse vocale : moteur prêt ou non. */
export interface SpeechStatus {
  engine: 'system' | 'local' | 'api';
  ready: boolean;
  label: string | null;
  detail: string | null;
}

/** Audio synthétisé : PCM 16 bits mono (Pocket TTS) ou fichier encodé (API). */
export interface SpeechAudio {
  audioBase64: string;
  format: 'pcm16' | 'mp3';
  /** Fréquence d'échantillonnage (PCM seulement). */
  sampleRate: number | null;
  engine: 'local' | 'api';
  ms: number;
}

/** Voix de Pocket TTS installées (licences CC0 ou CC BY 4.0 ; les voix à usage non commercial sont écartées). */
export const POCKET_TTS_VOICES = ['estelle', 'alba', 'fantine', 'marius', 'javert', 'charles'] as const;

export interface VoiceTranscript {
  text: string;
  language: string | null;
  engine: 'local' | 'api';
  model: string;
  /** Durée de l'enregistrement (s) et temps de transcription (ms). */
  seconds: number;
  ms: number;
}

export const ELEPHANT_MODEL = 'decision-models/baseten-elephant-9b-latest';
export const BASETEN_DECISION_URL = 'https://inference.baseten.co/v1/systemone';
export const ELEPHANT_LOCAL_URL = 'http://127.0.0.1:8765';
/** Mémoire vidéo conseillée pour Elephant 9B en BF16 (poids de 18,8 Go). */
export const ELEPHANT_MIN_VRAM_MB = 22_000;
