import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import * as Effect from 'effect/Effect'

// Users, keys, boards, members, invites and items.
export const Database = Cloudflare.D1.Database(
  'Database',
  Alchemy.Stack.useSync((stack) => ({
    name: stack.stage === 'prod' ? 'inspo-board' : undefined,
    migrations: './migrations',
  })),
)

// Cached thumbnails (remote ones from Instagram/TikTok expire).
export const Thumbs = Cloudflare.R2.Bucket(
  'Thumbs',
  Alchemy.Stack.useSync((stack) => ({
    name: stack.stage === 'prod' ? 'inspo-board-thumbs' : undefined,
  })),
)

// Custom domains (prod only) on the pottsshotts.com zone. The workers.dev URLs
// keep working too, so keys and MCP configs made before the move still work.
const ZONE_ID = 'be4024e516e183015105d2286358a38c' // pottsshotts.com
const WEB_HOST = 'board.pottsshotts.com'
const API_HOST = 'board-api.pottsshotts.com'

// Public API for agents: REST + MCP + /llms.txt, authenticated by API keys.
// Separate Worker because the web app sits behind Cloudflare Access.
export const Api = Cloudflare.Worker(
  'Api',
  Alchemy.Stack.useSync((stack) => ({
    name: stack.stage === 'prod' ? 'inspo-board-api' : undefined,
    main: './src/api.ts',
    compatibility: { date: '2025-09-24' },
    domain: stack.stage === 'prod' ? { name: API_HOST, zoneId: ZONE_ID } : undefined,
    env: { DB: Database, THUMBS: Thumbs, ...(stack.stage === 'prod' ? { WEB_URL: `https://${WEB_HOST}` } : {}) },
  })),
)

// Access organization (team) domain of this Cloudflare account. The Web Worker
// checks Access JWTs against its signing keys.
const ACCESS_TEAM_DOMAIN = 'https://autumn-bush-bef3.cloudflareaccess.com'

// Login wall for the web app: anyone can sign in with an emailed one-time
// code. It covers only the app (/app), its API (/api), MCP sign-in (/oauth)
// and invite links (/invite), so the homepage at / stays public. Declared on
// its own (not inline on the Worker) so its `aud` can be passed to the Worker
// for JWT checks; the Worker also rejects /api and /oauth without a valid JWT.
export const WebAccess = Cloudflare.Access.Application(
  'WebAccess',
  Alchemy.Stack.useSync((stack) => {
    const prod = stack.stage === 'prod'
    const protectedUris = prod
      ? [
          ...['/app', '/api', '/oauth', '/invite'].map((path) => `${WEB_HOST}${path}`),
          // The old workers.dev hostname stays fully behind the login.
          'inspo-board.ethanmpotts.workers.dev',
        ]
      : []
    return {
      type: 'self_hosted' as const,
      name: prod ? 'inspo-board-web' : undefined,
      domain: protectedUris[0],
      destinations: protectedUris.map((uri) => ({ type: 'public' as const, uri })),
      policies: [{ decision: 'allow' as const, include: ['everyone' as const] }],
      sessionDuration: '730h',
    }
  }),
)

// Web app. Anyone can sign in with an emailed one-time code (Access); the app
// only shows them boards they are members of.
export const Web = Cloudflare.Worker(
  'Web',
  Effect.gen(function* () {
    const stack = yield* Alchemy.Stack
    const api = yield* Api
    const access = yield* WebAccess
    return {
    name: stack.stage === 'prod' ? 'inspo-board' : undefined,
    main: './src/web.ts',
    compatibility: { date: '2025-09-24' },
    domain: stack.stage === 'prod' ? { name: WEB_HOST, zoneId: ZONE_ID } : undefined,
    assets: { directory: './public', runWorkerFirst: false },
    env: { DB: Database, THUMBS: Thumbs, API_URL: api.url.as<string>(), ACCESS_AUD: access.aud, ACCESS_TEAM_DOMAIN },
    }
  }),
)

// Cloudflare's Browser Integrity Check (on for the zone) rejects some agent
// HTTP clients, e.g. Python's urllib, with "error code: 1010". The API is for
// agents, so turn it off on the API hostname only. This owns the zone's
// configuration-rules phase, which had no rules before.
export const ApiConfigRules = Cloudflare.Ruleset.Ruleset('ApiConfigRules', {
  zone: { zoneId: ZONE_ID } as unknown as Cloudflare.Zone.Zone,
  phase: 'http_config_settings',
  name: 'inspo-board config rules',
  rules: [
    {
      description: 'inspo-board API: no browser integrity check for agents',
      expression: `http.host eq "${API_HOST}"`,
      action: 'set_config',
      actionParameters: { bic: false },
    },
  ],
})

export default Alchemy.Stack(
  'inspo-board',
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const database = yield* Database
    yield* Thumbs
    const api = yield* Api
    const web = yield* Web
    if ((yield* Alchemy.Stack).stage === 'prod') yield* ApiConfigRules
    return {
      databaseId: database.databaseId.as<string>(),
      web: web.url.as<string>(),
      api: api.url.as<string>(),
    }
  }),
)
