// The JSON API under /api, served by both Workers. On the API Worker the actor
// comes from a bearer key; on the Web Worker from the Cloudflare Access login.
// Key, invite and member management need a browser session.

import * as connect from './connect.ts'
import * as core from './core.ts'
import type { Actor, Env } from './core.ts'
import { HttpError } from './core.ts'

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  })

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return json({ error: err.message, ...err.extra }, err.status)
  console.error(err)
  return json({ error: 'Internal error' }, 500)
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get('content-type') ?? ''
  if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
    return Object.fromEntries(await request.formData()) as Record<string, unknown>
  }
  const text = await request.text()
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}
  throw new HttpError(400, 'Body must be a JSON object')
}

export function absolutize<T extends { cover: string | null }>(board: T, origin: string): T {
  return { ...board, cover: board.cover?.startsWith('/') ? origin + board.cover : board.cover }
}

export async function handleApi(
  request: Request,
  env: Env,
  actor: Actor,
  opts: { session: boolean; origin: string },
): Promise<Response> {
  const url = new URL(request.url)
  const method = request.method
  const parts = url.pathname.replace(/\/+$/, '').split('/').slice(2).map(decodeURIComponent) // after /api
  const [a, b, c, d] = parts
  const origin = opts.origin
  const sessionOnly = () => {
    if (!opts.session) throw new HttpError(403, 'Sign in to the web app to do this; API keys cannot manage keys, invites or members')
  }

  try {
    // /api/me
    if (a === 'me' && !b) {
      if (method === 'GET') {
        return json({ user: actor.user, key: actor.keyId ? { id: actor.keyId, name: actor.keyName } : null })
      }
      if (method === 'PATCH') {
        sessionOnly()
        return json({ user: await core.renameUser(env, actor, (await body(request)).name) })
      }
    }

    // /api/keys
    if (a === 'keys') {
      sessionOnly()
      if (!b && method === 'GET') return json({ keys: await core.listKeys(env, actor) })
      if (!b && method === 'POST') return json(await core.createKey(env, actor, (await body(request)).name), 201)
      if (b && !c && method === 'DELETE') return json(await core.revokeKey(env, actor, b))
    }

    // /api/boards
    if (a === 'boards') {
      if (!b && method === 'GET') {
        return json({ boards: (await core.listBoards(env, actor)).map((x) => absolutize(x, origin)) })
      }
      if (!b && method === 'POST') return json({ board: absolutize(await core.createBoard(env, actor, await body(request)), origin) }, 201)
      if (b && !c) {
        if (method === 'GET') return json({ board: absolutize(await core.resolveBoard(env, actor, b), origin) })
        if (method === 'PATCH') return json({ board: absolutize(await core.updateBoard(env, actor, b, await body(request)), origin) })
        if (method === 'DELETE') {
          sessionOnly()
          return json(await core.deleteBoard(env, actor, b))
        }
      }
      if (b && c === 'items' && !d) {
        if (method === 'GET') {
          const q = url.searchParams
          const res = await core.listItems(env, actor, { board: b, q: q.get('q'), type: q.get('type'), trend: q.get('trend'), tag: q.get('tag'), limit: q.get('limit'), before: q.get('before') }, origin)
          return json({ ...res, board: res.board && absolutize(res.board, origin) })
        }
        if (method === 'POST') return addItem(env, actor, { ...(await body(request)), board: b }, origin)
      }
      if (b && c === 'tags' && !d && method === 'GET') return json({ tags: await core.boardTags(env, actor, b) })
      if (b && c === 'members') {
        if (!d && method === 'GET') return json(await core.listMembers(env, actor, b))
        if (d && method === 'PATCH') {
          sessionOnly()
          return json(await core.setMemberRole(env, actor, b, d, (await body(request)).role))
        }
        if (d && method === 'DELETE') {
          sessionOnly()
          return json(await core.removeMember(env, actor, b, d))
        }
      }
      if (b && c === 'invites') {
        sessionOnly()
        if (!d && method === 'POST') {
          const invite = await core.createInvite(env, actor, b, (await body(request)).role)
          return json({ ...invite, url: `${origin}/invite/${invite.token}` }, 201)
        }
        if (d && method === 'DELETE') return json(await core.revokeInvite(env, actor, b, d))
      }
    }

    // /api/items
    if (a === 'items') {
      if (!b && method === 'GET') {
        const q = url.searchParams
        const res = await core.listItems(env, actor, { board: q.get('board'), q: q.get('q'), type: q.get('type'), trend: q.get('trend'), tag: q.get('tag'), limit: q.get('limit'), before: q.get('before') }, origin)
        return json({ ...res, board: res.board && absolutize(res.board, origin) })
      }
      if (!b && method === 'POST') return addItem(env, actor, await body(request), origin)
      if (b && !c) {
        if (method === 'GET') return json({ item: await core.getItem(env, actor, b, origin) })
        if (method === 'PATCH') return json({ item: await core.updateItem(env, actor, b, await body(request), origin) })
        if (method === 'DELETE') return json(await core.deleteItem(env, actor, b))
      }
    }

    // /api/connect/:code (a person approving an agent, browser only)
    if (a === 'connect' && b && b !== 'token' && !c) {
      sessionOnly()
      if (method === 'GET') return json(await connect.previewConnect(env, b))
      if (method === 'POST') return json(await connect.decideConnect(env, actor, b, await body(request)))
    }

    // /api/invites/:token (preview and accept, browser only)
    if (a === 'invites' && b && !c) {
      sessionOnly()
      if (method === 'GET') return json(await core.previewInvite(env, actor, b))
      if (method === 'POST') return json(await core.acceptInvite(env, actor, b))
    }

    return json({ error: `No route for ${method} ${url.pathname}. See /llms.txt` }, 404)
  } catch (err) {
    return errorResponse(err)
  }
}

async function addItem(env: Env, actor: Actor, input: core.AddItemInput, origin: string) {
  const res = await core.addItem(env, actor, input, origin)
  return json(res, res.duplicate ? 200 : 201)
}
