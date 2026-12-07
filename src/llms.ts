// /llms.txt: everything an agent needs to use the API or MCP server.

export function llmsTxt(api: string, web: string): string {
  return `# Inspo Board

> Shared inspiration boards for video, photo and graphic references. Send a link
> and it is saved to a board with its title, thumbnail and type (long-form |
> short-form | photo | graphic | post | other), optionally flagged as a trend.
> Friends share boards; every item records who added it and through which
> agent key. The board is a mosaic of thumbnails, so send one whenever you can.

Web app (people sign in here, make API keys, invite friends): ${web}/app/
Homepage (public): ${web}
API base: ${api}/api
MCP server (Streamable HTTP): ${api}/mcp

## Auth

Every request needs an API key: \`Authorization: Bearer ib_...\`. The key acts
as one person: it sees and adds to the boards they belong to. Look for a key
in \`$INSPO_BOARD_KEY\` or \`~/.config/inspo-board/key\` first.

Send a User-Agent header (curl and most libraries do). Cloudflare blocks
Python's default urllib one (\`Python-urllib/...\`) with \`error code: 1010\`
before the request reaches this API; set e.g. \`User-Agent: inspo-board-agent\`.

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

A person can also make a key by hand at ${web}/app/#/keys.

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
- \`tags\`: short lowercase keywords (subject, technique, mood), e.g.
  \`["golden-hour", "handheld", "split-toning"]\`. They power keyword search.
- \`type\`: overrides the guess. \`long-form\` (regular video), \`short-form\`
  (TikTok, Reels, Shorts), \`photo\`, \`graphic\` (design, illustration,
  typography), \`post\` (a social post: X, Threads, Instagram post, LinkedIn),
  \`other\`. \`"video"\` lets the server pick long or short.
- \`trend\`: \`true\` when it is a trend (a format, sound, edit style or meme
  going around). Any type can be a trend.
- \`image\`: the thumbnail. **If you are looking at the page in a browser
  (for example while researching ideas), always send one**: the page's
  og:image URL, or a screenshot of the post or media cropped to it, as
  \`"data:image/png;base64,..."\` (max 8 MB). Multipart uploads work too
  (\`-F url=... -F image=@shot.png\`). Instagram, TikTok, Behance and Dribbble
  block the server, so without your image they show no thumbnail; the
  response then has a \`hint\`, and you can PATCH \`image\` later.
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
GET    /api/boards/{board}/items       ?q=&type=&trend=&tag=&limit=&before=
POST   /api/boards/{board}/items       same body as POST /api/items, board from the path
GET    /api/boards/{board}/tags        tags in use, with counts
GET    /api/items                      keyword search across your boards: ?q=&board=&type=&trend=&tag=&limit=&before=
POST   /api/items                      {"url", "board"?, "note"?, "tags"?, "type"?, "trend"?, "title"?, "image"?}
GET    /api/items/{id}
PATCH  /api/items/{id}                 {"title"?, "note"?, "tags"? (replaces), "type"?, "trend"?, "board"? (moves), "image"?}
DELETE /api/items/{id}                 only when the person asks

Search: \`q\` matches every word against title, note, tags, description, site,
author, URL, who added it and the type. \`type\` also takes \`video\` (long- or
short-form) and \`trend\`. Lists return newest first. When \`next_before\` is not null, pass it as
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
 "thumbnail", "site", "author", "embed", "type", "trend", "note", "tags": [],
 "added_by": {"id", "name"}, "added_via": {"key_id", "key_name"} | null,
 "created_at", "updated_at"}
`
}

// SKILL.md (Agent Skills format) so an agent can install itself.
const SKILL = "---\nname: inspo-board\ndescription: Save inspiration links (videos, photos, graphics, any page) to the user's shared Inspo Board and search what's saved. Use when the user sends a link to keep as inspiration or reference (\"save this\", \"add to my board\", \"inspo\"), or asks what is on their boards.\n---\n\n# Inspo Board\n\nShared inspiration boards (WEB), shown as a mosaic of thumbnails. Saving\nneeds only the link: the server fetches the title and thumbnail and guesses\nthe type. When you are browsing (researching ideas, or the user shares what\nis on screen), also send a thumbnail so the mosaic has a picture.\n\nUse curl (or set a `User-Agent` header): Cloudflare blocks Python's default\nurllib User-Agent with `error code: 1010` before the request reaches the API.\n\n## 1. Find your key\n\nUse the first that exists:\n- the `INSPO_BOARD_KEY` environment variable\n- the file `~/.config/inspo-board/key`\n\nIf there is none, connect (once):\n\n```bash\ncurl -s -X POST API/api/connect -H \"Content-Type: application/json\" -d '{\"name\": \"<agent name + device>\"}'\n```\n\nTell the user: \"Open <approve_url> and approve code <user_code>.\" Then poll\nevery 3 seconds until `status` is `approved`:\n\n```bash\ncurl -s -X POST API/api/connect/token -H \"Content-Type: application/json\" -d '{\"device_code\": \"<device_code>\"}'\n```\n\nSave the returned key (shown once):\n\n```bash\nmkdir -p ~/.config/inspo-board && printf %s \"<key>\" > ~/.config/inspo-board/key && chmod 600 ~/.config/inspo-board/key\n```\n\n## 2. Save a link\n\n```bash\nKEY=\"${INSPO_BOARD_KEY:-$(cat ~/.config/inspo-board/key)}\"\ncurl -s -X POST API/api/items -H \"Authorization: Bearer $KEY\" -H \"Content-Type: application/json\" \\\n  -d '{\"url\": \"<link>\", \"board\": \"<board slug or name>\", \"note\": \"<why, if the user said>\", \"tags\": [\"<keywords>\"]}'\n```\n\nWith a screenshot you took in a browser (file upload):\n\n```bash\ncurl -s -X POST API/api/items -H \"Authorization: Bearer $KEY\" \\\n  -F url=\"<link>\" -F board=\"<board>\" -F tags=\"golden-hour,handheld\" -F image=@screenshot.png\n```\n\n- Only `url` is required. Omit `board` if the user has one board; otherwise\n  pick the closest match from `GET API/api/boards`, or ask.\n- `\"duplicate\": true` means it was already there (tags/note merged).\n- Thumbnail (`image`): if you can see the page, always send one: the\n  og:image URL, a `data:image/png;base64,...` screenshot cropped to the post\n  or media, or a file (`-F image=@shot.png`). Instagram, TikTok, Behance and\n  Dribbble block the server, so this is the only way they get a picture. If\n  the response has a `hint`, PATCH `API/api/items/<id>` with `{\"image\": ...}`.\n- `type`: `long-form` (regular video), `short-form` (TikTok/Reels/Shorts),\n  `photo`, `graphic`, `post` (social post), `other`; guessed if omitted.\n- `trend: true` for trends (formats, sounds, edit styles going around).\n- `tags`: a few lowercase keywords (subject, technique, mood); they power search.\n- Reply briefly with the saved title and board.\n\n## 3. Other things\n\n- Keyword search: `GET API/api/items?q=<words>&board=&type=long-form|short-form|video|photo|graphic|post|other|trend&tag=`\n- Create a board: `POST API/api/boards {\"name\": \"...\"}`\n- Edit: `PATCH API/api/items/<id>` with title, note, tags, type, trend, board, image\n- Delete only when asked: `DELETE API/api/items/<id>`\n- Inviting people and managing keys happen in the web app: WEB/app/\n\nFull reference: API/llms.txt\n"

export const skillMd = (api: string, web: string) => SKILL.replaceAll('API', api).replaceAll('WEB', web)
