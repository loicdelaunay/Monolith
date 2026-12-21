// Processus principal Electron : fenêtres, barre de titre, dialogues natifs et cycle de vie du
// moteur. Aucune requête SQL ni aucun streaming ici : le moteur tourne dans un utilityProcess.
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeTheme, Notification, protocol, screen, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { applyLaunch, readLaunch, writeLaunch } from './launch.ts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { EngineHost, EngineStartError } from './engine-host.ts';
import { BrowserManager } from './browser.ts';
import { installUpdate, runPendingUpdate } from './updater.ts';
import { WIDGET_SCHEME, widgetResponse } from './widget-frame.ts';
import { MEDIA_SCHEME, MediaRenderer, type MediaRenderParams } from './media.ts';
import type { EngineProblem, RendererInfo } from '../shared/bridge.ts';

const TITLE_BAR_HEIGHT = 40;
const isDev = !app.isPackaged;

protocol.registerSchemesAsPrivileged([
  { scheme: WIDGET_SCHEME, privileges: { standard: true, secure: true } },
  // Rendu des images et vidéos pour les modèles : lecture en flux et par plages (vidéos).
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

/** Dossier de l'exécutable pour le mode portable ; null pour une installation (NSIS) ou en développement. */
function portableExeDir(): string | null {
  if (isDev) return null;
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.platform === 'linux' && process.env.APPIMAGE) return dirname(process.env.APPIMAGE);
  const dir = dirname(process.execPath);
  // Installation NSIS : les données iraient dans le dossier d'installation, supprimé à la désinstallation.
  if (existsSync(join(dir, `Uninstall ${app.getName()}.exe`))) return null;
  return dir;
}

const devDataDir = isDev ? resolve(app.getAppPath(), '../../.data/desktop') : null;
const engine = new EngineHost({
  entry: join(__dirname, 'engine.js'),
  env: {
    ...(portableExeDir() ? { MONOLITH_EXE_DIR: portableExeDir()! } : {}),
    ...(process.env.MONOLITH_DATA_DIR ? { MONOLITH_DATA_DIR: process.env.MONOLITH_DATA_DIR } : devDataDir ? { MONOLITH_DATA_DIR: devDataDir } : {}),
    ...(isDev ? { MONOLITH_DEV: '1' } : {}),
    // Vérification automatique des mises à jour : version installée seulement (ni développement ni tests visuels).
    ...(!isDev && !process.env.MONOLITH_SMOKE_SHOT ? { MONOLITH_UPDATES_AUTO: '1' } : {}),
  },
});

let mainWindow: BrowserWindow | null = null;

// Réglages de rendu : lus avant le démarrage de Chromium, à côté des données (portable) ou du profil.
const launchFile = join(portableExeDir() ? join(portableExeDir()!, 'data') : (process.env.MONOLITH_DATA_DIR ?? devDataDir ?? app.getPath('userData')), 'launch.json');
const launchApplied = applyLaunch(launchFile);

const browser = new BrowserManager(
  () => mainWindow,
  (tabs, activeId, notice) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('browser:state', { tabs, activeId, notice: notice ?? null });
  },
);
const media = new MediaRenderer();
engine.hostHandler = (method, params) =>
  method === 'app.installUpdate'
    ? installUpdate(params, portableExeDir(), () => app.quit())
    : method === 'media.render'
      ? media.render(params as unknown as MediaRenderParams)
      : method === 'quick.running'
        ? Promise.resolve(quickRunning(params.running === true))
        : method === 'quick.ignoreEscape'
          ? Promise.resolve(void (escapeIgnoredUntil = Date.now() + Math.min(5000, Number(params.ms) || 1500)))
          : browser.hostRequest(method, params);

