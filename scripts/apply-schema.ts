/**
 * Creates the tickets database (if missing) and applies schema.sql. Idempotent.
 * Usage: npm run db:schema
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set — copy .env.example to .env first.');
  process.exit(1);
}

const target = new URL(url);
const dbName = target.pathname.replace(/^\//, '');

// 1. Ensure the database exists. CREATE DATABASE must run outside a transaction
//    and cannot target a db we are connected to, so connect to "postgres" first.
const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';

const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (existing.rowCount === 0) {
    await admin.query(`CREATE DATABASE ${dbName.replace(/'/g, "''")}`);
    console.log(`created database "${dbName}"`);
  } else {
    console.log(`database "${dbName}" already exists`);
  }
} finally {
  await admin.end();
}

// 2. Apply the schema in the target database.
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const schema = readFileSync(path.join(import.meta.dirname, '..', 'schema.sql'), 'utf8');
  await client.query(schema);
  console.log(`schema applied to "${dbName}"`);
} finally {
  await client.end();
}
