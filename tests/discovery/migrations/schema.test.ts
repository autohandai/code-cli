/** @license Apache-2.0 */
import { describe, expect, it } from 'vitest';
import {
  parseDjangoModels, parseDrizzleTables, parsePrismaModels, parseRailsSchema, parseSqlTables, parseTypeOrmEntities,
} from '../../../src/discovery/migrations/schema.js';

describe('parseSqlTables', () => {
  it('reads tables, columns, types and keys with line numbers, ignoring comments and table constraints', () => {
    const tables = parseSqlTables([
      '-- CREATE TABLE commented_out (id int);',
      '/* CREATE TABLE also_commented (id int); */',
      'CREATE TABLE customers (',
      '  id SERIAL PRIMARY KEY,',
      '  email VARCHAR(255) NOT NULL UNIQUE,',
      '  balance NUMERIC(10, 2) DEFAULT 0,',
      '  owner_id INTEGER REFERENCES users(id),',
      '  CONSTRAINT email_format CHECK (email LIKE \'%@%\')',
      ');',
      'create table if not exists `shop`.`orders` (id bigint not null, primary key (id));',
    ].join('\n'));

    expect(tables.map(table => [table.name, table.line])).toEqual([['customers', 3], ['orders', 10]]);
    expect(tables[0]!.columns).toEqual([
      { name: 'id', type: 'serial', nullable: false, primaryKey: true },
      { name: 'email', type: 'varchar(255)', nullable: false, primaryKey: false },
      { name: 'balance', type: 'numeric(10, 2)', nullable: true, primaryKey: false },
      { name: 'owner_id', type: 'integer', nullable: true, primaryKey: false },
    ]);
    expect(tables[0]!.foreignKeys).toBe(1);
    expect(tables[1]!.columns.map(column => column.name)).toEqual(['id']);
  });

  it('returns nothing for empty, unrelated or unbalanced input', () => {
    expect(parseSqlTables('')).toEqual([]);
    expect(parseSqlTables('SELECT * FROM customers; INSERT INTO t VALUES (1);')).toEqual([]);
    expect(parseSqlTables('CREATE TABLE broken (id int')).toEqual([]);
  });
});

describe('parsePrismaModels', () => {
  it('reads models, mapped names, scalar columns and the datasource provider', () => {
    const { tables, provider } = parsePrismaModels([
      'datasource db {', '  provider = "postgresql"', '  url = env("DATABASE_URL")', '}', '',
      'model Customer {', '  id Int @id', '  name String?', '  orders Order[]', '  @@map("customers")', '}', '',
      'model Order {', '  id Int @id', '  customerId Int', '  customer Customer @relation(fields: [customerId], references: [id])', '  @@index([customerId])', '}',
    ].join('\n'));

    expect(provider).toBe('postgresql');
    expect(tables.map(table => [table.name, table.line, table.columns.map(column => column.name)])).toEqual([
      ['customers', 6, ['id', 'name']],
      ['Order', 13, ['id', 'customerId']],
    ]);
    expect(tables[0]!.columns[1]).toEqual({ name: 'name', type: 'string', nullable: true, primaryKey: false });
    expect(tables[1]).toMatchObject({ foreignKeys: 1, indexes: 1, columnsParsed: true });
  });

  it('returns no tables and no provider for a schema without models', () => {
    expect(parsePrismaModels('generator client {\n  provider = "prisma-client-js"\n}\n')).toEqual({ tables: [], provider: null });
  });
});

describe('other schema sources', () => {
  it('reads a Rails schema with columns and indexes', () => {
    const tables = parseRailsSchema([
      'ActiveRecord::Schema[7.1].define(version: 2026_01_01) do',
      '  create_table "users", force: :cascade do |t|',
      '    t.string "email", null: false',
      '    t.datetime "created_at"',
      '    t.index ["email"], name: "index_users_on_email"',
      '  end',
      'end',
    ].join('\n'));
    expect(tables).toEqual([{ name: 'users', source: 'rails', columnsParsed: true, indexes: 1, line: 2, columns: [
      { name: 'email', type: 'string', nullable: false }, { name: 'created_at', type: 'datetime', nullable: true },
    ] }]);
  });

  it('reads table names only from Drizzle, TypeORM and Django, and marks the columns as not parsed', () => {
    expect(parseDrizzleTables('export const users = pgTable("users", { id: serial("id") });\nexport const posts = sqliteTable(\'posts\', {});'))
      .toEqual([
        { name: 'users', source: 'drizzle', columns: [], columnsParsed: false, line: 1 },
        { name: 'posts', source: 'drizzle', columns: [], columnsParsed: false, line: 2 },
      ]);
    expect(parseTypeOrmEntities('@Entity("accounts")\nexport class Account {}\n@Entity()\nclass Ledger {}\n@Entity({ name: "tx" })\nexport class Transaction {}').map(table => table.name))
      .toEqual(['accounts', 'Ledger', 'tx']);
    expect(parseDjangoModels('class Invoice(models.Model):\n    pass\n\nclass Helper:\n    pass\n').map(table => table.name)).toEqual(['Invoice']);
  });
});
