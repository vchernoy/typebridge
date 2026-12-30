/** Test doubles for the Cloudflare bindings: D1 over node:sqlite (with every real migration) and an in-memory R2. */
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { D1Like, D1StatementLike, R2Like } from './store';

/** D1 over node:sqlite, so the real migration and SQL run in tests. */
export class SqliteD1 implements D1Like {
  readonly db = new DatabaseSync(':memory:');
  /** Runs after every all() query, before its caller continues: lets a test interleave a request. */
  afterAll?: () => Promise<void>;
  constructor() {
    const dir = new URL('../migrations/', import.meta.url);
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()) this.db.exec(readFileSync(new URL(name, dir), 'utf8'));
  }
  private readonly raw = new WeakMap<D1StatementLike, { sql: string; values: unknown[] }>();
  /** Like D1's batch: one transaction, rolled back whole if a statement fails. */
  async batch<T>(statements: D1StatementLike[]): Promise<{ results: T[] }[]> {
    this.db.exec('BEGIN');
    try {
      const out = statements.map((statement) => {
        const { sql, values } = this.raw.get(statement)!;
        return { results: this.db.prepare(sql).all(...(values as never[])) as T[] };
      });
      this.db.exec('COMMIT');
      return out;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  prepare(sql: string): D1StatementLike {
    const db = this.db;
    const make = (values: unknown[]): D1StatementLike => {
      const statement = makeStatement(values);
      this.raw.set(statement, { sql, values });
      return statement;
    };
    const makeStatement = (values: unknown[]): D1StatementLike => ({
      bind: (...next) => make(next),
      first: async <T>() => (db.prepare(sql).get(...(values as never[])) as T | undefined) ?? null,
      all: async <T>() => {
        const results = db.prepare(sql).all(...(values as never[])) as T[];
        await this.afterAll?.();
        return { results };
      },
      run: async () => db.prepare(sql).run(...(values as never[])),
    });
    return make([]);
  }
}

export class MemoryR2 implements R2Like {
  readonly objects = new Map<string, Uint8Array>();
  async put(key: string, value: Uint8Array) {
    this.objects.set(key, value.slice());
  }
  async get(key: string) {
    const value = this.objects.get(key);
    return value ? { arrayBuffer: async () => value.slice().buffer } : null;
  }
  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}
