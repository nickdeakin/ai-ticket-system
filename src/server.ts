import path from 'node:path';
import express from 'express';
import {
  assertDatabaseReady,
  checkDatabase,
  createComment,
  createTicket,
  findTicket,
  listComments,
  listTickets,
  pool,
  updateTicket,
} from './db.ts';
import { TICKET_PRIORITIES, TICKET_STATUSES } from './types.ts';
import type { CreateTicketInput, TicketPriority, TicketStatus, UpdateTicketInput } from './types.ts';

/** Error carrying an HTTP status + stable code for the JSON error shape. */
class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function badRequest(message: string, code = 'invalid_body'): never {
  throw new ApiError(400, code, message);
}

function notFound(idOrKey: string): never {
  throw new ApiError(404, 'not_found', `Ticket ${idOrKey} does not exist`);
}

// --- input validators (throw ApiError on bad input) -------------------------

function isStatus(value: unknown): value is TicketStatus {
  return typeof value === 'string' && (TICKET_STATUSES as readonly string[]).includes(value);
}

function isPriority(value: unknown): value is TicketPriority {
  return typeof value === 'string' && (TICKET_PRIORITIES as readonly string[]).includes(value);
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') badRequest(`${field} must be a non-empty string`);
  return value.trim();
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') badRequest(`${field} must be a string`);
  return value;
}

function optionalLabels(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((l) => typeof l !== 'string' || l.trim() === '')) {
    badRequest('labels must be an array of non-empty strings');
  }
  return value as string[];
}

const app = express();
app.use(express.json({ limit: '2mb' })); // agents may paste large descriptions

// --- health (Phase 0) --------------------------------------------------------

app.get('/api/health', async (_req, res) => {
  try {
    const db = await checkDatabase();
    res.json({ ok: true, service: 'ticket-system', database: db });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(503).json({ ok: false, error: { code: 'db_error', message } });
  }
});

// --- tickets ------------------------------------------------------------------

app.get('/api/tickets', async (req, res) => {
  let statuses: readonly TicketStatus[] | null = null;
  if (req.query.status !== undefined) {
    const raw = (Array.isArray(req.query.status) ? req.query.status : [req.query.status]) as string[];
    for (const s of raw) {
      if (!isStatus(s)) badRequest(`status must be one of ${TICKET_STATUSES.join(', ')}`, 'invalid_status');
    }
    statuses = raw as readonly TicketStatus[];
  }

  const label = typeof req.query.label === 'string' && req.query.label !== '' ? req.query.label : null;

  let limit = 50;
  if (typeof req.query.limit === 'string') {
    const parsed = Number(req.query.limit);
    if (!Number.isInteger(parsed) || parsed <= 0) badRequest('limit must be a positive integer');
    limit = Math.min(parsed, 200);
  }

  res.json(await listTickets({ status: statuses, label, limit }));
});

app.post('/api/tickets', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.title === undefined) badRequest('title is required');

  const input: CreateTicketInput = { title: requireNonEmptyString(body.title, 'title') };
  if (body.description !== undefined) input.description = optionalString(body.description, 'description') ?? '';
  if (body.priority !== undefined) {
    if (!isPriority(body.priority)) badRequest(`priority must be one of ${TICKET_PRIORITIES.join(', ')}`);
    input.priority = body.priority;
  }
  if (body.labels !== undefined) input.labels = optionalLabels(body.labels);
  if (body.created_by !== undefined) input.created_by = requireNonEmptyString(body.created_by, 'created_by');

  res.status(201).json(await createTicket(input));
});

app.get('/api/tickets/:idOrKey', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);
  const comments = await listComments(ticket.id, null);
  res.json({ ...ticket, comments });
});

app.patch('/api/tickets/:idOrKey', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);

  const body = (req.body ?? {}) as Record<string, unknown>;
  const input: UpdateTicketInput = {};

  if (body.status !== undefined) {
    if (!isStatus(body.status)) badRequest(`status must be one of ${TICKET_STATUSES.join(', ')}`, 'invalid_status');
    input.status = body.status;
  }
  if (body.title !== undefined) input.title = requireNonEmptyString(body.title, 'title');
  if (body.description !== undefined) input.description = optionalString(body.description, 'description') ?? '';
  if (body.priority !== undefined) {
    if (!isPriority(body.priority)) badRequest(`priority must be one of ${TICKET_PRIORITIES.join(', ')}`);
    input.priority = body.priority;
  }
  if (body.labels !== undefined) input.labels = optionalLabels(body.labels);
  if (body.updated_by !== undefined) input.updated_by = requireNonEmptyString(body.updated_by, 'updated_by');

  if (Object.keys(input).length === 0) badRequest('no fields to update');

  const updated = await updateTicket(ticket.id, input);
  if (!updated) notFound(req.params.idOrKey); // deleted between lookup and update
  res.json(updated);
});

// --- comments ------------------------------------------------------------------

app.get('/api/tickets/:idOrKey/comments', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);

  let since: string | null = null;
  if (req.query.since !== undefined) {
    const raw = Array.isArray(req.query.since) ? req.query.since[0] : req.query.since;
    if (typeof raw !== 'string' || Number.isNaN(Date.parse(raw))) badRequest('since must be an ISO timestamp');
    since = raw;
  }

  res.json({ comments: await listComments(ticket.id, since) });
});

app.post('/api/tickets/:idOrKey/comments', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.body !== 'string' || body.body.trim() === '') badRequest('body is required');

  let author = 'system';
  if (body.author !== undefined) author = requireNonEmptyString(body.author, 'author');

  res.status(201).json(await createComment(ticket.id, { body: (body.body as string).trim(), author }));
});

// --- UI (static single-page app; polls the same API agents use) ----------------

app.use(express.static(path.join(import.meta.dirname, '..', 'public')));

// --- API 404 fallback + error handler (must stay last) ---------------------------

app.use('/api', (_req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'Unknown API endpoint' } });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  // Malformed JSON body from express.json()
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: { code: 'invalid_body', message: 'Request body is not valid JSON' } });
    return;
  }
  console.error('[api] unhandled error:', err);
  res.status(500).json({ error: { code: 'db_error', message: err instanceof Error ? err.message : String(err) } });
});

// Fail fast if the database is unreachable or uncreated — a clear startup
// error beats binding the port and 503-ing every request.
try {
  await assertDatabaseReady();
} catch (err) {
  console.error(`[ticket-system] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

const port = Number(process.env.PORT ?? 4000);
app.listen(port, '127.0.0.1', () => {
  console.log(`[ticket-system] listening on http://127.0.0.1:${port} (UI + API)`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`\n[ticket-system] ${signal} received — shutting down`);
    pool.end().finally(() => process.exit(0));
  });
}
