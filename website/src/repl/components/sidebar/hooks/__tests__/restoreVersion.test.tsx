// @vitest-environment jsdom
/**
 * @spec: 034-track-history-and-trash (functional 2.2, 2.3)
 * Restoring against everything else that writes a track: the real file manager hook, operations,
 * secureApi and conflict controller over a server that keeps rows and checks versions like the real one.
 * What's asserted is what the server holds at the end, because that's what can be lost.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const jsdomStorage = (globalThis as { jsdom?: { window: Window } }).jsdom?.window.localStorage;
  if (jsdomStorage && !globalThis.localStorage) {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: jsdomStorage });
  }
});

import type { ReactNode } from 'react';

const USER = { id: 'user-1', email: 'u@example.test' };
const versionAt = (n: number) => `2026-11-03T00:00:00.${String(n).padStart(6, '0')}+00:00`;

interface Row {
  id: string;
  name: string;
  code: string;
  folder: string | null;
  steps: Array<{ id: string; name: string; code: string }>;
  is_multitrack: boolean;
  active_step: number;
  updated_at: string;
}
const row = (id: string, code: string, extra: Partial<Row> = {}): Row => ({
  id,
  name: id,
  code,
  folder: null,
  steps: [],
  is_multitrack: false,
  active_step: 0,
  updated_at: versionAt(1),
  ...extra,
});
const step = (id: string, code: string) => ({ id, name: id, code });
const loaded = (r: Row) => ({
  id: r.id,
  name: r.name,
  code: r.code,
  folder: r.folder,
  steps: r.steps,
  created: 'x',
  modified: 'x',
  isMultitrack: r.is_multitrack,
  activeStep: r.active_step,
  user_id: USER.id,
  version: r.updated_at,
});

/** The server. `hold` keeps the answer to matching requests back until it's released; the write is done. */
let rows: Record<string, Row>;
let versions: Record<number, Partial<Row>>;
let trash: Record<string, Row>;
let folderRows: Array<{ id: string; name: string; path: string; parent: string | null }>;
let clock: number;
let requests: string[];
let refuse: ((request: string) => number | null) | null;
let emptyList: boolean;
let holds: Array<{ match: string; until: Promise<void> }>;

function hold(match: string): () => void {
  let release = () => {};
  holds.push({ match, until: new Promise<void>((resolve) => (release = resolve)) });
  return release;
}

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function server(url: string, init: RequestInit = {}): Promise<Response> {
  const path = new URL(url, 'http://localhost').pathname.replace('/api/', '');
  const body = init.body ? JSON.parse(String(init.body)) : {};
  const id = body.trackId ?? body.folderId;
  const request = `${path} ${id ?? ''}`.trim();
  requests.push(request);
  const status = refuse?.(request);
  if (status) return answer({ error: 'refused' }, status);

  const respond = () => {
    const current = rows[id];
    const write = (fields: Partial<Row>) => {
      rows[id] = { ...current, ...fields, updated_at: versionAt(++clock) };
      return answer({ success: true, track: rows[id] });
    };
    const conflict = () => answer({ error: 'x', code: 'version_conflict', current }, 409);
    switch (path) {
      case 'tracks/update': {
        if (!current) return answer({ error: 'Track not found' }, 404);
        if (body.expectedVersion && body.expectedVersion !== current.updated_at) return conflict();
        const { code, steps, isMultitrack, activeStep, name } = body.updates;
        return write({
          ...(code !== undefined && { code }),
          ...(steps !== undefined && { steps }),
          ...(name !== undefined && { name }),
          ...(isMultitrack !== undefined && { is_multitrack: isMultitrack }),
          ...(activeStep !== undefined && { active_step: activeStep }),
        });
      }
      case 'tracks/history/restore':
        if (!current) return answer({ error: 'Track not found' }, 404);
        if (body.expectedVersion !== current.updated_at) return conflict();
        return write(versions[body.versionId]);
      case 'tracks/delete':
        trash[id] = rows[id];
        delete rows[id];
        return answer({ success: true });
      case 'tracks/trash/restore':
        rows[id] = { ...trash[id], updated_at: versionAt(++clock) };
        delete trash[id];
        return answer({ success: true, track: loaded(rows[id]) });
      case 'folders/delete-tree': {
        const root = folderRows.find((folder) => folder.id === id);
        if (!root) return answer({ error: 'Folder not found' }, 404);
        const inside = folderRows.filter((f) => f === root || f.path.startsWith(`${root.path}/`));
        const names = inside.flatMap((f) => [f.id, f.path]);
        const held = Object.values(rows).filter((r) => r.folder && names.includes(r.folder));
        const pick = (items: Array<{ id: string; name: string }>) => items.map(({ id, name }) => ({ id, name }));
        const contents = { folders: pick(inside), tracks: pick(held) };
        if (!body.expected) return answer({ status: 'preview', ...contents });
        const ids = (items: Array<{ id: string }>) => items.map((item) => item.id).sort();
        const same =
          JSON.stringify([ids(inside), ids(held)]) ===
          JSON.stringify([[...body.expected.folders].sort(), [...body.expected.tracks].sort()]);
        if (!same) return answer({ status: 'changed', ...contents });
        for (const r of held) {
          trash[r.id] = r;
          delete rows[r.id];
        }
        folderRows = folderRows.filter((f) => !inside.includes(f));
        return answer({ status: 'deleted', ...contents });
      }
      case 'tracks/delete-all':
        trash = { ...trash, ...rows };
        rows = {};
        return answer({ success: true });
      case 'folders/delete-all':
        folderRows = [];
        return answer({ success: true });
      default:
        return answer({ error: `no route ${path}` }, 500);
    }
  };
  const response = respond();
  await Promise.all(holds.filter((h) => request.startsWith(h.match)).map((h) => h.until));
  return response;
}

