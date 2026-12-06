// Web Worker: the browser app. Cloudflare Access sits in front of it (anyone
// can sign in with an emailed code), and the Access email is the user's
// identity. Static files in ./public are served before this code runs.

import * as connect from './connect.ts'
import { type Actor, type Env as CoreEnv, serveThumb, upsertUser } from './core.ts'
import { errorResponse, handleApi, json } from './routes.ts'

export interface Env extends CoreEnv {
  API_URL: string
  ACCESS_AUD: string
  ACCESS_TEAM_DOMAIN: string
}

type AccessContext = { aud: string; getIdentity(): Promise<{ email?: string } | undefined> }

// Who signed in. Cloudflare Access admits a request only with a valid login
// and adds a signed JWT (Cf-Access-Jwt-Assertion) naming the user; we verify
// it ourselves. ctx.access is not always set: requests that reach the Worker
// through the static-asset router arrive without it.
async function accessEmail(request: Request, env: Env, ctx: ExecutionContext): Promise<{ email: string | null; reason: string }> {
  let reason = 'no-access-token'
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion')
  if (jwt) {
    try {
      const claims = await verifyAccessJwt(jwt, env)
      const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''
      if (email.includes('@')) return { email, reason: 'ok' }
      reason = 'access-token-without-email'
    } catch (err) {
      reason = `access-token-rejected: ${err instanceof Error ? err.message : String(err)}`
      console.warn(reason)
    }
  }
  const access = (ctx as unknown as { access?: AccessContext }).access
  if (!access) return { email: null, reason }
  const identity = await access.getIdentity().catch(() => undefined)
  const email = identity?.email?.trim().toLowerCase()
  return email && email.includes('@') ? { email, reason: 'ok' } : { email: null, reason }
}

interface Jwk extends JsonWebKey {
  kid: string
}
let certs: { keys: Jwk[]; at: number } | null = null

async function signingKey(env: Env, kid: string): Promise<CryptoKey> {
  const fresh = certs && Date.now() - certs.at < 3_600_000 && certs.keys.some((k) => k.kid === kid)
  if (!fresh) {
    const res = await fetch(`${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`)
    if (!res.ok) throw new Error(`certs ${res.status}`)
    certs = { keys: ((await res.json()) as { keys: Jwk[] }).keys, at: Date.now() }
  }
  const jwk = certs!.keys.find((k) => k.kid === kid)
  if (!jwk) throw new Error('unknown kid')
  return crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
}

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function verifyAccessJwt(jwt: string, env: Env): Promise<Record<string, unknown>> {
  const [h, p, sig] = jwt.split('.')
  if (!h || !p || !sig) throw new Error('malformed')
  const header = JSON.parse(new TextDecoder().decode(b64url(h))) as { alg?: string; kid?: string }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('bad header')
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', await signingKey(env, header.kid), b64url(sig), new TextEncoder().encode(`${h}.${p}`))
  if (!ok) throw new Error('bad signature')
  const claims = JSON.parse(new TextDecoder().decode(b64url(p))) as Record<string, unknown>
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!aud.includes(env.ACCESS_AUD)) throw new Error('wrong aud')
  if (claims.iss !== env.ACCESS_TEAM_DOMAIN) throw new Error('wrong iss')
  const now = Date.now() / 1000
  if (typeof claims.exp !== 'number' || claims.exp < now - 60) throw new Error('expired')
  if (typeof claims.nbf === 'number' && claims.nbf > now + 60) throw new Error('not yet valid')
  return claims
}

