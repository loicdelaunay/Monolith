import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { ServiceAction, ServiceActionResult, ServicePlan, ServicePlatform, ServiceScope, ServiceStatus } from '@monolith/contracts';

// Installation du serveur comme service, depuis l'administration ou la ligne de commande (même principe que FastBoard) :
// Windows : tâche planifiée (au démarrage de la machine sous SYSTEM, ou à l'ouverture de session) qui lance un
// superviseur, lequel relance le serveur s'il s'arrête ; Linux : unité systemd (Restart=always) ; macOS : agent launchd.

export const TASK_NAME = 'Monolith Harness Server';
export const UNIT_NAME = 'monolith-server.service';
export const LAUNCHD_LABEL = 'com.monolith.server';

export interface Command {
  file: string;
  args: string[];
  /** Échec toléré (ex. loginctl enable-linger sans les droits). */
  optional?: boolean;
}

interface Plan {
  scope: ServiceScope;
  files: { path: string; content: string; utf16?: boolean }[];
  install: Command[];
  uninstall: Command[];
  start: Command[];
  stop: Command[];
  /** Fichiers supprimés à la désinstallation. */
  remove: string[];
  /**
   * Désinstallation depuis le serveur lancé par ce service : tout est retiré avant l'arrêt, qui met fin à ce processus.
   */
  selfUninstall: { before: Command[]; after: Command[] };
}

export interface ServiceOptions {
  /** Programme et arguments qui lancent ce serveur (sans --supervise) : exécutable autonome, ou Node et le bundle. */
  launch: { file: string; args: string[] };
  /** Dossier de travail (celui de l'exécutable). */
  workDir: string;
  dataDir: string;
  standalone: boolean;
  /** Variables d'environnement reprises (MONOLITH_SERVER_*). */
  env: Record<string, string>;
  platform?: NodeJS.Platform;
  /** Exécution des commandes (remplacée dans les tests). */
  run?: (c: Command) => Promise<{ ok: boolean; output: string }>;
}

export function currentPlatform(platform: NodeJS.Platform = process.platform): ServicePlatform {
  if (platform === 'win32') return 'windows';
  if (platform === 'linux') return 'linux';
  if (platform === 'darwin') return 'macos';
  return 'other';
}

/** Ce serveur tourne sous un service : superviseur (Windows), systemd ou launchd. */
export function isSupervised(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MONOLITH_SERVER_SUPERVISED === '1' || !!env.INVOCATION_ID || env.XPC_SERVICE_NAME === LAUNCHD_LABEL;
}

const quote = (v: string) => (/[\s"&|<>^]/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v);
const display = (c: Command) => [c.file, ...c.args].map(quote).join(' ');
const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function defaultRun(c: Command): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(c.file, c.args, { timeout: 30_000, windowsHide: true, windowsVerbatimArguments: c.file === 'cmd.exe' }, (err, stdout, stderr) => {
      const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
      resolve(err ? { ok: false, output: output || err.message } : { ok: true, output });
    });
  });
}

export class ServiceManager {
  private readonly platform: ServicePlatform;
  private readonly run: (c: Command) => Promise<{ ok: boolean; output: string }>;
  private elevatedCache: boolean | null = null;

  constructor(private readonly o: ServiceOptions) {
    this.platform = currentPlatform(o.platform);
    this.run = o.run ?? defaultRun;
  }

  get logFile(): string {
    return join(this.o.dataDir, 'logs', 'service.log');
  }

  get pidFile(): string {
    return join(this.o.dataDir, 'service.pid');
  }

