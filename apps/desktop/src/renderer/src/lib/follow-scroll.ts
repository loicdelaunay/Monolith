import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

/**
 * Suivi du bas de défilement (chat, réflexion, terminaux) :
 *  - suit le contenu tant que l'utilisateur est en bas ;
 *  - suspend le suivi dès qu'il remonte (molette, clavier, glisser) ;
 *  - conserve sa position pendant les mises à jour ;
 *  - reprend lorsqu'il revient en bas.
 * Un seul ResizeObserver sur le contenu : aucun polling. Les éléments peuvent apparaître
 * ou disparaître (v-if) : les écouteurs suivent les références.
 * Aucune mesure au montage : la première notification de l'observateur place le défilement, au moment
 * où le navigateur vient de calculer la mise en page. Mesurer à la main forçait un calcul de mise en
 * page par bloc, y compris pour les blocs hors écran dont le rendu est différé.
 */
export function useFollowScroll(container: Ref<HTMLElement | null>, content: Ref<HTMLElement | null>, threshold = 24) {
  const following = ref(true);
  let lastTop = 0;
  let lastHeight = 0;
  let programmatic = false;
  const observer = new ResizeObserver(() => scrollToBottom());

  const atBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;

  function scrollToBottom(force = false) {
    const el = container.value;
    if (!el) return;
    if (force) following.value = true;
    if (!following.value) return;
    programmatic = true;
    const height = el.scrollHeight;
    el.scrollTop = height;
    lastTop = el.scrollTop;
    lastHeight = height;
    requestAnimationFrame(() => (programmatic = false));
  }

  const onScroll = () => {
    const el = container.value;
    if (!el || programmatic) return;
    const height = el.scrollHeight;
    // Seule une remontée de l'utilisateur suspend le suivi : quand le contenu a rétréci (anciens messages
    // retirés, bloc replié), c'est le navigateur qui a déplacé la position.
    if (el.scrollTop < lastTop - 2 && height >= lastHeight) following.value = false;
    else if (atBottom(el)) following.value = true;
    lastTop = el.scrollTop;
    lastHeight = height;
  };
  // Remonter à la molette suspend immédiatement le suivi, même si le contenu grandit.
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY < 0) following.value = false;
  };
  const onKey = (e: KeyboardEvent) => {
    if (['PageUp', 'ArrowUp', 'Home'].includes(e.key)) following.value = false;
  };

  watch(
    container,
    (el, old) => {
      if (old) {
        old.removeEventListener('scroll', onScroll);
        old.removeEventListener('wheel', onWheel);
        old.removeEventListener('keydown', onKey);
      }
      if (el) {
        el.addEventListener('scroll', onScroll, { passive: true });
        el.addEventListener('wheel', onWheel, { passive: true });
        el.addEventListener('keydown', onKey);
        lastTop = 0;
        lastHeight = 0;
        following.value = true;
      }
    },
    { immediate: true, flush: 'post' },
  );
  watch(
    content,
    (el, old) => {
      if (old) observer.unobserve(old);
      // L'observation commence par une notification : c'est elle qui place le défilement en bas.
      if (el) observer.observe(el);
    },
    { immediate: true, flush: 'post' },
  );

  onBeforeUnmount(() => {
    observer.disconnect();
    const el = container.value;
    el?.removeEventListener('scroll', onScroll);
    el?.removeEventListener('wheel', onWheel);
    el?.removeEventListener('keydown', onKey);
  });

  return { following, scrollToBottom };
}
