# Ticket System

A minimal Jira-like ticketing system for local use: a small web UI for humans and a clean REST API for AI agents. It is intended as the backbone of local agent tooling — agents poll open tickets, claim them, post comments with results, and close them; humans watch it happen in the browser.

## Requirements (v1)

- [ ] PostgreSQL backend
- [ ] Human UI for viewing and creating tickets (plus commenting / status changes)
- [ ] Clean REST API so an AI agent can: poll open tickets, update status, add comments, create new tickets
- [ ] Node + TypeScript
- [ ] Keep it simple: one process, no build step for the UI, minimal dependencies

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

## Quickstart (once built)

```bash
# 1. Database — either local Postgres or Docker:
docker run -d --name tickets-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16

# 2. Install, then create the "tickets" database and tables (no psql needed):
npm install
cp .env.example .env        # adjust DATABASE_URL if your Postgres differs
npm run db:schema

# 3. Run:
npm run dev                 # → http://localhost:4000 (UI + /api)
```
