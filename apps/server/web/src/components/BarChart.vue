<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { BarController, BarElement, CategoryScale, Chart, Legend, LinearScale, Tooltip } from 'chart.js';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

const props = defineProps<{ labels: string[]; series: { label: string; data: number[]; color: string }[]; stacked?: boolean }>();
const canvas = ref<HTMLCanvasElement | null>(null);
let chart: Chart | null = null;

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

function render(): void {
  if (!canvas.value) return;
  chart?.destroy();
  const muted = css('--muted');
  const border = css('--border');
  chart = new Chart(canvas.value, {
    type: 'bar',
    data: { labels: props.labels, datasets: props.series.map((s) => ({ label: s.label, data: s.data, backgroundColor: s.color, borderRadius: 3, maxBarThickness: 26 })) },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      locale: 'fr-FR',
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: props.series.length > 1, labels: { color: muted, boxWidth: 10, boxHeight: 10 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label} : ${new Intl.NumberFormat('fr-FR').format(c.parsed.y ?? 0)}` } } },
      scales: {
        x: { stacked: props.stacked, ticks: { color: muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 }, grid: { display: false } },
        y: { stacked: props.stacked, beginAtZero: true, ticks: { color: muted, precision: 0 }, grid: { color: border } },
      },
    },
  });
}

onMounted(render);
watch(() => [props.labels, props.series], render, { deep: true });
const scheme = window.matchMedia('(prefers-color-scheme: dark)');
const onScheme = () => setTimeout(render, 0);
scheme.addEventListener('change', onScheme);
onBeforeUnmount(() => {
  scheme.removeEventListener('change', onScheme);
  chart?.destroy();
});
</script>

<template>
  <div class="chart"><canvas ref="canvas" role="img" :aria-label="series.map((s) => s.label).join(', ')" /></div>
</template>

<style scoped>
.chart {
  position: relative;
  height: 240px;
}
</style>
