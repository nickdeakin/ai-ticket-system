# Handover — Ticket System

For the next development context. Written 2026-12-02, right after **Phase 3 (Polish & docs) was completed and committed** (`Phase 3`).

## Where we are

| Phase | Scope | Status | Commit |
|---|---|---|---|
| 0 | Scaffold, schema.sql + apply script, `/api/health` | ✅ done | `55b3597 phase 0` |
| 1 | REST API (tickets, comments, keys, error shape) | ✅ done | `c520e43 Phase 1` |
| 2 | Human UI (list + detail, polling) | ✅ done | `4eb1b1f Phase 2` |
| **3** | **Polish & docs (seed, README quickstart, edge cases)** | ✅ done | `Phase 3` |
| **4** | **Agent ergonomics — NEXT UP (optional, after v1 in use)** | ⬜ not started | — |

Source of truth for remaining work: [docs/plan.md](docs/plan.md) (checkboxes). Spec: [docs/design.md](docs/design.md).

**Phase 3 delivered:**
- `scripts/seed.ts` + `npm run seed`: **wipe-and-reseed** (documented choice) — deletes all tickets/comments, inserts a fixed demo set with stable keys `AGT-1…6` (2 open, 1 in_progress, 2 done, 1 cancelled; 4 comments), resets both sequences. Idempotent: run twice → same demo.
- `npm run setup` = `db:schema && seed`, so the README quickstart is literally **two commands** after starting Postgres.
- Startup gate (`assertDatabaseReady()` in `src/db.ts`, called from `server.ts` before binding the port): exits 1 with a clear, password-masked error if the DB is unreachable **or** tables are missing.
- Edge cases verified: whitespace/missing/non-string title → 400 with distinct messages; 20 concurrent PATCHes on one ticket → all 200, single consistent winner (last-write-wins, no 500s); malformed JSON / unknown route unchanged.
- README: Requirements boxes checked, real Quickstart (verified from scratch), Scripts table, "API at a glance" curl examples.

**Phase 3 "done when" — verified:** fresh clone + empty Postgres + two commands → working demo. Note: **Docker is not installed on this machine**, so verification used a fresh local cluster (PostgreSQL 19, `/Library/PostgreSQL/19/bin`, `initdb` + `pg_ctl` on port 5433) — functionally equivalent to `docker run postgres`. The README still documents the Docker path.

## Quickstart (verified state)

- **Node v26** runs `.ts` directly via native type stripping — there is **no build step**, ever.
- **Postgres** at `127.0.0.1:5432` (user/pass `postgres`/`postgres`, db `tickets`) — a **local install** of PostgreSQL 19 (`/Library/PostgreSQL/19/bin`). No Docker, and **no psql in PATH** on this machine.
- **Dev server**: `npm run dev` from this folder → `127.0.0.1:4000` (UI + API; log at `/tmp/tickets-dev.log`).
- **No psql client in PATH.** Do DB work with the project's `pg` dep, e.g.:
  ```bash
  node --env-file=.env -e "import('pg').then(async ({default: pg}) => { const p = new pg.Pool({connectionString: process.env.DATABASE_URL}); console.log((await p.query('SELECT 1')).rows); await p.end(); })"
  ```
- **Current DB state:** exactly the seed set — 6 tickets `AGT-1…6` + 4 comments; sequences at 6/4, so the next created ticket is `AGT-7`.
- **Git:** branch `main`, tree clean, do **not** push. Commit style is short: `phase 0` / `Phase 1` / `Phase 2` / `Phase 3`.

## Repo map

