// API Worker: public, key-authenticated. Serves the REST API, the MCP server,
// /llms.txt and cached thumbnails. People never sign in here.

import { actorFromKey, type Env as CoreEnv, serveThumb } from './core.ts'
import { llmsTxt } from './llms.ts'
import { handleMcp } from './mcp.ts'
import { errorResponse, handleApi, json } from './routes.ts'

export interface Env extends CoreEnv {
  // Optional override; by default the web app is this Worker's hostname
  // without "-api" (inspo-board-api.x.workers.dev -> inspo-board.x.workers.dev).
  WEB_URL?: string
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-API-Key, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
}

const webUrl = (env: Env, origin: string) => env.WEB_URL || origin.replace(/:\/\/([^.]+)-api\./, '://$1.')

function withCors(res: Response): Response {
  const out = new Response(res.body, res)
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v)
  return out
}

function keyFrom(request: Request): string | null {
  const auth = request.headers.get('Authorization')
  const m = auth?.match(/^Bearer\s+(\S+)$/i)
  return m?.[1] ?? request.headers.get('X-API-Key')
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const { pathname } = url
  const origin = url.origin

  if (request.method === 'OPTIONS') return new Response(null, { status: 204 })

  if (pathname === '/llms.txt' || pathname === '/') {
    return new Response(llmsTxt(origin, webUrl(env, origin)), {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
    })
  }
  if (pathname.startsWith('/thumbs/')) return serveThumb(env, pathname.slice(8))

  const isApi = pathname === '/api' || pathname.startsWith('/api/')
  const isMcp = pathname === '/mcp' || pathname === '/mcp/'
  if (!isApi && !isMcp) return json({ error: 'Not found. See /llms.txt' }, 404)

  const key = keyFrom(request)
  const actor = key ? await actorFromKey(env, key) : null
  if (!actor) {
    return json(
      { error: key ? 'Invalid or revoked API key' : `Missing API key. Make one at ${webUrl(env, origin)}/#/keys and send "Authorization: Bearer ib_..."` },
      401,
      { 'WWW-Authenticate': 'Bearer realm="inspo-board"' },
    )
  }
  if (isMcp) return handleMcp(request, env, actor, origin)
  return handleApi(request, env, actor, { session: false, origin })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return withCors(await route(request, env))
    } catch (err) {
      return withCors(errorResponse(err))
    }
  },
}
