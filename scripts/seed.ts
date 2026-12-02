/**
 * Seeds demo data for a local showcase.
 *
 * Idempotent by wipe-and-reseed: deletes ALL tickets and comments, then inserts
 * a fixed demo set with stable ids/keys (AGT-1 … AGT-6) and resets the
 * sequences, so running it twice always yields the same demo. It destroys any
 * existing data — use only on a local demo database.
 *
 * Usage: npm run seed   (run `npm run db:schema` first if the tables are missing)
 */
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set — copy .env.example to .env first.');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (err) {
  console.error(`[seed] cannot reach the database: ${err instanceof Error ? err.message : String(err)}`);
  console.error('[seed] is Postgres running? Check DATABASE_URL in .env, then try `npm run db:schema`.');
  process.exit(1);
}

const hoursAgo = (h: number): Date => new Date(Date.now() - h * 3_600_000);

type SeedComment = { id: number; ticket_id: number; author: string; body: string; created_at: Date };
type SeedTicket = {
  id: number;
  title: string;
  description: string;
  status: 'open' | 'in_progress' | 'done' | 'cancelled';
  priority: 'low' | 'medium' | 'high';
  labels: string[];
  created_by: string;
  updated_by: string;
  created_at: Date;
  updated_at: Date;
};

// The demo set mirrors the agent workflow from docs/design.md: humans create,
// agents claim (in_progress), comment results, and close.
const tickets: SeedTicket[] = [
  {
    id: 1,
    title: 'Summarize inbox',
    description: '42 unread messages. Produce a short digest of the top threads.',
    status: 'done',
    priority: 'high',
    labels: ['summarizer'],
    created_by: 'nick',
    updated_by: 'agent:summarizer',
    created_at: hoursAgo(72),
    updated_at: hoursAgo(71.5),
  },
  {
    id: 2,
    title: 'Draft release notes for v0.1',
    description: 'Cover everything since the last tag; keep it under 30 lines.',
    status: 'in_progress',
    priority: 'medium',
    labels: ['writer'],
    created_by: 'nick',
    updated_by: 'agent:writer',
    created_at: hoursAgo(48),
    updated_at: hoursAgo(2),
  },
  {
    id: 3,
    title: 'Fix flaky login test',
    description: 'login.spec.ts fails ~1 in 5 runs on CI, always on the redirect assertion.',
    status: 'open',
    priority: 'high',
    labels: ['coder'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(20),
    updated_at: hoursAgo(20),
  },
  {
    id: 4,
    title: 'Research vector databases for the search feature',
    description: 'Compare pgvector vs a dedicated store; recommend one with rationale.',
    status: 'open',
    priority: 'medium',
    labels: ['researcher'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(18),
    updated_at: hoursAgo(18),
  },
  {
    id: 5,
    title: 'Clean up CI logs',
    description: 'The build log is 40k lines; most of it is redundant dependency output.',
    status: 'done',
    priority: 'low',
    labels: ['coder'],
    created_by: 'system',
    updated_by: 'agent:coder',
    created_at: hoursAgo(96),
    updated_at: hoursAgo(50),
  },
  {
    id: 6,
    title: 'Migrate docs to Markdown',
    description: 'Move the remaining wiki pages into docs/ as .md files.',
    status: 'cancelled',
    priority: 'low',
    labels: ['writer'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(120),
    updated_at: hoursAgo(96),
  },
];

const comments: SeedComment[] = [
  { id: 1, ticket_id: 1, author: 'agent:summarizer', body: 'Done — 42 messages summarized into 6 threads. Loudest one: the Q3 roadmap call.', created_at: hoursAgo(71.5) },
  { id: 2, ticket_id: 2, author: 'agent:writer', body: 'Claimed. 14 commits since the last tag; drafting around the new agent API.', created_at: hoursAgo(2) },
  { id: 3, ticket_id: 5, author: 'agent:coder', body: 'Removed 3 redundant log steps; CI output is ~90% smaller and the build is ~40s faster.', created_at: hoursAgo(50) },
  { id: 4, ticket_id: 6, author: 'nick', body: 'Dropping this — the docs are already Markdown. My mistake.', created_at: hoursAgo(96) },
];

try {
  await client.query('BEGIN');

  // Wipe (comments first — the FK is ON DELETE CASCADE, but be explicit).
  await client.query('DELETE FROM comments');
  await client.query('DELETE FROM tickets');

  // Re-insert with explicit ids so keys are stable (AGT-1 … AGT-n).
  const ticketRows = tickets.map((t) => ({ ...t, key: `AGT-${t.id}` }));
  await client.query(
    `INSERT INTO tickets (id, key, title, description, status, priority, labels, created_by, updated_by, created_at, updated_at)
     VALUES ${ticketRows.map((_, i) => `($${i * 11 + 1}, $${i * 11 + 2}, $${i * 11 + 3}, $${i * 11 + 4}, $${i * 11 + 5}, $${i * 11 + 6}, $${i * 11 + 7}, $${i * 11 + 8}, $${i * 11 + 9}, $${i * 11 + 10}, $${(i + 1) * 11})`).join(', ')} `,
    ticketRows.flatMap((t) => [t.id, t.key, t.title, t.description, t.status, t.priority, t.labels, t.created_by, t.updated_by, t.created_at, t.updated_at]),
  );

  await client.query(
    `INSERT INTO comments (id, ticket_id, author, body, created_at)
     VALUES ${comments.map((_, i) => `($${i * 5 + 1}, $${i * 5 + 2}, $${i * 5 + 3}, $${i * 5 + 4}, $${i * 5 + 5})`).join(', ')} `,
    comments.flatMap((c) => [c.id, c.ticket_id, c.author, c.body, c.created_at]),
  );

  // Reset sequences so the next created ticket continues after the demo set.
  await client.query(`SELECT setval('tickets_id_seq', (SELECT max(id) FROM tickets))`);
  await client.query(`SELECT setval('comments_id_seq', (SELECT max(id) FROM comments))`);

  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  const e = err as { code?: string; message: string };
  if (e.code === '42P01') {
    console.error('[seed] the schema is missing — run `npm run db:schema` first.');
  } else {
    console.error(`[seed] failed: ${e.message}`);
  }
  process.exit(1);
} finally {
  await client.end();
}

const byStatus = (s: SeedTicket['status']): number => tickets.filter((t) => t.status === s).length;
console.log(
  `[seed] wiped and re-seeded: ${tickets.length} tickets ` +
    `(${byStatus('open')} open, ${byStatus('in_progress')} in_progress, ${byStatus('done')} done, ${byStatus('cancelled')} cancelled), ` +
    `${comments.length} comments.`,
);
