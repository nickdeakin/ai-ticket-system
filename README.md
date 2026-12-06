# Ticket System

A minimal Jira-like ticketing system for local use: a small web UI for humans and a clean REST API for AI agents. A product is an app or a game. A feature belongs to one product and groups user stories. Each user story creates four tasks (design, code, document, test). A timer runs one fresh agent per task; the task type is the role. Humans watch it happen in the browser and can pin which feature or story runs next.

## Requirements (v1)

- [x] PostgreSQL backend
- [x] Human UI for viewing and creating tickets (plus commenting / status changes)
- [x] Clean REST API so an AI agent can: poll open tickets, update status, add comments, create new tickets
- [x] Node + TypeScript
- [x] Keep it simple: one process, no build step for the UI, minimal dependencies

## Non-goals (v1)

- Auth beyond binding to localhost, user accounts, roles
- Per-product agent queues, accounts, attachments, notifications, or a subtask tree beyond product → feature → story → the four stages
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

- **Story runs** call `GET /api/stories/next`, then `GET /api/tickets/<story>/next`, claim that one task, comment, and set `done`. The task `type` is the role. A pinned feature or story jumps the queue. When every member story of a feature is done or cancelled, the agent `PATCH`es the feature to `done`. After the server is started, a run uses the API only. The build steps are in [Example usage/AGENTS.md](Example%20usage/AGENTS.md). [Example usage/README.md](Example%20usage/README.md) is the placeholder copied into a fresh project.
- **Standalone tasks** (`type: task`) can still be polled with `GET /api/tickets?status=open&label=…`.
- **Humans** create tickets in the UI and watch status/comments update live (5 s polling).
- A ticket can be set `done` only when everything it depends on is `done` or `cancelled`. Only one task per user story can be `in_progress`. Tickets with no relations keep the old last-write-wins behavior.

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

Open http://localhost:4000 — you'll see the seeded demo. The list hides done and cancelled tickets. The administration feature (AGT-7) is in the Admin console product, and its page story is mid-pipeline (UI + API on one port).

The server exits with a clear error at startup if the database is unreachable or the schema is missing, so a bad `.env` fails loudly rather than serving 503s.

## Scripts

| Script              | What it does                                                                 |
| ------------------- | ---------------------------------------------------------------------------- |
| `npm run dev`       | Start the UI + API on http://localhost:4000 (bound to 127.0.0.1)             |
| `npm run db:schema` | Create the `tickets` database (if missing) and apply `schema.sql`. Idempotent |
| `npm run seed`      | **Wipe tickets, comments, relations, and products** and re-insert the demo set (AGT-1 … AGT-22, two products, no pin). Idempotent — local demo DBs only |
| `npm run setup`     | `db:schema` + `seed` in one go                                               |
| `npm run next`      | Optional. Prints the same choice the agent reads from the API. A firing does not run it |

## API at a glance

Full contract in [docs/design.md](docs/design.md). All `:idOrKey` routes accept a numeric id or an `AGT-n` key; errors are `{ error: { code, message } }`.

```bash
curl http://localhost:4000/api/products                              # apps and games
curl http://localhost:4000/api/stories/next                          # next user story, and its feature
curl http://localhost:4000/api/tickets/AGT-8/next                    # next task on that story
curl -X POST http://localhost:4000/api/tickets \
     -H 'content-type: application/json' \
     -d '{"title":"Billing","type":"feature","created_by":"nick"}'   # one ticket, no stories
curl -X POST http://localhost:4000/api/tickets \
     -H 'content-type: application/json' \
     -d '{"title":"Add audit note","type":"user_story","feature":"AGT-7","created_by":"nick"}'
curl -X PATCH http://localhost:4000/api/tickets/AGT-10 \
     -H 'content-type: application/json' \
     -d '{"status":"in_progress","updated_by":"agent:coder"}'        # claim or resume
```

`PUT /api/queue` with `{ "ticket": "AGT-18" }` makes that story next. `{ "ticket": null }` clears it. When the pin wins, `stories/next` includes `"pinned": true`.

On the demo seed those two GETs return feature AGT-7, story AGT-8, and task AGT-10 (`code_task`, already `in_progress`). The role file for that type is `Example usage/roles/coder.md`, signed `agent:coder`. The agent reads that from [Example usage/AGENTS.md](Example%20usage/AGENTS.md). There is no pin.
