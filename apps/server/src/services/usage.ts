import { SERVER_PROTOCOL_MIN, type AnalyticsData, type ClientSession, type ClientUsageEvent } from '@monolith/contracts';
import { nowIso, type Db } from '../db.ts';
import type { RelayUsage } from './providers.ts';

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const s = (v: unknown, max: number, def = ''): string => (typeof v === 'string' ? v.slice(0, max) : def);

/** Consommation (relais du serveur et compteurs déclarés par les postes), activité et versions des postes. */
export class Usage {
  constructor(private readonly db: Db) {}

  recordRelay(userId: number, spaceId: number | null, providerId: number, providerKind: string, model: string, usage: RelayUsage, status: number): void {
    this.db.run(
      'INSERT INTO usage_events (user_id, space_id, source, at, kind, provider_kind, provider_id, model, input_tokens, output_tokens, cached_input_tokens, reasoning_tokens, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      userId,
      spaceId,
      'relay',
      nowIso(),
      'relay',
      providerKind,
      providerId,
      model,
      usage.input,
      usage.output,
      usage.cached,
      usage.reasoning,
      status >= 200 && status < 300 ? 'ok' : 'error',
    );
  }

  /** Compteurs envoyés par un poste (sans contenu) ; un même événement n'est compté qu'une fois. */
  recordClient(userId: number, events: unknown): number {
    if (!Array.isArray(events)) return 0;
    let added = 0;
    this.db.tx(() => {
      for (const e of events.slice(0, 1000) as Partial<ClientUsageEvent>[]) {
        if (!e || typeof e.id !== 'string' || !e.id || typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at))) continue;
        const r = this.db.run(
          'INSERT OR IGNORE INTO usage_events (user_id, space_id, source, client_event_id, at, kind, provider_kind, model, input_tokens, output_tokens, cached_input_tokens, reasoning_tokens, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          userId,
          Number.isInteger(e.spaceId) ? (e.spaceId as number) : null,
          'client',
          e.id.slice(0, 120),
          new Date(e.at).toISOString(),
          s(e.kind, 30, 'chat'),
          s(e.providerKind, 40),
          s(e.model, 200),
          n(e.inputTokens),
          n(e.outputTokens),
          n(e.cachedInputTokens),
          n(e.reasoningTokens),
          s(e.status, 20, 'ok'),
        );
        added += r.changes;
        if (r.changes) this.db.run('INSERT OR IGNORE INTO activity (user_id, day) VALUES (?, ?)', userId, new Date(e.at).toISOString().slice(0, 10));
      }
    });
    return added;
  }

  clients(isOnline: (sessionId: number) => boolean): ClientSession[] {
    return this.db
      .all<{ id: number; user_id: number; name: string; app: string; version: string; platform: string; protocol: number; last_seen_at: string }>(
        "SELECT s.id, s.user_id, u.name, s.app, s.version, s.platform, s.protocol, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.kind = 'client' AND s.version <> '' ORDER BY s.last_seen_at DESC LIMIT 500",
      )
      .map((r) => ({
        sessionId: r.id,
        userId: r.user_id,
        userName: r.name,
        app: r.app,
        version: r.version,
        platform: r.platform,
        protocol: r.protocol,
        compatibility: r.protocol < SERVER_PROTOCOL_MIN ? 'client-too-old' : 'ok',
        lastSeenAt: r.last_seen_at,
        online: isOnline(r.id),
      }));
  }

  analytics(days: number, extra: { onlineUsers: number; isOnline: (sessionId: number) => boolean; collab: { conversations: number; messages: number }; memories: number; kb: { files: number; bytes: number } }): AnalyticsData {
    const d = Math.min(366, Math.max(1, Math.round(days) || 30));
    const since = new Date(Date.now() - d * 86_400_000).toISOString();
    const sinceDay = since.slice(0, 10);
    const tot = this.db.get<{ requests: number; inp: number; out: number; cached: number; relay: number }>(
      "SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inp, COALESCE(SUM(output_tokens),0) AS out, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(source = 'relay'),0) AS relay FROM usage_events WHERE at >= ?",
      since,
    )!;
    const dailyRows = this.db.all<{ day: string; requests: number; relay: number; inp: number; out: number }>(
      "SELECT substr(at,1,10) AS day, COUNT(*) AS requests, COALESCE(SUM(source = 'relay'),0) AS relay, COALESCE(SUM(input_tokens),0) AS inp, COALESCE(SUM(output_tokens),0) AS out FROM usage_events WHERE at >= ? GROUP BY day ORDER BY day",
      since,
    );
    const activeRows = this.db.all<{ day: string; n: number }>('SELECT day, COUNT(*) AS n FROM activity WHERE day >= ? GROUP BY day', sinceDay);
    const byDay = new Map(dailyRows.map((r) => [r.day, r]));
    const activeByDay = new Map(activeRows.map((r) => [r.day, r.n]));
    const daily: AnalyticsData['daily'] = [];
    for (let i = d - 1; i >= 0; i--) {
      const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      const r = byDay.get(day);
      daily.push({ day, requests: r?.requests ?? 0, relayRequests: r?.relay ?? 0, inputTokens: r?.inp ?? 0, outputTokens: r?.out ?? 0, activeUsers: activeByDay.get(day) ?? 0 });
    }
    const byModel = this.db
      .all<{ model: string; kind: string; requests: number; inp: number; out: number }>(
        "SELECT model, provider_kind AS kind, COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inp, COALESCE(SUM(output_tokens),0) AS out FROM usage_events WHERE at >= ? AND model <> '' GROUP BY model, provider_kind ORDER BY (inp + out) DESC, requests DESC LIMIT 50",
        since,
      )
      .map((r) => ({ model: r.model, providerKind: r.kind, requests: r.requests, inputTokens: r.inp, outputTokens: r.out }));
    const byUser = this.db
      .all<{ id: number; name: string; requests: number; inp: number; out: number; last: string | null }>(
        `SELECT u.id, u.name, COUNT(e.id) AS requests, COALESCE(SUM(e.input_tokens),0) AS inp, COALESCE(SUM(e.output_tokens),0) AS out, u.last_seen_at AS last
         FROM users u LEFT JOIN usage_events e ON e.user_id = u.id AND e.at >= ? GROUP BY u.id ORDER BY (inp + out) DESC, requests DESC, u.name LIMIT 200`,
        since,
      )
      .map((r) => ({ userId: r.id, name: r.name, requests: r.requests, inputTokens: r.inp, outputTokens: r.out, lastSeenAt: r.last }));
    const bySpace = this.db
      .all<{ id: number; name: string; members: number; requests: number; inp: number; out: number }>(
        `SELECT s.id, s.name, (SELECT COUNT(*) FROM space_members m WHERE m.space_id = s.id) AS members, COUNT(e.id) AS requests, COALESCE(SUM(e.input_tokens),0) AS inp, COALESCE(SUM(e.output_tokens),0) AS out
         FROM spaces s LEFT JOIN usage_events e ON e.space_id = s.id AND e.at >= ? GROUP BY s.id ORDER BY (inp + out) DESC, s.name LIMIT 200`,
        since,
      )
      .map((r) => ({ spaceId: r.id, name: r.name, members: r.members, requests: r.requests, inputTokens: r.inp, outputTokens: r.out }));
    return {
      days: d,
      totals: {
        users: this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE disabled = 0')!.n,
        activeUsers: this.db.get<{ n: number }>('SELECT COUNT(DISTINCT user_id) AS n FROM activity WHERE day >= ?', sinceDay)!.n,
        onlineUsers: extra.onlineUsers,
        spaces: this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM spaces')!.n,
        requests: tot.requests,
        inputTokens: tot.inp,
        outputTokens: tot.out,
        cachedInputTokens: tot.cached,
        relayRequests: tot.relay,
        collabConversations: extra.collab.conversations,
        collabMessages: extra.collab.messages,
        memories: extra.memories,
        kbFiles: extra.kb.files,
        kbBytes: extra.kb.bytes,
      },
      daily,
      byModel,
      byUser,
      bySpace,
      clients: this.clients(extra.isOnline),
    };
  }
}
