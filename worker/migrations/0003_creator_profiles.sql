-- Public creator ids are random and distinct from private account ids.
-- One row per account; never infer ownership from a display name.
CREATE TABLE IF NOT EXISTS creator_profiles (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

-- Private provenance for curated stories. These source ids are admin-verified,
-- not published, and never derived from names or unverified local history.
CREATE TABLE IF NOT EXISTS creator_story_sources (
  story_dir TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_creator_sources_submission ON creator_story_sources(submission_id);

-- Idempotently backfill existing accounts; new profiles are created lazily.
INSERT OR IGNORE INTO creator_profiles (id, account_id, created_at)
SELECT 'creator_' || lower(hex(randomblob(16))), id, created_at FROM accounts;

INSERT OR IGNORE INTO creator_story_sources (story_dir, submission_id) VALUES ('island-survival-hidden-system', 'idea_mx0bgc02_8ok0wv0e');
INSERT OR IGNORE INTO creator_story_sources (story_dir, submission_id) VALUES ('college-se-saath-tak', 'idea_mx8hc39x_ouqdh2bu');
INSERT OR IGNORE INTO creator_story_sources (story_dir, submission_id) VALUES ('second-love-ahaan', 'idea_mxhfd938_cbixqbs6');
INSERT OR IGNORE INTO creator_story_sources (story_dir, submission_id) VALUES ('wrong-number-right-mafia', 'idea_mxhf5glw_4gz5j2lh');
INSERT OR IGNORE INTO creator_story_sources (story_dir, submission_id) VALUES ('you-promise-me-forever', 'idea_mxhf06hs_0961uqcf');
