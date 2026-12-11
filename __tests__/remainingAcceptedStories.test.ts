import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'content/manifest.json'), 'utf8'));

describe.each([
  ['wrong-number-right-mafia', 'Saima'],
  ['you-promise-me-forever', 'Salar'],
])('%s', (id, creator) => {
  const dir = path.join(root, 'content', 'stories', id);
  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, `${file}.json`), 'utf8'));
  const story = read('story');
  const world = read('world');
  const scenes = read('scenes');
  test('credits the submitter, has four unique images including the cover and retains agency', () => {
    expect(story.creator.name).toBe(creator);
    expect(manifest.stories.find((s: { id: string }) => s.id === id).creator.name).toBe(creator);
    expect(story.media.gallery).toHaveLength(4);
    expect(new Set(story.media.gallery.map((g: { file: string }) => g.file)).size).toBe(4);
    expect(story.media.gallery[0].file).toBe(story.media.cover);
    for (const g of story.media.gallery) expect(fs.existsSync(path.join(dir, g.file))).toBe(true);
    expect(JSON.stringify(world.rules)).toMatch(/Only the player decides/);
    expect(scenes.scenes[0].id).toBe(story.openingSceneId);
    expect(scenes.endings).toEqual([]);
  });
});

test('preserves both submissions’ central premises', () => {
  const read = (id: string, file: string) => JSON.parse(fs.readFileSync(path.join(root, 'content', 'stories', id, `${file}.json`), 'utf8'));
  const mafia = read('wrong-number-right-mafia', 'world');
  expect(JSON.stringify(mafia)).toMatch(/wrong.number/i);
  expect(JSON.stringify(mafia)).toMatch(/listen/i);
  const forever = read('you-promise-me-forever', 'world');
  expect(JSON.stringify(forever)).toMatch(/eighteen years/i);
  expect(JSON.stringify(forever)).toMatch(/Kiara/);
  expect(JSON.stringify(forever)).toMatch(/girlfriend/i);
});
