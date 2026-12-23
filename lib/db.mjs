import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const now = () => new Date().toISOString();

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS items (
      code TEXT PRIMARY KEY, data TEXT NOT NULL, ai TEXT, transcript TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0,
      position INTEGER, first_seen TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  const q = {
    get: db.prepare('SELECT * FROM items WHERE code = ?'),
    insert: db.prepare('INSERT INTO items (code, data, position, first_seen) VALUES (?, ?, ?, ?)'),
    update: db.prepare('UPDATE items SET data = ?, removed = 0 WHERE code = ?'),
    all: db.prepare('SELECT * FROM items WHERE removed = 0 ORDER BY position DESC'),
    pending: db.prepare('SELECT * FROM items WHERE removed = 0 AND ai IS NULL AND attempts < 3 ORDER BY position DESC'),
    ai: db.prepare('UPDATE items SET ai = ? WHERE code = ?'),
    transcript: db.prepare('UPDATE items SET transcript = ? WHERE code = ?'),
    attempt: db.prepare('UPDATE items SET attempts = attempts + 1 WHERE code = ?'),
    remove: db.prepare('UPDATE items SET removed = ? WHERE code = ?'),
    col: db.prepare('INSERT INTO collections VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name'),
    cols: db.prepare('SELECT * FROM collections'),
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    max: db.prepare('SELECT COALESCE(MAX(position), 0) hi FROM items'),
  };
  const row = (r) => r && { ...JSON.parse(r.data), ai: r.ai ? JSON.parse(r.ai) : null, transcript: r.transcript, firstSeen: r.first_seen };
  const tx = (fn) => {
    db.exec('BEGIN');
    try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  return {
    close: () => db.close(),
    getMeta: (key) => { const r = q.getMeta.get(key); return r ? JSON.parse(r.value) : null; },
    setMeta: (key, value) => q.setMeta.run(key, JSON.stringify(value)),
    items: () => q.all.all().map(row),
    item: (code) => row(q.get.get(code)),
    pending: () => q.pending.all().map(row),
    collections: () => q.cols.all().map((c) => ({ id: c.id, name: c.name })),
    saveCollections: (list) => tx(() => list.forEach((c) => q.col.run(c.id, c.name))),
    setAi: (code, ai) => q.ai.run(JSON.stringify(ai), code),
    setTranscript: (code, text) => q.transcript.run(text, code),
    resetAi: () => { db.exec("UPDATE items SET ai = NULL, attempts = 0; DELETE FROM meta WHERE key = 'taxonomy'"); },
    bumpAttempts: (code) => q.attempt.run(code),

    // A lista chega do salvo mais novo para o mais antigo.
    upsertItems(list) {
      return tx(() => {
        const fresh = list.filter((it) => !q.get.get(it.code));
        const { hi } = q.max.get();
        const isNew = new Set(fresh.map((it) => it.code));
        fresh.forEach((it, i) => {
          q.insert.run(it.code, JSON.stringify(it), hi + fresh.length - i, now());
        });
        for (const it of list) if (!isNew.has(it.code)) q.update.run(JSON.stringify(it), it.code);
        return isNew.size;
      });
    },

    // Só é chamada depois de uma varredura completa: o que não apareceu foi "dessalvo".
    markMissing(codes) {
      if (!codes.length) return 0;
      const seen = new Set(codes);
      return tx(() => {
        const gone = q.all.all().filter((r) => !seen.has(r.code));
        gone.forEach((r) => q.remove.run(1, r.code));
        return gone.length;
      });
    },
  };
}
