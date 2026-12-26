/** Pending background writes are shared across screens for the same journey. */
const pending = new Map<string, Promise<void>>();

export function trackStoryMemoryWrite(playthroughId: string, task: Promise<void>): Promise<void> {
  const tracked = task.finally(() => {
    if (pending.get(playthroughId) === tracked) pending.delete(playthroughId);
  });
  pending.set(playthroughId, tracked);
  return tracked;
}

export async function waitForStoryMemoryWrite(playthroughId: string): Promise<void> {
  await pending.get(playthroughId)?.catch(() => undefined);
}