// CSRF guard for writes. Browsers send Origin on POSTs; some send "null",
// so Sec-Fetch-Site counts too.
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin')
  if (origin && origin !== 'null') return origin === new URL(request.url).origin
  return request.headers.get('Sec-Fetch-Site') === 'same-origin'
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const { pathname } = url
    try {
      if (pathname.startsWith('/thumbs/')) return serveThumb(env, pathname.slice(8))
      // Ends the Access session; the next visit asks for a new emailed code.
      if (pathname === '/logout') return Response.redirect(`${url.origin}/cdn-cgi/access/logout`, 303)

      // reason tells "no Access token" apart from a rejected token or one
      // without an email (service tokens).
      const { email, reason } = await accessEmail(request, env, ctx)
      if (!email) {
        return pathname.startsWith('/api/')
          ? json({ error: 'Not signed in', reason }, 401)
          : new Response('Sign-in required.', { status: 403 })
      }
      const user = await upsertUser(env, email)
      const actor = { user, keyId: null, keyName: null }

      // Invite links land here, then the app shows the invite.
      const invite = pathname.match(/^\/invite\/([\w]+)$/)
      if (invite) return Response.redirect(`${url.origin}/#/invite/${invite[1]}`, 302)

      if (pathname === '/oauth/authorize') return authorize(request, env, actor)

      if (pathname === '/api/config' && request.method === 'GET') {
        return json({ user, apiUrl: env.API_URL })
      }
      if (pathname.startsWith('/api/')) {
        if (request.method !== 'GET' && !sameOrigin(request)) return json({ error: 'Cross-origin request blocked' }, 403)
        return handleApi(request, env, actor, { session: true, origin: url.origin })
      }
      return new Response('Not found', { status: 404 })
    } catch (err) {
      return errorResponse(err)
    }
  },
}

// ---------- OAuth consent (MCP clients) ----------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

function page(title: string, inner: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} · Inspo Board</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/styles.css"></head><body><main><div class="invite-card">${inner}</div></main></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" } },
  )
}

async function authorize(request: Request, env: Env, actor: Actor): Promise<Response> {
  const source = request.method === 'POST' ? await request.formData() : new URL(request.url).searchParams
  const get = (k: string) => String(source.get(k) ?? '')
  const p: connect.AuthorizeParams = {
    client_id: get('client_id'),
    redirect_uri: get('redirect_uri'),
    code_challenge: get('code_challenge'),
    code_challenge_method: get('code_challenge_method'),
    response_type: get('response_type'),
    state: get('state'),
    scope: get('scope'),
  }
  let client: { id: string; name: string }
  try {
    client = await connect.checkAuthorize(env, p)
  } catch (err) {
    const msg = err instanceof connect.OAuthError ? err.message : 'Something went wrong'
    return page('Cannot connect', `<h1 class="display">Can't connect.</h1><p class="muted">${esc(msg)}</p>`, 400)
  }
  const fail = (error: string, description: string) =>
    Response.redirect(connect.redirectWith(p.redirect_uri, { error, error_description: description, state: p.state }), 302)
  if (p.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported')
  if (!p.code_challenge || p.code_challenge_method !== 'S256') return fail('invalid_request', 'PKCE with S256 is required')

  if (request.method === 'POST') {
    if (!sameOrigin(request)) return page('Blocked', '<h1 class="display">Blocked.</h1><p class="muted">Cross-site request.</p>', 403)
    if (get('decision') !== 'approve') return fail('access_denied', 'The user declined')
    const code = await connect.issueCode(env, actor, p, client.name, get('key_name').trim().slice(0, 60))
    return Response.redirect(connect.redirectWith(p.redirect_uri, { code, state: p.state }), 302)
  }

  const hidden = Object.entries(p)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join('')
  const target = (() => {
    try {
      const u = new URL(p.redirect_uri)
      return u.protocol.startsWith('http') ? u.host : u.protocol.replace(':', '')
    } catch {
      return ''
    }
  })()
  return page(
    'Connect an app',
    `<div class="eyebrow">Connect an app</div>
     <h1 class="display"><em>${esc(client.name)}</em> wants to use your boards</h1>
     <p class="muted">It will be able to add, edit, delete and search items on the boards you're a member of, and create boards, as ${esc(actor.user.name)} (${esc(actor.user.email)}). It gets its own key, which you can revoke any time under Agents &amp; keys.</p>
     <form method="post" action="/oauth/authorize" style="display:grid;gap:14px;text-align:left">${hidden}
       <label class="field">Key name<input class="input" name="key_name" value="${esc(client.name)}" maxlength="60"></label>
       <div class="row" style="display:flex;gap:8px;justify-content:center">
         <button class="btn ghost" name="decision" value="deny">Cancel</button>
         <button class="btn primary" name="decision" value="approve">Allow</button>
       </div>
     </form>
     <p class="faint" style="font-size:12px">You'll be sent back to ${esc(target)}.</p>`,
  )
}
