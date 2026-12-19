jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn() }));

import { buildPrivateNotes, buildStateExtractionMessages, buildSystemPrompt, focusedCharacterDetails } from '../src/lib/engine';
import { renderMemoryBlock } from '../src/lib/storyMemoryCore';
import { inferPresence } from '../src/lib/scenePresence';
import { createInitialState } from '../src/types';
import { createInitialWorldState } from '../src/lib/worldState';
import type { CharacterKnowledgeRecord, ChatMessage, LocalProfile, Playthrough, RelationshipStateRecord, StoryBundle, StoryEventRecord } from '../src/types';

const character = (id: string, name: string, background: string) => ({
  id, name, role: 'adult student', personality: 'thoughtful', background,
  goals: ['study'], fears: ['letting friends down'], likes: ['chai'], dislikes: ['unfairness'],
  speakingStyle: 'witty', sampleLine: 'Hello', relationshipWithUser: 'new acquaintance', knowledge: [],
});
const bundle = {
  meta: { id: 'test-story' },
  story: { title: 'Test', tone: 'warm', userRole: '{{playerName}}', setting: 'campus', openingSceneId: 'start', safetyNotes: [] },
  characters: { characters: [
    character('meera', 'Meera', 'Meera quietly supports her family and wants to study.'),
    character('sameera', 'Sameera', 'Sameera is stern at work but kind with friends.'),
    character('third', 'A.*', 'This name contains punctuation.'),
  ] },
  world: { premise: 'Campus', rules: [], lore: [], locations: [] },
  scenes: { scenes: [{ id: 'start', narration: ['*Meera enters.*'], fallbackLines: [], choices: [] }] },
  memory: { shortTermWindow: 20, seedMemories: [], extractionHints: [], neverRemember: [] },
} as unknown as StoryBundle;
const playthrough = {
  id: 'p', storyId: 'test-story', currentSceneId: 'start', state: createInitialState(), messageCount: 10,
} as Playthrough;
const profile = { nickname: 'Raj', ageGroup: '18+' } as LocalProfile;
const message = (text: string): ChatMessage => ({
  id: 'm', playthroughId: 'p', role: 'user', speaker: null, text, sceneId: null, createdAt: '2026-01-01',
});
const input = (history: ChatMessage[] = []) => ({ bundle, profile, playthrough, memories: [], history });

describe('immersive prompt uses relevant authored depth without inventing presence', () => {
  test('matches whole character names, not a substring of another name', () => {
    const details = focusedCharacterDetails(input([message('Sameera, what do you think?')]));
    expect(details).toContain('Sameera is stern at work');
    expect(details).not.toContain('Meera quietly supports');
    expect(details).toContain('not proof of presence or knowledge');
  });

  test('focuses present characters and keeps sensitive background inside private notes', () => {
    const worldState = createInitialWorldState(playthrough, bundle);
    worldState.presentCharacters = ['meera'];
    const i = { ...input([message('Tell Sameera hello')]), worldState };
    const details = focusedCharacterDetails(i);
    expect(details).toContain('Meera quietly supports');
    expect(details).toContain('Sameera is stern at work');
    expect(details).not.toContain('This name contains punctuation');
    const notes = buildPrivateNotes(i);
    expect(notes.indexOf('FOCUSED CHARACTER DETAILS')).toBeGreaterThan(notes.indexOf('PRIVATE NARRATOR NOTES'));
    expect(notes.indexOf('FOCUSED CHARACTER DETAILS')).toBeLessThan(notes.indexOf('END OF PRIVATE NARRATOR NOTES'));
  });

  test('background size is bounded and opening fallback ends after the early turns', () => {
    const longBundle = { ...bundle, characters: { ...bundle.characters, characters: bundle.characters.characters.map((c) => ({ ...c, background: 'x'.repeat(5000) })) } };
    const first = { ...input(), bundle: longBundle, playthrough: { ...playthrough, messageCount: 0 } };
    expect(focusedCharacterDetails(first).length).toBeLessThan(500);
    expect(focusedCharacterDetails(first)).toContain('Meera');
    expect(focusedCharacterDetails({ ...first, playthrough })).toBe('');
  });

  test('prompts encourage earned emotions, agency, and evidence-based memory', () => {
    const prompt = buildSystemPrompt({ ...input(), stateMode: 'separate' }, '18+');
    expect(prompt).toContain('a sincere apology may help, but does not automatically erase hurt');
    expect(prompt).toContain('no fixed romance arc or forced twist');
    expect(prompt).toContain("NEVER decide the reader's actions");
    const [extractor] = buildStateExtractionMessages({ bundle, playthrough, playerName: 'Raj', userText: 'Sorry', assistantText: 'Meera is still upset.' });
    expect(extractor.content).toContain('Do not infer private feelings from politeness');
    expect(extractor.content).toContain('Omit unchanged hearts');
  });
});

