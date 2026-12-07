# inspo-board

Shared inspiration boards for video, photo and graphic references. Multi-user, and agent-friendly: send an agent a link and it adds it to a board.

Stack: Cloudflare Workers + D1 + R2, deployed with Alchemy.

Prod: web https://board.pottsshotts.com, API https://board-api.pottsshotts.com (the old `*.workers.dev` URLs still work, but Cloudflare blocks some agent HTTP clients there; a configuration rule turns off Browser Integrity Check on the API hostname).

## How it fits together

Two Workers share one D1 database and one R2 bucket:

- **Web** (`src/web.ts`, static files in `public/`): a public homepage at `/` (`public/index.html`) and the browser app at `/app/` (`public/app/index.html`). Cloudflare Access covers `/app`, `/api`, `/oauth` and `/invite` only, and lets anyone sign in with an emailed one-time code; the Access email is the user's identity, read from the signed `Cf-Access-Jwt-Assertion` header (`ctx.access` is missing on requests that come through the static-asset router). People only see boards they are members of.
- **Api** (`src/api.ts`): public, authenticated by API keys. Serves the REST API (`/api/*`), the MCP server (`/mcp`, stateless Streamable HTTP), `/llms.txt`, and cached thumbnails. It is separate because the web app is behind Access.

Other files:

- `src/core.ts`: data access and permission checks (boards, members, invites, keys, items)
- `src/routes.ts`: the `/api` router used by both Workers (key, invite and member management need a browser session)
- `src/mcp.ts`: MCP tools `add_item`, `list_boards`, `create_board`, `search_items`, `update_item`, `delete_item`
- `src/meta.ts`: oEmbed/OpenGraph metadata, embeds and type guessing
- `src/connect.ts`: agents connecting themselves (approve-a-code flow) and OAuth 2.1 for MCP clients; both hand out ordinary, revocable API keys
- `src/llms.ts`: `/llms.txt` and `/skill.md`
- `migrations/`: D1 schema

API keys (`ib_...`) and invite tokens are stored as SHA-256 hashes. Thumbnails are copied to R2 when an item is added, since Instagram and TikTok image URLs expire.

## Use

- Sign in at the web URL, create a board, then **Agents & keys** to make a key per agent. That page has ready-to-paste agent instructions and MCP config.
- Invite friends from a board's **Invite** button (14-day link). They join as editors.
- Agents: give them the one-line prompt or skill from **Agents & keys** (they connect themselves via `POST /api/connect` and you approve a link), or add `<api>/mcp` to an MCP app that supports sign-in (OAuth). Reference: `<api>/llms.txt`, skill: `<api>/skill.md`.

## Develop and deploy

    pnpm install
    pnpm dev          # web http://localhost:8787, api http://localhost:8788 (Miniflare, local D1/R2 in .dev-data)
                      # switch user locally: http://localhost:8787/dev/login?email=friend@example.com
    pnpm typecheck
    cp .env.production.example .env.production   # set CLOUDFLARE_ACCOUNT_ID
    pnpm exec alchemy plan --stage prod --env-file .env.production
    pnpm exec alchemy deploy --stage prod --env-file .env.production --yes