  private windowsPlan(scope: ServiceScope): Plan {
    const dir = this.o.dataDir;
    const launcher = join(dir, 'monolith-service.cmd');
    const hidden = join(dir, 'monolith-service.vbs');
    const xmlFile = join(dir, 'monolith-task.xml');
    const cmd = [
      '@echo off',
      'rem Lanceur du service Monolith Harness Server (généré par l’administration, page Service).',
      `cd /d "${this.o.workDir}"`,
      ...Object.entries(this.o.env).map(([k, v]) => `set "${k}=${v}"`),
      `${[this.o.launch.file, ...this.o.launch.args].map((p) => `"${p}"`).join(' ')} --supervise`,
      '',
    ].join('\r\n');
    const vbs = `' Lance le service Monolith Harness Server sans fenêtre.\r\nCreateObject("WScript.Shell").Run """${launcher}""", 0, False\r\n`;
    const user = userInfo().username;
    const account = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user;
    const action =
      scope === 'system'
        ? `<Exec><Command>${xml(launcher)}</Command><WorkingDirectory>${xml(this.o.workDir)}</WorkingDirectory></Exec>`
        : `<Exec><Command>wscript.exe</Command><Arguments>${xml(`"${hidden}"`)}</Arguments><WorkingDirectory>${xml(this.o.workDir)}</WorkingDirectory></Exec>`;
    const task = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Monolith Harness Server : démarrage automatique et relance en arrière-plan.</Description>
  </RegistrationInfo>
  <Triggers>
    ${scope === 'system' ? '<BootTrigger><Enabled>true</Enabled><Delay>PT30S</Delay></BootTrigger>' : `<LogonTrigger><Enabled>true</Enabled><UserId>${xml(account)}</UserId></LogonTrigger>`}
  </Triggers>
  <Principals>
    <Principal id="Author">
      ${scope === 'system' ? '<UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel>' : `<UserId>${xml(account)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>`}
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    ${action}
  </Actions>
</Task>
`;
    const files = [{ path: launcher, content: cmd }, ...(scope === 'user' ? [{ path: hidden, content: vbs }] : []), { path: xmlFile, content: task, utf16: true }];
    // Arrêt : le superviseur et le serveur (arbre de processus), d'après le PID du superviseur.
    const stop: Command = { file: 'cmd.exe', args: ['/d', '/c', `if exist "${this.pidFile}" (for /f %p in ('type "${this.pidFile}"') do taskkill /PID %p /T /F)`] };
    return {
      scope,
      files,
      install: [{ file: 'schtasks.exe', args: ['/Create', '/TN', TASK_NAME, '/XML', xmlFile, '/F'] }],
      uninstall: [{ ...stop, optional: true }, { file: 'schtasks.exe', args: ['/Delete', '/TN', TASK_NAME, '/F'] }],
      start: [{ file: 'schtasks.exe', args: ['/Run', '/TN', TASK_NAME] }],
      stop: [stop],
      remove: [...files.map((f) => f.path), this.pidFile],
      selfUninstall: { before: [{ file: 'schtasks.exe', args: ['/Delete', '/TN', TASK_NAME, '/F'] }], after: [stop] },
    };
  }

  private linuxPlan(scope: ServiceScope): Plan {
    const unitPath = scope === 'system' ? `/etc/systemd/system/${UNIT_NAME}` : join(homedir(), '.config', 'systemd', 'user', UNIT_NAME);
    const user = userInfo().username;
    const unit = `[Unit]
Description=Monolith Harness Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${this.o.workDir}
ExecStart=${[this.o.launch.file, ...this.o.launch.args].map(quote).join(' ')}
${Object.entries(this.o.env)
  .map(([k, v]) => `Environment="${k}=${v.replace(/"/g, '\\"')}"`)
  .join('\n')}
Restart=always
RestartSec=3
${scope === 'system' && user !== 'root' ? `User=${user}\n` : ''}
[Install]
WantedBy=${scope === 'system' ? 'multi-user.target' : 'default.target'}
`.replace(/\n{3,}/g, '\n\n');
    const systemctl = (...rest: string[]): Command => ({ file: 'systemctl', args: scope === 'user' ? ['--user', ...rest] : rest });
    return {
      scope,
      files: [{ path: unitPath, content: unit }],
      install: [systemctl('daemon-reload'), systemctl('enable', UNIT_NAME), ...(scope === 'user' ? [{ file: 'loginctl', args: ['enable-linger', user], optional: true }] : [])],
      uninstall: [{ ...systemctl('disable', '--now', UNIT_NAME), optional: true }, systemctl('daemon-reload')],
      start: [systemctl('start', UNIT_NAME)],
      stop: [systemctl('stop', UNIT_NAME)],
      remove: [unitPath],
      selfUninstall: { before: [{ ...systemctl('disable', UNIT_NAME), optional: true }], after: [systemctl('daemon-reload'), systemctl('stop', UNIT_NAME)] },
    };
  }

  private macPlan(scope: ServiceScope): Plan {
    const plistPath = scope === 'system' ? `/Library/LaunchDaemons/${LAUNCHD_LABEL}.plist` : join(homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${[this.o.launch.file, ...this.o.launch.args].map((p) => `    <string>${xml(p)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key><string>${xml(this.o.workDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(this.o.env)
  .map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`)
  .join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(this.logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(this.logFile)}</string>
</dict>
</plist>
`;
    return {
      scope,
      files: [{ path: plistPath, content: plist }],
      install: [{ file: 'launchctl', args: ['load', '-w', plistPath] }],
      uninstall: [{ file: 'launchctl', args: ['unload', '-w', plistPath], optional: true }],
      start: [{ file: 'launchctl', args: ['start', LAUNCHD_LABEL] }],
      stop: [{ file: 'launchctl', args: ['stop', LAUNCHD_LABEL] }],
      remove: [plistPath],
      selfUninstall: { before: [], after: [{ file: 'launchctl', args: ['remove', LAUNCHD_LABEL] }] },
    };
  }

  plan(scope: ServiceScope): Plan | null {
    if (this.platform === 'windows') return this.windowsPlan(scope);
    if (this.platform === 'linux') return this.linuxPlan(scope);
    if (this.platform === 'macos') return this.macPlan(scope);
    return null;
  }

  private toDto(p: Plan): ServicePlan {
    const del = (f: string) => (this.platform === 'windows' ? `del ${quote(f)}` : `rm -f ${quote(f)}`);
    return { scope: p.scope, files: p.files.map((f) => ({ path: f.path, content: f.content })), install: p.install.map(display), uninstall: [...p.uninstall.map(display), ...p.remove.map(del)], start: p.start.map(display), stop: p.stop.map(display) };
  }

  async elevated(): Promise<boolean> {
    if (this.elevatedCache !== null) return this.elevatedCache;
    this.elevatedCache = this.platform === 'windows' ? (await this.run({ file: 'net.exe', args: ['session'] })).ok : process.getuid?.() === 0;
    return this.elevatedCache;
  }

  private async detect(): Promise<{ installed: boolean; scope: ServiceScope | null; state: string | null }> {
    if (this.platform === 'windows') {
      const q = await this.run({ file: 'schtasks.exe', args: ['/Query', '/TN', TASK_NAME, '/XML'] });
      if (!q.ok) return { installed: false, scope: null, state: null };
      const csv = await this.run({ file: 'schtasks.exe', args: ['/Query', '/TN', TASK_NAME, '/FO', 'CSV', '/NH'] });
      const state = csv.ok ? (csv.output.split('\n')[0]?.split('","')[2]?.replace(/"/g, '').trim() ?? null) : null;
      return { installed: true, scope: /BootTrigger|S-1-5-18|SYSTEM/i.test(q.output) ? 'system' : 'user', state };
    }
    if (this.platform === 'linux') {
      for (const scope of ['system', 'user'] as const) {
        const prefix = scope === 'user' ? ['--user'] : [];
        const enabled = await this.run({ file: 'systemctl', args: [...prefix, 'is-enabled', UNIT_NAME] });
        if (enabled.ok) {
          const active = await this.run({ file: 'systemctl', args: [...prefix, 'is-active', UNIT_NAME] });
          return { installed: true, scope, state: active.output || null };
        }
      }
      return { installed: false, scope: null, state: null };
    }
    if (this.platform === 'macos') {
      const system = existsSync(`/Library/LaunchDaemons/${LAUNCHD_LABEL}.plist`);
      const user = existsSync(join(homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`));
      if (!system && !user) return { installed: false, scope: null, state: null };
      const listed = await this.run({ file: 'launchctl', args: ['list', LAUNCHD_LABEL] });
      return { installed: true, scope: system ? 'system' : 'user', state: listed.ok ? 'chargé' : 'non chargé' };
    }
    return { installed: false, scope: null, state: null };
  }

  async status(): Promise<ServiceStatus> {
    const detected = await this.detect();
    const warnings: string[] = [];
    if (!this.o.standalone) warnings.push('Ce serveur tourne depuis les sources (Node et le bundle) : pour un service, l’exécutable autonome est recommandé.');
    const plans = (['system', 'user'] as const).map((s) => this.plan(s)).filter((p): p is Plan => p !== null);
    return {
      platform: this.platform,
      supported: plans.length > 0,
      name: this.platform === 'linux' ? UNIT_NAME : this.platform === 'macos' ? LAUNCHD_LABEL : TASK_NAME,
      installed: detected.installed,
      installedScope: detected.scope,
      state: detected.state,
      elevated: await this.elevated(),
      supervised: isSupervised(),
      standalone: this.o.standalone,
      command: [this.o.launch.file, ...this.o.launch.args].map(quote).join(' '),
      logFile: this.platform === 'windows' || this.platform === 'macos' ? this.logFile : `journalctl -u ${UNIT_NAME}`,
      warnings,
      plans: plans.map((p) => this.toDto(p)),
    };
  }

  /**
   * Exécute une action ; `dryRun` décrit seulement ce qui serait fait. `self` : ce processus est celui du service
   * (une désinstallation retire alors tout avant l'arrêt, qui le termine).
   */
  async act(action: ServiceAction, scope: ServiceScope, dryRun = false, self = isSupervised()): Promise<Omit<ServiceActionResult, 'handover'>> {
    const plan = this.plan(scope);
    if (!plan) throw new Error('Installation en service non prise en charge sur ce système.');
    if (action === 'uninstall' && self && !dryRun) return this.uninstallSelf(plan);
    const commands = plan[action];
    const lines: string[] = [];
    let ok = true;
    if (!dryRun) {
      if (action === 'install') {
        for (const f of plan.files) {
          try {
            mkdirSync(dirname(f.path), { recursive: true });
            writeFileSync(f.path, f.utf16 ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(f.content, 'utf16le')]) : f.content);
            lines.push(`✓ ${f.path}`);
          } catch (e) {
            ok = false;
            lines.push(`✗ ${f.path} : ${(e as Error).message}`);
          }
        }
      }
      for (const c of ok ? commands : []) {
        const r = await this.run(c);
        lines.push(`${r.ok ? '✓' : c.optional ? '–' : '✗'} ${display(c)}${r.output ? `\n${r.output}` : ''}`);
        if (!r.ok && !c.optional) {
          ok = false;
          break;
        }
      }
      if (action === 'uninstall' && ok) for (const f of plan.remove) rmSync(f, { force: true });
    }
    return { ok, dryRun, commands: commands.map(display), output: lines.join('\n'), status: await this.status() };
  }

  private async uninstallSelf(plan: Plan): Promise<Omit<ServiceActionResult, 'handover'>> {
    const lines: string[] = [];
    let ok = true;
    for (const c of plan.selfUninstall.before) {
      const r = await this.run(c);
      lines.push(`${r.ok ? '✓' : '✗'} ${display(c)}${r.output ? `\n${r.output}` : ''}`);
      if (!r.ok && !c.optional) ok = false;
    }
    if (ok) {
      for (const f of plan.remove) if (f !== this.pidFile) rmSync(f, { force: true });
      for (const c of plan.selfUninstall.after) await this.run(c);
    }
    return { ok, dryRun: false, commands: [...plan.selfUninstall.before, ...plan.selfUninstall.after].map(display), output: lines.join('\n'), status: await this.status() };
  }
}
