// Remote MCP server at /mcp: stateless Streamable HTTP. Each POST carries one
// JSON-RPC message (or a batch) and gets a JSON reply; there are no sessions
// or server-initiated messages, so GET is not offered.

import * as core from './core.ts'
import type { Actor, Env } from './core.ts'
import { HttpError } from './core.ts'
import { absolutize } from './routes.ts'

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const TYPE_ENUM = ['long-form', 'short-form', 'photo', 'graphic', 'post', 'other']
const IMAGE_DESC =
  'Thumbnail. If you are looking at the page in a browser, always send one: the og:image URL, or a screenshot of the post/media as a data:image/png;base64,... URL (max 8 MB). Needed for Instagram, TikTok, Behance and Dribbble, which block the server.'

const TOOLS = [
  {
    name: 'add_item',
    title: 'Add a link to a board',
    description:
      'Save a link (YouTube, Vimeo, TikTok, Instagram, Pinterest, Behance, Dribbble, an image, any page) to an inspiration board. ' +
      'The server fetches the title and thumbnail and guesses the type (long-form or short-form video, photo, graphic, post, other), so only url is required. ' +
      'If you found the link while browsing, also send image (og:image URL or a screenshot) so the board shows a thumbnail. ' +
      'board may be omitted when the user has a single board. Adding a link already on the board returns the existing item.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The link to save' },
        board: { type: 'string', description: 'Board slug or name (see list_boards)' },
        note: { type: 'string', description: 'Why it is inspiring: what to take from it (lighting, edit, colour, framing...)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Short lowercase tags, e.g. ["golden-hour", "handheld"]' },
        type: { type: 'string', enum: TYPE_ENUM, description: 'Override the guessed type. long-form = regular video, short-form = TikTok/Reels/Shorts, post = social post' },
        trend: { type: 'boolean', description: 'Mark as a trend (a format, sound, edit style or meme going around)' },
        image: { type: 'string', description: IMAGE_DESC },
        title: { type: 'string', description: 'Only if better than the page title' },
      },
      required: ['url'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'list_boards',
    title: 'List boards',
    description: 'List the boards you can add to, with slug, name, description, your role and item count.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'create_board',
    title: 'Create a board',
    description: 'Create a new board; you become its owner. Invite people from the web app.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Board name, e.g. "Music video refs"' },
        description: { type: 'string' },
      },
      required: ['name'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    name: 'search_items',
    title: 'Search saved items',
    description:
      'Search saved items across your boards (or one board) by text in the title, note, tags, site, author or URL. ' +
      'Omit query to list the newest items.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        board: { type: 'string', description: 'Limit to one board (slug or name)' },
        type: { type: 'string', enum: [...TYPE_ENUM, 'video', 'trend'], description: 'video = long-form or short-form; trend = items flagged as trends' },
        tag: { type: 'string' },
        limit: { type: 'number', description: 'Max results (default 20, max 100)' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'update_item',
    title: 'Edit an item',
    description: 'Change the title, note, tags (replaces them), type, trend flag, board or thumbnail of a saved item.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        note: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        type: { type: 'string', enum: TYPE_ENUM },
        board: { type: 'string', description: 'Move to this board' },
        trend: { type: 'boolean' },
        image: { type: 'string', description: IMAGE_DESC },
      },
      required: ['id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'delete_item',
    title: 'Delete an item',
    description: 'Remove a saved item from its board. Only do this when the user asks.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  },
]

interface RpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

type Args = Record<string, unknown>

// Trimmed item for tool output: agents don't need every column.
function brief(item: core.Item) {
  return {
    id: item.id,
    board: item.board.slug,
    url: item.url,
    title: item.title,
    type: item.type,
    trend: item.trend || undefined,
    site: item.site,
    author: item.author || undefined,
    note: item.note || undefined,
    tags: item.tags,
    thumbnail: item.thumbnail,
    added_by: item.added_by.name,
    created_at: item.created_at,
  }
}

async function callTool(env: Env, actor: Actor, origin: string, name: string, args: Args): Promise<unknown> {
  switch (name) {
    case 'add_item': {
      const { item, duplicate, ...rest } = await core.addItem(env, actor, args, origin)
      return { duplicate, item: brief(item), ...rest }
    }
    case 'list_boards': {
      const boards = await core.listBoards(env, actor)
      return {
        boards: boards.map((b) => {
          const x = absolutize(b, origin)
          return { slug: x.slug, name: x.name, description: x.description || undefined, role: x.role, items: x.item_count, members: x.member_count }
        }),
      }
    }
    case 'create_board': {
      const b = await core.createBoard(env, actor, args)
      return { board: { slug: b.slug, name: b.name, description: b.description, role: b.role } }
    }
    case 'search_items': {
      const res = await core.listItems(
        env,
        actor,
        {
          q: typeof args.query === 'string' ? args.query : null,
          board: typeof args.board === 'string' ? args.board : null,
          type: typeof args.type === 'string' ? args.type : null,
          tag: typeof args.tag === 'string' ? args.tag : null,
          limit: Math.min(Number(args.limit) || 20, 100),
        },
        origin,
      )
      return { count: res.items.length, more: !!res.next_before, items: res.items.map(brief) }
    }
    case 'update_item': {
      const id = typeof args.id === 'string' ? args.id : ''
      return { item: brief(await core.updateItem(env, actor, id, args, origin)) }
    }
    case 'delete_item':
      return core.deleteItem(env, actor, typeof args.id === 'string' ? args.id : '')
    default:
      throw new RpcError(-32602, `Unknown tool: ${name}`)
  }
}

class RpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message)
  }
}

