-- Agents connect themselves without a person copying a key around.

-- Device-style flow: the agent asks for a code, the person approves it in the
-- web app, the agent collects a fresh API key. The key is minted when the
-- agent collects it, so no key is ever stored in plain text.
CREATE TABLE connect_requests (
  id TEXT PRIMARY KEY,
  device_hash TEXT NOT NULL UNIQUE,
  user_code TEXT NOT NULL UNIQUE,
  agent_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'claimed')),
  user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
  key_name TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- OAuth 2.1 for MCP clients (dynamic client registration + PKCE). The access
-- token handed out is an ordinary API key, so it shows on the keys page and
-- can be revoked there.
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL, -- JSON array
  created_at TEXT NOT NULL
);

CREATE TABLE oauth_codes (
  hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  key_name TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
