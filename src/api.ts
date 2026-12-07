// API Worker: public, key-authenticated. Serves the REST API, the MCP server,
// /llms.txt and cached thumbnails. People never sign in here.

import * as connect from './connect.ts'
import { actorFromKey, type Env as CoreEnv, HttpError, serveThumb } from './core.ts'
import { llmsTxt, skillMd } from './llms.ts'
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

// JSON or form-encoded body as a flat object (OAuth token requests are forms).
async function readBody(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get('content-type') ?? ''
  if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
    return Object.fromEntries([...(await request.formData()).entries()].map(([k, v]) => [k, String(v)]))
  }
  const text = await request.text()
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}
  throw new HttpError(400, 'Body must be a JSON object')
}

const text = (body: string, type = 'text/plain; charset=utf-8') =>
  new Response(body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=300' } })

const oauthError = (err: connect.OAuthError) => json({ error: err.code, error_description: err.message }, err.status)

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const { pathname } = url
  const origin = url.origin
  const web = webUrl(env, origin)
  const method = request.method

  if (method === 'OPTIONS') return new Response(null, { status: 204 })

  if (pathname === '/llms.txt' || pathname === '/') return text(llmsTxt(origin, web))
  if (pathname === '/skill.md' || pathname === '/SKILL.md') return text(skillMd(origin, web), 'text/markdown; charset=utf-8')
  if (pathname.startsWith('/thumbs/')) return serveThumb(env, pathname.slice(8))

  // Agents connecting themselves (no key yet).
  if (pathname === '/api/connect' && method === 'POST') return json(await connect.startConnect(env, await readBody(request), web, origin), 201)
  if (pathname === '/api/connect/token' && method === 'POST') return json(await connect.pollConnect(env, await readBody(request)))

  // OAuth for MCP clients.
  if (pathname.startsWith('/.well-known/oauth-protected-resource')) return json(connect.protectedResourceMetadata(origin))
  if (pathname.startsWith('/.well-known/oauth-authorization-server') || pathname.startsWith('/.well-known/openid-configuration')) {
    return json(connect.authorizationServerMetadata(origin, web))
  }
  if (pathname === '/oauth/register' && method === 'POST') {
    try {
      return json(await connect.registerClient(env, await readBody(request)), 201)
    } catch (err) {
      if (err instanceof connect.OAuthError) return oauthError(err)
      throw err
    }
  }
  if (pathname === '/oauth/token' && method === 'POST') {
    try {
      return json(await connect.exchangeToken(env, (await readBody(request)) as Record<string, string>))
    } catch (err) {
      if (err instanceof connect.OAuthError) return oauthError(err)
      throw err
    }
  }

  const isApi = pathname === '/api' || pathname.startsWith('/api/')
  const isMcp = pathname === '/mcp' || pathname === '/mcp/'
  if (!isApi && !isMcp) return json({ error: 'Not found. See /llms.txt' }, 404)

  const key = keyFrom(request)
  const actor = key ? await actorFromKey(env, key) : null
  if (!actor) {
    return json(
      {
        error: key ? 'Invalid or revoked API key' : 'Missing API key. Send "Authorization: Bearer ib_..."',
        get_a_key: `POST ${origin}/api/connect {"name": "<your agent name>"} and have the person approve the link it returns (or they can make one at ${web}/app/#/keys). Docs: ${origin}/llms.txt`,
      },
      401,
      { 'WWW-Authenticate': `Bearer realm="inspo-board", resource_metadata="${origin}/.well-known/oauth-protected-resource"` },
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
