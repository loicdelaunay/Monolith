import { extname } from 'node:path';
import type { HostBridge } from './browser.ts';
import type { ToolContext, ToolDefinition } from './types.ts';
import { str } from './types.ts';

/**
 * Skill « Lire les images et vidéos » : le modèle voit un fichier image ou une vidéo de ses ressources
 * (ou une image de la conversation) sans l'ouvrir ailleurs. Zone, agrandissement et grille de
 * coordonnées pour lire un détail ; planche d'images régulièrement espacées pour une vidéo. Le rendu est
 * fait par l'interface de bureau (décodeurs de Chromium) ; l'image produite est jointe à la conversation
 * et transmise aux modèles avec vision.
 */
export const IMAGE_EXTENSIONS = ['.png', '.apng', '.jpg', '.jpeg', '.jfif', '.pjpeg', '.gif', '.webp', '.avif', '.bmp', '.ico', '.cur', '.svg'];
export const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.ogv', '.ogg'];
/** Formats courants que les décodeurs intégrés ne lisent pas : message explicite plutôt qu'un échec obscur. */
const UNSUPPORTED = ['.heic', '.heif', '.tif', '.tiff', '.psd', '.raw', '.cr2', '.cr3', '.nef', '.arw', '.dng', '.jxl', '.avi', '.wmv', '.flv'];

interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface RenderResult {
  dataBase64: string;
  mime: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  region: Region;
  scale: number;
  gridStep: number | null;
  duration: number | null;
  times: number[];
  frames?: number;
}

/** Image de la conversation (pièce jointe de l'utilisateur ou capture d'un outil), de la plus récente à la plus ancienne. */
export type ConversationImage = (ctx: ToolContext, index: number) => { path: string; name: string } | null;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const REGION = {
  type: 'object',
  description: 'Zone à afficher, en pixels de l’image d’origine (coordonnées lues sur la grille).',
  properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
  required: ['x', 'y', 'width', 'height'],
  additionalProperties: false,
};
const VIEW = {
  region: REGION,
  zoom: { type: 'number', description: 'Agrandissement (1 à 16). Sans zoom : une zone est agrandie pour être lisible, une image entière est réduite à 1568 px au plus.' },
  grid: { type: 'boolean', description: 'Superpose une grille graduée en pixels de l’image d’origine, pour choisir une zone précise.' },
  pixelated: { type: 'boolean', description: 'Agrandissement sans lissage (pixel art, détail d’interface au pixel près).' },
};

