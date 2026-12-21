// Processus moteur (Electron utilityProcess). Exécute @monolith/core hors du processus
// principal et hors du thread d'interface ; chaque fenêtre lui parle par un MessagePort dédié.
import { HarnessError } from '@monolith/contracts';
import { Harness, serveRpc, type HostBridge, type RpcMessage } from '@monolith/core';
import changelog from '../../../../CHANGELOG.md?raw';

interface ParentMessage {
  type: 'connect' | 'shutdown' | 'host-response' | 'ping';
  id?: number;
  result?: unknown;
  error?: string;
}

const parent = process.parentPort;
const exeDir = process.env.MONOLITH_EXE_DIR || null;
const explicit = process.env.MONOLITH_DATA_DIR || null;

// Pont vers le processus principal : navigateur intégré et captures (WebContentsView, desktopCapturer).
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let nextId = 0;
const hostBridge: HostBridge = {
  request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const id = ++nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Délai dépassé pour ${method}`));
      }, 90_000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      parent.postMessage({ type: 'host-request', id, method, params });
    });
  },
};

let harness: Harness;
try {
  harness = new Harness({ host: 'desktop', data: { explicit, exeDir }, changelog, logToConsole: process.env.MONOLITH_DEV === '1', hostBridge, updates: { autoCheck: process.env.MONOLITH_UPDATES_AUTO === '1' } });
} catch (error) {
  const details = error instanceof HarnessError && error.details?.unreadable ? error.details : null;
  parent.postMessage({ type: 'fatal', message: error instanceof Error ? error.message : String(error), backup: details?.backup ?? null, backupDir: details?.backupDir ?? null });
  process.exit(1);
}

// Erreur non rattrapée (promesse rejetée sans gestionnaire, exception dans un rappel) : journalisée et
// signalée au lieu d'arrêter le moteur. Un arrêt coupait toutes les fenêtres ; après trois arrêts en une
// minute, le moteur n'était plus relancé et plus rien ne répondait.
let lastReported = '';
let lastReportedAt = 0;
function unexpected(kind: string, error: unknown): void {
  try {
    harness.logger.error('engine', kind, error);
    const message = error instanceof Error ? error.message : String(error);
    // Une même erreur répétée n'est signalée qu'une fois par minute.
    if (message !== lastReported || Date.now() - lastReportedAt > 60_000) {
      lastReported = message;
      lastReportedAt = Date.now();
      harness.events.emit('log.error', { code: 'internal', message: `Erreur interne du moteur (journalisée) : ${message}` });
    }
  } catch {
    /* journal indisponible : rien de plus à faire */
  }
}
process.on('unhandledRejection', (reason) => unexpected('Promesse rejetée non traitée', reason));
process.on('uncaughtException', (error) => unexpected('Exception non rattrapée', error));

const settings = harness.settings.get();
parent.postMessage({
  type: 'ready',
  dataDir: harness.dataDir.dir,
  titleBar: settings.appearance.titleBar,
  zoom: settings.appearance.zoom,
  readOnly: harness.db.info.readOnly,
});

harness.events.on('settings.changed', (s) => {
  parent.postMessage({ type: 'settings', titleBar: s.appearance.titleBar, zoom: s.appearance.zoom });
});

parent.on('message', (event: { data: ParentMessage; ports: Electron.MessagePortMain[] }) => {
  // Signe de vie demandé par le processus principal : sans réponse, le moteur est bloqué.
  if (event.data?.type === 'ping') {
    parent.postMessage({ type: 'pong' });
  } else if (event.data?.type === 'connect' && event.ports[0]) {
    const port = event.ports[0];
    let closeListener: (() => void) | null = null;
    serveRpc(harness, {
      post: (m: RpcMessage) => port.postMessage(m),
      onMessage: (l) => port.on('message', (e) => l(e.data as RpcMessage)),
      onClose: (l) => {
        closeListener = l;
      },
    });
    port.on('close', () => closeListener?.());
    port.start();
  } else if (event.data?.type === 'host-response' && typeof event.data.id === 'number') {
    const p = pending.get(event.data.id);
    pending.delete(event.data.id);
    if (event.data.error) p?.reject(new Error(event.data.error));
    else p?.resolve(event.data.result);
  } else if (event.data?.type === 'shutdown') {
    void harness.close().finally(() => process.exit(0));
  }
});
