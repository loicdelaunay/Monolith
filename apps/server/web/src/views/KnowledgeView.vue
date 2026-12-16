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
    <div class="notice info"><i class="pi pi-info-circle" /><span>Formats lus par l’IA : texte, Markdown, code, CSV, JSON, HTML, ainsi que PDF et documents Office (le texte est extrait sur le poste). La recherche porte sur les fichiers texte.</span></div>
  </div>
</template>
