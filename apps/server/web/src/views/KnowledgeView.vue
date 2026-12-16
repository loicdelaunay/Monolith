<script setup lang="ts">
import KbBrowser from '../components/KbBrowser.vue';
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Base commune</h1>
        <p>Dossiers et fichiers lisibles par tous les utilisateurs et par leur IA. Chaque espace a aussi sa propre base (page de l’espace).</p>
      </div>
    </div>
    <div class="card">
      <KbBrowser root="global" />
    </div>
    <div class="notice info"><i class="pi pi-info-circle" /><span>L’IA lit et cherche dans les fichiers texte : Markdown, texte, code, CSV, JSON, YAML, HTML… Les PDF et documents Office sont listés et téléchargeables, mais leur contenu n’est pas lu par l’IA : déposez-en une version texte ou Markdown.</span></div>
  </div>
</template>
