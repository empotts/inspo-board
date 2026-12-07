// How agents get a key without a person copying one around:
//  - connect flow (any agent that can make HTTP calls): the agent asks for a
//    code, the person approves it in the web app, the agent collects a key.
//  - OAuth 2.1 (MCP clients): dynamic client registration + PKCE; the access
//    token is an ordinary API key.

import { createKey, HttpError, newId, randomToken, sha256, type Actor, type Env } from './core.ts'

const now = () => new Date().toISOString()
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString()
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

// The user only has to compare this code with what the agent shows them.
const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'
function userCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length])
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`
}

const keyFor = (env: Env, userId: string, name: string) =>
  createKey(env, { user: { id: userId, email: '', name: '', created_at: '' }, keyId: null, keyName: null }, name)

// ---------- connect flow ----------

const CONNECT_MINUTES = 15

export async function startConnect(env: Env, body: Record<string, unknown>, webUrl: string, apiUrl: string) {
  await env.DB.prepare('DELETE FROM connect_requests WHERE expires_at < ?').bind(now()).run()
  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM connect_requests WHERE status = 'pending'").first<{ n: number }>()
  if ((pending?.n ?? 0) > 500) throw new HttpError(429, 'Too many pending connection requests; try again in a few minutes')
  const name = str(body.name ?? body.agent_name, 60) || 'Agent'
  const deviceCode = randomToken(40)
  const code = userCode()
  await env.DB.prepare(
    'INSERT INTO connect_requests (id, device_hash, user_code, agent_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(newId(), await sha256(deviceCode), code, name, now(), minutes(CONNECT_MINUTES))
    .run()
  const approveUrl = `${webUrl}/app/#/connect/${code}`
  return {
    user_code: code,
    approve_url: approveUrl,
    device_code: deviceCode,
    expires_in: CONNECT_MINUTES * 60,
    interval: 3,
    poll: { method: 'POST', url: `${apiUrl}/api/connect/token`, body: { device_code: deviceCode } },
    next_step: `Ask the person to open ${approveUrl} and approve code ${code}. Then POST {"device_code": "..."} to ${apiUrl}/api/connect/token every 3 seconds until it returns your key. Save the key; it is shown once.`,
  }
}

export async function pollConnect(env: Env, body: Record<string, unknown>) {
  const deviceCode = str(body.device_code, 100)
  if (!deviceCode) throw new HttpError(400, 'device_code is required')
  const row = await env.DB.prepare('SELECT * FROM connect_requests WHERE device_hash = ?')
    .bind(await sha256(deviceCode))
    .first<{ id: string; status: string; user_id: string | null; key_name: string | null; agent_name: string; expires_at: string }>()
  if (!row || (row.expires_at < now() && row.status !== 'approved')) throw new HttpError(410, 'This request expired. Start again with POST /api/connect')
  if (row.status === 'pending') return { status: 'pending', message: 'Waiting for the person to approve.' }
  if (row.status === 'denied') throw new HttpError(403, 'The person declined this connection')
  if (row.status === 'claimed') throw new HttpError(410, 'The key for this request was already collected')
  // Claim exactly once, then mint the key.
  const res = await env.DB.prepare("UPDATE connect_requests SET status = 'claimed' WHERE id = ? AND status = 'approved'").bind(row.id).run()
  if (!res.meta.changes) throw new HttpError(410, 'The key for this request was already collected')
  const key = await keyFor(env, row.user_id!, row.key_name || row.agent_name)
  const user = await env.DB.prepare('SELECT name, email FROM users WHERE id = ?').bind(row.user_id).first<{ name: string; email: string }>()
  return {
    status: 'approved',
    key: key.key,
    key_name: key.name,
    user,
    message: 'Connected. Save this key (e.g. as INSPO_BOARD_KEY); it will not be shown again. Send it as "Authorization: Bearer <key>".',
  }
}

async function findPending(env: Env, code: string) {
  const row = await env.DB.prepare('SELECT * FROM connect_requests WHERE user_code = ?')
    .bind(code.trim().toUpperCase())
    .first<{ id: string; agent_name: string; status: string; expires_at: string; created_at: string }>()
  if (!row || row.expires_at < now()) throw new HttpError(404, 'No connection request with that code (it may have expired). Ask the agent to start again.')
  return row
}

export async function previewConnect(env: Env, code: string) {
  const row = await findPending(env, code)
  return { user_code: code.toUpperCase(), agent_name: row.agent_name, status: row.status, created_at: row.created_at }
}

export async function decideConnect(env: Env, actor: Actor, code: string, body: Record<string, unknown>) {
  const row = await findPending(env, code)
  if (row.status !== 'pending') throw new HttpError(409, `This request was already ${row.status}`)
  const approve = body.approve === true || body.approve === 'true'
  const keyName = str(body.name, 60) || row.agent_name
  await env.DB.prepare("UPDATE connect_requests SET status = ?, user_id = ?, key_name = ? WHERE id = ? AND status = 'pending'")
    .bind(approve ? 'approved' : 'denied', actor.user.id, keyName, row.id)
    .run()
  return { ok: true, status: approve ? 'approved' : 'denied' }
}

