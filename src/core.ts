// Data access and business rules shared by both Workers. Every function takes
// an Actor (a signed-in user, optionally through one of their API keys) and
// checks board membership itself.

import { fetchImage, fetchMeta, ITEM_TYPES, type ItemType, normalizeUrl, VIDEO_TYPES } from './meta.ts'

export interface Env {
  DB: D1Database
  THUMBS: R2Bucket
}

export interface User {
  id: string
  email: string
  name: string
  created_at: string
}

export interface Actor {
  user: User
  keyId: string | null
  keyName: string | null
}

export type Role = 'owner' | 'editor'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

// ---------- utilities ----------

const now = () => new Date().toISOString()
const ALPHABET = '0123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ'

export function randomToken(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  let out = ''
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length]
  return out
}
export const newId = () => randomToken(14)

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function slugify(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'board'
  )
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export function parseTags(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []
  const tags = list
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-').slice(0, 40))
    .filter(Boolean)
  return [...new Set(tags)].slice(0, 20)
}

// Accepts the types plus a few spellings agents are likely to use.
const TYPE_ALIASES: Record<string, ItemType | 'video'> = {
  long: 'long-form', longform: 'long-form', 'long-form-video': 'long-form',
  short: 'short-form', shortform: 'short-form', 'short-form-video': 'short-form', reel: 'short-form', reels: 'short-form', shorts: 'short-form', tiktok: 'short-form',
  image: 'photo', photography: 'photo', design: 'graphic', graphics: 'graphic', illustration: 'graphic', posts: 'post', tweet: 'post',
  video: 'video', videos: 'video',
}

function typeName(v: unknown): ItemType | 'video' | null {
  if (v === undefined || v === null || v === '') return null
  const t = typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_]+/g, '-') : ''
  if ((ITEM_TYPES as readonly string[]).includes(t)) return t as ItemType
  if (t in TYPE_ALIASES) return TYPE_ALIASES[t]
  throw new HttpError(400, `type must be one of ${ITEM_TYPES.join(', ')} (or "video" to let the server pick long/short)`)
}

// For writes "video" means "a video; work out long or short from the page".
function parseType(v: unknown, guessed: ItemType): ItemType | null {
  const t = typeName(v)
  if (t === 'video') return (VIDEO_TYPES as readonly string[]).includes(guessed) ? guessed : 'long-form'
  return t
}

const parseBool = (v: unknown): boolean | null =>
  v === undefined || v === null || v === '' ? null : v === true || v === 1 || v === '1' || v === 'true' || v === 'on'

// ---------- users and keys ----------

export async function upsertUser(env: Env, email: string): Promise<User> {
  const existing = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<User>()
  if (existing) return existing
  const name = email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  await env.DB.prepare('INSERT OR IGNORE INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)')
    .bind(newId(), email.toLowerCase(), name, now())
    .run()
  return (await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<User>())!
}

export async function renameUser(env: Env, actor: Actor, name: unknown): Promise<User> {
  const clean = str(name, 60)
  if (!clean) throw new HttpError(400, 'name is required')
  await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(clean, actor.user.id).run()
  return { ...actor.user, name: clean }
}

const KEY_PREFIX = 'ib_'

export async function actorFromKey(env: Env, key: string): Promise<Actor | null> {
  if (!key.startsWith(KEY_PREFIX) || key.length < 20 || key.length > 100) return null
  const row = await env.DB.prepare(
    `SELECT k.id AS key_id, k.name AS key_name, k.last_used_at, u.* FROM api_keys k
     JOIN users u ON u.id = k.user_id WHERE k.hash = ? AND k.revoked_at IS NULL`,
  )
    .bind(await sha256(key))
    .first<User & { key_id: string; key_name: string; last_used_at: string | null }>()
  if (!row) return null
  // Record use at most once a minute.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) {
    await env.DB.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(now(), row.key_id).run()
  }
  return {
    user: { id: row.id, email: row.email, name: row.name, created_at: row.created_at },
    keyId: row.key_id,
    keyName: row.key_name,
  }
}

export async function listKeys(env: Env, actor: Actor) {
  const { results } = await env.DB.prepare(
    `SELECT id, name, prefix, created_at, last_used_at, revoked_at,
       (SELECT COUNT(*) FROM items WHERE added_via_key = api_keys.id) AS items_added
     FROM api_keys WHERE user_id = ? ORDER BY revoked_at IS NOT NULL, created_at DESC`,
  )
    .bind(actor.user.id)
    .all()
  return results
}

