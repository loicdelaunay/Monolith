import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientIdentity, ClientWsMessage, ServerInfo, ServerWsMessage } from '@monolith/contracts';
import type { AuthSession } from './services/accounts.ts';

interface Conn {
  ws: WebSocket;
  session: AuthSession | null;
  token: string;
  alive: boolean;
}

export interface RealtimeHandlers {
  authenticate(token: string): AuthSession | null;
  hello(session: AuthSession, client: ClientIdentity, spaceId: number | null, ip: string): void;
  message(session: AuthSession, msg: ClientWsMessage): void;
  presence(userId: number): void;
  info(): ServerInfo;
  ip(req: IncomingMessage): string;
}

/**
 * Temps réel (WebSocket /ws) : le poste s'identifie par son jeton dans le premier message (jamais dans l'URL),
 * puis reçoit les changements de configuration, de mémoire, de base de connaissance et les conversations à plusieurs.
 */
export class Realtime {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  private readonly conns = new Set<Conn>();
  private readonly timer: NodeJS.Timeout;
  private closing = false;

  constructor(private readonly h: RealtimeHandlers) {
    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => this.accept(ws, req));
    this.timer = setInterval(() => {
      for (const c of this.conns) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        try {
          c.ws.ping();
        } catch {
          /* fermée */
        }
      }
    }, 30_000);
    this.timer.unref();
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    // Navigateur d'une autre origine : refusé (les postes Monolith n'envoient pas d'en-tête Origin, ou le même hôte).
    const origin = req.headers.origin;
    if (origin) {
      let host = '';
      try {
        host = new URL(origin).host;
      } catch {
        host = '';
      }
      if (host !== req.headers.host) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
  }

  private accept(ws: WebSocket, req: IncomingMessage): void {
    const conn: Conn = { ws, session: null, token: '', alive: true };
    this.conns.add(conn);
    const ip = this.h.ip(req);
    const deadline = setTimeout(() => {
      if (!conn.session) ws.close(4001, 'hello attendu');
    }, 10_000);
    ws.on('pong', () => (conn.alive = true));
    ws.on('message', (data) => {
      conn.alive = true;
      let msg: ClientWsMessage;
      try {
        msg = JSON.parse(String(data)) as ClientWsMessage;
      } catch {
        return;
      }
      if (!conn.session) {
        if (msg.type !== 'hello') return void ws.close(4001, 'hello attendu');
        const session = this.h.authenticate(msg.token);
        if (!session) {
          this.send(ws, { type: 'error', code: 'unauthorized', message: 'Session expirée : reconnectez-vous' });
          return void ws.close(4003, 'session invalide');
        }
        clearTimeout(deadline);
        conn.session = session;
        conn.token = msg.token;
        const wasOnline = this.isOnline(session.user.id, conn);
        this.h.hello(session, msg.client, msg.spaceId ?? null, ip);
        this.send(ws, { type: 'welcome', userId: session.user.id, server: this.h.info() });
        if (!wasOnline) this.h.presence(session.user.id);
        return;
      }
      if (msg.type === 'ping') return this.send(ws, { type: 'pong' });
      try {
        this.h.message(conn.session, msg);
      } catch (e) {
        this.send(ws, { type: 'error', code: 'invalid', message: (e as Error).message });
      }
    });
    ws.on('close', () => {
      clearTimeout(deadline);
      this.conns.delete(conn);
      if (!this.closing && conn.session && !this.isOnline(conn.session.user.id)) this.h.presence(conn.session.user.id);
    });
    ws.on('error', () => undefined);
  }

  private send(ws: WebSocket, msg: ServerWsMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  isOnline(userId: number, except?: Conn): boolean {
    for (const c of this.conns) if (c !== except && c.session?.user.id === userId) return true;
    return false;
  }

  isSessionOnline(sessionId: number): boolean {
    for (const c of this.conns) if (c.session?.sessionId === sessionId) return true;
    return false;
  }

  onlineUsers(): number {
    return new Set([...this.conns].filter((c) => c.session).map((c) => c.session!.user.id)).size;
  }

  toUsers(userIds: number[], msg: ServerWsMessage, exceptUserId?: number): void {
    const set = new Set(userIds);
    const text = JSON.stringify(msg);
    for (const c of this.conns) {
      if (c.session && set.has(c.session.user.id) && c.session.user.id !== exceptUserId && c.ws.readyState === c.ws.OPEN) c.ws.send(text);
    }
  }

  toAll(msg: ServerWsMessage): void {
    const text = JSON.stringify(msg);
    for (const c of this.conns) if (c.session && c.ws.readyState === c.ws.OPEN) c.ws.send(text);
  }

  /** Sessions fermées (mot de passe changé, compte désactivé ou supprimé) : connexions coupées. */
  dropUser(userId: number): void {
    for (const c of this.conns) if (c.session?.user.id === userId) c.ws.close(4003, 'session fermée');
  }

  /** Recharge la session (espace actif, rôle, compte désactivé) des connexions d'un utilisateur. */
  refresh(userId: number): void {
    for (const c of this.conns) {
      if (c.session?.user.id !== userId) continue;
      const next = this.h.authenticate(c.token);
      if (next) c.session = next;
      else c.ws.close(4003, 'session fermée');
    }
  }

  close(): void {
    this.closing = true;
    clearInterval(this.timer);
    for (const c of this.conns) c.ws.terminate();
    this.wss.close();
  }
}
