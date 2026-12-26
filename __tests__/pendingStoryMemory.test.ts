import { trackStoryMemoryWrite, waitForStoryMemoryWrite } from '../src/lib/pendingStoryMemory';

test('a reopened screen waits for the same journey’s unfinished memory write', async () => {
  let finish!: () => void;
  const task = new Promise<void>((resolve) => { finish = resolve; });
  const tracked = trackStoryMemoryWrite('journey-a', task);
  let ready = false;
  const wait = waitForStoryMemoryWrite('journey-a').then(() => { ready = true; });
  await waitForStoryMemoryWrite('journey-b');
  expect(ready).toBe(false);
  finish();
  await Promise.all([tracked, wait]);
  expect(ready).toBe(true);
});

test('completion of an older task cannot clear a newer task for that journey', async () => {
  let endFirst!: () => void;
  let endSecond!: () => void;
  const first = trackStoryMemoryWrite('journey-c', new Promise<void>((resolve) => { endFirst = resolve; }));
  const second = trackStoryMemoryWrite('journey-c', new Promise<void>((resolve) => { endSecond = resolve; }));
  endFirst();
  await first;
  let ready = false;
  const wait = waitForStoryMemoryWrite('journey-c').then(() => { ready = true; });
  await Promise.resolve();
  expect(ready).toBe(false);
  endSecond();
  await Promise.all([second, wait]);
  expect(ready).toBe(true);
});