// ---------- Contrôle rapide : barre flottante, fenêtre principale réduite, Échap deux fois pour arrêter ----------
let escapeIgnoredUntil = 0;
let lastEscape = 0;
function quickBar(): BrowserWindow | null {
  const w = toolWindows.get('quick');
  return w && !w.isDestroyed() ? w : null;
}
function quickRunning(running: boolean): void {
  const bar = quickBar();
  if (running) {
    // L'application visée repasse au premier plan ; la barre reste visible au-dessus.
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMinimized()) mainWindow.minimize();
    bar?.blur();
    if (!globalShortcut.isRegistered('Escape')) {
      globalShortcut.register('Escape', () => {
        const now = Date.now();
        if (now < escapeIgnoredUntil) return;
        if (now - lastEscape < 1000) {
          lastEscape = 0;
          quickBar()?.webContents.send('quick:stop');
        } else lastEscape = now;
      });
    }
  } else if (globalShortcut.isRegistered('Escape')) {
    globalShortcut.unregister('Escape');
  }
}
function openQuickBar(): void {
  const existing = quickBar();
  if (existing) {
    existing.show();
    existing.focus();
    return;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(620, area.width - 40);
  openToolWindow('quick', 'Contrôle rapide', { quick: '1' }, {
    width,
    height: 260,
    minWidth: 420,
    minHeight: 160,
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + 12,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: false,
  });
  quickBar()?.on('closed', () => quickRunning(false));
}

interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized: boolean;
}

function windowStateFile(): string | null {
  return engine.dataDir ? join(engine.dataDir, 'window-state.json') : null;
}

function loadWindowState(): WindowState {
  const fallback: WindowState = { width: 1280, height: 820, maximized: false };
  const file = windowStateFile();
  if (!file || !existsSync(file)) return fallback;
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as WindowState;
    const visible = screen.getAllDisplays().some((d) => s.x !== undefined && s.y !== undefined && s.x < d.bounds.x + d.bounds.width - 80 && s.x + s.width > d.bounds.x + 80 && s.y >= d.bounds.y - 10 && s.y < d.bounds.y + d.bounds.height - 40);
    return { width: Math.max(720, s.width), height: Math.max(480, s.height), maximized: !!s.maximized, ...(visible ? { x: s.x!, y: s.y! } : {}) };
  } catch {
    return fallback;
  }
}

function saveWindowState(win: BrowserWindow): void {
  const file = windowStateFile();
  if (!file || win.isDestroyed()) return;
  const b = win.getNormalBounds();
  try {
    writeFileSync(file, JSON.stringify({ width: b.width, height: b.height, x: b.x, y: b.y, maximized: win.isMaximized() }));
  } catch {
    /* dossier en lecture seule : état non conservé */
  }
}

function createWindow(): BrowserWindow {
  const state = loadWindowState();
  const dark = nativeTheme.shouldUseDarkColors;
  const custom = engine.titleBar === 'custom' && process.platform !== 'darwin';
  const base: Electron.BrowserWindowConstructorOptions = {
    width: state.width,
    height: state.height,
    ...(state.x !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Monolith Harness',
    backgroundColor: dark ? '#111214' : '#f7f7f8',
    icon: join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
      backgroundThrottling: true,
    },
  };
  let win: BrowserWindow;
  try {
    win = new BrowserWindow(
      custom
        ? { ...base, titleBarStyle: 'hidden', titleBarOverlay: { color: dark ? '#111214' : '#f7f7f8', symbolColor: dark ? '#e6e6e8' : '#26272b', height: TITLE_BAR_HEIGHT } }
        : base,
    );
    customTitleBarActive = custom;
  } catch {
    // Repli système : cadre natif si la superposition n'est pas prise en charge.
    win = new BrowserWindow(base);
    customTitleBarActive = false;
  }
  if (state.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', () => saveWindowState(win));

  // Navigation verrouillée : l'interface ne quitte jamais son document ; les liens externes s'ouvrent dans le navigateur.
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Blocs interactifs : un cadre du chat ne charge jamais de page web, et WebRTC n'échappe pas à leur politique réseau.
  win.webContents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame && !details.url.startsWith(`${WIDGET_SCHEME}:`) && !details.url.startsWith('about:')) details.preventDefault();
  });
  win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

  if (process.env.MONOLITH_SMOKE_SHOT) smokeCapture(win, process.env.MONOLITH_SMOKE_SHOT);

  if (isDev && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  return win;
}

