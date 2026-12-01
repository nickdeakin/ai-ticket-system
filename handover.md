# Handover — Ticket System

For the next development context. Written 2026-12-01, right after **Phase 2 (Human UI) was completed and committed** (`4eb1b1f`).

## Where we are

| Phase | Scope | Status | Commit |
|---|---|---|---|
| 0 | Scaffold, schema.sql + apply script, `/api/health` | ✅ done | `55b3597 phase 0` |
| 1 | REST API (tickets, comments, keys, error shape) | ✅ done | `c520e43 Phase 1` |
| 2 | Human UI (list + detail, polling) | ✅ done | `4eb1b1f Phase 2` |
| **3** | **Polish & docs — NEXT UP** | ⬜ not started | — |
| 4 | Agent ergonomics (optional, after v1 in use) | ⬜ not started | — |

Source of truth for remaining work: [docs/plan.md](docs/plan.md) (checkboxes). Spec: [docs/design.md](docs/design.md).

**Phase 3 checklist (from plan.md):**
- [ ] Seed script (`npm run seed`) with a few sample tickets/comments for demo
- [ ] README quickstart verified from scratch (Docker Postgres path included) — note: the current [README.md](README.md) quickstart is still labelled "once built" and its Requirements checkboxes are unchecked even though the features exist; update + actually verify
- [ ] Edge cases: empty title, missing DB (clear startup error), concurrent updates
- [x] `.gitignore` (`node_modules`, `.env`) — already done in `d0473b0`

**Phase 3 "done when":** a fresh clone + `docker run postgres` + two commands gets to a working demo.

## Quickstart (verified state)

- **Node v26.13.1** runs `.ts` directly via native type stripping — there is **no build step**, ever.
- **Postgres** is running at `127.0.0.1:5432` (user/pass `postgres`/`postgres`, db `tickets`).
- **Dev server** was still running in the background from the previous session on `127.0.0.1:4000` (UI + API; log at `/tmp/tickets-dev.log`). If it's gone: `npm run dev` from this folder.
- **No psql client on this machine.** Do DB work with the project's `pg` dep, e.g.:
  ```bash
  node --env-file=.env -e "import('pg').then(async ({default: pg}) => { const p = new pg.Pool({connectionString: process.env.DATABASE_URL}); console.log((await p.query('SELECT 1')).rows); await p.end(); })"
  ```
- **Current DB state:** exactly one ticket — `AGT-1 [done] "Summarize inbox"` (high, label `summarizer`) with one agent comment. Test artifacts from Phase 2 were cleaned up; the seed script in Phase 3 will add demo data.
- **Git:** branch `main`, tree clean, do **not** push. Commit style is short: `phase 0` / `Phase 1` / `Phase 2`.

## Repo map

| Path | What it is |
|---|---|
| `src/server.ts` | Express 5 app: all `/api/*` routes + serves `public/` at `/`. Binds 127.0.0.1:4000. |
| `src/db.ts` | pg pool + all SQL (tickets, comments). List endpoint: `?status=&label=&limit=` (max 200) → `{tickets, total}`, omits description/comments. |
| `src/types.ts` | `Ticket`, `Comment`, status/priority unions, API DTOs. |
| `public/index.html` | The whole UI: single page, inline vanilla JS (~560 lines). Hash routing `#/` and `#/ticket/:idOrKey`. |
| `public/style.css` | Hand-written dark theme (~280 lines), status colors, responsive. |
| `schema.sql` + `scripts/apply-schema.ts` | Schema; `npm run db:schema` applies it (idempotent-ish, no psql needed). |
| `docs/design.md` | Spec: data model, API contract, UI spec, key decisions. |
| `docs/plan.md` | Phased checklist — the roadmap. |
| `.env` / `.env.example` | `DATABASE_URL`, `PORT=4000`. Loaded via built-in `node --env-file=.env` (no dotenv). |

## Conventions & decisions to preserve

Hard constraints from the docs: **no JS build step, vanilla JS UI, minimal deps** (only `express` + `pg`), dark theme, localhost-only.

- **API:** consistent error shape `{ error: { code, message } }` with 400/404/500. All `:idOrKey` routes accept numeric id **or** `AGT-n` key. Comments are append-only (no update/delete routes). Keys generated as `AGT-<id>` on create.
- **UI (Phase 2, in `public/index.html`):**
  - List polls `GET /api/tickets?limit=200` once per tick and filters client-side so all tab counts work; "All" count uses the API `total`; shows a note if total > 200.
  - Detail polls the **full ticket** (`GET /api/tickets/:idOrKey`) every 5 s — this is what catches agent status changes without refresh (the Phase 2 "done when").
  - Polling is a `setTimeout` chain, **paused on `visibilitychange`** when the tab is hidden.
  - Anti-flicker: list rows rebuilt only when a JSON signature changes (else in-place relative-time refresh); detail fields updated only on change; the status `<select>` is never clobbered while focused or mid-PATCH (`statusChangePending` flag); comments appended by id-dedupe, rebuilt if out of sync.
  - All user data rendered via `textContent` (no innerHTML with data). Agent authors (`agent:*`) get accent color. ⌘/Ctrl+Enter submits a comment.
  - Optional "Your name" field in the new-ticket form, persisted to `localStorage['ticket-system:name']`; used for `created_by`/`updated_by`/comment author, falling back to `'system'`.
- **Verification pattern that worked:** a re-runnable runtime smoke test at `/tmp/ui-smoke/harness.mjs` (DOM stubs + real API on :4000) — 17/17 checks passed, including "agent flips status behind our back → open UI updates on next poll". It's in `/tmp` (ephemeral, not in the repo); recreate or move into `scripts/` if you want it kept.

## Suggested first moves for Phase 3

1. `scripts/seed.ts` + `"seed": "node --env-file=.env scripts/seed.ts"` in package.json — a few sample tickets across statuses with agent comments; make it idempotent (wipe-and-reseed or skip-if-seeded, your call — document the choice).
2. Update README: uncheck→check the Requirements box, rename "Quickstart (once built)" to a real quickstart, then **actually run it from scratch** in a clean clone (Docker Postgres path) to verify.
3. Edge cases: empty/whitespace title (400 with clear message), missing DB at startup (clear error, non-zero exit — check what `src/db.ts` currently does), concurrent updates on the same ticket (last-write-wins is acceptable for v1, but make sure nothing 500s).
