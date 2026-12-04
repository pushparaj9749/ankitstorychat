import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '..');
const dir = path.join(root, 'content/stories/college-se-saath-tak');
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));

describe('College Se Saath Tak', () => {
  const story = read('story');
  const chars = read('characters');
  const world = read('world');
  const scenes = read('scenes');
  const memory = read('memory');
  test('credits Sonu and is in the manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'content/manifest.json'), 'utf8'));
    const entry = manifest.stories.find((s: { id: string }) => s.id === story.id);
    expect(entry.creator.name).toBe('Sonu');
    expect(story.creator.name).toBe('Sonu');
    expect(manifest.contentVersion).toBeGreaterThanOrEqual(81);
  });
  test('begins in college with Arti, lets player choose and continues after optional marriage', () => {
    expect(chars.characters.some((c: { name: string }) => c.name === 'Arti')).toBe(true);
    expect(scenes.scenes[0].id).toBe(story.openingSceneId);
    expect(scenes.scenes[0].narration.join(' ')).toContain('Arti');
    expect(scenes.endings).toEqual([]);
    expect(world.rules.join(' ')).toMatch(/Only the player controls/);
    expect(world.rules.join(' ')).toMatch(/continue into married life/);
    expect(world.rules.join(' ')).toMatch(/never guaranteed/);
    expect(JSON.stringify(memory)).toMatch(/Prakash Sharma/);
    expect(story.userRole).toContain('{{playerName}}');
  });
  test('has eight unique and existing media files', () => {
    expect(story.media.gallery).toHaveLength(8);
    expect(new Set(story.media.gallery.map((g: { file: string }) => g.file)).size).toBe(8);
    for (const item of story.media.gallery) expect(fs.existsSync(path.join(dir, item.file))).toBe(true);
  });
});
