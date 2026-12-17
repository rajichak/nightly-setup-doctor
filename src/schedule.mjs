import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// Each launch within the same window drains the same job IDs, even after a restart.
export function activeWindow(runs, time = Date.now()) {
  const db = new DatabaseSync(join(runs, 'schedule.sqlite'));
  try {
    db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS windows (id TEXT PRIMARY KEY, deadline INTEGER)');
    let window = db.prepare('SELECT * FROM windows ORDER BY deadline DESC LIMIT 1').get();
    if (!window || window.deadline <= time) {
      const id = new Date(time).toISOString().replaceAll(':', '-');
      window = { id, deadline: time + 8 * 3600000 };
      db.prepare('INSERT INTO windows VALUES (?,?)').run(id, window.deadline);
    }
    db.exec('COMMIT');
    return { ...window };
  } finally { db.close(); }
}