function region(v: unknown): Region | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const n = (k: string) => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : NaN);
  const out = { x: n('x'), y: n('y'), width: n('width'), height: n('height') };
  if (Object.values(out).some(Number.isNaN) || out.width <= 0 || out.height <= 0) throw new Error('Zone invalide : x, y, width et height en pixels, largeur et hauteur positives.');
  return out;
}
const num = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
const fmt = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
const clock = (t: number) => {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`;
};
function duration(s: number): string {
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  if (s >= 60) return `${Math.floor(s / 60)} min ${fmt(Math.round((s % 60) * 10) / 10)} s`;
  return `${fmt(Math.round(s * 10) / 10)} s`;
}

export function mediaTools(bridge: () => HostBridge | null, saveImage: (ctx: ToolContext, name: string, dataBase64: string) => number, conversationImage: ConversationImage): ToolDefinition[] {
  const render = (params: Record<string, unknown>) => {
    const b = bridge();
    if (!b) throw new Error('Lecture des images et vidéos : disponible dans l’interface de bureau seulement.');
    return b.request<RenderResult>('media.render', params);
  };
  /** Fichier à afficher : chemin dans les ressources, ou image de la conversation. */
  const source = (args: Record<string, unknown>, ctx: ToolContext, kind: 'image' | 'video'): { path: string; name: string } => {
    if (kind === 'image' && args.attachment !== undefined && args.path === undefined) {
      const index = Math.max(1, Math.round(Number(args.attachment) || 1));
      const found = conversationImage(ctx, index);
      if (!found) throw new Error(index === 1 ? 'Aucune image dans cette conversation.' : `Pas d’image n° ${index} dans cette conversation (en partant de la plus récente).`);
      return found;
    }
    const full = ctx.scope.resolve(str(args, 'path'));
    const ext = extname(full).toLowerCase();
    if (UNSUPPORTED.includes(ext)) throw new Error(`Format ${ext} non lu par les décodeurs intégrés : convertissez le fichier (PNG, JPEG, WebP ; MP4, WebM) avant de l’afficher.`);
    const accepted = kind === 'image' ? IMAGE_EXTENSIONS : VIDEO_EXTENSIONS;
    if (!accepted.includes(ext)) throw new Error(kind === 'image' ? `Extension ${ext || '(aucune)'} : pas une image prise en charge (${IMAGE_EXTENSIONS.join(', ')}). Pour une vidéo : view_video.` : `Extension ${ext || '(aucune)'} : pas une vidéo prise en charge (${VIDEO_EXTENSIONS.join(', ')}). Pour une image : view_image.`);
    return { path: full, name: ctx.scope.display(full) };
  };
  const view = (args: Record<string, unknown>) => ({ region: region(args.region), zoom: num(args.zoom, 0.05, 16), grid: args.grid === true, pixelated: args.pixelated === true });
  const zoneText = (r: RenderResult) => {
    const whole = r.region.x === 0 && r.region.y === 0 && r.region.width === r.sourceWidth && r.region.height === r.sourceHeight;
    const zone = whole ? 'image entière' : `zone x=${r.region.x}, y=${r.region.y}, ${r.region.width} × ${r.region.height} px`;
    const scale = r.scale === 1 ? 'taille réelle' : r.scale > 1 ? `agrandie ×${fmt(r.scale)}` : `réduite ×${fmt(r.scale)}`;
    return `${zone}, ${scale} → ${r.width} × ${r.height} px${r.gridStep ? ` ; grille tous les ${r.gridStep} px (coordonnées de l’image d’origine)` : ''}`;
  };

  return [
    {
      name: 'view_image',
      family: 'media',
      skill: 'media',
      hosts: ['desktop'],
      description:
        'Affiche une image (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG) d’un fichier des ressources, ou une image de la conversation (attachment : 1 = la plus récente, pièces jointes et captures comprises), sans l’ouvrir dans un navigateur. Pour lire un détail : grid=true pour repérer les coordonnées, puis region (pixels de l’image d’origine) et zoom. L’image produite vous est transmise. Pour regarder un fichier image local, préférez cet outil au navigateur (plus rapide, pixels exacts).',
      parameters: obj({ path: { type: 'string', description: 'Fichier image dans les ressources de la conversation' }, attachment: { type: 'integer', description: 'Image de la conversation : 1 = la plus récente, 2 = la précédente…' }, ...VIEW }),
      effects: ['read'],
      target: (a, ctx) => {
        if (typeof a.path !== 'string') return { label: `image n° ${typeof a.attachment === 'number' ? a.attachment : 1} de la conversation`, resources: [] };
        try {
          const full = ctx.scope.resolve(a.path);
          return { label: ctx.scope.display(full), resources: [full] };
        } catch {
          return { label: a.path, resources: [] };
        }
      },
      async execute(args, ctx) {
        const src = source(args, ctx, 'image');
        const r = await render({ path: src.path, kind: 'image', ...view(args) });
        const id = saveImage(ctx, `vue-${Date.now()}.${r.mime === 'image/jpeg' ? 'jpg' : 'png'}`, r.dataBase64);
        const svg = extname(src.path).toLowerCase() === '.svg';
        const animated = r.frames && r.frames > 1 ? ` Image animée de ${r.frames} images : la première est affichée.` : '';
        const text = `Image « ${src.name} » : ${r.sourceWidth} × ${r.sourceHeight} px${svg ? ' (vectorielle, rendue à cette taille)' : ''}. Vue jointe : ${zoneText(r)}.${animated}`;
        return { display: { kind: 'image', attachmentId: id, caption: text }, result: `${text} Pour un détail : view_image avec region (pixels de l’image d’origine) et zoom.` };
      },
    },
    {
      name: 'view_video',
      family: 'media',
      skill: 'media',
      hosts: ['desktop'],
      description:
        'Regarde une vidéo (MP4, WebM, MOV, Ogg) des ressources sans l’ouvrir ailleurs : planche de « frames » images régulièrement espacées (9 par défaut, 25 au plus, entre start et end en secondes, horodatées), ou une image précise à « time » secondes, avec zone, zoom et grille comme view_image. Image seulement, sans le son.',
      parameters: obj(
        {
          path: { type: 'string', description: 'Fichier vidéo dans les ressources de la conversation' },
          time: { type: 'number', description: 'Image à cet instant (secondes) ; zone, zoom et grille s’y appliquent' },
          frames: { type: 'integer', description: 'Planche de N images (2 à 25)' },
          start: { type: 'number', description: 'Début de la planche (secondes)' },
          end: { type: 'number', description: 'Fin de la planche (secondes)' },
          ...VIEW,
        },
        ['path'],
      ),
      effects: ['read'],
      target: (a, ctx) => {
        try {
          const full = ctx.scope.resolve(str(a, 'path'));
          return { label: ctx.scope.display(full), resources: [full] };
        } catch {
          return { label: str(a, 'path', false), resources: [] };
        }
      },
      async execute(args, ctx) {
        const src = source(args, ctx, 'video');
        const time = num(args.time, 0, 1e7);
        const frames = time === null ? (num(args.frames, 1, 25) ?? 9) : null;
        const r = await render({ path: src.path, kind: 'video', ...view(args), time, frames, start: num(args.start, 0, 1e7), end: num(args.end, 0, 1e7) });
        const id = saveImage(ctx, `video-${Date.now()}.jpg`, r.dataBase64);
        const head = `Vidéo « ${src.name} » : ${r.sourceWidth} × ${r.sourceHeight} px${r.duration ? `, ${duration(r.duration)}` : ''}.`;
        const text =
          r.times.length > 1
            ? `${head} Planche de ${r.times.length} images jointe (n° et instant sur chaque image) : ${r.times.map(clock).join(', ')}.`
            : `${head} Image à ${clock(r.times[0] ?? 0)} jointe : ${zoneText(r)}.`;
        return { display: { kind: 'image', attachmentId: id, caption: text }, result: `${text}${r.times.length > 1 ? ' Pour une image précise : view_video avec time (secondes), zone et zoom possibles.' : ''}` };
      },
    },
  ];
}
