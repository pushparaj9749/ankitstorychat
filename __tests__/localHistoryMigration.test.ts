import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Exercise the deployed SQL with SQLite rather than only the worker's MemD1 shim.
test('local history migration and upsert are repeatable and account-scoped', async () => {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');
  db.run('CREATE TABLE accounts (id TEXT PRIMARY KEY)');
  const sql = readFileSync(join(__dirname, '..', 'worker/migrations/0002_local_submission_history.sql'), 'utf8');
  db.run(sql);
  db.run(sql);
  db.run("INSERT INTO accounts VALUES ('acc_one'), ('acc_two')");
  const upsert = `INSERT INTO local_submission_history
    (account_id, submission_id, type, title, creator_name, submitted_at, reported_status, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, submission_id) DO UPDATE SET
      reported_status = excluded.reported_status, synced_at = excluded.synced_at`;
  const values = ['acc_one', 'idea_old123', 'idea', 'Title', 'Creator', '2026-01-01T00:00:00Z', 'pending', '2026-01-01T00:00:00Z'];
  db.run(upsert, values);
  db.run(upsert, [...values.slice(0, 6), 'accepted', '2026-02-01T00:00:00Z']);
  db.run(upsert, ['acc_two', ...values.slice(1)]);
  expect(db.exec('SELECT account_id, reported_status FROM local_submission_history ORDER BY account_id')[0].values)
    .toEqual([['acc_one', 'accepted'], ['acc_two', 'pending']]);
  db.run("DELETE FROM accounts WHERE id = 'acc_one'");
  expect(db.exec('SELECT account_id FROM local_submission_history')[0].values).toEqual([['acc_two']]);
  db.close();
});
