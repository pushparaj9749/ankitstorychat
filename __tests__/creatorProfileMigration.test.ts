import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('creator migration preserves accounts, is repeatable and keeps one random public ID per account', async () => {
  const SQL = await require('sql.js')();
  const db = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');
  db.run('CREATE TABLE accounts (id TEXT PRIMARY KEY, created_at TEXT NOT NULL)');
  db.run("INSERT INTO accounts VALUES ('acc_one','2026-01-01'), ('acc_two','2026-01-01')");
  const sql = readFileSync(join(__dirname, '..', 'worker/migrations/0003_creator_profiles.sql'), 'utf8');
  db.run(sql);
  const before = db.exec('SELECT account_id, id FROM creator_profiles ORDER BY account_id')[0].values;
  expect(before).toHaveLength(2);
  expect(before[0][1]).toMatch(/^creator_[0-9a-f]{32}$/);
  expect(before[1][1]).not.toBe(before[0][1]);
  db.run(sql);
  expect(db.exec('SELECT account_id, id FROM creator_profiles ORDER BY account_id')[0].values).toEqual(before);
  expect(db.exec('SELECT count(*) FROM accounts')[0].values[0][0]).toBe(2);
  expect(() => db.run("INSERT INTO creator_profiles VALUES ('creator_other','acc_one','2026-01-01')")).toThrow();
  db.run("DELETE FROM accounts WHERE id = 'acc_one'");
  expect(db.exec('SELECT account_id FROM creator_profiles')[0].values).toEqual([['acc_two']]);
  db.close();
});
