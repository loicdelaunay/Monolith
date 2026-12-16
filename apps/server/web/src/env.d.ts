/// <reference types="vite/client" />
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<object, object, unknown>;
  export default component;
}
/** Skills connus (identifiant, nom, description), extraits des contrats à la construction : seuls ces textes entrent dans l'interface. */
declare module 'virtual:skills' {
  const skills: { id: string; name: string; desc: string }[];
  export default skills;
}
