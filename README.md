# Ticket System

A minimal Jira-like ticketing system for local use: a small web UI for humans and a clean REST API for AI agents. It is intended as the backbone of local agent tooling — agents poll open tickets, claim them, post comments with results, and close them; humans watch it happen in the browser.

## Requirements (v1)

- [x] PostgreSQL backend
- [x] Human UI for viewing and creating tickets (plus commenting / status changes)
- [x] Clean REST API so an AI agent can: poll open tickets, update status, add comments, create new tickets
- [x] Node + TypeScript
- [x] Keep it simple: one process, no build step for the UI, minimal dependencies

## Non-goals (v1)

- Auth beyond binding to localhost, user accounts, roles
- Projects / boards / subtasks / attachments / notifications
- Anything that requires a JavaScript build step

## Stack

| Layer      | Choice                          | Why                                                        |
| ---------- | ------------------------------- | ---------------------------------------------------------- |
| Runtime    | Node 26 + TypeScript            | Run `.ts` directly via native type stripping — no build    |
| HTTP       | Express 5                       | Boring, familiar, small                                    |
| Database   | PostgreSQL + `pg`               | Required; plain SQL in one module, no ORM                  |
| UI         | Single HTML page + vanilla JS   | No framework, no build; polls the same API agents use      |
| Config     | `node --env-file=.env`          | Built into Node — no dotenv dependency                     |

## Ticket lifecycle

```
open ──▶ in_progress ──▶ done
  │            │
  └────────────┴──▶ cancelled
```

- **Agents** poll `GET /api/tickets?status=open`, claim a ticket (`PATCH` → `in_progress`), do the work, post a result comment, then set `done`.
- **Humans** create tickets in the UI and watch status/comments update live (5 s polling).
- No transition rules are enforced in v1 — it's a trusted local tool.

## Docs

- [docs/design.md](docs/design.md) — data model, full API spec, UI spec, key decisions
- [docs/plan.md](docs/plan.md) — phased build checklist

## Quickstart

From a fresh clone, with Postgres running (Docker below, or any local instance):

```bash
docker run -d --name tickets-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
```

Then two commands:

```bash
npm install && cp .env.example .env   # 1. deps + config — edit .env if your Postgres differs
npm run setup && npm run dev          # 2. create DB + tables, seed demo data, start
```

Open http://localhost:4000 — you'll see the seeded demo tickets (UI + API on one port).

The server exits with a clear error at startup if the database is unreachable or the schema is missing, so a bad `.env` fails loudly rather than serving 503s.

## Scripts

| Script              | What it does                                                                 |
| ------------------- | ---------------------------------------------------------------------------- |
| `npm run dev`       | Start the UI + API on http://localhost:4000 (bound to 127.0.0.1)             |
| `npm run db:schema` | Create the `tickets` database (if missing) and apply `schema.sql`. Idempotent |
| `npm run seed`      | **Wipe all tickets/comments** and re-insert the demo set (AGT-1 … AGT-6). Idempotent — local demo DBs only |
| `npm run setup`     | `db:schema` + `seed` in one go                                               |

## API at a glance

Full contract in [docs/design.md](docs/design.md). All `:idOrKey` routes accept a numeric id or an `AGT-n` key; errors are `{ error: { code, message } }`.

```bash
curl 'http://localhost:4000/api/tickets?status=open'                 # poll open tickets
curl -X PATCH http://localhost:4000/api/tickets/AGT-3 \
     -H 'content-type: application/json' \
     -d '{"status":"in_progress","updated_by":"agent:coder"}'        # claim
curl -X POST http://localhost:4000/api/tickets/AGT-3/comments \
     -H 'content-type: application/json' \
     -d '{"body":"Fixed the redirect assertion.","author":"agent:coder"}'
```