describe('bounded archive rendering keeps different kinds of context', () => {
  const event = (n: number): StoryEventRecord => ({
    id: `e${n}`, storyId: 'test-story', playthroughId: 'p', seq: n, occurredAt: '2026-01-01',
    type: n === 1 ? 'marriage' : 'emotional', summary: n === 1 ? 'A marriage milestone.' : `Meaningful event ${n} ` + 'x'.repeat(110),
    importance: n === 1 ? 4 : 2, importanceLabel: n === 1 ? 'VERY_HIGH' : 'MEDIUM', confidence: 'high',
    source: 'narrator', sourceMessageIds: [], sceneId: null, location: null, objectNames: [], participants: [],
    pairKeys: [], keywords: [], status: 'active', storyDay: null, createdAt: '2026-01-01', archived: false,
  });
  const knowledge = { id: 'k', characterName: 'Meera', fact: 'Raj told her about his fear', source: 'told', confidence: 'high' } as CharacterKnowledgeRecord;
  const relationship = { a: { name: 'Raj' }, b: { name: 'Meera' }, status: 'friends', confidence: 'high', history: [], sourceEventIds: [] } as unknown as RelationshipStateRecord;

  test('preserves knowledge and raw evidence even when many events compete for space', () => {
    const text = renderMemoryBlock({ relationships: [relationship], events: Array.from({ length: 20 }, (_, i) => event(i + 1)), knowledge: [knowledge],
      evidence: [{ role: 'user', speaker: null, text: 'I shared my fear with Meera.' }], currentSeq: 25, charBudget: 900 });
    expect(text.length).toBeLessThanOrEqual(900);
    expect(text).toContain('Meera knows: Raj told her about his fear');
    expect(text).toContain('I shared my fear with Meera.');
    expect(text).toContain('A marriage milestone.');
    expect(text).toContain('CURRENT RELATIONSHIP STATE');
    expect(text).toContain('RELEVANT PAST EVENTS');
  });

  test('selected events are rendered oldest first and empty headings are not emitted', () => {
    const text = renderMemoryBlock({ relationships: [], events: [event(8), event(1), event(5)], knowledge: [], currentSeq: 8 });
    expect(text.indexOf('#1 ')).toBeLessThan(text.indexOf('#5 '));
    expect(text.indexOf('#5 ')).toBeLessThan(text.indexOf('#8 '));
    const tooSmall = renderMemoryBlock({ relationships: [relationship], events: [], knowledge: [], currentSeq: 1, charBudget: 20 });
    expect(tooSmall).toBe('');
  });
});

describe('remote dialogue does not teleport people into the room', () => {
  const cast = [{ id: 'meera', name: 'Meera' }, { id: 'sameera', name: 'Sameera' }];
  test.each(['phone pe', 'video call', 'telephone'])('a %s speaker stays physically elsewhere', (channel) => {
    expect(inferPresence(cast, ['meera'], `Sameera (${channel}): "Hello!"`)).toBeNull();
  });
  test('remote speech never removes someone who was already present', () => {
    expect(inferPresence(cast, ['meera', 'sameera'], 'Sameera (phone pe): "Hello!"')).toBeNull();
  });
  test('an actual arrival or a local line still establishes presence', () => {
    expect(inferPresence(cast, ['meera'], '*Sameera andar aa gayi.*\nSameera: "Hi!"')).toEqual(['meera', 'sameera']);
    expect(inferPresence(cast, ['meera'], 'Sameera (phone pe): "Hello!"\nSameera: "Main yahin hoon."')).toEqual(['meera', 'sameera']);
  });
});
