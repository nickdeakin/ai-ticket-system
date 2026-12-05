import path from 'node:path';
import express from 'express';
import {
  assertDatabaseReady,
  checkDatabase,
  createComment,
  createRelation,
  createTicket,
  deleteRelation,
  findTicket,
  listComments,
  listFeatureStories,
  listRelations,
  listTickets,
  nextStory,
  nextWork,
  pool,
  updateTicket,
} from './db.ts';
import { RELATION_TYPES, RuleError, TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES } from './types.ts';
import type {
  CreateRelationInput,
  CreateTicketInput,
  RelationType,
  TicketPriority,
  TicketStatus,
  TicketType,
  UpdateTicketInput,
} from './types.ts';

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

function isType(value: unknown): value is TicketType {
  return typeof value === 'string' && (TICKET_TYPES as readonly string[]).includes(value);
}

function isRelationType(value: unknown): value is RelationType {
  return typeof value === 'string' && (RELATION_TYPES as readonly string[]).includes(value);
}

/** A ticket id (number or numeric string) or an `AGT-n` key. */
function requireTarget(value: unknown): string {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  badRequest('target must be a ticket id or AGT-n key');
}

/** Optional id or key. Absent stays absent. A blank string is rejected. */
function optionalRef(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  badRequest(`${field} must be a ticket id or AGT-n key`);
}

function optionalDependsOn(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) badRequest('depends_on must be an array');
  if (value.length > 50) badRequest('depends_on cannot list more than 50 tickets');
  const refs = value.map((item, index) => {
    if (typeof item === 'number' && Number.isInteger(item)) return String(item);
    if (typeof item === 'string' && item.trim() !== '') return item.trim();
    badRequest(`depends_on[${index}] must be a ticket id or AGT-n key`);
  });
  if (new Set(refs).size !== refs.length) badRequest('depends_on contains a duplicate');
  return refs;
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

  let type: TicketType | null = null;
  if (req.query.type !== undefined) {
    if (typeof req.query.type !== 'string' || !isType(req.query.type)) {
      badRequest(`type must be one of ${TICKET_TYPES.join(', ')}`, 'invalid_type');
    }
    type = req.query.type;
  }

  let limit = 50;
  if (typeof req.query.limit === 'string') {
    const parsed = Number(req.query.limit);
    if (!Number.isInteger(parsed) || parsed <= 0) badRequest('limit must be a positive integer');
    limit = Math.min(parsed, 200);
  }

  res.json(await listTickets({ status: statuses, label, type, limit }));
});

app.get('/api/stories/next', async (_req, res) => {
  res.json(await nextStory());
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
  if (body.feature !== undefined) input.feature = optionalRef(body.feature, 'feature');
  if (body.depends_on !== undefined) input.depends_on = optionalDependsOn(body.depends_on);
  if (body.type !== undefined) {
    if (!isType(body.type)) badRequest(`type must be one of ${TICKET_TYPES.join(', ')}`, 'invalid_type');
    input.type = body.type;
  }

  res.status(201).json(await createTicket(input));
});

app.get('/api/tickets/:idOrKey', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);
  const [comments, relations] = await Promise.all([listComments(ticket.id, null), listRelations(ticket.id)]);
  if (ticket.type === 'feature') {
    const stories = await listFeatureStories(ticket.id);
    res.json({ ...ticket, relations, comments, stories });
    return;
  }
  res.json({ ...ticket, relations, comments });
});

app.get('/api/tickets/:idOrKey/next', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);
  const next = await nextWork(ticket.id);
  if (!next) notFound(req.params.idOrKey);
  res.json(next);
});

app.get('/api/tickets/:idOrKey/relations', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);
  res.json(await listRelations(ticket.id));
});

app.post('/api/tickets/:idOrKey/relations', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!isRelationType(body.type)) badRequest(`type must be one of ${RELATION_TYPES.join(', ')}`);
  const input: CreateRelationInput = { target: requireTarget(body.target), type: body.type };
  if (body.seq !== undefined) {
    if (typeof body.seq !== 'number' || !Number.isInteger(body.seq) || body.seq < 1) {
      badRequest('seq must be a positive integer');
    }
    input.seq = body.seq;
  }
  if ('move' in body) {
    if (typeof body.move !== 'boolean') badRequest('move must be a boolean');
    input.move = body.move;
  }

  res.status(201).json(await createRelation(ticket.id, input));
});

app.delete('/api/tickets/:idOrKey/relations', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!isRelationType(body.type)) badRequest(`type must be one of ${RELATION_TYPES.join(', ')}`);
  const removed = await deleteRelation(ticket.id, { target: requireTarget(body.target), type: body.type });
  if (!removed) {
    throw new RuleError(404, 'not_found', `No ${body.type} relation from ${ticket.key} to ${String(body.target)}`);
  }
  res.status(204).end();
});

app.patch('/api/tickets/:idOrKey', async (req, res) => {
  const ticket = await findTicket(req.params.idOrKey);
  if (!ticket) notFound(req.params.idOrKey);

  const body = (req.body ?? {}) as Record<string, unknown>;
  if ('type' in body) badRequest('type cannot be changed', 'invalid_type');
  if ('feature' in body || 'depends_on' in body) {
    badRequest("feature cannot be changed with PATCH; change the feature's depends_on relation");
  }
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
  if (err instanceof ApiError || err instanceof RuleError) {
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