async function handleMessage(env: Env, actor: Actor, origin: string, msg: RpcMessage): Promise<object | null> {
  const isNotification = msg.id === undefined
  try {
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') throw new RpcError(-32600, 'Invalid request')
    let result: unknown
    switch (msg.method) {
      case 'initialize': {
        const wanted = String(msg.params?.protocolVersion ?? '')
        result = {
          protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'inspo-board', title: 'Inspo Board', version: '1.0.0' },
          instructions:
            `Shared inspiration boards for video, photo and graphic references. You are acting as ${actor.user.name}` +
            `${actor.keyName ? ` (key "${actor.keyName}")` : ''}. When the user sends a link to save, call add_item with the url ` +
            '(plus board, and a short note or tags if they said why it is interesting). Call list_boards if unsure which board.',
        }
        break
      }
      case 'ping':
        result = {}
        break
      case 'tools/list':
        result = { tools: TOOLS }
        break
      case 'tools/call': {
        const name = String(msg.params?.name ?? '')
        const args = (msg.params?.arguments ?? {}) as Args
        try {
          const out = await callTool(env, actor, origin, name, args)
          result = { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out }
        } catch (err) {
          if (err instanceof RpcError) throw err
          const message = err instanceof HttpError ? err.message : 'Internal error'
          if (!(err instanceof HttpError)) console.error(err)
          const extra = err instanceof HttpError && Object.keys(err.extra).length ? `\n${JSON.stringify(err.extra)}` : ''
          result = { content: [{ type: 'text', text: message + extra }], isError: true }
        }
        break
      }
      case 'resources/list':
        result = { resources: [] }
        break
      case 'prompts/list':
        result = { prompts: [] }
        break
      default:
        if (msg.method.startsWith('notifications/')) return null
        throw new RpcError(-32601, `Method not found: ${msg.method}`)
    }
    return isNotification ? null : { jsonrpc: '2.0', id: msg.id, result }
  } catch (err) {
    if (isNotification) return null
    const code = err instanceof RpcError ? err.code : -32603
    return { jsonrpc: '2.0', id: msg.id ?? null, error: { code, message: err instanceof Error ? err.message : 'Internal error' } }
  }
}

export async function handleMcp(request: Request, env: Env, actor: Actor, origin: string): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('This MCP endpoint is stateless: POST JSON-RPC messages to it.', { status: 405, headers: { Allow: 'POST' } })
  }
  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 })
  }
  const batch = Array.isArray(payload)
  const messages = (batch ? payload : [payload]) as RpcMessage[]
  const replies = (await Promise.all(messages.map((m) => handleMessage(env, actor, origin, m)))).filter((r) => r !== null)
  if (!replies.length) return new Response(null, { status: 202 })
  return Response.json(batch ? replies : replies[0], { headers: { 'Cache-Control': 'no-store' } })
}
