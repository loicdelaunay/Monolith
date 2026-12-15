import { BrowserWindow, session } from 'electron';
import { createReadStream, statSync } from 'node:fs';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';

/**
 * Rendu des images et des vidéos pour les modèles (skill « Lire les images et vidéos ») : Chromium,
 * déjà embarqué, décode les formats du web (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG ; MP4, WebM,
 * MOV, Ogg) dans une fenêtre cachée, sans réseau ni accès au reste de l'application. Le moteur choisit
 * le fichier (dans la portée de la conversation) ; ici, on découpe, agrandit, superpose une grille ou
 * assemble une planche d'images d'une vidéo, et l'on renvoie une image prête à joindre.
 */
export const MEDIA_SCHEME = 'monolith-media';
const PARTITION = 'monolith-media';
const ORIGIN = `${MEDIA_SCHEME}://local`;

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.apng': 'image/apng',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.pjpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.cur': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/webm',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
};

export interface MediaRenderParams {
  path: string;
  kind: 'image' | 'video';
  region?: { x: number; y: number; width: number; height: number } | null;
  zoom?: number | null;
  grid?: boolean;
  pixelated?: boolean;
  /** Vidéo : instant d'une image (secondes). */
  time?: number | null;
  /** Vidéo : planche de N images régulièrement espacées entre start et end. */
  frames?: number | null;
  start?: number | null;
  end?: number | null;
}

export interface MediaRenderResult {
  dataBase64: string;
  mime: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  region: { x: number; y: number; width: number; height: number };
  scale: number;
  gridStep: number | null;
  duration: number | null;
  times: number[];
  /** Image animée : nombre d'images (la première est affichée). */
  frames?: number;
}

