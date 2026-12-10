import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '..');
const dir = path.join(root, 'content/stories/second-love-ahaan');
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));

describe('Second Love', () => {
  const story = read('story');
  const chars = read('characters');
  const world = read('world');
  const scenes = read('scenes');
  const memory = read('memory');
  test('credits Saima in both story and manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'content/manifest.json'), 'utf8'));
    expect(manifest.stories.find((s: { id: string }) => s.id === story.id).creator.name).toBe('Saima');
    expect(story.creator.name).toBe('Saima');
    expect(manifest.contentVersion).toBeGreaterThanOrEqual(82);
  });
  test('keeps Ahaan, player agency, slow romance and an open ending', () => {
    expect(chars.characters.some((c: { name: string }) => c.name === 'Ahaan Khan')).toBe(true);
    expect(JSON.stringify(world.rules)).toMatch(/billionaire/i);
    expect(JSON.stringify(world.rules)).toMatch(/Only player chooses/i);
    expect(JSON.stringify(world.rules)).toMatch(/slowly/i);
    expect(JSON.stringify(memory)).toMatch(/lost faith in love/i);
    expect(scenes.scenes[0].id).toBe(story.openingSceneId);
    expect(scenes.endings).toEqual([]);
  });
  test('cover and seven unique gallery assets exist', () => {
    expect(story.media.gallery).toHaveLength(8);
    expect(new Set(story.media.gallery.map((g: { file: string }) => g.file)).size).toBe(8);
    for (const item of story.media.gallery) expect(fs.existsSync(path.join(dir, item.file))).toBe(true);
  });
});