export async function createKey(env: Env, actor: Actor, name: unknown) {
  const clean = str(name, 60)
  if (!clean) throw new HttpError(400, 'Give the key a name, e.g. the agent it is for')
  const key = KEY_PREFIX + randomToken(36)
  const id = newId()
  await env.DB.prepare('INSERT INTO api_keys (id, user_id, name, prefix, hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, actor.user.id, clean, key.slice(0, 9), await sha256(key), now())
    .run()
  return { id, name: clean, key }
}

export async function revokeKey(env: Env, actor: Actor, id: string) {
  const res = await env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(now(), id, actor.user.id)
    .run()
  if (!res.meta.changes) throw new HttpError(404, 'Key not found')
  return { ok: true }
}

// ---------- boards ----------

interface BoardRow {
  id: string
  slug: string
  name: string
  description: string
  created_at: string
  role: Role
  item_count: number
  member_count: number
  cover: string | null
}

export async function listBoards(env: Env, actor: Actor): Promise<BoardRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT b.id, b.slug, b.name, b.description, b.created_at, m.role,
       (SELECT COUNT(*) FROM items i WHERE i.board_id = b.id) AS item_count,
       (SELECT COUNT(*) FROM board_members bm WHERE bm.board_id = b.id) AS member_count,
       (SELECT CASE WHEN i.thumb IS NOT NULL THEN '/thumbs/' || i.thumb ELSE i.image END FROM items i WHERE i.board_id = b.id AND (i.thumb IS NOT NULL OR i.image IS NOT NULL)
        ORDER BY i.created_at DESC LIMIT 1) AS cover,
       (SELECT MAX(i.created_at) FROM items i WHERE i.board_id = b.id) AS last_added
     FROM boards b JOIN board_members m ON m.board_id = b.id AND m.user_id = ?
     ORDER BY COALESCE(last_added, b.created_at) DESC`,
  )
    .bind(actor.user.id)
    .all<BoardRow>()
  return results
}

export async function createBoard(env: Env, actor: Actor, body: { name?: unknown; description?: unknown }) {
  const name = str(body.name, 80)
  if (!name) throw new HttpError(400, 'name is required')
  const base = slugify(name)
  let slug = base
  for (let i = 2; await env.DB.prepare('SELECT 1 FROM boards WHERE slug = ?').bind(slug).first(); i++) {
    slug = `${base}-${i <= 9 ? i : randomToken(4).toLowerCase()}`
  }
  const id = newId()
  const at = now()
  await env.DB.batch([
    env.DB.prepare('INSERT INTO boards (id, slug, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(
      id, slug, name, str(body.description, 500), actor.user.id, at,
    ),
    env.DB.prepare("INSERT INTO board_members (board_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(id, actor.user.id, at),
  ])
  return (await listBoards(env, actor)).find((b) => b.id === id)!
}

// Resolves a board by id, slug or (case-insensitive) name among the actor's
// boards. With no reference and exactly one board, that board is used.
export async function resolveBoard(env: Env, actor: Actor, ref: unknown): Promise<BoardRow> {
  const boards = await listBoards(env, actor)
  const want = typeof ref === 'string' ? ref.trim() : ''
  if (!want) {
    if (boards.length === 1) return boards[0]
    throw new HttpError(400, boards.length ? 'board is required (you belong to several)' : 'You have no boards yet; create one first', {
      boards: boards.map((b) => ({ slug: b.slug, name: b.name })),
    })
  }
  const lower = want.toLowerCase()
  const found =
    boards.find((b) => b.id === want || b.slug === lower) ??
    boards.find((b) => b.name.toLowerCase() === lower) ??
    boards.find((b) => b.slug === slugify(want))
  if (!found) {
    throw new HttpError(404, `No board "${want}" that you are a member of`, {
      boards: boards.map((b) => ({ slug: b.slug, name: b.name })),
    })
  }
  return found
}

async function requireOwner(env: Env, actor: Actor, ref: string) {
  const board = await resolveBoard(env, actor, ref)
  if (board.role !== 'owner') throw new HttpError(403, 'Only board owners can do that')
  return board
}

export async function updateBoard(env: Env, actor: Actor, ref: string, body: { name?: unknown; description?: unknown }) {
  const board = await requireOwner(env, actor, ref)
  const name = body.name === undefined ? board.name : str(body.name, 80)
  if (!name) throw new HttpError(400, 'name cannot be empty')
  const description = body.description === undefined ? board.description : str(body.description, 500)
  await env.DB.prepare('UPDATE boards SET name = ?, description = ? WHERE id = ?').bind(name, description, board.id).run()
  return { ...board, name, description }
}

export async function deleteBoard(env: Env, actor: Actor, ref: string) {
  const board = await requireOwner(env, actor, ref)
  const { results } = await env.DB.prepare('SELECT thumb FROM items WHERE board_id = ? AND thumb IS NOT NULL').bind(board.id).all<{ thumb: string }>()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM items WHERE board_id = ?').bind(board.id),
    env.DB.prepare('DELETE FROM invites WHERE board_id = ?').bind(board.id),
    env.DB.prepare('DELETE FROM board_members WHERE board_id = ?').bind(board.id),
    env.DB.prepare('DELETE FROM boards WHERE id = ?').bind(board.id),
  ])
  if (results.length) await env.THUMBS.delete(results.map((r) => r.thumb))
  return { ok: true }
}

// ---------- members and invites ----------

export async function listMembers(env: Env, actor: Actor, ref: string) {
  const board = await resolveBoard(env, actor, ref)
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.email, m.role, m.joined_at,
       (SELECT COUNT(*) FROM items i WHERE i.board_id = m.board_id AND i.added_by = u.id) AS items_added
     FROM board_members m JOIN users u ON u.id = m.user_id WHERE m.board_id = ?
     ORDER BY m.role = 'owner' DESC, m.joined_at`,
  )
    .bind(board.id)
    .all()
  let invites: unknown[] = []
  if (board.role === 'owner') {
    invites = (
      await env.DB.prepare(
        `SELECT id, role, created_at, expires_at, uses FROM invites
         WHERE board_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC`,
      )
        .bind(board.id, now())
        .all()
    ).results
  }
  return { board, members: results, invites }
}