// ---------- OAuth ----------

export function protectedResourceMetadata(apiUrl: string) {
  return {
    resource: `${apiUrl}/mcp`,
    authorization_servers: [apiUrl],
    bearer_methods_supported: ['header'],
    scopes_supported: ['boards'],
    resource_name: 'Inspo Board',
    resource_documentation: `${apiUrl}/llms.txt`,
  }
}

export function authorizationServerMetadata(apiUrl: string, webUrl: string) {
  return {
    issuer: apiUrl,
    authorization_endpoint: `${webUrl}/oauth/authorize`,
    token_endpoint: `${apiUrl}/oauth/token`,
    registration_endpoint: `${apiUrl}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['boards'],
    service_documentation: `${apiUrl}/llms.txt`,
  }
}

function validRedirect(uri: string): boolean {
  try {
    const u = new URL(uri)
    if (u.hash) return false
    if (u.protocol === 'https:') return true
    if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
    // Native apps use private schemes (cursor://, vscode://...).
    return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !['javascript:', 'data:', 'file:', 'blob:', 'about:'].includes(u.protocol)
  } catch {
    return false
  }
}

export async function registerClient(env: Env, body: Record<string, unknown>) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === 'string') : []
  if (!uris.length || uris.length > 10 || !uris.every(validRedirect)) {
    throw new OAuthError(400, 'invalid_redirect_uri', 'redirect_uris must be https, http://localhost, or an app scheme')
  }
  const name = str(body.client_name, 60) || 'MCP client'
  const id = 'mcp_' + randomToken(24)
  await env.DB.prepare('INSERT INTO oauth_clients (id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, name, JSON.stringify(uris), now())
    .run()
  return {
    client_id: id,
    client_name: name,
    redirect_uris: uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code'],
    response_types: ['code'],
    client_id_issued_at: Math.floor(Date.now() / 1000),
  }
}

export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface AuthorizeParams {
  client_id: string
  redirect_uri: string
  code_challenge: string
  code_challenge_method: string
  response_type: string
  state: string
  scope: string
}

// Checks an authorize request. Throws OAuthError when the client or redirect
// URI is bad (those must not redirect); otherwise returns the client.
export async function checkAuthorize(env: Env, p: AuthorizeParams) {
  const client = await env.DB.prepare('SELECT * FROM oauth_clients WHERE id = ?')
    .bind(p.client_id)
    .first<{ id: string; name: string; redirect_uris: string }>()
  if (!client) throw new OAuthError(400, 'invalid_client', 'Unknown client. Re-add the MCP server in your app.')
  if (!(JSON.parse(client.redirect_uris) as string[]).includes(p.redirect_uri)) {
    throw new OAuthError(400, 'invalid_request', 'redirect_uri does not match the registered one')
  }
  return client
}

export function redirectWith(redirectUri: string, params: Record<string, string>): string {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v)
  return u.toString()
}

export async function issueCode(env: Env, actor: Actor, p: AuthorizeParams, clientName: string, keyName: string) {
  const code = randomToken(40)
  await env.DB.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').bind(now()).run()
  await env.DB.prepare(
    'INSERT INTO oauth_codes (hash, client_id, user_id, redirect_uri, challenge, key_name, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(await sha256(code), p.client_id, actor.user.id, p.redirect_uri, p.code_challenge, keyName || clientName, minutes(5))
    .run()
  return code
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function exchangeToken(env: Env, form: Record<string, string>) {
  if (form.grant_type !== 'authorization_code') throw new OAuthError(400, 'unsupported_grant_type', 'Only authorization_code is supported')
  const code = form.code ?? ''
  const row = await env.DB.prepare('SELECT * FROM oauth_codes WHERE hash = ?')
    .bind(await sha256(code))
    .first<{ hash: string; client_id: string; user_id: string; redirect_uri: string; challenge: string; key_name: string; expires_at: string }>()
  // Codes are single use: delete before checking anything else.
  if (row) await env.DB.prepare('DELETE FROM oauth_codes WHERE hash = ?').bind(row.hash).run()
  if (!row || row.expires_at < now()) throw new OAuthError(400, 'invalid_grant', 'Code is invalid or expired')
  if (form.client_id && form.client_id !== row.client_id) throw new OAuthError(400, 'invalid_grant', 'Code was issued to another client')
  if (form.redirect_uri && form.redirect_uri !== row.redirect_uri) throw new OAuthError(400, 'invalid_grant', 'redirect_uri mismatch')
  if (!form.code_verifier || (await s256(form.code_verifier)) !== row.challenge) throw new OAuthError(400, 'invalid_grant', 'PKCE verification failed')
  const key = await keyFor(env, row.user_id, row.key_name)
  return { access_token: key.key, token_type: 'Bearer', scope: 'boards' }
}