function supabaseMock() {
  const select = (table: string) => {
    let id = '';
    const builder = {
      eq: (_column: string, value: string) => {
        id = value;
        return builder;
      },
      maybeSingle: async () => ({ data: rows[id] ?? null, error: null }),
      // The library list: the browser reads it from Supabase itself (lib/loadLibrary.ts).
      order: () => builder,
      range: async () => {
        if (table === 'tracks') requests.push('tracks/list');
        if (refuse?.('tracks/list')) return { data: null, error: { message: 'refused' } };
        const list = table === 'tracks' ? Object.values(rows) : folderRows;
        return { data: emptyList ? [] : structuredClone(list), error: null, count: null };
      },
    };
    return builder;
  };
  return {
    supabase: {
      auth: { getSession: async () => ({ data: { session: { access_token: 'token' } }, error: null }) },
      from: (table: string) => ({ select: () => select(table) }),
    },
  };
}

type Hook = ReturnType<typeof import('../useSupabaseFileManager').useSupabaseFileManager>;
type HistoryActions = {
  sync: (id: string) => Promise<void>;
  now: (id: string) => { code: string } | null;
  restore: (id: string, versionId: number) => Promise<string>;
  restoreDeleted: (id: string) => Promise<unknown>;
};

let useSupabaseFileManager: typeof import('../useSupabaseFileManager').useSupabaseFileManager;
let useFileManagerOperations: typeof import('../useFileManagerOperations').useFileManagerOperations;
let trackVersions: typeof import('../../../../trackVersion').trackVersions;
let trackConflictStore: typeof import('../../../../trackConflict').trackConflictStore;
let globalSaveManager: typeof import('../../../../globalSaveManager').globalSaveManager;
let React: typeof import('react');
let createRoot: typeof import('react-dom/client').createRoot;

