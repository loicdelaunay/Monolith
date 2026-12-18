/**
 * Contrôle rapide (Windows) : une demande en langage naturel (voix ou texte) exécutée sur l'ordinateur
 * pas à pas. Le modèle de décision choisit chaque action parmi les éléments de la fenêtre au premier
 * plan (UI Automation) ; un modèle de raisonnement facultatif écrit le texte à saisir et reprend la
 * main quand la décision hésite. Pause annulable avant une action risquée ; Échap deux fois arrête.
 */

export type QuickControlPhase = 'perceiving' | 'deciding' | 'acting' | 'confirm' | 'needs_help' | 'done' | 'stopped' | 'error';

export interface QuickStep {
  at: string;
  /** Action lisible (« Cliquer le bouton « Enregistrer » »). */
  label: string;
  /** Qui l'a choisie : modèle de décision, modèle de raisonnement en renfort, ou consigne de l'utilisateur. */
  by: 'decision' | 'helper' | 'user';
  probability: number | null;
  ok: boolean;
  detail: string | null;
}

export interface QuickControlState {
  id: string;
  instruction: string;
  /** Consignes ajoutées pendant l'exécution. */
  guidance: string[];
  phase: QuickControlPhase;
  running: boolean;
  /** Ce qui se passe maintenant (affiché dans la barre). */
  current: string | null;
  /** Fenêtre pilotée. */
  window: string | null;
  steps: QuickStep[];
  /** Action risquée en attente : exécutée à l'échéance sauf annulation. */
  confirm: { label: string; until: string } | null;
  /** Fin, question ou erreur à montrer. */
  message: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface QuickControlStatus {
  /** Contrôle rapide utilisable : Windows, interface de bureau, réglage activé, modèle de décision prêt. */
  available: boolean;
  reason: string | null;
  state: QuickControlState | null;
}
