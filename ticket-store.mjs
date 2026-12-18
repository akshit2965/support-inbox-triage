import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import fixtures from './data/sample-tickets.mjs';

export function openStore(filename, seed) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), {recursive: true, mode: 0o700});
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
  db.exec('BEGIN IMMEDIATE');
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tickets'").get();
    db.exec('CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, request_id TEXT UNIQUE, version INTEGER NOT NULL, body TEXT NOT NULL)');
    if (!exists && seed) {
      const insert = db.prepare('INSERT INTO tickets VALUES (?, NULL, 1, ?)');
      for (const fixture of fixtures) {
        const minutes = parseInt(fixture.received) * (fixture.received.includes('hr') ? 60 : 1);
        const createdAt = new Date(Date.now() - minutes * 60000).toISOString();
        insert.run(fixture.id, JSON.stringify({...fixture, createdAt}));
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const unpack = row => row && {...JSON.parse(row.body), version: row.version};
  const get = id => unpack(db.prepare('SELECT * FROM tickets WHERE id=?').get(id));
  const byRequest = key => unpack(db.prepare('SELECT * FROM tickets WHERE request_id=?').get(key));
  return {
    list: () => db.prepare('SELECT * FROM tickets ORDER BY rowid DESC').all().map(unpack),
    get, byRequest,
    insert(ticket, key) {
      db.prepare('INSERT INTO tickets VALUES (?, ?, 1, ?) ON CONFLICT(request_id) DO NOTHING')
        .run(ticket.id, key, JSON.stringify(ticket));
      return byRequest(key);
    },
    update(ticket, version) {
      const {changes} = db.prepare('UPDATE tickets SET body=?, version=version+1 WHERE id=? AND version=?')
        .run(JSON.stringify(ticket), ticket.id, version);
      if (!changes) throw Object.assign(new Error('This ticket changed. Reload it before saving.'), {status:409});
      return get(ticket.id);
    }
  };
}
