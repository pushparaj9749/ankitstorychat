-- Device-reported submission history is not proof of ownership or acceptance.
-- Keep it separate from canonical submissions and never store chats or drafts.
CREATE TABLE IF NOT EXISTS local_submission_history (
  account_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  creator_name TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  reported_status TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (account_id, submission_id),
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_local_submission_history_account ON local_submission_history(account_id, submitted_at DESC);
