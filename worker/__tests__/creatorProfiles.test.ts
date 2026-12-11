import { signup } from '../src/accounts/service';
import { memD1, resetMemD1ForTests } from '../src/accounts/store';
import { acceptIdea, resetMemKvForTests, submitIdea, type Env } from '../src/submissions';
import { handleRequest, parseApiRoute, resetContentIndexForTests, resetRateLimiterForTests } from '../src/router';

const entries = ['first', 'second', 'other', 'unlinked'].map((id) => ({ id, storyDir: id, title: id, creator: { name: 'Same Name', avatar: null, verified: false } }));
function makeEnv(): Env {
  const manifest = JSON.stringify({ contentVersion: 1, stories: entries });
  const files: Record<string, string> = { 'content/manifest.json': manifest };
  for (const entry of entries) {
    for (const file of ['story', 'characters', 'world', 'scenes', 'memory']) {
      files[`content/stories/${entry.storyDir}/${file}.json`] = JSON.stringify(file === 'story' ? { id: entry.id, creator: entry.creator } : {});
    }
  }
  return { ASSETS: { fetch: async (input: RequestInfo | URL) => {
    const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname.slice(1);
    return files[pathname] ? new Response(files[pathname]) : new Response('Not Found', { status: 404 });
  } } as unknown as Env['ASSETS'] };
}

beforeEach(() => { resetMemD1ForTests(); resetMemKvForTests(); resetContentIndexForTests(); resetRateLimiterForTests(); });

async function user(env: Env, username: string) {
  const created = await signup(env, { username, password: 'kahani2026', displayName: 'Same Name' });
  if (!created.ok) throw new Error('signup failed');
  return created.value.account.id;
}
async function acceptedIdea(env: Env, accountId: string) {
  const result = await submitIdea(env, { creatorName: 'Same Name', title: 'Idea', concept: 'A college romance', genre: 'Romance' }, undefined, accountId);
  const { id } = await result.json() as { id: string };
  expect((await acceptIdea(env, id)).status).toBe(200);
  return id;
}
function get(env: Env, path: string) {
  return handleRequest(new Request(`https://beyondredeye.site${path}`), env);
}

test('same account is one creator, equal names on other accounts do not merge', async () => {
  const env = makeEnv();
  const firstAccount = await user(env, 'creatorone');
  const secondAccount = await user(env, 'creatortwo');
  const ids = [await acceptedIdea(env, firstAccount), await acceptedIdea(env, firstAccount), await acceptedIdea(env, secondAccount)];
  for (let i = 0; i < ids.length; i++) memD1.creatorStorySources.set(entries[i].storyDir, ids[i]);
  const response = await get(env, '/api/manifest');
  const manifest = await response.json() as { stories: Array<{ id: string; creator: { id?: string } }> };
  const [a, b, c, d] = manifest.stories;
  expect(a.creator.id).toMatch(/^creator_[0-9a-f]{32}$/);
  expect(a.creator.id).toBe(b.creator.id);
  expect(c.creator.id).not.toBe(a.creator.id);
  expect(d.creator.id).toBeUndefined();
  expect(JSON.stringify(manifest)).not.toContain(firstAccount);
  expect(JSON.stringify(manifest)).not.toContain(ids[0]);
  const profile = await get(env, `/api/creators/${a.creator.id}`);
  const body = await profile.json() as { stories: Array<{ id: string }> };
  expect(profile.status).toBe(200);
  expect(body.stories.map((s) => s.id)).toEqual(['first', 'second']);
  const pkg = await get(env, '/api/stories/first?gallery=full');
  expect(((await pkg.json()) as { story: { creator: { id: string } } }).story.creator.id).toBe(a.creator.id);
  const story = await get(env, '/api/stories/first/story.json?gallery=full');
  expect(((await story.json()) as { creator: { id: string } }).creator.id).toBe(a.creator.id);
});

test('creator ids are allowlisted and disabled accounts are not exposed', async () => {
  expect(parseApiRoute('/api/creators/../../etc')).toEqual({ kind: 'not-found' });
  expect(parseApiRoute('/api/creators/acc_private')).toEqual({ kind: 'not-found' });
  const env = makeEnv();
  const accountId = await user(env, 'disabledone');
  const id = await acceptedIdea(env, accountId);
  memD1.creatorStorySources.set('first', id);
  const publicId = memD1.creatorProfiles.get(accountId)!.id;
  memD1.accounts.get(accountId)!.status = 'disabled';
  expect((await get(env, `/api/creators/${publicId}`)).status).toBe(404);
});
