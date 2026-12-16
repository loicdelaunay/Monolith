import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { render } from 'ink';
import { APP_VERSION, resolveLocale, translate, type Locale, type MessageDelta } from '@monolith/contracts';
import { Harness, createInProcessClient } from '@monolith/core';
import { App } from './app.tsx';
import { sanitize } from './sanitize.ts';
import changelog from '../../../CHANGELOG.md';

const HELP = `Monolith Harness ${APP_VERSION} — CLI

Usage :
  monolith                      interface interactive
  monolith -p "question"        réponse unique sur la sortie standard (non interactif)
  echo "question" | monolith -p -

Options :
  --data-dir <dossier>          dossier de données (sinon portable / MONOLITH_DATA_DIR / dossier utilisateur)
  --model <connexion/modèle>    modèle pour -p (sinon le modèle par défaut)
  --lang <fr|en>                langue de l'interface
  --server-login <adresse>      connexion au serveur Monolith (--email ; mot de passe saisi masqué
                                ou MONOLITH_SERVER_PASSWORD), puis sortie
  --server-status               état de la connexion au serveur Monolith
  --server-logout               déconnexion du serveur Monolith
  -v, --version                 version
  -h, --help                    aide
`;

async function isSea(): Promise<boolean> {
  try {
    const sea = (await import('node:sea')) as { isSea(): boolean };
    return sea.isSea();
  } catch {
    return false;
  }
}