let customTitleBarActive = false;

/** Premier démarrage du moteur ; base illisible : la dernière sauvegarde utilisable est proposée. */
async function startEngine(): Promise<boolean> {
  for (;;) {
    try {
      await engine.start();
      return true;
    } catch (error) {
      const backup = error instanceof EngineStartError ? error.backup : null;
      const message = `Le moteur n’a pas pu démarrer :\n${error instanceof Error ? error.message : String(error)}`;
      if (!backup) {
        dialog.showErrorBox('Monolith Harness', message);
        return false;
      }
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: 'Monolith Harness',
        message,
        detail: `La sauvegarde du ${new Date(backup.createdAt).toLocaleString(app.getLocale())} peut la remplacer. Ce qui a été écrit depuis sera perdu ; le fichier actuel est conservé dans le dossier des sauvegardes.`,
        buttons: ['Restaurer cette sauvegarde', 'Quitter'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0) return false;
      engine.requestRestore(backup);
    }
  }
}

/**
 * Test visuel sur la fenêtre réelle : capture PNG après chargement, puis fermeture.
 * Activé uniquement par variables d'environnement (scripts de test), jamais par l'interface.
 */
function smokeCapture(win: BrowserWindow, target: string): void {
  const steps = (process.env.MONOLITH_SMOKE_STEPS ?? '').split('|||').filter(Boolean);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 'warning') console.log('CONSOLE', event.level, event.message.slice(0, 400));
  });
  win.webContents.once('did-finish-load', async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await wait(Number(process.env.MONOLITH_SMOKE_DELAY ?? 2500));
    // Script injecté avant les étapes (audit d'accessibilité axe-core), tests seulement.
    if (process.env.MONOLITH_SMOKE_INJECT) await win.webContents.executeJavaScript(readFileSync(process.env.MONOLITH_SMOKE_INJECT, 'utf8')).catch((e: unknown) => console.log('SMOKE inject failed', String(e)));
    for (const [index, step] of steps.entries()) {
      const result: unknown = await win.webContents.executeJavaScript(step).catch((e: unknown) => `smoke step failed: ${String(e)}`);
      if (result !== undefined) console.log('SMOKE', index + 1, JSON.stringify(result));
      await wait(900);
      const image = await win.webContents.capturePage();
      writeFileSync(target.replace(/\.png$/, `-${index + 1}.png`), image.toPNG());
      const view = await browser.captureVisible();
      if (view && !view.isEmpty()) writeFileSync(target.replace(/\.png$/, `-${index + 1}-browser.png`), view.toPNG());
      for (const [tool, w] of toolWindows) if (!w.isDestroyed()) writeFileSync(target.replace(/\.png$/, `-${index + 1}-tool-${tool}.png`), (await w.webContents.capturePage()).toPNG());
    }
    const image = await win.webContents.capturePage();
    writeFileSync(target, image.toPNG());
    app.quit();
  });
}

function fromOurWindow(event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win && (win === mainWindow || [...toolWindows.values()].includes(win)) ? win : null;
}

// ---------- Outils dédiés : une fenêtre par outil ----------
const TOOL_IDS = new Set(['text', 'images', 'assets', 'benchmark', 'detect', 'dashboard']);
const toolWindows = new Map<string, BrowserWindow>();

/**
 * Fenêtre d'outil (`key`) : l'interface seule, sans barre latérale ni conversation, chargée avec `query`.
 * Outils dédiés (?tool=…) et vue des sous-agents d'une conversation (?swarm=…).
 */