export async function setMemberRole(env: Env, actor: Actor, ref: string, userId: string, role: unknown) {
  const board = await requireOwner(env, actor, ref)
  if (role !== 'owner' && role !== 'editor') throw new HttpError(400, 'role must be owner or editor')
  if (role === 'editor') await assertAnotherOwner(env, board.id, userId)
  const res = await env.DB.prepare('UPDATE board_members SET role = ? WHERE board_id = ? AND user_id = ?').bind(role, board.id, userId).run()
  if (!res.meta.changes) throw new HttpError(404, 'Member not found')
  return { ok: true }
}

async function assertAnotherOwner(env: Env, boardId: string, leavingUserId: string) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM board_members WHERE board_id = ? AND role = 'owner' AND user_id != ?",
  )
    .bind(boardId, leavingUserId)
    .first<{ n: number }>()
  const isOwner = await env.DB.prepare("SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ? AND role = 'owner'")
    .bind(boardId, leavingUserId)
    .first()
  if (isOwner && !row?.n) throw new HttpError(400, 'A board needs at least one owner')
}

// Owners remove anyone; anyone can remove themselves (leave).
export async function removeMember(env: Env, actor: Actor, ref: string, userId: string) {
  const board = await resolveBoard(env, actor, ref)
  if (userId !== actor.user.id && board.role !== 'owner') throw new HttpError(403, 'Only board owners can remove members')
  await assertAnotherOwner(env, board.id, userId)
  const res = await env.DB.prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?').bind(board.id, userId).run()
  if (!res.meta.changes) throw new HttpError(404, 'Member not found')
  return { ok: true }
}

const INVITE_DAYS = 14

