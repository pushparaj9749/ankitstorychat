import type { Env } from './submissions';
import { dbFor } from './accounts/store';

/** A public random creator id is independent of the private account id. */
export const CREATOR_ID_RE = /^creator_[0-9a-f]{32}$/;

/** Idempotent and race-safe: one creator profile per authenticated account. */
export async function ensureCreatorProfile(env: Env, accountId: string): Promise<void> {
  const id = `creator_${crypto.randomUUID().replace(/-/g, '')}`;
  await dbFor(env)
    .prepare('INSERT OR IGNORE INTO creator_profiles (id, account_id, created_at) VALUES (?, ?, ?)')
    .bind(id, accountId, new Date().toISOString())
    .run();
}

export interface CreatorLinks {
  bySubmission: Map<string, string>;
  byStory: Map<string, string>;
}

/**
 * Resolve only accepted, account-owned submissions. Never infer ownership from
 * creator names or unverified local history. Submission/account ids remain
 * private; only creator ids are returned to public callers.
 */
export async function creatorLinks(env: Env): Promise<CreatorLinks> {
  const db = dbFor(env);
  const linked = await db.prepare(
    `SELECT submissions.id AS submission_id, creator_profiles.id AS creator_id
     FROM submissions JOIN creator_profiles ON creator_profiles.account_id = submissions.account_id
     JOIN accounts ON accounts.id = submissions.account_id
     WHERE submissions.status = 'accepted' AND accounts.status = 'active'`,
  ).all<{ submission_id: string; creator_id: string }>();
  const sources = await db.prepare('SELECT story_dir, submission_id FROM creator_story_sources')
    .all<{ story_dir: string; submission_id: string }>();
  const bySubmission = new Map<string, string>();
  for (const row of linked.results ?? []) {
    if (CREATOR_ID_RE.test(row.creator_id)) bySubmission.set(row.submission_id, row.creator_id);
  }
  const byStory = new Map<string, string>();
  for (const row of sources.results ?? []) {
    const id = bySubmission.get(row.submission_id);
    if (id) byStory.set(row.story_dir, id);
  }
  return { bySubmission, byStory };
}

/** Immutable: cached asset-manifest objects must never be modified in place. */
export function addCreatorId<T extends Record<string, unknown>>(story: T, id?: string): T {
  if (!id || !CREATOR_ID_RE.test(id)) return story;
  const original = story.creator;
  if (!original || typeof original !== 'object' || Array.isArray(original)) return story;
  return { ...story, creator: { ...original, id } };
}
