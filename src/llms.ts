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

Every request needs an API key: \`Authorization: Bearer ib_...\`.
A person makes a key at ${web}/#/keys (one key per agent; keys can be revoked).
The key acts as that person: it sees and adds to the boards they belong to.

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

Add a remote MCP server with URL \`${api}/mcp\` and header
\`Authorization: Bearer ib_...\`. Tools: add_item, list_boards, create_board,
search_items, update_item, delete_item.

Claude Code:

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
