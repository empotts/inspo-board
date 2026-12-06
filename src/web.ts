// Web Worker: the browser app. Cloudflare Access sits in front of it (anyone
// can sign in with an emailed code), and the Access email is the user's
// identity. Static files in ./public are served before this code runs.

import { type Env as CoreEnv, serveThumb, upsertUser } from './core.ts'
import { errorResponse, handleApi, json } from './routes.ts'

export interface Env extends CoreEnv {
  API_URL: string
}

type AccessContext = { aud: string; getIdentity(): Promise<{ email?: string } | undefined> }

async function accessEmail(ctx: ExecutionContext): Promise<string | null> {
  // ctx.access only exists on requests that passed the Access login.
  const access = (ctx as unknown as { access?: AccessContext }).access
  if (!access) return null
  const identity = await access.getIdentity().catch(() => undefined)
  const email = identity?.email?.trim().toLowerCase()
  return email && email.includes('@') ? email : null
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

      const email = await accessEmail(ctx)
      if (!email) {
        return pathname.startsWith('/api/')
          ? json({ error: 'Not signed in' }, 401)
          : new Response('Sign-in required.', { status: 403 })
      }
      const user = await upsertUser(env, email)
      const actor = { user, keyId: null, keyName: null }

      // Invite links land here, then the app shows the invite.
      const invite = pathname.match(/^\/invite\/([\w]+)$/)
      if (invite) return Response.redirect(`${url.origin}/#/invite/${invite[1]}`, 302)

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
