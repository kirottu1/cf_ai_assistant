# cf_ai_personal_assistant

A Cloudflare-native personal assistant that can chat, create real Google Calendar events, and save/list notes.  
It showcases Workers AI (Llama 3.3), Cloudflare Agents (Durable Objects) for coordination, a simple chat UI, and D1 for persistent memory. An optional Vectorize index is provisioned for future RAG.

> Local dev: `http://localhost:8787`

## Features

- “Connect Google” → OAuth flow (your own Google Cloud project).
- “Create a meeting tomorrow 3pm for 30 minutes” → Google Calendar event.
- “note: buy milk and eggs” → saves to D1. “show my notes” → lists recent notes.
- Diagnostics: `diag calendar`, `diag scopes`, `list events (next 7 days)`.

---

## Tech stack

- Cloudflare Workers, Agents (Durable Objects), D1, Vectorize (optional), Workers AI
- Hono web framework (tiny router)
- Minimal HTML/JS UI; no build step

---

## Project structure

src/
  index.ts            # Routes, NL meeting/notes handlers, OAuth, diagnostics, Agent fallback
  agent.ts            # Agent (Durable Object) - chat fallback, keeps recent history
  ui/pagesWorker.ts   # Minimal chat UI (/, /app.js)
  util/oauth.ts       # OAuth PKCE helpers + token store/refresh
db/
  schema.sql          # D1 tables (oauth_sessions, notes)
wrangler.toml
README.md
PROMPTS.md            # Required by assignment (prompts used during development)
.dev.vars.example     # Parse your own Google Cloud project variables and remove .example
package.json
tsconfig.json

---

## Prerequisites

- Node 18+ and `pnpm`
- Cloudflare account (`pnpm dlx wrangler login`)

---

## Setup

1) Install & bootstrap


pnpm i
pnpm dlx wrangler login
pnpm dlx wrangler types


2) Create D1 + schema

pnpm dlx wrangler d1 create cfai_db
pnpm dlx wrangler d1 execute cfai_db --file=./db/schema.sql


---

## Running the app

You have two ways: Full (with Google Calendar) or Demo (no Google setup).

1) Full experience (with Google Calendar)

You’ll use your own Google Cloud project to authorize your Google account.

1. Create OAuth client in Google Cloud Console → *APIs & Services* → *Credentials*.
2. Authorized redirect URIs (exact match):
   ```
   http://localhost:8787/oauth/callback?provider=google
   https://<your-worker>.workers.dev/oauth/callback?provider=google   # optional if you deploy, i have used Cloudflare deployment.
   ```
3. Follow steps from this link from 1-2.k.iii "https://developers.google.com/workspace/guides/configure-oauth-consent"
   - Publishing status: Testing
   - Add your Gmail under Test users
4. Enable “Google Calendar API” in *APIs & Services → Library*.
5. Create `.dev.vars`:

   GOOGLE_CLIENT_ID="…apps.googleusercontent.com"
   GOOGLE_CLIENT_SECRET="…"
   OAUTH_COOKIE_SECRET="a-strong-random-string"

6. **Run**:
   
   pnpm dlx wrangler dev

7. Open `http://localhost:8787` and try:
   - `connect google` → click Open OAuth, approve
   - `create a meeting tomorrow 3pm for 30 minutes`
   - `list events` / `note: buy milk and eggs` / `show my notes`

## Deploy

To deploy to Cloudflare Workers (hosted on `*.workers.dev`, or your own domain if you map it):

# set production secrets (one-time or on rotation)
pnpm dlx wrangler secret put GOOGLE_CLIENT_ID
pnpm dlx wrangler secret put GOOGLE_CLIENT_SECRET
pnpm dlx wrangler secret put OAUTH_COOKIE_SECRET

# (optional) initialize the remote D1 with your schema
pnpm dlx wrangler d1 execute cfai_db --remote --file=./db/schema.sql

# deploy the worker
pnpm dlx wrangler deploy

After deploy, your app is hosted at:
- `https://<name-in-wrangler.toml>.workers.dev/` (default), and/or
- any custom domain you map via Cloudflare Dashboard → Workers → Routes.

If you want Vectorize available during local dev, set `remote = true` on that binding in `wrangler.toml`.

---

## Commands (cheat sheet)

- `connect google`
- `create a meeting tomorrow 3pm for 30 minutes`
- `create event | Dinner | 2025-10-27 18:00 | 60`
- `list events`
- `note: buy milk and eggs`
- `show my notes` / `list notes`
- `diag calendar`
- `diag scopes`

---

## Security

- Secrets live in `.dev.vars` (local) and via `wrangler secret put` (deploy).  
- Do not commit `.dev.vars` or `.wrangler/`.  
- The app stores access/refresh tokens in D1; rotate secrets as needed.

---

## Notes on architecture

- Agents (Durable Objects): Provide per-session coordination & memory.  
- Workers AI: Two uses —
  1) Agent fallback chat (`src/agent.ts`), and
  2) Intent parsing (`parseIntent`) to structure natural language into actions.
- D1: Persists OAuth tokens and notes.  
- Vectorize: Index provisioned (`cfai_rag_index`), ready for embedding & search endpoints (not required to run the core flow).
