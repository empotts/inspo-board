// Local dev: both Workers in Miniflare (workerd) with a shared local D1 and R2.
//   web  http://localhost:8787  (static files from ./public + the Web Worker)
//   api  http://localhost:8788  (the API Worker: /api, /mcp, /llms.txt)
// Production puts Cloudflare Access in front of the web app; here the
// signed-in email comes from a cookie. Switch user at /dev/login?email=...
import { createServer } from 'node:http'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

const ROOT = new URL('..', import.meta.url).pathname
const WEB_PORT = 8787
const API_PORT = 8788
const DEFAULT_EMAIL = process.env.DEV_EMAIL || 'you@example.com'

// Simulates the ctx.access that Cloudflare Access gives the Web Worker.
const WEB_ENTRY = `
import worker from './src/web.ts'
export default {
  fetch(request, env, ctx) {
    const email = request.headers.get('X-Dev-Access-Email')
    const access = email ? { aud: 'dev', getIdentity: async () => ({ email }) } : undefined
    return worker.fetch(request, env, { waitUntil: (p) => ctx.waitUntil(p), passThroughOnException: () => {}, access })
  },
}`

const bundle = async (contents) =>
  (await build({ stdin: { contents, resolveDir: ROOT, loader: 'ts' }, bundle: true, format: 'esm', write: false, platform: 'neutral', target: 'es2022' }))
    .outputFiles[0].text

const shared = { modules: true, compatibilityDate: '2025-09-24', d1Databases: { DB: 'inspo-db' }, r2Buckets: { THUMBS: 'inspo-thumbs' } }
const mf = new Miniflare({
  d1Persist: join(ROOT, '.dev-data/d1'),
  r2Persist: join(ROOT, '.dev-data/r2'),
  workers: [
    { name: 'web', script: await bundle(WEB_ENTRY), bindings: { API_URL: `http://localhost:${API_PORT}` }, ...shared },
    { name: 'api', script: await bundle(`export { default } from './src/api.ts'`), bindings: { WEB_URL: `http://localhost:${WEB_PORT}` }, ...shared },
  ],
})

// Apply migrations once (tracked in a d1_migrations table, like D1 does).
const db = await mf.getD1Database('DB', 'web')
await db.prepare('CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY, applied_at TEXT)').run()
for (const file of readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) {
  if (await db.prepare('SELECT 1 FROM d1_migrations WHERE name = ?').bind(file).first()) continue
  const sql = readFileSync(join(ROOT, 'migrations', file), 'utf8').replace(/--.*$/gm, '')
  for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run()
  await db.prepare('INSERT INTO d1_migrations VALUES (?, ?)').bind(file, new Date().toISOString()).run()
  console.log('applied', file)
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }

async function toRequest(req, port, extraHeaders = {}) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && k.toLowerCase() !== 'x-dev-access-email') headers.set(k, v)
  for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v)
  // Miniflare's fetcher wants (url, init), not a Node Request.
  return [
    `http://localhost:${port}${req.url}`,
    { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks), redirect: 'manual' },
  ]
}

async function send(res, response) {
  const headers = {}
  response.headers.forEach((v, k) => (headers[k] = v))
  res.writeHead(response.status, headers)
  res.end(Buffer.from(await response.arrayBuffer()))
}

const cookieEmail = (req) => /(?:^|;\s*)dev_email=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${WEB_PORT}`)
    if (url.pathname === '/dev/login') {
      const email = url.searchParams.get('email') || DEFAULT_EMAIL
      res.writeHead(302, { 'Set-Cookie': `dev_email=${encodeURIComponent(email)}; Path=/; SameSite=Lax`, Location: '/app/' })
      return res.end()
    }
    // Static assets first, like runWorkerFirst: false.
    // Like Cloudflare's asset handling: /dir/ serves dir/index.html, /dir redirects to /dir/.
    const pub = join(ROOT, 'public')
    let file = join(pub, normalize(url.pathname))
    if (file.startsWith(pub) && statSync(file, { throwIfNoEntry: false })?.isDirectory()) {
      if (!url.pathname.endsWith('/')) {
        res.writeHead(307, { Location: `${url.pathname}/${url.search}` })
        return res.end()
      }
      file = join(file, 'index.html')
    }
    if (file.startsWith(pub) && statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
      return res.end(readFileSync(file))
    }
    const email = decodeURIComponent(cookieEmail(req) ?? DEFAULT_EMAIL)
    const web = await mf.getWorker('web')
    await send(res, await web.fetch(...(await toRequest(req, WEB_PORT, { 'X-Dev-Access-Email': email }))))
  } catch (err) {
    console.error(err)
    res.writeHead(500).end(String(err))
  }
}).listen(WEB_PORT, () => console.log(`web  http://localhost:${WEB_PORT}  (switch user: /dev/login?email=friend@example.com)`))

createServer(async (req, res) => {
  try {
    const api = await mf.getWorker('api')
    await send(res, await api.fetch(...(await toRequest(req, API_PORT))))
  } catch (err) {
    console.error(err)
    res.writeHead(500).end(String(err))
  }
}).listen(API_PORT, () => console.log(`api  http://localhost:${API_PORT}`))
