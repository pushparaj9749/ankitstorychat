jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => 'token') }));
jest.mock('expo-constants', () => ({ __esModule: true, default: {} }));
jest.mock('../src/lib/appVersion', () => ({ installedAppVersion: () => '2.17.2' }));
jest.mock('../src/lib/db', () => ({ kvGet: jest.fn(), kvSet: jest.fn() }));

import { claimLocalHistory } from '../src/lib/account';
import { kvGet, kvSet } from '../src/lib/db';

const row = { id: 'idea_local123', type: 'idea', title: 'Old story', creatorName: 'Aaditya', submittedAt: '2026-01-01T00:00:00.000Z', knownStatus: 'accepted' };
const get = kvGet as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  get.mockImplementation(async (key: string) => key === 'my_submissions_v1'
    ? JSON.stringify([row, { ...row, id: 'idea_remote123', fromAccount: true }, { ...row, id: 'invalid' }])
    : key === 'kissa_account_claimed' ? '1' : null);
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ ok: true, claimed: [] }), { status: 200 })) as jest.Mock;
});

test('retries after the old one-shot marker and excludes account-cached records', async () => {
  await claimLocalHistory();
  await claimLocalHistory();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  const init = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
  const payload = JSON.parse(init.body as string);
  expect(payload.ids).toEqual([row.id]);
  expect(payload.localHistory).toEqual([row]);
  expect(kvSet).not.toHaveBeenCalled();
});

test('offline failure does not erase data or prevent a later retry', async () => {
  (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('offline'));
  await expect(claimLocalHistory()).resolves.toBeUndefined();
  await claimLocalHistory();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(kvSet).not.toHaveBeenCalled();
});
