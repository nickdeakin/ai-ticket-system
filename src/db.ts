import pg from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set — copy .env.example to .env and fill it in.');
  process.exit(1);
}

export const pool = new pg.Pool({ connectionString, max: 5 });

pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message);
});

/** Round-trip check used by GET /api/health. */
export async function checkDatabase(): Promise<{ now: string }> {
  const { rows } = await pool.query('SELECT now() AS now');
  return { now: rows[0].now as string };
}
