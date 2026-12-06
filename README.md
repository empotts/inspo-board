# inspo-board

Shared inspiration boards for video, photo and graphic references. Multi-user, and agent-friendly: send an agent a link and it adds it to a board.

Stack: Cloudflare Workers + D1 + R2, deployed with Alchemy.

## How it fits together

Two Workers share one D1 database and one R2 bucket:

- **Web** (`src/web.ts`, static UI in `public/`): the browser app. Cloudflare Access sits in front of it and lets anyone sign in with an emailed one-time code; the Access email is the user's identity. People only see boards they are members of.
- **Api** (`src/api.ts`): public, authenticated by API keys. Serves the REST API (`/api/*`), the MCP server (`/mcp`, stateless Streamable HTTP), `/llms.txt`, and cached thumbnails. It is separate because the web app is behind Access.

Other files:

- `src/core.ts`: data access and permission checks (boards, members, invites, keys, items)
- `src/routes.ts`: the `/api` router used by both Workers (key, invite and member management need a browser session)
- `src/mcp.ts`: MCP tools `add_item`, `list_boards`, `create_board`, `search_items`, `update_item`, `delete_item`
- `src/meta.ts`: oEmbed/OpenGraph metadata, embeds and type guessing
- `migrations/`: D1 schema

API keys (`ib_...`) and invite tokens are stored as SHA-256 hashes. Thumbnails are copied to R2 when an item is added, since Instagram and TikTok image URLs expire.

## Use

- Sign in at the web URL, create a board, then **Agents & keys** to make a key per agent. That page has ready-to-paste agent instructions and MCP config.
- Invite friends from a board's **Invite** button (14-day link). They join as editors.
- Agents: see `<api>/llms.txt`.

## Develop and deploy

    pnpm install
    pnpm dev          # web http://localhost:8787, api http://localhost:8788 (Miniflare, local D1/R2 in .dev-data)
                      # switch user locally: http://localhost:8787/dev/login?email=friend@example.com
    pnpm typecheck
    /home/ethan/OpenBot/Shared/scripts/with-cf-login.sh pnpm exec alchemy plan --stage prod --env-file .env.production
    /home/ethan/OpenBot/Shared/scripts/with-cf-login.sh pnpm exec alchemy deploy --stage prod --env-file .env.production --yes