const MOCKED = [
  '@src/hooks/useAuth',
  '@src/lib/supabase',
  '../../../../../lib/supabase',
  '@src/lib/authUtils',
  '../../../../../lib/authUtils',
  '@strudel/webaudio',
  '@src/i18n',
  '@src/settings',
  '@src/user_pattern_utils',
];

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('@src/hooks/useAuth', () => ({
    useAuth: () => ({ user: USER, isAuthenticated: true, loading: false, checkAuth: async () => true }),
  }));
  vi.doMock('@src/lib/supabase', supabaseMock);
  vi.doMock('../../../../../lib/supabase', supabaseMock);
  const session = async () => ({ success: true, session: { access_token: 'token', user: USER } });
  vi.doMock('@src/lib/authUtils', () => ({ ensureValidSession: session }));
  vi.doMock('../../../../../lib/authUtils', () => ({ ensureValidSession: session }));
  vi.doMock('@strudel/webaudio', () => ({ preloadTrackSamples: async () => {} }));
  const t = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;
  vi.doMock('@src/i18n', () => ({ useTranslation: () => ({ t }) }));
  vi.doMock('@src/settings', () => ({
    useSettings: () => ({ isAutosaveEnabled: false, autosaveInterval: 100000 }),
    settingsMap: { get: () => ({}) },
    parseBoolean: (value: unknown) => value === true,
  }));
  vi.doMock('@src/user_pattern_utils', () => ({
    useActivePattern: () => null,
    getActivePattern: () => null,
    setActivePattern: () => {},
  }));
  ({ useSupabaseFileManager } = await import('../useSupabaseFileManager'));
  ({ useFileManagerOperations } = await import('../useFileManagerOperations'));
  ({ trackVersions } = await import('../../../../trackVersion'));
  ({ trackConflictStore } = await import('../../../../trackConflict'));
  ({ globalSaveManager } = await import('../../../../globalSaveManager'));
  React = await import('react');
  ({ createRoot } = await import('react-dom/client'));
});

afterAll(() => {
  MOCKED.forEach((id) => vi.doUnmock(id));
  vi.resetModules();
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let editor: { code: string; setCode: (code: string) => void; evaluate: ReturnType<typeof vi.fn> };
let handleUpdate: ReturnType<typeof vi.fn>;
let hook: Hook;
let ops: ReturnType<typeof import('../useFileManagerOperations').useFileManagerOperations>;
let unmount: () => void = () => {};

const history = () => (hook as unknown as { trackHistory: HistoryActions }).trackHistory;
const act = (run: () => unknown) => React.act(async () => void (await run()));
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)));
const draftOf = (id: string) => {
  const key = Object.keys(localStorage).find((k) => k.startsWith(`strudel-conflict-draft:${id}:`));
  return key ? JSON.parse(localStorage.getItem(key)!) : null;
};

