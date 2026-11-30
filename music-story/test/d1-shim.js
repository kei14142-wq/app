// テスト・Node での簡易起動用: Cloudflare D1 の API を Node 組み込みの SQLite で再現する
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

class Statement {
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...args) {
    return new Statement(this.db, this.sql, args);
  }
  async first() {
    const row = this.db.prepare(this.sql).get(...this.args);
    return row ? { ...row } : null;
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.args).map((r) => ({ ...r })) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args);
    return { meta: { changes: Number(r.changes) } };
  }
}

export function createD1(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  const fresh = !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'users'").get();
  if (fresh) for (const f of readdirSync(MIGRATIONS).sort()) db.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  return {
    raw: db,
    prepare: (sql) => new Statement(db, sql),
    batch: async (stmts) => Promise.all(stmts.map((s) => s.run())),
  };
}
