/**
 * @spec: 034-track-history-and-trash (functional 2.2, 2.3, 2.4)
 * /api/tracks/history/* and /api/tracks/trash/*. The database functions themselves are checked against
 * a real Postgres; here they are stand-ins that keep the same promises.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiContext,
  clearTestEnv,
  fakeState,
  mutationsOn,
  resetSupabaseFake,
  signIn,
  supabaseFake,
  useTestEnv,
} from './apiTestHelpers';
import { GET as listVersions } from '../tracks/history/list';
import { GET as getVersion } from '../tracks/history/get';
import { POST as restoreVersion } from '../tracks/history/restore';
import { GET as listTrash } from '../tracks/trash/list';
import { POST as restoreTrack } from '../tracks/trash/restore';
import { DELETE as purge } from '../tracks/trash/purge';
import { GET as listTracks } from '../tracks/list';
import { POST as deleteTree } from '../folders/delete-tree';

vi.mock('@supabase/supabase-js', async () => {
  const helpers = await import('./apiTestHelpers');
  return { createClient: helpers.createClientMock };
});

const USER = { id: 'user-session' };
const TOKEN = 'eyJ.test.token';
const ASSISTANT = `e30.${Buffer.from(JSON.stringify({ client_id: 'c1' })).toString('base64url')}.sig`;
const V1 = '2026-11-03T00:09:28.401191+00:00';
const V2 = '2026-11-03T00:09:29.000002+00:00';
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

type Route = (ctx: ReturnType<typeof apiContext>) => Response | Promise<Response>;
const call = (route: Route, method: string, { query = '', body, token = TOKEN }: Record<string, any> = {}) =>
  route(apiContext({ url: `http://test/api/x${query}`, method, token, body }));

let spies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  resetSupabaseFake();
  useTestEnv();
  signIn(TOKEN, USER);
  signIn(ASSISTANT, USER);
  spies = ['log', 'error', 'warn'].map((m) => vi.spyOn(console, m as 'log').mockImplementation(() => {}));
  const version = (id: number, track_id: string, user_id = USER.id) => ({
    id,
    track_id,
    user_id,
    name: `v${id}`,
    code: `code ${id}`,
    steps: null,
    is_multitrack: null,
    active_step: null,
    saved_at: V1,
  });
  fakeState.tables.tracks = [
    { id: 't1', user_id: USER.id, name: 'one', code: 'now', folder: null, steps: [], updated_at: V2 },
    { id: 't-other', user_id: 'other', name: 'theirs', code: 'x', updated_at: V2 },
  ];
  fakeState.tables.track_versions = [version(7, 't1'), version(8, 't2'), version(9, 't-other', 'other')];
  fakeState.tables.deleted_tracks = [
    { id: 'd1', user_id: USER.id, name: 'recent', folder: 'f1', code: 'secret', deleted_at: daysAgo(2) },
    { id: 'd2', user_id: USER.id, name: 'expired', folder: null, deleted_at: daysAgo(31) },
    { id: 'd-other', user_id: 'other', name: 'theirs', folder: null, deleted_at: daysAgo(1) },
  ];
  fakeState.functions.restore_track_version = ({ version_id, expected_version }) => {
    const v = fakeState.tables.track_versions.find((row) => row.id === version_id && row.user_id === USER.id);
    const track = fakeState.tables.tracks.find((row) => row.id === v?.track_id && row.updated_at === expected_version);
    return v && track ? [{ ...track, code: v.code, updated_at: V2.replace('29', '30') }] : [];
  };
  fakeState.functions.restore_deleted_track = ({ deleted_id, as_name }) =>
    fakeState.tables.deleted_tracks
      .filter((row) => row.id === deleted_id && row.user_id === USER.id && row.deleted_at > daysAgo(30))
      .map((row) => ({ ...row, name: as_name, is_multitrack: null, steps: null, active_step: null, updated_at: V2 }));
});

afterEach(() => {
  spies.forEach((s) => s.mockRestore());
  clearTestEnv();
});

describe('signed out', () => {
  it.each([
    ['history/list', listVersions, 'GET'],
    ['history/get', getVersion, 'GET'],
    ['history/restore', restoreVersion, 'POST'],
    ['trash/list', listTrash, 'GET'],
    ['trash/restore', restoreTrack, 'POST'],
    ['trash/purge', purge, 'DELETE'],
    ['folders/delete-tree', deleteTree, 'POST'],
  ] as const)('%s answers 401, before reading a body or a row', async (_name, route, method) => {
    const res = await route(apiContext({ url: 'http://test/x', method, rawBody: method === 'GET' ? undefined : '{' }));
    expect(res.status).toBe(401);
    expect(supabaseFake.from).not.toHaveBeenCalled();
    expect(supabaseFake.rpc).not.toHaveBeenCalled();
  });
});

describe('a database that has no history tables yet', () => {
  it('answers 500 with no database text', async () => {
    fakeState.functions = {};
    const res = await call(restoreTrack, 'POST', { body: { trackId: 'd1' } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to restore track' });
  });
});

describe('GET history/list', () => {
  it("lists that track's versions without their code", async () => {
    const res = await call(listVersions, 'GET', { query: '?trackId=t1' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ versions: [{ id: 7, name: 'v7', savedAt: V1, isMultitrack: false }] });
  });

  it("is empty for another user's track", async () => {
    const res = await call(listVersions, 'GET', { query: '?trackId=t-other' });
    expect(await res.json()).toEqual({ versions: [] });
  });

  it('needs a track', async () => {
    expect((await call(listVersions, 'GET')).status).toBe(400);
  });
});

describe('GET history/get', () => {
  it('returns the content', async () => {
    const res = await call(getVersion, 'GET', { query: '?versionId=7' });
    expect(res.status).toBe(200);
    expect((await res.json()).version).toEqual({
      id: 7,
      name: 'v7',
      code: 'code 7',
      steps: [],
      isMultitrack: false,
      activeStep: 0,
      savedAt: V1,
    });
  });

  it.each([
    ['another user', '?versionId=9', 404],
    ['unknown', '?versionId=700', 404],
    ['missing', '', 400],
    ['not a number', '?versionId=7;drop', 400],
    ['negative', '?versionId=-7', 400],
  ])('refuses: %s', async (_name, query, status) => {
    expect((await call(getVersion, 'GET', { query })).status).toBe(status);
  });
});

describe('POST history/restore', () => {
  const body = { trackId: 't1', versionId: 7, expectedVersion: V2 };

  it('answers with the restored row, as tracks/update does', async () => {
    const res = await call(restoreVersion, 'POST', { body });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, track: { id: 't1', code: 'code 7' } });
    expect(supabaseFake.rpc).toHaveBeenCalledWith('restore_track_version', { version_id: 7, expected_version: V2 });
  });

  it('409 with what is there now when the track has moved on', async () => {
    const res = await call(restoreVersion, 'POST', { body: { ...body, expectedVersion: V1 } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'version_conflict', current: { version: V2, code: 'now' } });
  });

  it.each([
    ["another track's version", { versionId: 8 }],
    ["another user's version", { trackId: 't-other', versionId: 9 }],
    ['an unknown version', { versionId: 700 }],
  ])('404 for %s, and the database is never asked to restore', async (_name, change) => {
    const res = await call(restoreVersion, 'POST', { body: { ...body, ...change } });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('version_not_found');
    expect(supabaseFake.rpc).not.toHaveBeenCalled();
  });

  it('404 when the track itself is gone', async () => {
    fakeState.tables.tracks = [];
    const res = await call(restoreVersion, 'POST', { body });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBeUndefined();
  });

  it.each([
    ['no track', { trackId: undefined }],
    ['no version', { versionId: undefined }],
    ['a fractional version', { versionId: 1.5 }],
    ['no expected version', { expectedVersion: undefined }],
    ['a made-up expected version', { expectedVersion: 'yesterday' }],
  ])('400 for %s', async (_name, change) => {
    expect((await call(restoreVersion, 'POST', { body: { ...body, ...change } })).status).toBe(400);
    expect(supabaseFake.rpc).not.toHaveBeenCalled();
  });
});

describe('GET trash/list', () => {
  it("lists the user's last 30 days, without code", async () => {
    const res = await call(listTrash, 'GET');
    expect(res.status).toBe(200);
    const { tracks } = await res.json();
    expect(tracks).toEqual([{ id: 'd1', name: 'recent', folder: 'f1', deletedAt: expect.any(String) }]);
  });
});

describe('POST trash/restore', () => {
  it('answers in the shape tracks/create does', async () => {
    const res = await call(restoreTrack, 'POST', { body: { trackId: 'd1' } });
    expect(res.status).toBe(200);
    expect((await res.json()).track).toMatchObject({
      id: 'd1',
      name: 'recent',
      folder: 'f1',
      isMultitrack: false,
      steps: [],
      activeStep: 0,
      version: V2,
    });
  });

  describe('a taken name', () => {
    const nameAfter = async () =>
      (await (await call(restoreTrack, 'POST', { body: { trackId: 'd1' } })).json()).track.name;
    const live = (name: string, folder: string | null) => ({
      id: name,
      user_id: USER.id,
      name,
      folder,
      updated_at: V2,
    });
    beforeEach(() => {
      fakeState.tables.folders = [{ id: 'f1', user_id: USER.id, name: 'Set', path: 'Set' }];
      fakeState.tables.deleted_tracks[0].name = 'My Track';
    });

    it.each([
      ['free', [], 'My Track'],
      ['the same slug', [live('my-track', 'f1')], 'My Track (2)'],
      ['another case', [live('MY TRACK', 'f1')], 'My Track (2)'],
      ['the folder held as a path', [live('My Track', 'Set')], 'My Track (2)'],
      ['the next one taken by slug too', [live('my track', 'f1'), live('my-track-2', 'f1')], 'My Track (3)'],
      ['taken in another folder only', [live('My Track', null)], 'My Track'],
    ])('%s', async (_name, tracks, expected) => {
      fakeState.tables.tracks = tracks;
      expect(await nameAfter()).toBe(expected);
    });

    it('is looked for at the root when the folder is gone', async () => {
      fakeState.tables.folders = [];
      fakeState.tables.tracks = [live('my-track', null)];
      expect(await nameAfter()).toBe('My Track (2)');
    });
  });

  it.each(['d2', 'd-other', 'nope'])('404 for %s: expired, another user, unknown', async (trackId) => {
    expect((await call(restoreTrack, 'POST', { body: { trackId } })).status).toBe(404);
  });

  it('400 without a track', async () => {
    expect((await call(restoreTrack, 'POST', { body: {} })).status).toBe(400);
  });
});

describe('DELETE trash/purge', () => {
  const filters = () => mutationsOn('deleted_tracks').map((m) => m.filters);

  it("deletes one of the user's", async () => {
    const res = await call(purge, 'DELETE', { body: { trackId: 'd1' } });
    expect(res.status).toBe(200);
    expect(filters()).toEqual([
      [
        ['user_id', USER.id],
        ['id', 'd1'],
      ],
    ]);
  });

  it("empties only the user's trash", async () => {
    const res = await call(purge, 'DELETE', { body: { all: true } });
    expect(await res.json()).toEqual({ success: true, deleted: 2 });
    expect(filters()).toEqual([[['user_id', USER.id]]]);
  });

  it.each(['d-other', 'nope'])('404 for %s', async (trackId) => {
    expect((await call(purge, 'DELETE', { body: { trackId } })).status).toBe(404);
  });

  it.each([
    [{}],
    [{ all: 'yes' }],
    [{ all: false }],
    [{ trackId: '' }],
    [{ trackId: 5, all: true }],
    [{ trackId: 'd1', all: true }],
  ])('400 for %j, which does not say clearly what to delete', async (body) => {
    expect((await call(purge, 'DELETE', { body })).status).toBe(400);
    expect(mutationsOn('deleted_tracks')).toEqual([]);
  });

  it.each([[{ trackId: 'd1' }], [{ all: true }]])('an assistant gets 403 for %j', async (body) => {
    expect((await call(purge, 'DELETE', { body, token: ASSISTANT })).status).toBe(403);
    expect(mutationsOn('deleted_tracks')).toEqual([]);
  });
});

describe('POST folders/delete-tree', () => {
  const tree = { folders: [{ id: 'f1', name: 'Set' }], tracks: [{ id: 't1', name: 'one' }] };
  let args: Array<Record<string, unknown>>;
  beforeEach(() => {
    args = [];
    fakeState.functions.delete_folder_tree = (sent) => {
      args.push(sent);
      const status = !sent.expected_folders ? 'preview' : sent.expected_tracks.length ? 'deleted' : 'changed';
      return (sent.root_id === 'f1' ? { status, ...tree } : { status: 'not_found' }) as never;
    };
  });

  it('without expected ids asks for a preview only', async () => {
    const res = await call(deleteTree, 'POST', { body: { folderId: 'f1' } });
    expect(await res.json()).toEqual({ status: 'preview', ...tree });
    expect(args).toEqual([{ root_id: 'f1' }]);
  });

  it('passes on exactly the ids it was given', async () => {
    const body = { folderId: 'f1', expected: { folders: ['f1'], tracks: ['t1'] } };
    expect((await (await call(deleteTree, 'POST', { body })).json()).status).toBe('deleted');
    expect(args).toEqual([{ root_id: 'f1', expected_folders: ['f1'], expected_tracks: ['t1'] }]);
  });

  it("answers 'changed' with the contents, as something to ask about and not an error", async () => {
    const res = await call(deleteTree, 'POST', { body: { folderId: 'f1', expected: { folders: ['f1'], tracks: [] } } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'changed', ...tree });
  });

  it("404 for an unknown folder or another user's", async () => {
    expect((await call(deleteTree, 'POST', { body: { folderId: 'nope' } })).status).toBe(404);
  });

  it.each([
    [{}],
    [{ folderId: 5 }],
    [{ folderId: 'f1', expected: null }],
    [{ folderId: 'f1', expected: {} }],
    [{ folderId: 'f1', expected: { folders: ['f1'] } }],
    [{ folderId: 'f1', expected: { folders: [], tracks: [] } }],
    [{ folderId: 'f1', expected: { folders: ['f1'], tracks: [7] } }],
  ])('400 for %j, and the database is not asked', async (body) => {
    expect((await call(deleteTree, 'POST', { body })).status).toBe(400);
    expect(args).toEqual([]);
  });

  it('403 for an assistant, preview included', async () => {
    const res = await call(deleteTree, 'POST', { body: { folderId: 'f1' }, token: ASSISTANT });
    expect(res.status).toBe(403);
    expect(args).toEqual([]);
  });
});

describe('the columns the history triggers use', () => {
  it('do not reach the library', async () => {
    fakeState.tables.tracks = [
      {
        id: 't1',
        user_id: USER.id,
        name: 'one',
        code: 'x',
        content_saved_at: V1,
        content_by_assistant: true,
        updated_at: V2,
      },
    ];
    const text = await (await call(listTracks, 'GET')).text();
    expect(text).toContain('"t1"');
    expect(text).not.toContain('content_');
  });
});