async function mount(readOnly = false, folders: unknown[] = []) {
  const data = { tracks: Object.values(rows).map(loaded), folders };
  const context = { editorRef: { current: editor }, activeCode: '', handleUpdate };
  function Harness(): ReactNode {
    hook = useSupabaseFileManager(context as never, data as never, readOnly);
    ops = useFileManagerOperations({ ...hook, context, t: (key: string) => key } as never);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(() => root.render(React.createElement(Harness)));
  await settle();
  unmount = () => React.act(() => root.unmount());
  globalSaveManager.register(() => hook as never);
}

async function open(id: string) {
  await act(() => ops.handleTrackSelect(hook.tracks[id] as never));
  await settle();
}

/** Starts a restore and returns once the request is on its way. */
async function startRestore(id = 't1', versionId = 1) {
  const run = { outcome: 'pending' };
  await act(() => {
    void history()
      .restore(id, versionId)
      .then((outcome) => (run.outcome = outcome));
  });
  await settle();
  return run;
}
const restore = async (id = 't1', versionId = 1) => (await startRestore(id, versionId)).outcome;

beforeEach(async () => {
  localStorage.clear();
  trackVersions.reset();
  trackConflictStore.set(null);
  rows = { t1: row('t1', 'current'), t2: row('t2', 'two') };
  versions = { 1: { code: 'old version', steps: [], is_multitrack: false, active_step: 0 } };
  trash = {};
  folderRows = [];
  emptyList = false;
  clock = 1;
  requests = [];
  refuse = null;
  holds = [];
  vi.stubGlobal('fetch', vi.fn(server));
  editor = {
    code: '',
    setCode: (code) => {
      editor.code = code;
    },
    evaluate: vi.fn(),
  };
  handleUpdate = vi.fn(async ({ code }: { code: string }) => {
    editor.code = code;
  });
  for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  globalSaveManager.unregister();
  unmount();
  unmount = () => {};
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('restoring the open track', () => {
  beforeEach(async () => {
    await mount();
    await open('t1');
    handleUpdate.mockClear();
  });

  it('shows the version in the editor and evaluates nothing', async () => {
    expect(await restore()).toBe('restored');
    expect(rows.t1.code).toBe('old version');
    expect(editor.code).toBe('old version');
    expect(handleUpdate.mock.calls).toEqual([[{ id: 't1', code: 'old version' }, false]]);
    expect(editor.evaluate).not.toHaveBeenCalled();
    expect(trackConflictStore.get()).toBeNull();
  });

  it('saves what was typed first', async () => {
    const saved: string[] = [];
    const release = hold('tracks/update');
    editor.code = 'typed';
    const run = await startRestore();
    saved.push(rows.t1.code);
    expect(requests).toEqual(['tracks/update t1']);
    await act(release);
    await settle();
    expect(run.outcome).toBe('restored');
    expect(saved).toEqual(['typed']);
    expect(requests).toEqual(['tracks/update t1', 'tracks/history/restore t1']);
    expect(rows.t1.code).toBe('old version');
  });

  it('waits for a save already in flight, then saves what was typed since', async () => {
    const release = hold('tracks/update');
    editor.code = 'typed';
    await act(() => void hook.saveSpecificTrack('t1', false));
    editor.code = 'typed more';
    const run = await startRestore();
    expect(requests).toEqual(['tracks/update t1']);
    holds = [];
    await act(release);
    await act(() => new Promise((resolve) => setTimeout(resolve, 120)));
    expect(run.outcome).toBe('restored');
    expect(requests).toEqual(['tracks/update t1', 'tracks/update t1', 'tracks/history/restore t1']);
  });

  it('does not restore when that save fails: the text stays, and nothing is replaced', async () => {
    refuse = (request) => (request.startsWith('tracks/update') ? 500 : null);
    editor.code = 'typed';
    expect(await restore()).toBe('failed');
    expect(requests).toEqual(['tracks/update t1']);
    expect(editor.code).toBe('typed');
    expect(rows.t1.code).toBe('current');
    expect(hook.hasUnsavedEdits()).toBe(true);
  });

  it('every save after it leaves the restored code alone, and the next edit saves on top of it', async () => {
    await restore();
    requests = [];
    await act(() => hook.saveSpecificTrack('t1', false));
    await act(() => window.dispatchEvent(new Event('pagehide')));
    expect(requests).toEqual([]);
    editor.code = 'old version, edited';
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.code).toBe('old version, edited');
  });
});

describe('while the server is restoring the open track', () => {
  let release: () => void;
  let run: { outcome: string };
  beforeEach(async () => {
    await mount();
    await open('t1');
    release = hold('tracks/history/restore');
  });
  const finish = async () => {
    await act(release);
    await settle();
  };

  it('text typed meanwhile is neither lost nor written over the version: the user chooses', async () => {
    run = await startRestore();
    editor.code = 'typed meanwhile';
    await act(() => void hook.saveSpecificTrack('t1', false));
    await finish();
    expect(run.outcome).toBe('conflict');
    expect(rows.t1.code).toBe('old version');
    expect(editor.code).toBe('typed meanwhile');
    expect(draftOf('t1').code).toBe('typed meanwhile');
    expect(trackConflictStore.get()).toMatchObject({ trackId: 't1', kind: 'changed' });
    // And it stays that way until then.
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.code).toBe('old version');
    await act(() => hook.trackConflict!.keepMine());
    expect(rows.t1.code).toBe('typed meanwhile');
  });

  it('the emergency save of a page exit writes nothing, and keeps typed text as a draft', async () => {
    run = await startRestore();
    editor.code = 'typed meanwhile';
    await act(() => window.dispatchEvent(new Event('pagehide')));
    expect(draftOf('t1').code).toBe('typed meanwhile');
    await finish();
    expect(rows.t1.code).toBe('old version');
  });

  it('a switch to another track: its editor and its code stay its own', async () => {
    run = await startRestore();
    await open('t2');
    await finish();
    expect(run.outcome).toBe('restored');
    expect(editor.code).toBe('two');
    editor.code = 'two, edited';
    await act(() => hook.saveSpecificTrack('t2', false));
    expect(rows.t2.code).toBe('two, edited');
    expect(rows.t1.code).toBe('old version');

    await open('t1');
    expect(editor.code).toBe('old version');
    expect(trackConflictStore.get()).toBeNull();
  });

  it('a switch with text typed meanwhile: the text waits as a draft on the way back', async () => {
    run = await startRestore();
    editor.code = 'typed meanwhile';
    // Not awaited: a switch that waited for the restore would hang here instead of failing below.
    await act(() => void ops.handleTrackSelect(hook.tracks.t2 as never));
    await settle();
    expect(hook.selectedTrack).toBe('t2');
    await finish();
    expect(rows.t1.code).toBe('old version');
    expect(rows.t2.code).toBe('two');
    expect(draftOf('t1').code).toBe('typed meanwhile');
    await open('t1');
    expect(trackConflictStore.get()).toMatchObject({ trackId: 't1' });
    expect(editor.code).toBe('typed meanwhile');
    expect(rows.t1.code).toBe('old version');
  });

  it('away and back before the answer: the version still arrives in the editor', async () => {
    run = await startRestore();
    await open('t2');
    await open('t1');
    expect(editor.code).toBe('current');
    await finish();
    expect(editor.code).toBe('old version');
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.code).toBe('old version');
  });
});

