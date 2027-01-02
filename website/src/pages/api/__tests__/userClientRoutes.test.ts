/**
 * Every user route queries as the signed-in user: anon key + that user's Bearer token, so RLS
 * applies. A client without the token would pass every fake-backed test while RLS turned each
 * autosave into "0 rows updated" (404) on prod — this pins the client per route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiContext,
  clearTestEnv,
  createClientMock,
  fakeState,
  resetSupabaseFake,
  signIn,
  useTestEnv,
} from './apiTestHelpers';
import { GET as tracksList } from '../tracks/list';
import { POST as trackCreate } from '../tracks/create';
import { PUT as trackUpdate } from '../tracks/update';
import { DELETE as trackDelete } from '../tracks/delete';
import { DELETE as tracksDeleteAll } from '../tracks/delete-all';
import { GET as foldersList } from '../folders/list';
import { POST as folderCreate } from '../folders/create';
import { PUT as folderUpdate } from '../folders/update';
import { DELETE as foldersDeleteAll } from '../folders/delete-all';
import { GET as historyList } from '../tracks/history/list';
import { GET as historyGet } from '../tracks/history/get';
import { POST as historyRestore } from '../tracks/history/restore';
import { GET as trashList } from '../tracks/trash/list';
import { POST as trashRestore } from '../tracks/trash/restore';
import { POST as folderDeleteTree } from '../folders/delete-tree';
import { DELETE as trashPurge } from '../tracks/trash/purge';
import { POST as batchImport } from '../library/batch-import';

vi.mock('@supabase/supabase-js', async () => {
  const helpers = await import('./apiTestHelpers');
  return { createClient: helpers.createClientMock };
});

const USER = { id: 'user-session' };
const TOKEN = 'eyJ.user.token';

const routes = [
  { name: 'GET tracks/list', handler: tracksList, method: 'GET' },
  { name: 'POST tracks/create', handler: trackCreate, method: 'POST', body: { name: 'New', code: '' } },
  {
    name: 'PUT tracks/update (code save)',
    handler: trackUpdate,
    method: 'PUT',
    body: { trackId: 't1', updates: { code: 'x' } },
  },
  { name: 'DELETE tracks/delete', handler: trackDelete, method: 'DELETE', body: { trackId: 't1' } },
  { name: 'DELETE tracks/delete-all', handler: tracksDeleteAll, method: 'DELETE' },
  { name: 'GET folders/list', handler: foldersList, method: 'GET' },
  { name: 'POST folders/create', handler: folderCreate, method: 'POST', body: { id: 'newF', name: 'New' } },
  {
    name: 'PUT folders/update',
    handler: folderUpdate,
    method: 'PUT',
    body: { folderId: 'f1', updates: { name: 'Renamed' } },
  },
  { name: 'DELETE folders/delete-all', handler: foldersDeleteAll, method: 'DELETE' },
  { name: 'GET tracks/history/list', handler: historyList, method: 'GET', url: 'http://test/api/x?trackId=t1' },
  { name: 'GET tracks/history/get', handler: historyGet, method: 'GET', url: 'http://test/api/x?versionId=7' },
  {
    name: 'POST tracks/history/restore',
    handler: historyRestore,
    method: 'POST',
    body: { trackId: 't1', versionId: 7, expectedVersion: '2026-11-03T00:09:28.401191+00:00' },
  },
  { name: 'GET tracks/trash/list', handler: trashList, method: 'GET' },
  { name: 'POST tracks/trash/restore', handler: trashRestore, method: 'POST', body: { trackId: 'd1' } },
  { name: 'POST folders/delete-tree', handler: folderDeleteTree, method: 'POST', body: { folderId: 'f1' } },
  { name: 'DELETE tracks/trash/purge', handler: trashPurge, method: 'DELETE', body: { trackId: 'd1' } },
  { name: 'POST library/batch-import', handler: batchImport, method: 'POST', body: { tracks: [{ name: 'a' }] } },
] as const;

let spies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  resetSupabaseFake();
  useTestEnv();
  signIn(TOKEN, USER);
  spies = ['log', 'error', 'warn'].map((m) => vi.spyOn(console, m as 'log').mockImplementation(() => {}));
  fakeState.tables.tracks = [{ id: 't1', name: 'mine', code: '', folder: null, user_id: USER.id }];
  fakeState.tables.folders = [{ id: 'f1', name: 'Mine', path: 'Mine', parent: null, user_id: USER.id }];
  fakeState.tables.track_versions = [{ id: 7, track_id: 't1', name: 'mine', code: 'old', user_id: USER.id }];
  fakeState.tables.deleted_tracks = [{ id: 'd1', name: 'gone', user_id: USER.id, deleted_at: '2099-01-01' }];
  fakeState.functions.restore_track_version = () => [{ id: 't1' }];
  fakeState.functions.delete_folder_tree = () => ({ status: 'preview' }) as never;
  fakeState.functions.restore_deleted_track = () => [{ id: 'd1' }];
  createClientMock.mockClear();
});

afterEach(() => {
  spies.forEach((s) => s.mockRestore());
  clearTestEnv();
});

describe.each(routes)('$name', (route) => {
  it("queries with the anon key and the user's token, never the service-role key", async () => {
    const res = await route.handler(
      apiContext({
        url: 'url' in route ? route.url : 'http://test/api/x',
        method: route.method,
        token: TOKEN,
        body: 'body' in route ? route.body : undefined,
      }),
    );
    expect(res.status).toBeLessThan(400);

    const calls = createClientMock.mock.calls as unknown as Array<[string, string, any]>;
    expect(calls.some(([, key]) => key === 'test-service')).toBe(false);
    expect(
      calls.some(([, key, o]) => key === 'test-anon' && o?.global?.headers?.Authorization === `Bearer ${TOKEN}`),
    ).toBe(true);
  });
});
