# Creator identity and story provenance

Creator profiles use a random public `creator_<32 hex>` ID, separate from the private account ID. `creator_profiles.account_id` is unique, so multiple accepted submissions from one account can share one creator ID. Neither account IDs nor submission IDs are returned by the public profile API. Display names are not unique and must never be used to merge accounts.

`GET /api/manifest` adds `creator.id` to stories with a verified association. `GET /api/creators/<creator-id>` returns that creator's published story entries. Community stories are associated with their authenticated accepted submissions. Curated stories built from ideas need an explicit private provenance row in `creator_story_sources` (story directory + accepted submission ID); add an idempotent `INSERT OR IGNORE` in a new migration whenever publishing such a story. The ID must come from the actual submission record, never a name match or unverified device history. Do not expose this mapping through a public API.

Migration 0003 backfills random creator IDs for existing accounts and records the already verified story/submission pairs. It can safely run again. It does not merge accounts. Existing anonymous, missing, failed-to-mirror, or unconfirmed submissions remain unlinked until ownership is verified; similar names do not establish ownership. A D1 outage falls back to the existing catalog without guessed IDs. A creator profile endpoint responds 503 when identity storage is unavailable.

The app's creator-profile panel lists the current age-filtered catalog by creator ID. This UI change needs an app/JS release; a Worker deployment alone does not update installed clients. Real-device behavior and old-device history reconciliation still need verification.
