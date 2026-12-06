// /llms.txt: everything an agent needs to use the API or MCP server.

export function llmsTxt(api: string, web: string): string {
  return `# Inspo Board

> Shared inspiration boards for video, photo and graphic references. Send a link
> and it is saved to a board with its title, thumbnail and type (video | photo |
> graphic | other). Friends share boards; every item records who added it and
> through which agent key.

Web app (people sign in here, make API keys, invite friends): ${web}
API base: ${api}/api
MCP server (Streamable HTTP): ${api}/mcp

## Auth

Every request needs an API key: \`Authorization: Bearer ib_...\`. The key acts
as one person: it sees and adds to the boards they belong to. Look for a key
in \`$INSPO_BOARD_KEY\` or \`~/.config/inspo-board/key\` first.

## Getting started without a key (connect yourself)

If you have no key, get one yourself. The person only clicks Approve:

1. Start:

       curl -s -X POST ${api}/api/connect -H "Content-Type: application/json" -d '{"name": "<your agent name, e.g. Claude on my laptop>"}'

   You get \`user_code\`, \`approve_url\` and \`device_code\`.
2. Tell the person: "Open <approve_url> and approve code <user_code>." (They
   sign in with their email if needed. No account yet? Signing in creates one.)
3. Poll every 3 seconds (up to 15 minutes):

       curl -s -X POST ${api}/api/connect/token -H "Content-Type: application/json" -d '{"device_code": "<device_code>"}'

   \`{"status": "pending"}\` means keep waiting. \`{"status": "approved", "key": "ib_..."}\`
   means done. 403 = they declined, 410 = expired (start again).
4. Save the key where you will find it next time, e.g.
   \`mkdir -p ~/.config/inspo-board && printf %s "ib_..." > ~/.config/inspo-board/key && chmod 600 ~/.config/inspo-board/key\`
   (or your own secret store). It is shown once.
5. \`GET ${api}/api/boards\` to see their boards. If they have none, create one
   (\`POST /api/boards {"name": "Inspiration"}\`) or ask what to call it.

MCP clients that support OAuth (Claude Code, Claude Desktop/claude.ai custom
connectors, Cursor, ChatGPT...) need no key at all: add the server URL
\`${api}/mcp\` and the app opens a browser to sign in and approve.

A person can also make a key by hand at ${web}/#/keys.

Skill file for agents that use skills (Claude Code etc.): ${api}/skill.md

## The one thing you usually need: save a link

    curl -X POST ${api}/api/items \\
      -H "Authorization: Bearer $INSPO_KEY" -H "Content-Type: application/json" \\
      -d '{"url": "https://vimeo.com/76979871", "board": "music-videos", "note": "the colour grade", "tags": ["grade", "night"]}'

- Only \`url\` is required. The server fetches the page (oEmbed/OpenGraph), so do
  not send a title unless the person gave you a better one.
- \`board\` is a board slug or name. If omitted and the person has exactly one
  board, that board is used; otherwise the error lists their boards.
- \`note\`: why it is inspiring, in the person's words, if they said.
- \`tags\`: short lowercase strings. \`type\` overrides the guess.
- Instagram, Behance and Dribbble block servers, so items from them may come
  back without a thumbnail (the response then has a \`hint\`). If you can see
  the page, send its og:image URL as \`image\` (on add, or PATCH later).
- Returns 201 \`{"item": {...}, "duplicate": false}\`. If the link is already on
  that board you get 200 with \`"duplicate": true\` and the existing item (new tags
  and note are merged in).
- Reply to the person with the item's title and board.

## Endpoints

GET    /api/me                         who the key belongs to
GET    /api/boards                     boards you can add to (slug, name, role, item_count)
POST   /api/boards                     {"name", "description"?} create a board (you own it)
GET    /api/boards/{board}             one board
PATCH  /api/boards/{board}             {"name"?, "description"?} (owners)
GET    /api/boards/{board}/items       ?q=&type=&tag=&limit=&before=
POST   /api/boards/{board}/items       same body as POST /api/items, board from the path
GET    /api/boards/{board}/tags        tags in use, with counts
GET    /api/items                      search all your boards: ?q=&board=&type=&tag=&limit=&before=
POST   /api/items                      {"url", "board"?, "note"?, "tags"?, "type"?, "title"?, "image"?}
GET    /api/items/{id}
PATCH  /api/items/{id}                 {"title"?, "note"?, "tags"? (replaces), "type"?, "board"? (moves), "image"?}
DELETE /api/items/{id}                 only when the person asks

Lists return newest first. When \`next_before\` is not null, pass it as
\`before\` to get the next page. Errors are \`{"error": "..."}\` with a 4xx status.

## MCP

Add a remote MCP server with URL \`${api}/mcp\`. With OAuth support, that is
all (sign in when the browser opens). Otherwise add the header
\`Authorization: Bearer ib_...\`. Tools: add_item, list_boards, create_board,
search_items, update_item, delete_item.

Claude Code (OAuth: run /mcp afterwards and choose Authenticate):

    claude mcp add --transport http inspo-board ${api}/mcp

Claude Code with a key instead:

    claude mcp add --transport http inspo-board ${api}/mcp --header "Authorization: Bearer ib_..."

JSON config (Cursor, Claude Desktop via mcp-remote, etc.):

    {"mcpServers": {"inspo-board": {"url": "${api}/mcp", "headers": {"Authorization": "Bearer ib_..."}}}}

## Item shape

{"id", "board": {"id", "slug", "name"}, "url", "title", "description",
 "thumbnail", "site", "author", "embed", "type", "note", "tags": [],
 "added_by": {"id", "name"}, "added_via": {"key_id", "key_name"} | null,
 "created_at", "updated_at"}
`
}

