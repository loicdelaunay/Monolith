import type { AuditEntry } from '@monolith/contracts';
import { nowIso, type Db } from '../db.ts';

export interface Actor {
  id: number | null;
  name: string | null;
}

export const SYSTEM: Actor = { id: null, name: 'Système' };

/** Journal d'audit : connexions, comptes, droits, clés partagées, maintenance. Jamais de secret dans le détail. */
export class Audit {
  constructor(private readonly db: Db) {}

  log(actor: Actor, action: string, target = '', detail = ''): void {
    this.db.run('INSERT INTO audit (at, actor_id, actor_name, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)', nowIso(), actor.id, actor.name, action, target.slice(0, 300), detail.slice(0, 2000));
    // Rétention : 50 000 entrées.
    if (Math.random() < 0.01) this.db.run('DELETE FROM audit WHERE id <= (SELECT id FROM audit ORDER BY id DESC LIMIT 1 OFFSET 50000)');
  }

  list(limit = 200, before?: number): AuditEntry[] {
    const rows = this.db.all<{ id: number; at: string; actor_id: number | null; actor_name: string | null; action: string; target: string; detail: string }>(
      `SELECT * FROM audit ${before ? 'WHERE id < ?' : ''} ORDER BY id DESC LIMIT ?`,
      ...(before ? [before, limit] : [limit]),
    );
    return rows.map((r) => ({ id: r.id, at: r.at, actorId: r.actor_id, actorName: r.actor_name, action: r.action, target: r.target, detail: r.detail }));
  }
}
