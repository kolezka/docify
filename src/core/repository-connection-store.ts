import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Installation } from '../http/github-repository-connections.ts';

type Connection = Installation & { key: string };

// Installation identities belong to this server, not to an exported documentation store.
export class RepositoryConnectionStore {
  private db: Database;
  constructor(home: string) {
    this.db = new Database(join(home, 'repository-connections.sqlite'), { create: true });
    this.db.exec(`PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS connections (
      key TEXT PRIMARY KEY, app TEXT NOT NULL, id INTEGER NOT NULL, account TEXT NOT NULL, UNIQUE(app,id)
    );`);
  }
  connect(app: string, installation: Installation): Connection {
    return this.db.query<Connection, [string, string, number, string]>(`INSERT INTO connections(key,app,id,account) VALUES(?,?,?,?) ON CONFLICT(app,id) DO UPDATE SET account=excluded.account RETURNING key,id,account`).get(randomUUID(), app, installation.id, installation.account)!;
  }
  list(app: string): Connection[] {
    return this.db.query<Connection,[string]>('SELECT key,id,account FROM connections WHERE app=? ORDER BY account').all(app);
  }
  get(app: string, key: string): Connection | null {
    return this.db.query<Connection,[string,string]>('SELECT key,id,account FROM connections WHERE app=? AND key=?').get(app,key);
  }
  disconnect(key: string): void { this.db.query('DELETE FROM connections WHERE key=?').run(key); }
  close(): void { this.db.close(); }
}