// Page de rendu : script en ligne, aucune autre ressource que les fichiers servis par jeton.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src ${MEDIA_SCHEME}:; media-src ${MEDIA_SCHEME}:; connect-src ${MEDIA_SCHEME}:"></head><body><script>
const MAX_SIDE = 1568, MAX_OUT = 2048;
const once = (el, ok, timeoutMs = 20000) => new Promise((resolve, reject) => {
  const done = (e) => { clean(); e.type === 'error' ? reject(new Error(mediaError(el))) : resolve(); };
  const t = setTimeout(() => { clean(); reject(new Error('Délai dépassé pendant le décodage du média.')); }, timeoutMs);
  const clean = () => { clearTimeout(t); el.removeEventListener(ok, done); el.removeEventListener('error', done); };
  el.addEventListener(ok, done); el.addEventListener('error', done);
});
function mediaError(el) {
  const code = el.error && el.error.code;
  if (code === 4) return 'Format ou codec non pris en charge par le lecteur intégré.';
  if (code === 3) return 'Fichier vidéo illisible (décodage impossible).';
  return 'Média illisible ou format non pris en charge.';
}
function niceStep(span) {
  const raw = span / 10, p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return Math.max(1, m * p);
  return Math.max(1, 10 * p);
}
function clampRegion(r, w, h) {
  if (!r) return { x: 0, y: 0, width: w, height: h };
  const x = Math.max(0, Math.min(w - 1, Math.floor(r.x || 0))), y = Math.max(0, Math.min(h - 1, Math.floor(r.y || 0)));
  const width = Math.max(1, Math.min(w - x, Math.round(r.width || w))), height = Math.max(1, Math.min(h - y, Math.round(r.height || h)));
  return { x, y, width, height };
}
// Zone sans zoom demandé : agrandie jusqu'à 1024 px (×4 au plus), lisible sans multiplier les jetons d'image.
const REGION_SIDE = 1024;
function scaleFor(region, spec) {
  const long = Math.max(region.width, region.height);
  let s;
  if (spec.zoom) s = Math.min(16, Math.max(0.05, spec.zoom));
  else if (spec.region && long < REGION_SIDE) s = Math.min(4, REGION_SIDE / long);
  else s = Math.min(1, MAX_SIDE / long);
  return Math.min(s, MAX_OUT / long);
}
function drawGrid(ctx, region, scale, step) {
  ctx.save();
  ctx.lineWidth = 1;
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  const line = (x1, y1, x2, y2) => { ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.beginPath(); ctx.moveTo(x1 + 0.5, y1 + 0.5); ctx.lineTo(x2 + 0.5, y2 + 0.5); ctx.stroke(); ctx.strokeStyle = 'rgba(255,0,200,.8)'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x1 + 0.5, y1 + 0.5); ctx.lineTo(x2 + 0.5, y2 + 0.5); ctx.stroke(); ctx.setLineDash([]); };
  const label = (text, x, y) => { const w = ctx.measureText(text).width + 6; ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.fillRect(x, y, w, 16); ctx.fillStyle = '#fff'; ctx.fillText(text, x + 3, y + 2); };
  const W = Math.round(region.width * scale), H = Math.round(region.height * scale);
  for (let v = Math.ceil(region.x / step) * step; v <= region.x + region.width; v += step) { const px = Math.round((v - region.x) * scale); line(px, 0, px, H); label(String(v), Math.min(px + 2, W - 40), 2); }
  for (let v = Math.ceil(region.y / step) * step; v <= region.y + region.height; v += step) { const py = Math.round((v - region.y) * scale); line(0, py, W, py); label(String(v), 2, Math.min(py + 2, H - 18)); }
  ctx.restore();
}
function encode(canvas, photo) {
  let url = photo ? canvas.toDataURL('image/jpeg', 0.9) : canvas.toDataURL('image/png');
  // Image trop lourde pour les fournisseurs : JPEG.
  if (!photo && url.length > 4.6e6) url = canvas.toDataURL('image/jpeg', 0.9);
  const comma = url.indexOf(',');
  return { mime: url.slice(5, url.indexOf(';')), dataBase64: url.slice(comma + 1) };
}
function view(source, sw, sh, spec, photo) {
  const region = clampRegion(spec.region, sw, sh);
  const scale = scaleFor(region, spec);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(region.width * scale));
  canvas.height = Math.max(1, Math.round(region.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = !(spec.pixelated && scale >= 2);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, region.x, region.y, region.width, region.height, 0, 0, canvas.width, canvas.height);
  const gridStep = spec.grid ? niceStep(Math.max(region.width, region.height)) : null;
  if (gridStep) drawGrid(ctx, region, scale, gridStep);
  return { ...encode(canvas, photo), width: canvas.width, height: canvas.height, sourceWidth: sw, sourceHeight: sh, region, scale: Math.round(scale * 1000) / 1000, gridStep };
}
async function loadImage(url, type) {
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { throw new Error('Image illisible ou format non pris en charge.'); }
  let w = img.naturalWidth || 1024, h = img.naturalHeight || 1024;
  if (type === 'image/svg+xml') {
    // Vectoriel : proportions de la viewBox (ou des attributs), rendu net à 1024 px de côté.
    try {
      const svg = new DOMParser().parseFromString(await (await fetch(url)).text(), 'image/svg+xml').documentElement;
      const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
      const aw = parseFloat(svg.getAttribute('width') || ''), ah = parseFloat(svg.getAttribute('height') || '');
      const bw = aw > 0 ? aw : vb[2] > 0 ? vb[2] : w, bh = ah > 0 ? ah : vb[3] > 0 ? vb[3] : h;
      const k = Math.max(1, 1024 / Math.max(bw, bh));
      w = Math.round(bw * k); h = Math.round(bh * k);
    } catch { /* dimensions de l'image */ }
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return { img: c, w, h, frames: 1 };
  }
  // Image animée (GIF, WebP, APNG) : nombre d'images, la première est affichée.
  let frames = 1;
  if (window.ImageDecoder && /gif|webp|png|apng/.test(type)) {
    try {
      const dec = new ImageDecoder({ data: await (await fetch(url)).arrayBuffer(), type: type === 'image/apng' ? 'image/png' : type });
      await dec.tracks.ready;
      frames = dec.tracks.selectedTrack ? dec.tracks.selectedTrack.frameCount : 1;
      dec.close();
    } catch { /* image fixe */ }
  }
  return { img, w, h, frames };
}
async function seek(v, t) {
  v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.001));
  await once(v, 'seeked');
  if (v.requestVideoFrameCallback) await new Promise((r) => { const timer = setTimeout(r, 300); v.requestVideoFrameCallback(() => { clearTimeout(timer); r(); }); });
}
const stamp = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + s.toFixed(1).padStart(4, '0'); };
window.renderMedia = async (spec) => {
  if (spec.kind === 'image') {
    const { img, w, h, frames } = await loadImage(spec.url, spec.type);
    return { ...view(img, w, h, spec, false), duration: null, times: [], frames };
  }
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = spec.url;
  await once(v, 'loadedmetadata');
  const duration = Number.isFinite(v.duration) ? v.duration : 0;
  const sw = v.videoWidth, sh = v.videoHeight;
  if (!sw || !sh) throw new Error('Aucune piste vidéo lisible dans ce fichier.');
  try {
    if (spec.time != null || !spec.frames || spec.frames <= 1) {
      const t = spec.time != null ? spec.time : duration / 2;
      await seek(v, t);
      return { ...view(v, sw, sh, spec, true), duration, times: [Math.round(v.currentTime * 100) / 100] };
    }
    const n = Math.max(2, Math.min(25, Math.round(spec.frames)));
    const start = Math.max(0, spec.start || 0), end = Math.min(duration || 0, spec.end != null ? spec.end : duration);
    const span = Math.max(0, end - start);
    const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
    const tw = Math.floor(Math.min(MAX_SIDE / cols, sw)), th = Math.max(1, Math.round(tw * sh / sw));
    const canvas = document.createElement('canvas');
    canvas.width = tw * cols; canvas.height = th * rows;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.font = '600 13px system-ui, sans-serif'; ctx.textBaseline = 'bottom';
    const times = [];
    for (let i = 0; i < n; i++) {
      const t = start + (i + 0.5) * span / n;
      await seek(v, t);
      const x = (i % cols) * tw, y = Math.floor(i / cols) * th;
      ctx.drawImage(v, 0, 0, sw, sh, x, y, tw, th);
      const label = '#' + (i + 1) + '  ' + stamp(v.currentTime);
      const lw = ctx.measureText(label).width + 8;
      ctx.fillStyle = 'rgba(0,0,0,.72)'; ctx.fillRect(x + 4, y + th - 22, lw, 18);
      ctx.fillStyle = '#fff'; ctx.fillText(label, x + 8, y + th - 6);
      ctx.strokeStyle = '#111'; ctx.strokeRect(x + 0.5, y + 0.5, tw - 1, th - 1);
      times.push(Math.round(v.currentTime * 100) / 100);
    }
    const out = encode(canvas, true);
    return { ...out, width: canvas.width, height: canvas.height, sourceWidth: sw, sourceHeight: sh, region: { x: 0, y: 0, width: sw, height: sh }, scale: Math.round((tw / sw) * 1000) / 1000, gridStep: null, duration, times };
  } finally {
    v.removeAttribute('src'); v.load();
  }
};
</script></body></html>`;

export class MediaRenderer {
  private win: BrowserWindow | null = null;
  private loading: Promise<BrowserWindow> | null = null;
  /** Fichiers servis à la page de rendu : jeton → chemin, le temps d'un rendu. */
  private readonly files = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | null = null;

  private window(): Promise<BrowserWindow> {
    if (this.win && !this.win.isDestroyed()) return Promise.resolve(this.win);
    this.loading ??= (async () => {
      const ses = session.fromPartition(PARTITION);
      if (!ses.protocol.isProtocolHandled(MEDIA_SCHEME)) ses.protocol.handle(MEDIA_SCHEME, (req) => this.respond(req));
      // Aucun réseau ni permission : la page ne lit que les fichiers servis par jeton.
      ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
      ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith(`${MEDIA_SCHEME}:`) && !details.url.startsWith('data:') }));
      const win = new BrowserWindow({
        show: false,
        width: 400,
        height: 300,
        webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.on('closed', () => {
        this.win = null;
        this.loading = null;
      });
      await win.loadURL(`${ORIGIN}/render.html`);
      this.win = win;
      return win;
    })().catch((e: unknown) => {
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  private async respond(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/render.html') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    const token = url.pathname.startsWith('/file/') ? url.pathname.slice(6) : '';
    const path = this.files.get(token);
    if (!path) return new Response('Introuvable', { status: 404 });
    const type = TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
    const size = statSync(path).size;
    // Plages d'octets : nécessaires au déplacement dans une vidéo.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
    if (range && size > 0) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
      const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream;
      return new Response(body, { status: 206, headers: { 'content-type': type, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' } });
    }
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers: { 'content-type': type, 'content-length': String(size), 'accept-ranges': 'bytes' } });
  }

  /** Un rendu à la fois : la fenêtre de rendu est partagée, et un décodage vidéo est coûteux. */
  render(params: MediaRenderParams): Promise<MediaRenderResult> {
    const run = this.queue.then(() => this.renderNow(params));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async renderNow(params: MediaRenderParams): Promise<MediaRenderResult> {
    if (this.idle) clearTimeout(this.idle);
    const win = await this.window();
    const token = randomUUID();
    this.files.set(token, params.path);
    try {
      const spec = { ...params, path: undefined, url: `${ORIGIN}/file/${token}`, type: TYPES[extname(params.path).toLowerCase()] ?? '' };
      // Erreur de la page rapportée telle quelle (executeJavaScript ne transmet qu'un message générique).
      const r = (await win.webContents.executeJavaScript(`window.renderMedia(${JSON.stringify(spec)}).then((value) => ({ ok: true, value }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`, true)) as { ok: true; value: MediaRenderResult } | { ok: false; message: string };
      if (!r.ok) throw new Error(r.message);
      return r.value;
    } finally {
      this.files.delete(token);
      // Fenêtre fermée après une minute sans rendu : pas de processus inutile.
      this.idle = setTimeout(() => this.win?.destroy(), 60_000);
      this.idle.unref?.();
    }
  }

  dispose(): void {
    if (this.idle) clearTimeout(this.idle);
    this.win?.destroy();
  }
}