export async function createInvite(env: Env, actor: Actor, ref: string, role: unknown) {
  const board = await requireOwner(env, actor, ref)
  const token = randomToken(28)
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString()
  await env.DB.prepare(
    'INSERT INTO invites (id, board_id, hash, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(newId(), board.id, await sha256(token), role === 'owner' ? 'owner' : 'editor', actor.user.id, now(), expires)
    .run()
  return { token, expires_at: expires }
}

export async function revokeInvite(env: Env, actor: Actor, ref: string, inviteId: string) {
  const board = await requireOwner(env, actor, ref)
  await env.DB.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND board_id = ?').bind(now(), inviteId, board.id).run()
  return { ok: true }
}

interface InviteRow {
  id: string
  board_id: string
  role: Role
  slug: string
  name: string
  inviter: string
}

async function findInvite(env: Env, token: string): Promise<InviteRow | null> {
  return env.DB.prepare(
    `SELECT i.id, i.board_id, i.role, b.slug, b.name, u.name AS inviter FROM invites i
     JOIN boards b ON b.id = i.board_id JOIN users u ON u.id = i.created_by
     WHERE i.hash = ? AND i.revoked_at IS NULL AND i.expires_at > ?`,
  )
    .bind(await sha256(token), now())
    .first<InviteRow>()
}

export async function previewInvite(env: Env, actor: Actor, token: string) {
  const invite = await findInvite(env, token)
  if (!invite) throw new HttpError(404, 'This invite link has expired or was revoked. Ask for a new one.')
  const member = await env.DB.prepare('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?').bind(invite.board_id, actor.user.id).first()
  return { board: { slug: invite.slug, name: invite.name }, role: invite.role, inviter: invite.inviter, already_member: !!member }
}

export async function acceptInvite(env: Env, actor: Actor, token: string) {
  const invite = await findInvite(env, token)
  if (!invite) throw new HttpError(404, 'This invite link has expired or was revoked. Ask for a new one.')
  const res = await env.DB.prepare('INSERT OR IGNORE INTO board_members (board_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)')
    .bind(invite.board_id, actor.user.id, invite.role, now())
    .run()
  if (res.meta.changes) await env.DB.prepare('UPDATE invites SET uses = uses + 1 WHERE id = ?').bind(invite.id).run()
  return { board: { slug: invite.slug, name: invite.name } }
}

// ---------- items ----------

interface ItemRow {
  id: string
  board_id: string
  board_slug: string
  board_name: string
  url: string
  title: string
  description: string
  image: string | null
  thumb: string | null
  site: string
  author: string
  embed: string | null
  type: ItemType
  trend: number
  note: string
  tags: string
  width: number | null
  height: number | null
  added_by: string
  added_by_name: string
  added_via_key: string | null
  key_name: string | null
  created_at: string
  updated_at: string
}

const ITEM_SELECT = `SELECT i.*, b.slug AS board_slug, b.name AS board_name, u.name AS added_by_name, k.name AS key_name
  FROM items i JOIN boards b ON b.id = i.board_id JOIN users u ON u.id = i.added_by
  LEFT JOIN api_keys k ON k.id = i.added_via_key`

// `origin` makes thumbnail URLs absolute for API clients.
export function presentItem(row: ItemRow, origin: string) {
  return {
    id: row.id,
    board: { id: row.board_id, slug: row.board_slug, name: row.board_name },
    url: row.url,
    title: row.title,
    description: row.description,
    thumbnail: row.thumb ? `${origin}/thumbs/${row.thumb}` : row.image,
    site: row.site,
    author: row.author,
    embed: row.embed,
    type: row.type,
    trend: !!row.trend,
    note: row.note,
    tags: JSON.parse(row.tags) as string[],
    width: row.width,
    height: row.height,
    added_by: { id: row.added_by, name: row.added_by_name },
    added_via: row.added_via_key ? { key_id: row.added_via_key, key_name: row.key_name } : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}
export type Item = ReturnType<typeof presentItem>

async function getItemRow(env: Env, actor: Actor, id: string): Promise<ItemRow> {
  const row = await env.DB.prepare(
    `${ITEM_SELECT} JOIN board_members m ON m.board_id = i.board_id AND m.user_id = ? WHERE i.id = ?`,
  )
    .bind(actor.user.id, id)
    .first<ItemRow>()
  if (!row) throw new HttpError(404, 'Item not found')
  return row
}

export async function getItem(env: Env, actor: Actor, id: string, origin: string) {
  return presentItem(await getItemRow(env, actor, id), origin)
}

export interface ItemQuery {
  board?: string | null
  q?: string | null
  type?: string | null
  trend?: string | boolean | null
  tag?: string | null
  limit?: string | number | null
  before?: string | null
}

export async function listItems(env: Env, actor: Actor, query: ItemQuery, origin: string) {
  const where = ['m.user_id = ?']
  const binds: unknown[] = [actor.user.id]
  let board: BoardRow | null = null
  if (query.board) {
    board = await resolveBoard(env, actor, query.board)
    where.push('i.board_id = ?')
    binds.push(board.id)
  }
  if (query.type) {
    // "trend" filters the trend flag; "video" matches long- and short-form.
    const raw = query.type.trim().toLowerCase()
    if (raw === 'trend' || raw === 'trends') where.push('i.trend = 1')
    else {
      const t = typeName(raw)
      if (t === 'video') where.push("i.type IN ('long-form', 'short-form')")
      else if (t) {
        where.push('i.type = ?')
        binds.push(t)
      }
    }
  }
  if (parseBool(query.trend)) where.push('i.trend = 1')
  if (query.tag) {
    where.push('EXISTS (SELECT 1 FROM json_each(i.tags) WHERE json_each.value = ?)')
    binds.push(parseTags(query.tag)[0] ?? '')
  }
  const q = query.q?.trim()
  if (q) {
    for (const word of q.toLowerCase().split(/\s+/).slice(0, 8)) {
      const like = `%${word.replace(/[%_\\]/g, (c) => '\\' + c)}%`
      where.push(
        `(lower(i.title) LIKE ?1 ESCAPE '\\' OR lower(i.note) LIKE ?1 ESCAPE '\\' OR lower(i.description) LIKE ?1 ESCAPE '\\'
          OR lower(i.url) LIKE ?1 ESCAPE '\\' OR lower(i.site) LIKE ?1 ESCAPE '\\' OR lower(i.author) LIKE ?1 ESCAPE '\\'
          OR lower(i.tags) LIKE ?1 ESCAPE '\\' OR lower(u.name) LIKE ?1 ESCAPE '\\' OR i.type LIKE ?1 ESCAPE '\\'
          OR (i.trend = 1 AND 'trend' LIKE ?1 ESCAPE '\\'))`.replaceAll('?1', '?'),
      )
      binds.push(like, like, like, like, like, like, like, like, like, like)
    }
  }
  if (query.before) {
    where.push('i.created_at < ?')
    binds.push(query.before)
  }
  const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 500)
  const { results } = await env.DB.prepare(
    `${ITEM_SELECT} JOIN board_members m ON m.board_id = i.board_id WHERE ${where.join(' AND ')}
     ORDER BY i.created_at DESC LIMIT ?`,
  )
    .bind(...binds, limit + 1)
    .all<ItemRow>()
  const more = results.length > limit
  const items = results.slice(0, limit).map((r) => presentItem(r, origin))
  return { board, items, next_before: more ? items.at(-1)!.created_at : null }
}

export async function boardTags(env: Env, actor: Actor, ref: string) {
  const board = await resolveBoard(env, actor, ref)
  const { results } = await env.DB.prepare(
    `SELECT json_each.value AS tag, COUNT(*) AS count FROM items, json_each(items.tags)
     WHERE items.board_id = ? GROUP BY tag ORDER BY count DESC, tag LIMIT 200`,
  )
    .bind(board.id)
    .all<{ tag: string; count: number }>()
  return results
}

// An image to use as an item's thumbnail: a URL to download, or bytes the
// caller uploaded (a file, or base64 / a data: URL in JSON).
type ImageInput = { url: string } | { bytes: ArrayBuffer }

const MAX_UPLOAD = 8_000_000

async function parseImage(v: unknown): Promise<ImageInput | null> {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'object' && v && 'arrayBuffer' in v && typeof (v as Blob).arrayBuffer === 'function') {
    const blob = v as Blob
    if (blob.size > MAX_UPLOAD) throw new HttpError(413, 'Image is too large (max 8 MB)')
    return { bytes: await blob.arrayBuffer() }
  }
  if (typeof v !== 'string') throw new HttpError(400, 'image must be a URL, a data: URL, base64, or an uploaded file')
  const raw = v.trim()
  const data = raw.match(/^data:image\/[\w.+-]+;base64,(.*)$/s)
  if (data || (raw.length > 200 && /^[A-Za-z0-9+/=\s]+$/.test(raw))) {
    const b64 = (data ? data[1] : raw).replace(/\s+/g, '')
    if (b64.length > MAX_UPLOAD * 1.37) throw new HttpError(413, 'Image is too large (max 8 MB)')
    try {
      return { bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer as ArrayBuffer }
    } catch {
      throw new HttpError(400, 'image is not valid base64')
    }
  }
  const u = normalizeUrl(raw)
  if (!u) throw new HttpError(400, 'image must be an http(s) URL, a data: URL, base64, or an uploaded file')
  return { url: u.toString() }
}

