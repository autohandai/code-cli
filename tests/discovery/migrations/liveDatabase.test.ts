/** @license Apache-2.0 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertCatalogStatement, MAX_LIVE_TABLES, openReadOnlySqlite, readLiveCatalog, readPostgresCatalog, readSqliteCatalog, redactSecrets, resolveDatabaseReference,
  STATEMENT_TIMEOUT_MS, type CatalogConnection,
} from '../../../src/discovery/migrations/liveDatabase.js';
import { cleanupFixtures, temporaryDirectory } from './fixture.js';

// The global setup replaces node:sqlite with a stub; these tests need the real engine.
vi.unmock('node:sqlite');

afterEach(cleanupFixtures);

const POSTGRES = 'postgres://admin:s3cr3t-pass@db.internal:5432/shop?sslmode=require';

async function sqliteFixture(): Promise<{ directory: string; file: string }> {
  const directory = await temporaryDirectory();
  const file = path.join(directory, 'app.db');
  const database = new DatabaseSync(file);
  database.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL, name TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), total REAL);
    CREATE INDEX orders_customer ON orders(customer_id);
    INSERT INTO customers (email, name) VALUES ('private-person@example.com', 'Private Person'), ('b@example.com', NULL);
    INSERT INTO orders (customer_id, total) VALUES (1, 9.5);
  `);
  database.close();
  return { directory, file };
}

describe('resolveDatabaseReference', () => {
  it('keeps only engine, host and database name in what may be shown or stored', () => {
    const reference = resolveDatabaseReference(POSTGRES);
    expect(reference.target).toEqual({ engine: 'postgresql', label: 'db.internal/shop', slug: 'postgresql-db-internal-shop' });
    expect(JSON.stringify(reference.target)).not.toMatch(/admin|s3cr3t|sslmode/);
    expect(resolveDatabaseReference('mysql://root:pw@10.0.0.4/app').target).toMatchObject({ engine: 'mysql', label: '10.0.0.4/app' });
  });

  it('recognises SQLite by scheme or extension and reads env: references from the environment', () => {
    expect(resolveDatabaseReference('sqlite:./data/app.db').target).toEqual({ engine: 'sqlite', label: 'app.db', slug: 'sqlite-app-db' });
    expect(resolveDatabaseReference('data/store.sqlite3')).toMatchObject({ secret: 'data/store.sqlite3', target: { engine: 'sqlite' } });
    expect(resolveDatabaseReference('env:SHOP_DB', { SHOP_DB: POSTGRES }).target.label).toBe('db.internal/shop');
    expect(() => resolveDatabaseReference('env:MISSING', {})).toThrow('Environment variable MISSING is not set');
    expect(resolveDatabaseReference('whatever').target.engine).toBe('unknown');
  });
});

describe('redactSecrets', () => {
  it('removes the reference itself and anything shaped like credentials', () => {
    expect(redactSecrets(`connect ECONNREFUSED ${POSTGRES}`, [POSTGRES])).toBe('connect ECONNREFUSED [redacted]');
    expect(redactSecrets('failed for mysql://root:hunter2@host/db and password=abc123;')).toBe('failed for mysql://[redacted]@host/db and password=[redacted];');
    expect(redactSecrets('nothing secret here')).toBe('nothing secret here');
  });
});

describe('assertCatalogStatement', () => {
  it('accepts catalog reads and the fixed read-only session settings', () => {
    for (const sql of [
      'SELECT name FROM sqlite_master WHERE type = \'table\'', 'PRAGMA table_info("orders")', 'PRAGMA query_only = ON',
      'SET default_transaction_read_only = on', `SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`, 'SELECT count(*) AS total FROM "update"',
    ]) expect(() => assertCatalogStatement(sql), sql).not.toThrow();
  });

  it('refuses anything that could change data, change the session, or run a second statement', () => {
    for (const sql of [
      'DROP TABLE customers', 'DELETE FROM customers', 'UPDATE customers SET name = 1', 'INSERT INTO customers VALUES (1)', 'CREATE TABLE x (id int)',
      'SELECT 1; DROP TABLE customers', 'SELECT * INTO backup FROM customers', 'PRAGMA writable_schema = 1', 'PRAGMA journal_mode = DELETE',
      'SET default_transaction_read_only = off', 'COPY customers TO \'/tmp/x\'', 'ATTACH DATABASE \'x\' AS y', 'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d', '',
    ]) expect(() => assertCatalogStatement(sql), sql).toThrow(/Refused/);
  });
});

describe('readSqliteCatalog', () => {
  it('reads tables, columns, indexes, foreign keys and row counts without reading or changing rows', async () => {
    const { directory, file } = await sqliteFixture();
    const before = createHash('sha256').update(await readFile(file)).digest('hex');

    const result = await readSqliteCatalog(resolveDatabaseReference('sqlite:app.db'), directory);

    expect(result.status).toBe('assessed');
    expect(result.data).toMatchObject({ engine: 'sqlite', target: 'app.db', truncated: false });
    expect(result.data!.tables.map(table => ({ name: table.name, columns: table.columns.map(column => `${column.name}:${column.type}`), indexes: table.indexes, foreignKeys: table.foreignKeys, rowCount: table.rowCount }))).toEqual([
      { name: 'customers', columns: ['id:integer', 'email:text', 'name:text'], indexes: 0, foreignKeys: 0, rowCount: 2 },
      { name: 'orders', columns: ['id:integer', 'customer_id:integer', 'total:real'], indexes: 1, foreignKeys: 1, rowCount: 1 },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/private-person|Private Person/);
    expect(JSON.stringify(result)).not.toContain(directory);
    expect(createHash('sha256').update(await readFile(file)).digest('hex')).toBe(before);
  });

  it('opens the database so that the connection itself cannot write', async () => {
    const { file } = await sqliteFixture();
    const database = await openReadOnlySqlite(file);
    try {
      expect(() => database.exec('DELETE FROM customers')).toThrow(/readonly/i);
      expect(() => database.exec('CREATE TABLE intruder (id INTEGER)')).toThrow(/readonly/i);
    } finally {
      database.close();
    }
  });

  it('reports a missing file, a directory and a file that is not a database as not assessed, creating nothing', async () => {
    const directory = await temporaryDirectory();
    await writeFile(path.join(directory, 'notes.db'), 'this is not sqlite');

    const missing = await readSqliteCatalog(resolveDatabaseReference('sqlite:missing.db'), directory);
    expect(missing).toEqual({ status: 'not_assessed', data: null, notAssessed: [{ what: 'missing.db', reason: 'SQLite file does not exist or is not a regular file' }] });
    await expect(readFile(path.join(directory, 'missing.db'))).rejects.toThrow();

    const garbage = await readSqliteCatalog(resolveDatabaseReference('sqlite:notes.db'), directory);
    expect(garbage.status).toBe('not_assessed');
    expect(garbage.notAssessed[0]!.reason).not.toContain(directory);
  });

  it('says so when the runtime has no SQLite support', async () => {
    const { directory } = await sqliteFixture();
    const result = await readSqliteCatalog(resolveDatabaseReference('sqlite:app.db'), directory, async () => { throw new Error('No such built-in module: node:sqlite'); });
    expect(result.notAssessed).toEqual([{ what: 'app.db', reason: 'this runtime has no built-in SQLite support' }]);
  });
});

describe('readPostgresCatalog against a fake connection', () => {
  function fake(tables: number, fail?: Error) {
    const statements: string[] = [];
    let closed = false;
    const connection: CatalogConnection = {
      async query(sql) {
        statements.push(sql);
        if (fail && statements.length === 3) throw fail;
        if (sql.includes('server_version')) return [{ version: '16.2' }];
        if (sql.includes('pg_database_size')) return [{ bytes: '8192000' }];
        if (sql.includes('pg_class')) return Array.from({ length: tables }, (_, index) => ({ name: `t${index}`, schema: index === 0 ? 'billing' : 'public', estimate: '42', indexes: '2', foreign_keys: '1' }));
        if (sql.includes('information_schema.columns')) return [{ schema: 'public', name: 't1', column_name: 'id', type: 'integer', nullable: 'NO' }];
        return [];
      },
      async close() { closed = true; },
    };
    return { connection, statements, isClosed: () => closed };
  }

  it('makes the session read-only and time-limited before any catalog query, and sends only allowlisted statements', async () => {
    const { connection, statements, isClosed } = fake(2);
    const result = await readPostgresCatalog(resolveDatabaseReference(POSTGRES), connection);

    expect(statements.slice(0, 2)).toEqual(['SET default_transaction_read_only = on', `SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`]);
    for (const statement of statements) expect(() => assertCatalogStatement(statement)).not.toThrow();
    expect(result.status).toBe('assessed');
    expect(result.data).toMatchObject({ engine: 'postgresql', target: 'db.internal/shop', version: '16.2', sizeBytes: 8192000 });
    expect(result.data!.tables).toMatchObject([
      { name: 'billing.t0', rowCount: 42, indexes: 2, foreignKeys: 1, columns: [] },
      { name: 't1', columns: [{ name: 'id', type: 'integer', nullable: false }] },
    ]);
    expect(isClosed()).toBe(true);
  });

  it('caps the table count and reports the truncation', async () => {
    const result = await readPostgresCatalog(resolveDatabaseReference(POSTGRES), fake(MAX_LIVE_TABLES + 1).connection);
    expect(result.status).toBe('partial');
    expect(result.data!.tables).toHaveLength(MAX_LIVE_TABLES);
    expect(result.data!.truncated).toBe(true);
  });

  it('records a driver failure without the connection string and still closes the connection', async () => {
    const { connection, isClosed } = fake(1, new Error(`could not connect to ${POSTGRES}`));
    const result = await readPostgresCatalog(resolveDatabaseReference(POSTGRES), connection);
    expect(result.status).toBe('not_assessed');
    expect(JSON.stringify(result)).not.toMatch(/s3cr3t|admin/);
    expect(isClosed()).toBe(true);
  });
});

describe('readLiveCatalog', () => {
  it('reports engines without a bundled driver as not assessed instead of attempting a connection', async () => {
    const directory = await temporaryDirectory();
    const postgres = await readLiveCatalog(resolveDatabaseReference(POSTGRES), directory);
    expect(postgres).toMatchObject({ status: 'not_assessed', data: null });
    expect(postgres.notAssessed[0]!.reason).toContain('no PostgreSQL driver is bundled');
    expect(JSON.stringify(postgres)).not.toMatch(/s3cr3t|admin/);
    expect((await readLiveCatalog(resolveDatabaseReference('mysql://u:p@h/d'), directory)).notAssessed[0]!.reason).toContain('not implemented');
    expect((await readLiveCatalog(resolveDatabaseReference('ftp-ish'), directory)).status).toBe('not_assessed');
  });
});
