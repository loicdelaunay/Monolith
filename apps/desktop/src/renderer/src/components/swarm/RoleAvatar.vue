<script lang="ts">
/** Famille d'un rôle de sous-agent, déduite de son nom (rôles intégrés ou personnalisés). */
export type RoleKind = 'orchestrator' | 'explorer' | 'implementer' | 'reviewer' | 'tester' | 'writer' | 'general';

export function roleKind(role: string | null, root = false): RoleKind {
  if (root) return 'orchestrator';
  const r = (role ?? '').toLowerCase();
  if (/explor|recherch|research|search|analy|enquêt|enquet/.test(r)) return 'explorer';
  if (/relec|review|revue|audit|critiq|contrôl|control/.test(r)) return 'reviewer';
  if (/test|qa\b|vérif|verif|valid/.test(r)) return 'tester';
  if (/rédac|redac|writ|docu|écri|ecri|résum|resum/.test(r)) return 'writer';
  if (/impl|code|dév|dev|build|fix|corrig|ingén|ingen/.test(r)) return 'implementer';
  return 'general';
}

/** Couleur par famille : lisible sur fond clair comme sombre. */
export const ROLE_COLORS: Record<RoleKind, string> = {
  orchestrator: '#7c5cff',
  explorer: '#0e9f9a',
  implementer: '#e8701a',
  reviewer: '#3b7cf0',
  tester: '#22a05a',
  writer: '#d23f86',
  general: '#64748b',
};
</script>

<script setup lang="ts">
import { computed } from 'vue';

/** Petite illustration d'un rôle : pastille colorée et pictogramme dessiné à la main (SVG intégré). */
const props = withDefaults(defineProps<{ kind: RoleKind; size?: number }>(), { size: 40 });
const color = computed(() => ROLE_COLORS[props.kind]);
</script>

<template>
  <svg class="avatar" :width="size" :height="size" viewBox="0 0 48 48" aria-hidden="true">
    <defs>
      <radialGradient :id="`g-${kind}`" cx="35%" cy="30%" r="75%">
        <stop offset="0%" :stop-color="color" stop-opacity="0.75" />
        <stop offset="100%" :stop-color="color" />
      </radialGradient>
    </defs>
    <circle cx="24" cy="24" r="23" :fill="`url(#g-${kind})`" />
    <g fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
      <template v-if="kind === 'orchestrator'">
        <path d="M24 24 L13 15 M24 24 L35 15 M24 24 L24 37" />
        <circle cx="24" cy="24" r="5.5" fill="#fff" />
        <circle cx="12" cy="14" r="3.5" />
        <circle cx="36" cy="14" r="3.5" />
        <circle cx="24" cy="38" r="3.5" />
      </template>
      <template v-else-if="kind === 'explorer'">
        <circle cx="21" cy="21" r="8.5" />
        <path d="M27.5 27.5 L36 36" stroke-width="3.6" />
        <path d="M17 19 a5 5 0 0 1 5 -3.5" stroke-width="2" opacity="0.8" />
      </template>
      <template v-else-if="kind === 'implementer'">
        <path d="M17 15 L9 24 L17 33" />
        <path d="M31 15 L39 24 L31 33" />
        <path d="M27 13 L21 35" />
      </template>
      <template v-else-if="kind === 'reviewer'">
        <path d="M8 24 C14 15 34 15 40 24 C34 33 14 33 8 24 Z" />
        <circle cx="24" cy="24" r="4.5" fill="#fff" />
      </template>
      <template v-else-if="kind === 'tester'">
        <path d="M19 10 H29 M21 10 V20 L12.5 35 A2.5 2.5 0 0 0 14.7 38.5 H33.3 A2.5 2.5 0 0 0 35.5 35 L27 20 V10" />
        <path d="M16 30 H32" stroke-width="2" opacity="0.85" />
      </template>
      <template v-else-if="kind === 'writer'">
        <path d="M14 34 L16 27 L31 12 L36 17 L21 32 Z" />
        <path d="M28 15 L33 20" stroke-width="2" />
        <path d="M13 38 H35" stroke-width="2" opacity="0.85" />
      </template>
      <template v-else>
        <rect x="12" y="16" width="24" height="19" rx="5" />
        <path d="M24 16 V10" />
        <circle cx="24" cy="9" r="2" fill="#fff" />
        <circle cx="19" cy="25" r="2.2" fill="#fff" stroke="none" />
        <circle cx="29" cy="25" r="2.2" fill="#fff" stroke="none" />
        <path d="M20 30.5 H28" stroke-width="2" />
      </template>
    </g>
  </svg>
</template>

<style scoped>
.avatar {
  display: block;
  flex-shrink: 0;
}
</style>