describe('restoring a track that is not open', () => {
  beforeEach(async () => {
    await mount();
    await open('t2');
    handleUpdate.mockClear();
  });

  it('leaves the editor alone', async () => {
    expect(await restore()).toBe('restored');
    expect(handleUpdate).not.toHaveBeenCalled();
    expect(editor.code).toBe('two');
    expect(hook.tracks.t1.code).toBe('old version');
  });

  it('and opening it while the save of the other one is slow opens the restored code, not the old', async () => {
    const releaseRestore = hold('tracks/history/restore');
    const releaseSave = hold('tracks/update t2');
    await startRestore();
    editor.code = 'two, edited';
    // The press on t1 has its content from before the restore, and waits for t2's save.
    await act(() => void ops.handleTrackSelect(hook.tracks.t1 as never));
    await act(releaseRestore);
    await settle();
    await act(releaseSave);
    await settle();
    expect(hook.selectedTrack).toBe('t1');
    expect(editor.code).toBe('old version');
    editor.code = 'old version, edited';
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.code).toBe('old version, edited');
    expect(rows.t2.code).toBe('two, edited');
  });

  it('changed elsewhere: writes nothing, shows what is there now, and works the second time', async () => {
    rows.t1 = row('t1', 'theirs', { updated_at: versionAt(50) });
    expect(await restore()).toBe('changed');
    expect(rows.t1.code).toBe('theirs');
    expect(hook.tracks.t1.code).toBe('theirs');
    clock = 50;
    expect(await restore()).toBe('restored');
  });

  it('sync takes the server copy first, so what is compared is current', async () => {
    rows.t1 = row('t1', 'theirs', { updated_at: versionAt(50) });
    await act(() => history().sync('t1'));
    expect(history().now('t1')!.code).toBe('theirs');
    expect(editor.code).toBe('two');
  });
});

describe('a refused restore of the open track', () => {
  beforeEach(async () => {
    await mount();
    await open('t1');
  });

  it('changed elsewhere: writes nothing and raises the notice', async () => {
    rows.t1 = row('t1', 'theirs', { updated_at: versionAt(50) });
    expect(await restore()).toBe('conflict');
    expect(rows.t1.code).toBe('theirs');
    expect(editor.code).toBe('current');
    expect(trackConflictStore.get()).toMatchObject({ trackId: 't1', kind: 'changed' });
    expect(draftOf('t1')).toBeNull();
  });

  it('only renamed elsewhere: goes ahead', async () => {
    rows.t1 = row('t1', 'current', { name: 'renamed', updated_at: versionAt(50) });
    clock = 50;
    expect(await restore()).toBe('restored');
  });

  it('done, but the answer was lost: the old text is not saved over it', async () => {
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const response = await real(url, init);
      if (url.includes('history/restore')) throw new TypeError('network');
      return response;
    });
    expect(await restore()).toBe('conflict');
    editor.code = 'current, edited';
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.code).toBe('old version');
  });
});