// Content type and pixel size from the file header, so uploads cannot claim to
// be something else and the mosaic knows the aspect ratio.
function sniffImage(buf: ArrayBuffer): { type: string; width: number | null; height: number | null } | null {
  const b = new Uint8Array(buf)
  const dv = new DataView(buf)
  if (b.length < 24) return null
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'image/png', width: dv.getUint32(16), height: dv.getUint32(20) }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { type: 'image/gif', width: dv.getUint16(6, true), height: dv.getUint16(8, true) }
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15])
    if (kind === 'VP8X') return { type: 'image/webp', width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) }
    if (kind === 'VP8 ') return { type: 'image/webp', width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff }
    if (kind === 'VP8L') {
      const bits = dv.getUint32(21, true)
      return { type: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    return { type: 'image/webp', width: null, height: null }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue }
      const marker = b[i + 1]
      const len = dv.getUint16(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'image/jpeg', width: dv.getUint16(i + 7), height: dv.getUint16(i + 5) }
      }
      i += 2 + len
    }
    return { type: 'image/jpeg', width: null, height: null }
  }
  if (String.fromCharCode(...b.slice(4, 12)).match(/^ftyp(avif|avis|heic|heix|mif1)/)) return { type: 'image/avif', width: null, height: null }
  return null
}