async function readStdin(): Promise<string> {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      print: { type: 'string', short: 'p' },
      model: { type: 'string' },
      lang: { type: 'string' },
      'server-login': { type: 'string' },
      email: { type: 'string' },
      'server-status': { type: 'boolean' },
      'server-logout': { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${APP_VERSION}\n`);
    return 0;
  }

  const exeDir = (await isSea()) ? dirname(process.execPath) : null;
  const harness = new Harness({ host: 'cli', data: { explicit: values['data-dir'] ?? null, exeDir }, changelog });
  const client = createInProcessClient(harness);
  const settings = await client.call('settings.get');
  const locale: Locale = values.lang === 'fr' || values.lang === 'en' ? values.lang : resolveLocale(settings.general.language, Intl.DateTimeFormat().resolvedOptions().locale || process.env.LANG);

  try {
    if (values['server-login'] !== undefined || values['server-status'] || values['server-logout']) return await serverCommand(client, values);
    if (values.print !== undefined) return await printMode(harness, client, locale, values.print === '-' ? await readStdin() : values.print, values.model);
    if (!process.stdin.isTTY) {
      process.stderr.write(`${translate(locale, 'cli.noTty')}\n`);
      return 2;
    }
    const app = render(<App client={client} locale={locale} dataDir={harness.dataDir.dir} changelog={changelog} />, {
      exitOnCtrlC: false,
      patchConsole: true,
      incrementalRendering: true,
      maxFps: 30,
      kittyKeyboard: { mode: 'auto' },
    });
    await app.waitUntilExit();
    return 0;
  } finally {
    await harness.close();
  }
}

/** Saisie masquée (mot de passe) sur le terminal. */
async function askHidden(question: string): Promise<string> {
  const { createInterface } = await import('node:readline');
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const write = process.stdout.write.bind(process.stdout);
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
    if (s.includes(question)) write(s);
  };
  const answer = await new Promise<string>((ok) => rl.question(question, ok));
  rl.close();
  process.stdout.write('\n');
  return answer;
}

/** Connexion au serveur Monolith depuis la ligne de commande (la configuration s'applique ensuite au CLI). */
async function serverCommand(client: ReturnType<typeof createInProcessClient>, values: { 'server-login'?: string; email?: string; 'server-status'?: boolean; 'server-logout'?: boolean }): Promise<number> {
  if (values['server-logout']) {
    await client.call('server.disconnect');
    process.stdout.write('Déconnecté du serveur Monolith.\n');
    return 0;
  }
  if (values['server-login'] !== undefined) {
    if (!values.email) {
      process.stderr.write('--email requis avec --server-login\n');
      return 2;
    }
    const password = process.env.MONOLITH_SERVER_PASSWORD ?? (process.stdin.isTTY ? await askHidden('Mot de passe : ') : '');
    if (!password) {
      process.stderr.write('Mot de passe requis (saisie dans un terminal ou MONOLITH_SERVER_PASSWORD).\n');
      return 2;
    }
    await client.call('server.connect', { url: values['server-login'], email: values.email, password });
  }
  const s = await client.call('server.status');
  if (!s.configured) {
    process.stdout.write('Aucun serveur Monolith configuré (monolith --server-login <adresse> --email <e-mail>).\n');
    return 0;
  }
  const space = s.spaces.find((x) => x.id === s.activeSpaceId)?.name ?? 'aucun';
  const lines = [
    `Serveur : ${s.server?.name ?? s.url} ${s.server ? `(version ${s.server.version})` : ''} — ${s.state}`,
    `Adresse : ${s.url}`,
    `Compte : ${s.user ? `${s.user.name} <${s.user.email}>` : s.email}`,
    `Espace actif : ${space}`,
    `Compatibilité : ${s.compatibility ?? 'inconnue'}${s.serverUpdate ? ` ; version ${s.serverUpdate} du serveur disponible` : ''}`,
    `Fournisseurs partagés : ${s.sharedProviders}`,
    ...(s.error ? [`Erreur : ${s.error}`] : []),
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  return s.state === 'online' || s.state === 'connecting' ? 0 : 1;
}

/** Mode non interactif : une question, la réponse en flux sur stdout (assainie), code de sortie selon le résultat. */
async function printMode(harness: Harness, client: ReturnType<typeof createInProcessClient>, locale: Locale, text: string, modelArg: string | undefined): Promise<number> {
  const conv = await client.call('conversations.create', { projectId: null });
  if (modelArg) {
    const providers = await client.call('providers.list');
    const slash = modelArg.indexOf('/');
    const named = slash > 0 ? providers.find((p) => p.name.toLowerCase() === modelArg.slice(0, slash).toLowerCase()) : undefined;
    const model = named ? modelArg.slice(slash + 1) : modelArg;
    const provider = named ?? providers.find((p) => p.models.some((m) => m.id === model));
    if (!provider) throw new Error(translate(locale, 'cli.noProviders'));
    await client.call('conversations.update', { id: conv.id, patch: { providerId: provider.id, model } });
  }
  // Sans terminal interactif, aucune demande ne peut être tranchée par l'utilisateur :
  // refus explicite (jamais une approbation implicite), questions annulées, boucles arrêtées.
  client.on('permission.requested', (r) => {
    process.stderr.write(`${translate(locale, 'cli.printDenied', { tool: r.tool })}\n`);
    void client.call('permissions.respond', { requestId: r.requestId, decision: 'deny', scope: 'once' });
  });
  client.on('question.requested', (q) => void client.call('questions.answer', { conversationId: q.conversationId, callId: q.callId, answers: null }));
  client.on('loop.detected', (r) => void client.call('loop.resolve', { conversationId: r.conversationId, decision: 'stop' }));
  let assistantId: number | null = null;
  const done = new Promise<number>((resolve) => {
    client.on('message.delta', ({ messageId, deltas }: { messageId: number; deltas: MessageDelta[] }) => {
      if (messageId !== assistantId) return;
      for (const d of deltas) if (d.kind === 'text' && process.stdout.writable) process.stdout.write(sanitize(d.text));
    });
    client.on('message.updated', ({ message }) => {
      if (message.id !== assistantId) return;
      process.stdout.write('\n');
      if (message.error) process.stderr.write(`${translate(locale, `errors.${message.error.code}`)} — ${message.error.message}\n`);
      resolve(message.status === 'complete' ? 0 : 1);
    });
  });
  process.on('SIGINT', () => void client.call('chat.cancel', { conversationId: conv.id }));
  // Sortie fermée par le lecteur (ex. `| head`) : on arrête proprement la génération.
  process.stdout.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EPIPE') return;
    void client.call('chat.cancel', { conversationId: conv.id });
    process.exitCode = 0;
  });
  const sent = await client.call('chat.send', { conversationId: conv.id, input: { text } });
  assistantId = sent.assistantMessageId ?? null;
  const code = await done;
  await harness.generation.idle();
  return code;
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
