import express from 'express';
import { checkDatabase, pool } from './db.ts';

const app = express();
app.use(express.json());

// Phase 0: health check only. Ticket/comment routes land in Phase 1.
app.get('/api/health', async (_req, res) => {
  try {
    const db = await checkDatabase();
    res.json({ ok: true, service: 'ticket-system', database: db });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(503).json({ ok: false, error: { code: 'db_error', message } });
  }
});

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