interface Thumb {
  key: string
  image: string | null
  width: number | null
  height: number | null
}

async function cacheThumb(env: Env, itemId: string, input: ImageInput | null): Promise<Thumb | null> {
  if (!input) return null
  let bytes: ArrayBuffer
  if ('url' in input) {
    const got = await fetchImage(input.url)
    if (!got) return null
    bytes = got.body
  } else bytes = input.bytes
  const info = sniffImage(bytes)
  if (!info) return null
  const key = `${itemId}-${randomToken(6)}`
  await env.THUMBS.put(key, bytes, { httpMetadata: { contentType: info.type, cacheControl: 'public, max-age=31536000, immutable' } })
  return { key, image: 'url' in input ? input.url : null, width: info.width, height: info.height }
}

export interface AddItemInput {
  url?: unknown
  board?: unknown
  note?: unknown
  tags?: unknown
  type?: unknown
  title?: unknown
  image?: unknown
  image_base64?: unknown
  trend?: unknown
}

const NO_THUMB_HINT = (site: string, id: string) =>
  `No thumbnail (${site} blocks servers from reading the page). If you can see the page in a browser, send a thumbnail: PATCH /api/items/${id} with {"image": "<og:image URL>"} or a screenshot as {"image": "data:image/png;base64,..."} (MCP: update_item).`