describe('a multitrack', () => {
  beforeEach(async () => {
    rows.m = row('m', 'a now', {
      is_multitrack: true,
      steps: [step('a', 'a now'), step('b', 'b now')],
    });
    versions[2] = {
      code: 'a old',
      is_multitrack: true,
      active_step: 0,
      steps: [step('a', 'a old'), step('b', 'b old')],
    };
    await mount();
    await open('m');
    await act(() => ops.switchToStep('m', 1));
    await settle();
  });

  it('keeps the user on their step, and a save writes that step', async () => {
    expect(await restore('m', 2)).toBe('restored');
    expect(editor.code).toBe('b old');
    editor.code = 'b edited';
    await act(() => hook.saveSpecificTrack('m', false));
    expect(rows.m.steps.map((s) => s.code)).toEqual(['a old', 'b edited']);
  });

  it('a step added during the restore is refused: it would carry the old steps', async () => {
    const release = hold('tracks/history/restore');
    await startRestore('m', 2);
    await act(() => ops.addStep('m'));
    await act(release);
    await settle();
    expect(rows.m.steps.map((s) => s.code)).toEqual(['a old', 'b old']);
    expect(hook.tracks.m.steps).toHaveLength(2);
  });

  it('a plain track restored to a multitrack opens its active step, and saves go there', async () => {
    versions[3] = { ...versions[2], code: 'b old', active_step: 1 };
    await open('t1');
    expect(await restore('t1', 3)).toBe('restored');
    expect(editor.code).toBe('b old');
    editor.code = 'b edited';
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.steps.map((s) => s.code)).toEqual(['a old', 'b edited']);
  });
});

describe('the read-only view', () => {
  it('has neither history nor trash', async () => {
    await mount(true);
    expect(history()).toBeUndefined();
  });
});

describe('the trash', () => {
  it('a restored track is back in the library under its id, and saves', async () => {
    await mount();
    await open('t2');
    await act(() => hook.deleteTrack('t1'));
    expect(hook.tracks.t1).toBeUndefined();
    await act(() => history().restoreDeleted('t1'));
    expect(hook.tracks.t1).toMatchObject({ id: 't1', code: 'current' });
    await open('t1');
    editor.code = 'edited';
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.code).toBe('edited');
  });

  it('a track deleted elsewhere and still open here keeps its text when it is restored', async () => {
    await mount();
    await open('t1');
    editor.code = 'typed';
    trash.t1 = rows.t1;
    delete rows.t1;
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(trackConflictStore.get()).toMatchObject({ kind: 'deleted' });
    await act(() => history().restoreDeleted('t1'));
    expect(editor.code).toBe('typed');
    expect(trackConflictStore.get()).toMatchObject({ kind: 'changed' });
    await act(() => hook.trackConflict!.keepMine());
    expect(rows.t1.code).toBe('typed');
  });
});

const openIds = () => Object.keys(hook.tracks).sort();
const confirmDelete = async (id: string) => {
  await act(() => ops.deleteTrack(id));
  await act(() => ops.confirmDelete());
};

