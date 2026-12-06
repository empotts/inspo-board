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

// Public API for agents: REST + MCP + /llms.txt, authenticated by API keys.
// Separate Worker because the web app sits behind Cloudflare Access.
export const Api = Cloudflare.Worker(
  'Api',
  Alchemy.Stack.useSync((stack) => ({
    name: stack.stage === 'prod' ? 'inspo-board-api' : undefined,
    main: './src/api.ts',
    compatibility: { date: '2025-09-24' },
    env: { DB: Database, THUMBS: Thumbs },
  })),
)

// Access organization (team) domain of this Cloudflare account. The Web Worker
// checks Access JWTs against its signing keys.
const ACCESS_TEAM_DOMAIN = 'https://autumn-bush-bef3.cloudflareaccess.com'

// Login wall for the web app: anyone can sign in with an emailed one-time
// code. Declared on its own (not inline on the Worker) so its `aud` can be
// passed to the Worker for JWT checks.
export const WebAccess = Cloudflare.Access.Application(
  'WebAccess',
  Alchemy.Stack.useSync((stack) => ({
    type: 'self_hosted' as const,
    name: stack.stage === 'prod' ? 'inspo-board-web' : undefined,
    policies: [{ decision: 'allow' as const, include: ['everyone' as const] }],
    sessionDuration: '730h',
  })),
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
    assets: { directory: './public', runWorkerFirst: false },
    env: { DB: Database, THUMBS: Thumbs, API_URL: api.url.as<string>(), ACCESS_AUD: access.aud, ACCESS_TEAM_DOMAIN },
    access: WebAccess,
    dev: { access: { aud: 'dev', identity: { email: 'ethanmpotts@gmail.com' } } },
    }
  }),
)

export default Alchemy.Stack(
  'inspo-board',
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const database = yield* Database
    yield* Thumbs
    const api = yield* Api
    const web = yield* Web
    return {
      databaseId: database.databaseId.as<string>(),
      web: web.url.as<string>(),
      api: api.url.as<string>(),
    }
  }),
)