export async function addItem(env: Env, actor: Actor, input: AddItemInput, origin: string) {
  const url = typeof input.url === 'string' ? normalizeUrl(input.url) : null
  if (!url) throw new HttpError(400, 'url must be an http(s) link')
  const board = await resolveBoard(env, actor, input.board)
  const note = str(input.note, 2000)
  const tags = parseTags(input.tags)
  const givenImage = await parseImage(input.image ?? input.image_base64)
  const trend = parseBool(input.trend)

  // Same link on the same board: return the existing item (adding any new tags/note).
  const dupe = await env.DB.prepare('SELECT id, tags, note FROM items WHERE board_id = ? AND url = ?')
    .bind(board.id, url.toString())
    .first<{ id: string; tags: string; note: string }>()
  if (dupe) {
    const merged = [...new Set([...(JSON.parse(dupe.tags) as string[]), ...tags])].slice(0, 20)
    const mergedNote = note && !dupe.note.includes(note) ? (dupe.note ? `${dupe.note}\n${note}` : note) : dupe.note
    await env.DB.prepare('UPDATE items SET tags = ?, note = ?, trend = MAX(trend, ?), updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(merged), mergedNote, trend ? 1 : 0, now(), dupe.id)
      .run()
    if (givenImage) await setThumb(env, dupe.id, givenImage).catch(() => undefined)
    return { item: await getItem(env, actor, dupe.id, origin), duplicate: true }
  }

  const meta = await fetchMeta(url)
  const type = parseType(input.type, meta.type) ?? meta.type
  const id = newId()
  // A thumbnail the agent sent wins; otherwise the page's own image.
  const thumb = (givenImage && (await cacheThumb(env, id, givenImage))) || (await cacheThumb(env, id, meta.image ? { url: meta.image } : null))
  const at = now()
  await env.DB.prepare(
    `INSERT INTO items (id, board_id, url, title, description, image, thumb, site, author, embed, type, trend, note, tags,
       width, height, added_by, added_via_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id, board.id, url.toString(), str(input.title, 300) || meta.title, meta.description, thumb ? thumb.image : meta.image, thumb?.key ?? null,
      meta.site, meta.author, meta.embed, type, trend ? 1 : 0, note, JSON.stringify(tags),
      thumb?.width ?? meta.width, thumb?.height ?? meta.height, actor.user.id, actor.keyId, at, at,
    )
    .run()
  const item = await getItem(env, actor, id, origin)
  return {
    item,
    duplicate: false,
    ...(item.thumbnail ? {} : { hint: NO_THUMB_HINT(meta.site, id) }),
    ...(givenImage && !thumb ? { image_error: 'The image you sent could not be used (not a JPEG, PNG, WebP, GIF or AVIF, or could not be downloaded).' } : {}),
  }
}

export async function updateItem(
  env: Env,
  actor: Actor,
  id: string,
  body: { title?: unknown; note?: unknown; tags?: unknown; type?: unknown; board?: unknown; image?: unknown; image_base64?: unknown; trend?: unknown },
  origin: string,
) {
  const row = await getItemRow(env, actor, id)
  const title = body.title === undefined ? row.title : str(body.title, 300) || row.title
  const note = body.note === undefined ? row.note : str(body.note, 2000)
  const tags = body.tags === undefined ? row.tags : JSON.stringify(parseTags(body.tags))
  const type = parseType(body.type, row.type) ?? row.type
  const trend = parseBool(body.trend) ?? !!row.trend
  const boardId = body.board === undefined || body.board === '' ? row.board_id : (await resolveBoard(env, actor, body.board)).id
  const newImage = await parseImage(body.image ?? body.image_base64)
  if (newImage) await setThumb(env, id, newImage, true)
  await env.DB.prepare('UPDATE items SET title = ?, note = ?, tags = ?, type = ?, trend = ?, board_id = ?, updated_at = ? WHERE id = ?')
    .bind(title, note, tags, type, trend ? 1 : 0, boardId, now(), id)
    .run()
  return getItem(env, actor, id, origin)
}

// Replaces an item's thumbnail (and its stored size).
async function setThumb(env: Env, id: string, input: ImageInput, strict = false) {
  const thumb = await cacheThumb(env, id, input)
  if (!thumb) {
    if (strict) throw new HttpError(400, 'Could not use that image: send a JPEG, PNG, WebP, GIF or AVIF (a direct image URL, base64/data: URL, or file)')
    return
  }
  const old = await env.DB.prepare('SELECT thumb FROM items WHERE id = ?').bind(id).first<{ thumb: string | null }>()
  await env.DB.prepare('UPDATE items SET image = ?, thumb = ?, width = ?, height = ?, updated_at = ? WHERE id = ?')
    .bind(thumb.image, thumb.key, thumb.width, thumb.height, now(), id)
    .run()
  if (old?.thumb) await env.THUMBS.delete(old.thumb)
}

export async function deleteItem(env: Env, actor: Actor, id: string) {
  const row = await getItemRow(env, actor, id)
  await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run()
  if (row.thumb) await env.THUMBS.delete(row.thumb)
  return { ok: true, id }
}

// Thumbnails are public by unguessable key, so <img> tags work without auth.
export async function serveThumb(env: Env, key: string): Promise<Response> {
  if (!/^[\w-]{10,40}$/.test(key)) return new Response('Not found', { status: 404 })
  const obj = await env.THUMBS.get(key)
  if (!obj) return new Response('Not found', { status: 404 })
  const headers = new Headers()
  obj.writeHttpMetadata(headers)
  headers.set('etag', obj.httpEtag)
  headers.set('Cache-Control', 'public, max-age=31536000, immutable')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(obj.body, { headers })
}
