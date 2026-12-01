import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '..');
const dir = path.join(root, 'content/stories/ek-ghar-do-dil');
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, `${file}.json`), 'utf8'));

describe('Ek Ghar, Do Dil', () => {
  const story = read('story');
  const characters = read('characters');
  const world = read('world');
  const scenes = read('scenes');
  const memory = read('memory');

  test('is listed and credits Ankit', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'content/manifest.json'), 'utf8'));
    const entry = manifest.stories.find((s: { id: string }) => s.id === story.id);
    expect(entry.creator.name).toBe('Ankit');
    expect(entry.storyDir).toBe('ek-ghar-do-dil');
    expect(manifest.contentVersion).toBeGreaterThanOrEqual(80);
  });

  test('maintains the agreed slow-burn, jealousy, setting and agency', () => {
    const all = JSON.stringify({ story, characters, world, memory });
    expect(all).toMatch(/well-settled/);
    expect(all).toMatch(/flirt/i);
    expect(all).toMatch(/jealous/i);
    expect(all).toMatch(/no established love/i);
    expect(all).toMatch(/26.*25.*25/);
    expect(all).toMatch(/fake engagement/i);
    expect(all).toMatch(/boundar/i);
    expect(world.rules.join(' ')).toMatch(/Only the player controls/);
    expect(world.rules.join(' ')).toMatch(/substantial time/);
    expect(scenes.scenes[0].id).toBe(story.openingSceneId);
    expect(scenes.scenes[0].narration.join(' ')).toMatch(/Meera/);
    expect(scenes.scenes[0].narration.join(' ')).toMatch(/Kavya/);
    expect(scenes.endings).toEqual([]);
  });

  test('cover and distinct gallery assets exist with valid character references', () => {
    const gallery = story.media.gallery;
    expect(gallery).toHaveLength(8);
    expect(new Set(gallery.map((g: { file: string }) => g.file)).size).toBe(8);
    for (const item of gallery) {
      expect(fs.existsSync(path.join(dir, item.file))).toBe(true);
      if (item.characterId) expect(characters.characters.some((c: { id: string }) => c.id === item.characterId)).toBe(true);
    }
  });
});
