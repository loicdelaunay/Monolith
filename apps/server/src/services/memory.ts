import type { ServerMemory, ServerMemoryInput, ServerUser } from '@monolith/contracts';
import { nowIso, type Db } from '../db.ts';
import { badRequest, forbidden, notFound } from '../http.ts';
import type { Spaces } from './spaces.ts';

interface MemoryRow {
  id: number;
  space_id: number;
  title: string;
  content: string;
  tags: string;
  author_id: number | null;
  author_name: string;
  created_at: string;
  updated_at: string;
}

const map = (r: MemoryRow): ServerMemory => ({
  id: r.id,
  spaceId: r.space_id,
  title: r.title,
  content: r.content,
  tags: r.tags ? r.tags.split(',').filter(Boolean) : [],
  authorId: r.author_id,
  authorName: r.author_name,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const cleanTags = (tags: unknown): string =>
  Array.isArray(tags)
    ? [...new Set(tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim().toLowerCase().replace(/,/g, ' ').slice(0, 40)).filter(Boolean))].slice(0, 12).join(',')
    : '';

/** Mémoire serveur : informations partagées par les membres d'un espace, publiées directement. */
export class ServerMemories {
  constructor(
    private readonly db: Db,
    private readonly spaces: Spaces,
    private readonly onChanged: (spaceId: number) => void = () => undefined,
  ) {}

  list(spaceId: number, query?: string, limit = 500): ServerMemory[] {
    const q = query?.trim().toLowerCase();
    const rows = this.db.all<MemoryRow>('SELECT * FROM memories WHERE space_id = ? ORDER BY updated_at DESC LIMIT ?', spaceId, q ? 5000 : limit);
    if (!q) return rows.map(map);
    const terms = q.split(/\s+/).filter(Boolean);
    return rows
      .map((r) => ({ r, score: terms.filter((t) => `${r.title}\n${r.content}\n${r.tags}`.toLowerCase().includes(t)).length }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => map(x.r));
  }

  get(id: number): ServerMemory {
    const r = this.db.get<MemoryRow>('SELECT * FROM memories WHERE id = ?', id);
    if (!r) throw notFound('Mémoire introuvable');
    return map(r);
  }

  create(input: ServerMemoryInput, user: ServerUser): ServerMemory {
    const spaceId = Number(input.spaceId);
    this.spaces.requireMember(spaceId, user);
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 200) : '';
    const content = typeof input.content === 'string' ? input.content.trim() : '';
    if (!title || !content) throw badRequest('Titre et contenu requis');
    if (content.length > 20_000) throw badRequest('Contenu trop long (20 000 caractères maximum)');
    const at = nowIso();
    const { lastId } = this.db.run(
      'INSERT INTO memories (space_id, title, content, tags, author_id, author_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      spaceId,
      title,
      content,
      cleanTags(input.tags),
      user.id,
      user.name,
      at,
      at,
    );
    this.onChanged(spaceId);
    return this.get(lastId);
  }

  private requireEdit(m: ServerMemory, user: ServerUser): void {
    if (m.authorId !== user.id && !this.spaces.canManage(m.spaceId, user)) throw forbidden('Seuls l’auteur, les responsables de l’espace et les administrateurs modifient cette mémoire');
  }

  update(id: number, patch: Partial<ServerMemoryInput>, user: ServerUser): ServerMemory {
    const m = this.get(id);
    this.requireEdit(m, user);
    const title = patch.title !== undefined ? String(patch.title).trim().slice(0, 200) : m.title;
    const content = patch.content !== undefined ? String(patch.content).trim() : m.content;
    if (!title || !content || content.length > 20_000) throw badRequest('Titre et contenu requis (20 000 caractères maximum)');
    this.db.run('UPDATE memories SET title = ?, content = ?, tags = ?, updated_at = ? WHERE id = ?', title, content, patch.tags !== undefined ? cleanTags(patch.tags) : m.tags.join(','), nowIso(), id);
    this.onChanged(m.spaceId);
    return this.get(id);
  }

  delete(id: number, user: ServerUser): void {
    const m = this.get(id);
    this.requireEdit(m, user);
    this.db.run('DELETE FROM memories WHERE id = ?', id);
    this.onChanged(m.spaceId);
  }

  count(): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM memories')!.n;
  }
}