describe('deleting the open track', () => {
  let errors: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    const { toastActions } = await import('@src/stores/toastStore');
    errors = vi.fn();
    vi.spyOn(toastActions, 'error').mockImplementation(errors as never);
    await mount();
    await open('t1');
  });
  const nothingDeleted = (text: string) => {
    expect(rows.t1).toBeDefined();
    expect(requests.filter((r) => r.startsWith('tracks/delete'))).toEqual([]);
    expect(openIds()).toEqual(['t1', 't2']);
    expect(hook.selectedTrack).toBe('t1');
    expect(editor.code).toBe(text);
  };

  it('with no changes it just goes, and another track opens', async () => {
    await confirmDelete('t1');
    expect(requests).toEqual(['tracks/delete t1']);
    expect(hook.selectedTrack).toBe('t2');
    expect(editor.code).toBe('two');
    expect(window.location.pathname).toBe('/repl/t2');
    expect(errors).not.toHaveBeenCalled();
  });

  it('gives the trash the text as last typed', async () => {
    editor.code = 'typed';
    await confirmDelete('t1');
    expect(trash.t1.code).toBe('typed');
  });

  it('is off while that text cannot be saved, and says why', async () => {
    refuse = (request) => (request.startsWith('tracks/update') ? 500 : null);
    editor.code = 'typed';
    await confirmDelete('t1');
    nothingDeleted('typed');
    expect(errors).toHaveBeenCalledExactlyOnceWith('files:trash.notSaved');
    // Back online, the same press works.
    refuse = null;
    await confirmDelete('t1');
    expect(trash.t1.code).toBe('typed');
  });

  it('is off while the text waits for a choice, and keeps the draft', async () => {
    rows.t1 = row('t1', 'theirs', { updated_at: versionAt(50) });
    editor.code = 'typed';
    await confirmDelete('t1');
    nothingDeleted('typed');
    expect(errors).toHaveBeenCalledExactlyOnceWith('files:trash.notSavedConflict');
    expect(trackConflictStore.get()).toMatchObject({ trackId: 't1', kind: 'changed' });
    expect(draftOf('t1').code).toBe('typed');
  });

  it('waits for a save in flight, then saves what was typed since', async () => {
    const release = hold('tracks/update');
    editor.code = 'typed';
    await act(() => void hook.saveSpecificTrack('t1', false));
    editor.code = 'typed more';
    await act(() => ops.deleteTrack('t1'));
    await act(() => void ops.confirmDelete());
    await settle();
    expect(requests).toEqual(['tracks/update t1']);
    holds = [];
    await act(release);
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(requests).toEqual(['tracks/update t1', 'tracks/update t1', 'tracks/delete t1']);
    expect(trash.t1.code).toBe('typed more');
  });

  it('a failed delete leaves it open, and saving goes on', async () => {
    refuse = (request) => (request.startsWith('tracks/delete') ? 500 : null);
    await confirmDelete('t1');
    expect(hook.selectedTrack).toBe('t1');
    expect(editor.code).toBe('current');
    editor.code = 'typed after';
    await act(() => hook.saveSpecificTrack('t1', false));
    expect(rows.t1.code).toBe('typed after');
  });

  it('text typed while it was being deleted is offered, not lost', async () => {
    const release = hold('tracks/delete');
    await act(() => ops.deleteTrack('t1'));
    await act(() => void ops.confirmDelete());
    await settle();
    editor.code = 'typed meanwhile';
    // Not awaited: a save that got through would wait here for the delete ahead of it.
    await act(() => void hook.saveSpecificTrack('t1', false));
    await act(release);
    await settle();
    expect(requests).toEqual(['tracks/delete t1']);
    expect(hook.selectedTrack).toBe('t2');
    expect(draftOf('t1').code).toBe('typed meanwhile');
    expect(trackConflictStore.get()).toMatchObject({ trackId: 't1', kind: 'deleted' });
  });

  it('delete everything has the same guard', async () => {
    refuse = (request) => (request.startsWith('tracks/update') ? 500 : null);
    editor.code = 'typed';
    await act(() => hook.deleteAllTracks());
    nothingDeleted('typed');
    expect(errors).toHaveBeenCalledExactlyOnceWith('files:trash.notSaved');
  });

  it('a track deleted elsewhere already is no error', async () => {
    delete rows.t2;
    refuse = (request) => (request === 'tracks/delete t2' ? 404 : null);
    await confirmDelete('t2');
    expect(openIds()).toEqual(['t1']);
    expect(errors).not.toHaveBeenCalled();
  });

  it('a draft of another track that never reached the server outlives the track', async () => {
    refuse = (request) => (request.startsWith('tracks/update') ? 500 : null);
    editor.code = 'typed offline';
    await open('t2');
    refuse = null;
    await confirmDelete('t1');
    expect(rows.t1).toBeUndefined();
    expect(draftOf('t1').code).toBe('typed offline');
    await settle();
    expect(trackConflictStore.get()).toMatchObject({ trackId: 't1', kind: 'deleted' });
  });
});

