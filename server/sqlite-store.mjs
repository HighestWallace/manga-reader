import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

// The existing sync API uses the small D1 statement interface. Keep its SQL and
// conflict handling while storing records on the self-hosted server's disk.
export class SQLiteStore {
  constructor(filename, migrations = new URL('../drizzle/', import.meta.url)) {
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
    this.db.exec('CREATE TABLE IF NOT EXISTS selfhost_migrations (name TEXT PRIMARY KEY)');
    for (const name of readdirSync(migrations).filter(n => n.endsWith('.sql')).sort()) {
      if (this.db.prepare('SELECT name FROM selfhost_migrations WHERE name=?').get(name)) continue;
      this.db.exec('BEGIN');
      try {
        this.db.exec(readFileSync(new URL(name, migrations), 'utf8'));
        this.db.prepare('INSERT INTO selfhost_migrations(name) VALUES(?)').run(name);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    }
  }
  prepare(sql) {
    const statement = this.db.prepare(sql);
    return { bind(...args) {
      const run = () => ({ success: true, results: [], meta: statement.run(...args) });
      return {
        first: async () => statement.get(...args) || null,
        all: async () => ({ results: statement.all(...args), success: true }),
        run: async () => run(),
        runSync: run,
      };
    } };
  }
  async batch(statements) {
    // Complete the transaction synchronously, so concurrent HTTP requests cannot
    // interleave statements on the same SQLite connection while awaiting I/O.
    this.db.exec('BEGIN');
    try { const results = statements.map(s => s.runSync()); this.db.exec('COMMIT'); return results; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  close() { this.db.close(); }
}
