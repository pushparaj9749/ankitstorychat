/** Exercise repair and recall against the actual SQLite adapter, not only mocks. */
jest.mock('expo-sqlite', () => require('../preview/web/expo-sqlite-web.js'));

import { getDb, insertMessage, insertPlaythrough, listRecentMessagesAsc } from '../src/lib/db';
import { createSqliteStoryMemoryStore } from '../src/lib/storyMemoryStore';
import { createStoryMemoryEngine, ensureStoryMemoryReady, STORY_MEMORY_VERSION } from '../src/lib/storyMemory';
import { createInitialState, type Playthrough, type StoryBundle } from '../src/types';

const pt = {
  id: 'sqlite-memory-repair', storyId: 'sqlite-memory-story', label: 'test', status: 'active',
  currentSceneId: 'start', state: createInitialState(), progress: 0, messageCount: 12, endingId: null,
  mode: 'ai', providerId: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
} as Playthrough;
const bundle = { characters: { characters: [] }, world: { locations: [] } } as unknown as StoryBundle;

test('repair makes previously unindexed and long-reply details searchable without deleting chat rows', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  await getDb();
  await insertPlaythrough(pt);
  const words = Array.from({ length: 400 }, (_, i) => `longword${i}`);
  words.splice(1, 0, 'anokhipatari');
  await insertMessage({ id: 'repair-old', playthroughId: pt.id, role: 'assistant', speaker: 'Neelam', text: words.join(' '), sceneId: 'start', createdAt: pt.createdAt });
  const store = createSqliteStoryMemoryStore();
  const engine = createStoryMemoryEngine(store);
  await store.setMeta(pt.id, 'migrated', String(STORY_MEMORY_VERSION));
  await ensureStoryMemoryReady({ playthrough: pt, bundle, playerName: 'Ankit' }, engine);
  const result = await engine.memorySearch({ storyId: pt.storyId, playthroughId: pt.id, query: 'anokhipatari' });
  expect(result.evidence.some((e) => e.messageId === 'repair-old')).toBe(true);
  expect((await listRecentMessagesAsc(pt.id, 10)).map((m) => m.id)).toEqual(['repair-old']);
  jest.restoreAllMocks();
});