describe('deleting a folder', () => {
  const folder = (id: string, path: string, parent: string | null = null) => ({
    id,
    name: path.split('/').pop()!,
    path,
    parent,
    created: 'x',
    user_id: USER.id,
  });
  const FOLDERS = [folder('f', 'Set'), folder('g', 'Set/Old', 'f'), folder('e', 'Empty')];
  let sent: unknown[];
  beforeEach(async () => {
    rows.t1.folder = 'f';
    rows.t3 = row('t3', 'three', { folder: 'Set/Old' });
    folderRows = [...FOLDERS];
    sent = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (url.includes('delete-tree')) sent.push(JSON.parse(String(init.body)).expected);
      return server(url, init);
    });
    await mount(false, FOLDERS);
    await open('t1');
  });
  const ask = (id = 'f') => act(() => ops.deleteFolder(id));
  const yes = async () => {
    await act(() => ops.confirmFolderDelete());
    await settle();
  };
  const dialog = () => ({ shown: hook.showDeleteFolderModal, ...hook.folderContents });
  const T1 = { id: 't1', name: 't1' };
  const T3 = { id: 't3', name: 't3' };
  const SET = { id: 'f', name: 'Set' };
  const OLD = { id: 'g', name: 'Old' };

  it('asks about what the server has, not what this tab last saw', async () => {
    rows.t3.folder = null; // moved out in another tab
    rows.t4 = row('t4', 'four', { folder: 'f' }); // added there
    await ask();
    expect(dialog()).toEqual({
      shown: true,
      changed: false,
      folders: [SET, OLD],
      tracks: [T1, { id: 't4', name: 't4' }],
    });
    expect(Object.keys(trash)).toEqual([]);
  });

  it('sends exactly what was shown, once, and opens another track', async () => {
    editor.code = 'typed';
    await ask();
    await yes();
    expect(sent).toEqual([undefined, { folders: ['f', 'g'], tracks: ['t1', 't3'] }]);
    expect(requests).toEqual(['folders/delete-tree f', 'tracks/update t1', 'folders/delete-tree f']);
    expect(trash.t1.code).toBe('typed');
    expect(openIds()).toEqual(['t2']);
    expect(Object.keys(hook.folders)).toEqual(['e']);
    expect(hook.selectedTrack).toBe('t2');
    expect(window.location.pathname).toBe('/repl/t2');
  });

  it('contents changed before the yes: deletes nothing, and asks again about what is there now', async () => {
    await ask();
    rows.t4 = row('t4', 'four', { folder: 'f' });
    await yes();
    expect(Object.keys(trash)).toEqual([]);
    expect(dialog()).toMatchObject({ shown: true, changed: true, tracks: [T1, T3, { id: 't4', name: 't4' }] });
    expect(hook.selectedTrack).toBe('t1');
    expect(openIds()).toEqual(['t1', 't2', 't3', 't4']);
    await yes();
    expect(Object.keys(trash).sort()).toEqual(['t1', 't3', 't4']);
    expect(openIds()).toEqual(['t2']);
  });

  it('a track moved out elsewhere is not deleted, and shows where it is now', async () => {
    rows.t3.folder = null;
    await ask();
    await yes();
    expect(rows.t3).toBeDefined();
    expect(hook.tracks.t3.folder).toBeNull();
  });

  it.each(['refused', 'empty'])('a %s list does not empty this one', async (kind) => {
    await ask();
    rows.t4 = row('t4', 'four', { folder: 'f' });
    if (kind === 'empty') emptyList = true;
    else refuse = (request) => (request === 'tracks/list' ? 500 : null);
    await yes();
    expect(openIds()).toEqual(['t1', 't2', 't3']);
  });

  it('nothing goes while the open track in it cannot be saved', async () => {
    refuse = (request) => (request.startsWith('tracks/update') ? 500 : null);
    editor.code = 'typed';
    await ask();
    await yes();
    expect(sent).toEqual([undefined]);
    expect(openIds()).toEqual(['t1', 't2', 't3']);
    expect(hook.selectedTrack).toBe('t1');
    expect(editor.code).toBe('typed');
  });

  it('a failed delete can be tried again', async () => {
    await ask();
    refuse = (request) => (request.startsWith('folders/delete-tree') ? 500 : null);
    await yes();
    expect(openIds()).toEqual(['t1', 't2', 't3']);
    refuse = null;
    await ask();
    await yes();
    expect(openIds()).toEqual(['t2']);
  });

  it('a track of it opened meanwhile is left once it is gone', async () => {
    await open('t2');
    await ask();
    const release = hold('folders/delete-tree');
    await act(() => ops.confirmFolderDelete());
    await open('t3');
    expect(hook.selectedTrack).toBe('t3');
    await act(release);
    await settle();
    expect(hook.selectedTrack).toBe('t2');
    expect(editor.code).toBe('two');
  });

  it('an empty folder goes without a question', async () => {
    await ask('e');
    await settle();
    expect(dialog().shown).toBe(false);
    expect(sent).toEqual([undefined, { folders: ['e'], tracks: [] }]);
    expect(folderRows.map((f) => f.id)).toEqual(['f', 'g']);
  });

  it('a folder that only looks empty here is asked about', async () => {
    rows.t4 = row('t4', 'four', { folder: 'Empty' });
    await ask('e');
    expect(dialog()).toMatchObject({ shown: true, tracks: [{ id: 't4', name: 't4' }] });
    expect(rows.t4).toBeDefined();
  });
});
