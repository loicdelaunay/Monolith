import { createApp } from 'vue';
import PrimeVue from 'primevue/config';
import ToastService from 'primevue/toastservice';
import ConfirmationService from 'primevue/confirmationservice';
import Tooltip from 'primevue/tooltip';
import Aura from '@primeuix/themes/aura';
import { definePreset, palette } from '@primeuix/themes';
import 'primeicons/primeicons.css';
import './styles.css';
import App from './App.vue';

// Même identité visuelle que l'application de bureau.
const preset = definePreset(Aura, {
  semantic: {
    primary: palette('#5b5bd6'),
    focusRing: { width: '2px', style: 'solid', color: '{primary.color}', offset: '2px' },
  },
  components: {
    button: { colorScheme: { dark: { outlined: { secondary: { color: '{surface.300}' } }, text: { secondary: { color: '{surface.300}' } } } } },
  },
});

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => document.documentElement.classList.toggle('mh-dark', dark.matches);
applyTheme();
dark.addEventListener('change', applyTheme);

createApp(App)
  .use(PrimeVue, { ripple: false, theme: { preset, options: { darkModeSelector: '.mh-dark', cssLayer: { name: 'primevue', order: 'primevue' } } } })
  .use(ToastService)
  .use(ConfirmationService)
  .directive('tooltip', Tooltip)
  .mount('#app');