| Path | What it is |
|---|---|
| `src/server.ts` | Express 5 app: all `/api/*` routes + serves `public/` at `/`. Binds 127.0.0.1:4000. Fails fast at startup if DB unreachable/schema missing. |
| `src/db.ts` | pg pool + all SQL (tickets, comments) + `assertDatabaseReady()` startup gate. List endpoint: `?status=&label=&limit=` (max 200) → `{tickets, total}`, omits description/comments. |
| `src/types.ts` | `Ticket`, `Comment`, status/priority unions, API DTOs. |
| `public/index.html` | The whole UI: single page, inline vanilla JS (~560 lines). Hash routing `#/` and `#/ticket/:idOrKey`. |
| `public/style.css` | Hand-written dark theme (~280 lines), status colors, responsive. |
| `schema.sql` + `scripts/apply-schema.ts` | Schema; `npm run db:schema` applies it (idempotent-ish, no psql needed). |
| `scripts/seed.ts` | Wipe-and-reseed demo data (AGT-1…6 + 4 comments, stable keys, sequences reset). |
| `docs/design.md` | Spec: data model, API contract, UI spec, key decisions. |
| `docs/plan.md` | Phased checklist — the roadmap. |
| `.env` / `.env.example` | `DATABASE_URL`, `PORT=4000`. Loaded via built-in `node --env-file=.env` (no dotenv). |

## Conventions & decisions to preserve

Hard constraints from the docs: **no JS build step, vanilla JS UI, minimal deps** (only `express` + `pg`), dark theme, localhost-only.

- **API:** consistent error shape `{ error: { code, message } }` with 400/404/500. All `:idOrKey` routes accept numeric id **or** `AGT-n` key. Comments are append-only (no update/delete routes). Keys generated as `AGT-<id>` on create.
- **Startup gate:** fail fast (exit 1, clear message) when the DB is unreachable or uncreated — do not serve 503s. Keep it before `app.listen`.
- **Seed contract:** wipe-and-reseed with deterministic keys AGT-1…6. If you change the demo set, keep it idempotent and update the README Scripts table + this file.
- **UI (Phase 2, in `public/index.html`):** unchanged by Phase 3.
  - List polls `GET /api/tickets?limit=200` once per tick and filters client-side so all tab counts work; "All" count uses the API `total`; shows a note if total > 200.
  - Detail polls the **full ticket** (`GET /api/tickets/:idOrKey`) every 5 s — this is what catches agent status changes without refresh.
  - Polling is a `setTimeout` chain, **paused on `visibilitychange`** when the tab is hidden.
  - Anti-flicker: list rows rebuilt only when a JSON signature changes (else in-place relative-time refresh); detail fields updated only on change; the status `<select>` is never clobbered while focused or mid-PATCH (`statusChangePending` flag); comments appended by id-dedupe, rebuilt if out of sync.
  - All user data rendered via `textContent` (no innerHTML with data). Agent authors (`agent:*`) get accent color. ⌘/Ctrl+Enter submits a comment.
  - Optional "Your name" field in the new-ticket form, persisted to `localStorage['ticket-system:name']`; used for `created_by`/`updated_by`/comment author, falling back to `'system'`.

## Verification notes (Phase 3)

- **From-scratch run:** fresh clone in the session scratchpad + brand-new cluster on port 5433 (trust auth) → `npm install && cp .env.example .env` (sed 5432→5433, PORT 4001) → `npm run setup && npm run dev` → health ok, 6 seeded tickets served, UI HTML loads. (Docker unavailable; fresh local cluster is the equivalent.)
- **Edge cases** against the live server: whitespace/missing/non-string title → 400 with distinct messages; empty PATCH body → 400 "no fields to update"; malformed JSON → 400; unknown `/api/*` route → 404; **20 concurrent PATCHes** on AGT-1 → all 200, one consistent winner; dead `DATABASE_URL` at startup → clear error + exit 1.
- The Phase 2 smoke harness survived the reboot at `/tmp/ui-smoke/harness.mjs` (DOM stubs + real API on :4000, 17/17 checks). It's in `/tmp` (ephemeral); move into `scripts/` if you want it kept.

## Suggested first moves for Phase 4 (optional — only after v1 is in use)

From [docs/plan.md](docs/plan.md):
1. Optional `API_TOKEN` bearer auth on `/api/*` (UI prompts once, stores in localStorage).
2. `agent-client.ts`: tiny typed client — `pollOpen(label?)`, `claim(id)`, `comment(id, body)`, `close(id, summary)`.
3. SSE `/api/events` endpoint so the UI (and capable agents) get push updates instead of polling.