// SKILL.md (Agent Skills format) so an agent can install itself.
const SKILL = "---\nname: inspo-board\ndescription: Save inspiration links (videos, photos, graphics, any page) to the user's shared Inspo Board and search what's saved. Use when the user sends a link to keep as inspiration or reference (\"save this\", \"add to my board\", \"inspo\"), or asks what is on their boards.\n---\n\n# Inspo Board\n\nShared inspiration boards (WEB). Saving needs only the link: the server\nfetches the title and thumbnail and guesses the type.\n\n## 1. Find your key\n\nUse the first that exists:\n- the `INSPO_BOARD_KEY` environment variable\n- the file `~/.config/inspo-board/key`\n\nIf there is none, connect (once):\n\n```bash\ncurl -s -X POST API/api/connect -H \"Content-Type: application/json\" -d '{\"name\": \"<agent name + device>\"}'\n```\n\nTell the user: \"Open <approve_url> and approve code <user_code>.\" Then poll\nevery 3 seconds until `status` is `approved`:\n\n```bash\ncurl -s -X POST API/api/connect/token -H \"Content-Type: application/json\" -d '{\"device_code\": \"<device_code>\"}'\n```\n\nSave the returned key (shown once):\n\n```bash\nmkdir -p ~/.config/inspo-board && printf %s \"<key>\" > ~/.config/inspo-board/key && chmod 600 ~/.config/inspo-board/key\n```\n\n## 2. Save a link\n\n```bash\nKEY=\"${INSPO_BOARD_KEY:-$(cat ~/.config/inspo-board/key)}\"\ncurl -s -X POST API/api/items -H \"Authorization: Bearer $KEY\" -H \"Content-Type: application/json\" \\\n  -d '{\"url\": \"<link>\", \"board\": \"<board slug or name>\", \"note\": \"<why, if the user said>\", \"tags\": [\"<optional>\"]}'\n```\n\n- Only `url` is required. Omit `board` if the user has one board; otherwise\n  pick the closest match from `GET API/api/boards`, or ask.\n- `\"duplicate\": true` means it was already there (tags/note merged).\n- If the response has a `hint` about a missing thumbnail and you can see the\n  page, PATCH `API/api/items/<id>` with `{\"image\": \"<og:image URL>\"}`.\n- Reply briefly with the saved title and board.\n\n## 3. Other things\n\n- Search: `GET API/api/items?q=<text>&board=&type=video|photo|graphic|other&tag=`\n- Create a board: `POST API/api/boards {\"name\": \"...\"}`\n- Edit: `PATCH API/api/items/<id>` with title, note, tags, type, board, image\n- Delete only when asked: `DELETE API/api/items/<id>`\n- Inviting people and managing keys happen in the web app: WEB\n\nFull reference: API/llms.txt\n"

export const skillMd = (api: string, web: string) => SKILL.replaceAll('API', api).replaceAll('WEB', web)