function openToolWindow(tool: string, title: string, query: Record<string, string> = { tool }, extra: Electron.BrowserWindowConstructorOptions = {}): void {
  const existing = toolWindows.get(tool);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }
  const dark = nativeTheme.shouldUseDarkColors;
  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 560,
    minHeight: 420,
    show: false,
    title: `${title} — Monolith Harness`,
    backgroundColor: dark ? '#111214' : '#f7f7f8',
    icon: join(__dirname, '../../build/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
    },
    ...extra,
  });
  if (extra.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
  toolWindows.set(tool, win);
  win.on('closed', () => toolWindows.delete(tool));
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  if (isDev && process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}?${new URLSearchParams(query).toString()}`);
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { query });
}

function registerIpc(): void {
  ipcMain.on('engine:request-port', (event) => {
    if (!fromOurWindow(event)) return;
    engine.connect(event.sender);
  });
  ipcMain.handle('host:openToolWindow', (event, tool: unknown, title: unknown) => {
    if (!fromOurWindow(event) || typeof tool !== 'string' || !TOOL_IDS.has(tool)) return false;
    openToolWindow(tool, typeof title === 'string' ? title.slice(0, 80) : tool);
    return true;
  });
  ipcMain.handle('host:openSwarmWindow', (event, conversationId: unknown, title: unknown) => {
    if (!fromOurWindow(event) || typeof conversationId !== 'number' || !Number.isSafeInteger(conversationId) || conversationId <= 0) return false;
    openToolWindow(`swarm-${conversationId}`, typeof title === 'string' ? title.slice(0, 80) : 'Sous-agents', { swarm: String(conversationId) });
    return true;
  });
  ipcMain.handle('host:openQuickControl', (event) => {
    if (!fromOurWindow(event)) return false;
    openQuickBar();
    return true;
  });
  ipcMain.handle('host:showMain', (event) => {
    if (!fromOurWindow(event) || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  ipcMain.handle('host:resizeQuickBar', (event, height: unknown) => {
    const bar = quickBar();
    if (!fromOurWindow(event) || !bar || typeof height !== 'number' || !Number.isFinite(height)) return;
    const [w] = bar.getSize();
    bar.setSize(w!, Math.round(Math.min(640, Math.max(160, height))));
  });
  ipcMain.handle('host:openInMain', (event, conversationId: unknown) => {
    if (!fromOurWindow(event) || typeof conversationId !== 'number' || !Number.isSafeInteger(conversationId) || !mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    mainWindow.webContents.send('app:open-conversation', conversationId);
    return true;
  });
  ipcMain.handle('engine:restart', async (event, restoreBackup: unknown) => {
    if (!fromOurWindow(event)) return false;
    try {
      await engine.restart(restoreBackup === true);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('host:info', (event): RendererInfo | null => {
    const win = fromOurWindow(event);
    if (!win) return null;
    return {
      platform: process.platform,
      // Fenêtres d'outils : cadre natif (la barre personnalisée appartient à la fenêtre principale).
      customTitleBar: win === mainWindow && customTitleBarActive,
      titleBarHeight: TITLE_BAR_HEIGHT,
      controlsWidth: customTitleBarActive ? 138 : 0,
      isPackaged: app.isPackaged,
      locale: app.getLocale(),
      engineProblem: engine.problem,
    };
  });
  ipcMain.handle('host:pickDirectory', async (event, title: unknown) => {
    const win = fromOurWindow(event);
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: typeof title === 'string' ? title : undefined, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle('host:pickFiles', async (event, title: unknown) => {
    const win = fromOurWindow(event);
    if (!win) return [];
    const r = await dialog.showOpenDialog(win, { title: typeof title === 'string' ? title : undefined, properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('host:openExternal', async (event, url: unknown) => {
    if (!fromOurWindow(event) || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    await shell.openExternal(url);
    return true;
  });
  // « Ouvrir » depuis le menu d'un fichier du chat : chemin absolu existant, jamais un exécutable ou un raccourci.
  ipcMain.handle('host:openPath', async (event, path: unknown) => {
    if (!fromOurWindow(event) || typeof path !== 'string' || !isAbsolute(path) || !existsSync(path)) return 'Fichier introuvable.';
    if (/\.(exe|bat|cmd|com|msi|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|scr|lnk|url|reg|hta|cpl|jar|sh|app|appimage|deb|rpm|dll|sys|pif|application|gadget|msc|msp|scf|inf)$/i.test(path)) return 'Ouverture refusée : fichier exécutable. Utilisez « Afficher dans le dossier ».';
    return shell.openPath(path);
  });
  ipcMain.handle('host:showItemInFolder', (event, path: unknown) => {
    if (fromOurWindow(event) && typeof path === 'string') shell.showItemInFolder(path);
  });
  // Écriture uniquement vers un chemin choisi par l'utilisateur dans le dialogue natif.
  ipcMain.handle('host:saveTextFile', async (event, defaultName: unknown, content: unknown, filters: unknown) => {
    const win = fromOurWindow(event);
    if (!win || typeof content !== 'string' || content.length > 50 * 1024 * 1024) return null;
    const name = typeof defaultName === 'string' ? defaultName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) : 'export.txt';
    const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: Array.isArray(filters) ? (filters as Electron.FileFilter[]) : undefined });
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, content, 'utf8');
    return r.filePath;
  });
  // Écriture binaire (PNG exportés…) uniquement vers un chemin choisi dans le dialogue natif.
  ipcMain.handle('host:saveBinaryFile', async (event, defaultName: unknown, dataBase64: unknown, filters: unknown) => {
    const win = fromOurWindow(event);
    if (!win || typeof dataBase64 !== 'string' || dataBase64.length > 70 * 1024 * 1024) return null;
    const name = typeof defaultName === 'string' ? defaultName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) : 'export.bin';
    const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: Array.isArray(filters) ? (filters as Electron.FileFilter[]) : undefined });
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, Buffer.from(dataBase64, 'base64'));
    return r.filePath;
  });
  ipcMain.handle('host:setTitleBarColors', (event, colors: { background?: unknown; symbols?: unknown }) => {
    const win = fromOurWindow(event);
    if (!win || !customTitleBarActive) return;
    const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : undefined);
    const color = hex(colors?.background);
    const symbolColor = hex(colors?.symbols);
    if (color && symbolColor) win.setTitleBarOverlay({ color, symbolColor, height: TITLE_BAR_HEIGHT });
  });
  ipcMain.on('browser:bounds', (event, bounds: unknown) => {
    if (!fromOurWindow(event)) return;
    const b = bounds as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
    if (!b) browser.setBounds(null);
    else if ([b.x, b.y, b.width, b.height].every((v) => !Number.isNaN(num(v)))) browser.setBounds({ x: num(b.x), y: num(b.y), width: num(b.width), height: num(b.height) });
  });
  ipcMain.handle('browser:command', async (event, cmd: unknown, args: unknown) => {
    if (!fromOurWindow(event) || typeof cmd !== 'string') return;
    await browser.command(cmd, args && typeof args === 'object' ? (args as Record<string, unknown>) : {});
  });
  ipcMain.handle('browser:state', (event) => (fromOurWindow(event) ? { tabs: browser.states(), activeId: browser.active, notice: null } : null));
  ipcMain.handle('host:notify', (event, title: unknown, body: unknown, silent: unknown) => {
    if (!fromOurWindow(event) || typeof title !== 'string' || !Notification.isSupported()) return false;
    const n = new Notification({ title: title.slice(0, 120), body: typeof body === 'string' ? body.slice(0, 400) : '', silent: silent === true, icon: join(__dirname, '../../build/icon.png') });
    n.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    });
    n.show();
    return true;
  });
  ipcMain.handle('host:launch', (event, value: unknown) => {
    if (!fromOurWindow(event)) return null;
    const saved = value === undefined ? readLaunch(launchFile) : writeLaunch(launchFile, value);
    return { saved, applied: launchApplied };
  });
  ipcMain.handle('host:gpuInfo', async (event) => {
    if (!fromOurWindow(event)) return null;
    const basic = (await app.getGPUInfo('basic').catch(() => null)) as { gpuDevice?: { vendorId?: number; deviceId?: number; active?: boolean }[]; auxAttributes?: Record<string, unknown> } | null;
    const display = screen.getPrimaryDisplay();
    return {
      hardwareAcceleration: app.isHardwareAccelerationEnabled(),
      angle: app.commandLine.getSwitchValue('use-angle') || 'default',
      vsyncDisabled: app.commandLine.hasSwitch('disable-gpu-vsync'),
      featureStatus: app.getGPUFeatureStatus(),
      devices: basic?.gpuDevice?.map((d) => ({ vendorId: d.vendorId, deviceId: d.deviceId, active: d.active })) ?? [],
      glRenderer: (basic?.auxAttributes?.glRenderer as string | undefined) ?? null,
      displayHz: display.displayFrequency,
      scaleFactor: display.scaleFactor,
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    };
  });
  ipcMain.handle('host:metrics', (event) => {
    if (!fromOurWindow(event)) return [];
    return app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name ?? m.serviceName ?? '', cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10, memoryMb: Math.round(m.memory.workingSetSize / 1024) }));
  });
  ipcMain.handle('host:showPath', (event, path: unknown) => {
    if (fromOurWindow(event) && typeof path === 'string') shell.showItemInFolder(path);
  });
  ipcMain.handle('host:relaunch', (event) => {
    if (!fromOurWindow(event)) return;
    app.relaunch();
    app.quit();
  });
}

// Tests visuels : profil Chromium séparé et pas de verrou d'instance unique, pour ne jamais
// interférer avec une instance ouverte par l'utilisateur.
const smoke = !!process.env.MONOLITH_SMOKE_SHOT;
if (smoke) app.setPath('userData', join(app.getPath('temp'), `monolith-smoke-${process.pid}`));

if (!smoke && !app.requestSingleInstanceLock()) {
  // Une seule instance par profil : la base et les générations en cours appartiennent à la première.
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    // Aucune permission web n'est accordée à l'interface, sauf le micro (audio seul) pour la reconnaissance
    // vocale, et seulement aux fenêtres de Monolith (jamais aux pages chargées dans le navigateur intégré).
    const ourContents = (wc: Electron.WebContents | null) => {
      const win = wc ? BrowserWindow.fromWebContents(wc) : null;
      return !!win && (win === mainWindow || [...toolWindows.values()].includes(win));
    };
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const media = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
      callback(permission === 'media' && media.length > 0 && media.every((m) => m === 'audio') && ourContents(wc));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => permission === 'media' && (details as { mediaType?: string }).mediaType === 'audio' && ourContents(wc));
    protocol.handle(WIDGET_SCHEME, (request) => widgetResponse(request.url));
    registerIpc();
    // Moteur indisponible (arrêté, relance impossible, bloqué) : chaque fenêtre l'affiche et propose de le relancer.
    engine.on('problem', (problem: EngineProblem | null) => {
      for (const w of [mainWindow, ...toolWindows.values()]) if (w && !w.isDestroyed()) w.webContents.send('engine:problem', problem);
    });
    if (!(await startEngine())) return void app.quit();
    mainWindow = createWindow();
    mainWindow.on('closed', () => {
      mainWindow = null;
      // Les fenêtres d'outils se ferment avec la fenêtre principale, et la fenêtre cachée de rendu des médias.
      for (const w of toolWindows.values()) if (!w.isDestroyed()) w.close();
      media.dispose();
    });
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    media.dispose();
    engine.stop();
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    runPendingUpdate(portableExeDir());
  });
}
