// Preload (sandboxé) : seul pont entre l'interface et le reste de l'application.
// Expose un port vers le moteur et quelques appels hôte nommés ; rien d'autre.
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { EngineProblem, HostApi, MonolithBridge } from '../shared/bridge.ts';

let port: MessagePort | null = null;
const queue: unknown[] = [];
const listeners = new Set<(message: unknown) => void>();
const restartListeners = new Set<() => void>();
const lostListeners = new Set<() => void>();
const problemListeners = new Set<(problem: EngineProblem | null) => void>();
ipcRenderer.on('engine:problem', (_e, problem: EngineProblem | null) => {
  for (const l of problemListeners) l(problem);
});
let connectedOnce = false;

ipcRenderer.on('engine:port', (event) => {
  const next = event.ports[0];
  if (!next) return;
  lose(port);
  port = next;
  // Moteur arrêté : ses appels en cours échouent tout de suite ; les suivants attendent le nouveau moteur.
  next.addEventListener('close', () => lose(next));
  port.onmessage = (e: MessageEvent) => {
    for (const l of listeners) l(e.data);
  };
  port.start();
  for (const m of queue.splice(0)) port.postMessage(m);
  if (connectedOnce) for (const l of restartListeners) l();
  connectedOnce = true;
});
function lose(old: MessagePort | null): void {
  if (!old || port !== old) return;
  port = null;
  old.onmessage = null;
  old.close();
  for (const l of lostListeners) l();
}
ipcRenderer.send('engine:request-port');

const host: HostApi = {
  info: () => ipcRenderer.invoke('host:info'),
  pickDirectory: (title) => ipcRenderer.invoke('host:pickDirectory', title),
  pickFiles: (title) => ipcRenderer.invoke('host:pickFiles', title),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  openExternal: (url) => ipcRenderer.invoke('host:openExternal', url),
  showItemInFolder: (path) => ipcRenderer.invoke('host:showItemInFolder', path),
  openToolWindow: (tool, title) => ipcRenderer.invoke('host:openToolWindow', tool, title),
  openSwarmWindow: (conversationId, title) => ipcRenderer.invoke('host:openSwarmWindow', conversationId, title),
  openQuickControl: () => ipcRenderer.invoke('host:openQuickControl'),
  showMainWindow: () => ipcRenderer.invoke('host:showMain'),
  resizeQuickBar: (height) => ipcRenderer.invoke('host:resizeQuickBar', height),
  onQuickStop: (listener) => {
    const l = () => listener();
    ipcRenderer.on('quick:stop', l);
    return () => ipcRenderer.off('quick:stop', l);
  },
  openInMain: (conversationId) => ipcRenderer.invoke('host:openInMain', conversationId),
  onOpenConversation: (listener) => {
    const l = (_e: unknown, id: number) => listener(id);
    ipcRenderer.on('app:open-conversation', l);
    return () => ipcRenderer.off('app:open-conversation', l);
  },
  openPath: (path) => ipcRenderer.invoke('host:openPath', path),
  saveTextFile: (defaultName, content, filters) => ipcRenderer.invoke('host:saveTextFile', defaultName, content, filters),
  saveBinaryFile: (defaultName, dataBase64, filters) => ipcRenderer.invoke('host:saveBinaryFile', defaultName, dataBase64, filters),
  setTitleBarColors: (colors) => ipcRenderer.invoke('host:setTitleBarColors', colors),
  setZoom: (factor) => {
    if (typeof factor === 'number' && factor >= 0.5 && factor <= 2 && webFrame.getZoomFactor() !== factor) webFrame.setZoomFactor(factor);
  },
  relaunch: () => ipcRenderer.invoke('host:relaunch'),
  notify: (title, body, silent) => ipcRenderer.invoke('host:notify', title, body, silent),
  launch: (value) => ipcRenderer.invoke('host:launch', value),
  gpuInfo: () => ipcRenderer.invoke('host:gpuInfo'),
  metrics: () => ipcRenderer.invoke('host:metrics'),
  browser: {
    setBounds: (bounds) => ipcRenderer.send('browser:bounds', bounds),
    command: (cmd, args) => ipcRenderer.invoke('browser:command', cmd, args ?? {}),
    state: () => ipcRenderer.invoke('browser:state'),
    onState: (listener) => {
      const l = (_e: unknown, s: Parameters<typeof listener>[0]) => listener(s);
      ipcRenderer.on('browser:state', l);
      return () => ipcRenderer.off('browser:state', l);
    },
  },
  onEngineLost: (listener) => {
    lostListeners.add(listener);
    return () => lostListeners.delete(listener);
  },
  onEngineRestarted: (listener) => {
    restartListeners.add(listener);
    return () => restartListeners.delete(listener);
  },
  onEngineProblem: (listener) => {
    problemListeners.add(listener);
    return () => problemListeners.delete(listener);
  },
  restartEngine: (restoreBackup) => ipcRenderer.invoke('engine:restart', restoreBackup === true),
};

const bridge: MonolithBridge = {
  engine: {
    send: (message) => {
      if (port) port.postMessage(message);
      else queue.push(message);
    },
    onMessage: (listener) => {
      listeners.add(listener);
    },
  },
  host,
};

contextBridge.exposeInMainWorld('monolith', bridge);
