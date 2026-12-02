import pg from 'pg';
import type {
  Comment,
  CreateCommentInput,
  CreateTicketInput,
  ListTicketsQuery,
  Ticket,
  TicketPriority,
  TicketStatus,
  TicketSummary,
  UpdateTicketInput,
} from './types.ts';

const envUrl = process.env.DATABASE_URL;
if (!envUrl) {
  console.error('DATABASE_URL is not set — copy .env.example to .env and fill it in.');
  process.exit(1);
}

// Re-assert the narrowed type: top-level narrowing does not propagate into
// hoisted function declarations, so functions read this `string`-typed const.
const connectionString: string = envUrl;

export const pool = new pg.Pool({ connectionString, max: 5 });

pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message);
});

/** Round-trip check used by GET /api/health. */
export async function checkDatabase(): Promise<{ now: string }> {
  const { rows } = await pool.query('SELECT now() AS now');
  return { now: (rows[0].now as Date).toISOString() };
}

/**
 * Startup gate: the database must be reachable AND the schema applied, or we
 * fail fast with a clear error instead of serving 503s on every request.
 * Throws an Error whose message is safe to print verbatim (password masked).
 */
export async function assertDatabaseReady(): Promise<void> {
  try {
    await pool.query('SELECT now()');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `cannot reach the database at ${connectionString.replace(/:[^:@/]*@/, ':***@')}\n` +
        `  ${message}\n` +
        'Is Postgres running? Check DATABASE_URL in .env, then try `npm run db:schema`.',
    );
  }

  const { rows } = await pool.query(`SELECT to_regclass('tickets') AS tickets, to_regclass('comments') AS comments`);
  const missing = [rows[0].tickets ? '' : 'tickets', rows[0].comments ? '' : 'comments'].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`database is reachable but missing table(s): ${missing.join(', ')} — run \`npm run db:schema\` first.`);
  }
}

// ---------------------------------------------------------------------------
// Row mappers. pg decodes int8 (BIGSERIAL) as string, so ids are converted
// explicitly here rather than via a global type parser.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapTicket(row: Row): Ticket {
  return {
    id: Number(row.id),
    key: String(row.key ?? ''),
    title: String(row.title ?? ''),
    description: row.description === undefined ? '' : String(row.description),
    status: row.status as TicketStatus,
    priority: row.priority as TicketPriority,
    labels: (row.labels ?? []) as string[],
    created_by: row.created_by === undefined ? 'system' : String(row.created_by),
    updated_by: row.updated_by === undefined ? 'system' : String(row.updated_by),
    created_at: iso(row.created_at as Date | string),
    updated_at: iso(row.updated_at as Date | string),
  };
}

function toSummary(t: Ticket): TicketSummary {
  return {
    id: t.id,
    key: t.key,
    title: t.title,
    status: t.status,
    priority: t.priority,
    labels: t.labels,
    created_at: t.created_at,
    updated_at: t.updated_at,
  };
}

function mapComment(row: Row): Comment {
  return {
    id: Number(row.id),
    ticket_id: Number(row.ticket_id),
    author: String(row.author ?? ''),
    body: String(row.body ?? ''),
    created_at: iso(row.created_at as Date | string),
  };
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

export async function createTicket(input: CreateTicketInput): Promise<Ticket> {
  const actor = input.created_by ?? 'system';
  // The key (AGT-<id>) depends on the id, so take a sequence value first and
  // insert with it explicitly. A failed insert may leave a gap in the sequence —
  // acceptable for a local tool (Jira behaves the same way).
  const { rows } = await pool.query(
    `WITH nid AS (SELECT nextval('tickets_id_seq')::bigint AS id)
     INSERT INTO tickets (id, key, title, description, status, priority, labels, created_by, updated_by)
     SELECT n.id, 'AGT-' || n.id, $1, $2, 'open', $3, $4, $5, $5
     FROM nid n
     RETURNING *`,
    [input.title, input.description ?? '', input.priority ?? 'medium', input.labels ?? [], actor],
  );
  return mapTicket(rows[0]);
}

export async function listTickets(
  q: ListTicketsQuery,
): Promise<{ tickets: TicketSummary[]; total: number }> {
  // count(*) OVER () is computed before LIMIT, so `total` reflects the full
  // filtered set even when only a page is returned.
  const { rows } = await pool.query(
    `SELECT id, key, title, status, priority, labels, created_at, updated_at,
            count(*) OVER () AS total
     FROM tickets
     WHERE ($1::text[] IS NULL OR status = ANY ($1))
       AND ($2::text IS NULL OR $2 = ANY (labels))
     ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
              created_at ASC
     LIMIT $3`,
    [q.status ?? null, q.label ?? null, q.limit],
  );
  const tickets = rows.map((r) => toSummary(mapTicket(r)));
  return { tickets, total: rows.length > 0 ? Number(rows[0].total) : 0 };
}

/** Looks a ticket up by numeric id or AGT-n key. Returns null when missing. */
export async function findTicket(idOrKey: string): Promise<Ticket | null> {
  const numeric = /^\d+$/.test(idOrKey);
  const { rows } = await pool.query(
    `SELECT * FROM tickets WHERE ${numeric ? 'id = $1::bigint' : 'key = $1'} LIMIT 1`,
    [idOrKey],
  );
  return rows[0] ? mapTicket(rows[0]) : null;
}

export async function updateTicket(id: number, input: UpdateTicketInput): Promise<Ticket | null> {
  const assignments: string[] = [];
  const params: unknown[] = [];
  const set = (column: string, value: unknown): void => {
    params.push(value);
    assignments.push(`${column} = $${params.length}`);
  };

  if (input.status !== undefined) set('status', input.status);
  if (input.title !== undefined) set('title', input.title);
  if (input.description !== undefined) set('description', input.description);
  if (input.priority !== undefined) set('priority', input.priority);
  if (input.labels !== undefined) set('labels', input.labels);
  if (input.updated_by !== undefined) set('updated_by', input.updated_by);

  assignments.push('updated_at = now()');

  const { rows } = await pool.query(
    `UPDATE tickets SET ${assignments.join(', ')} WHERE id = $${params.length + 1} RETURNING *`,
    [...params, id],
  );
  return rows[0] ? mapTicket(rows[0]) : null;
}

// ---------------------------------------------------------------------------
// Comments (append-only)
// ---------------------------------------------------------------------------

export async function listComments(ticketId: number, since?: string | null): Promise<Comment[]> {
  const { rows } = await pool.query(
    `SELECT * FROM comments
     WHERE ticket_id = $1 AND ($2::timestamptz IS NULL OR created_at > $2)
     ORDER BY created_at ASC, id ASC`,
    [ticketId, since ?? null],
  );
  return rows.map(mapComment);
}

export async function createComment(ticketId: number, input: CreateCommentInput): Promise<Comment> {
  const { rows } = await pool.query(
    `INSERT INTO comments (ticket_id, author, body) VALUES ($1, $2, $3) RETURNING *`,
    [ticketId, input.author ?? 'system', input.body],
  );
  return mapComment(rows[0]);
}
