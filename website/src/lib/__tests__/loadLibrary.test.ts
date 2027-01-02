import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = { data: unknown; error: unknown; count?: number | null };
const h = vi.hoisted(() => ({
  sessions: [] as Array<Record<string, unknown>>,
  answers: {} as Record<string, (from: number) => Answer>,
  asked: [] as Array<[string, string, unknown, number]>,
}));
vi.mock('../authUtils', () => ({
  ensureValidSession: async () => (h.sessions.length > 1 ? h.sessions.shift() : h.sessions[0]),
}));
vi.mock('../supabase', () => ({
  supabase: {
    from: (table: string) => {
      const where: [string, unknown] = ['', null];
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => (where.splice(0, 2, column, value), query),
        order: () => query,
        range: async (from: number) => {
          h.asked.push([table, where[0], where[1], from]);
          return h.answers[table](from);
        },
      };
      return query;
    },
  },
}));
const signedIn = (id: string) => ({ success: true, session: { user: { id } } });

// isolate:false: another file may have loaded the real modules already.
let loadLibrary: typeof import('../loadLibrary').loadLibrary;
let NoSessionError: typeof import('../loadLibrary').NoSessionError;
beforeEach(async () => {
  vi.resetModules();
  ({ loadLibrary, NoSessionError } = await import('../loadLibrary'));
  h.sessions = [signedIn('u1')];
  h.asked = [];
  h.answers = {
    tracks: () => ({
      data: [
        {
          id: 't',
          name: 'T',
          code: 'x',
          created: 'c',
          modified: 'm',
          folder: 'f',
          is_multitrack: true,
          steps: [{ id: 's' }],
          active_step: 1,
          user_id: 'u1',
          updated_at: 'v1',
        },
      ],
      error: null,
      count: 1,
    }),
    folders: () => ({
      data: [{ id: 'f', name: 'F', path: 'F', parent: null, created: 'c', user_id: 'u1' }],
      error: null,
      count: 1,
    }),
  };
});

describe('loadLibrary', () => {
  it('reads the user’s own rows and answers in the app’s shape, with the version each save needs', async () => {
    const { tracks, folders } = await loadLibrary();
    expect(h.asked).toEqual([
      ['tracks', 'user_id', 'u1', 0],
      ['folders', 'user_id', 'u1', 0],
    ]);
    expect(tracks).toEqual([
      {
        id: 't',
        name: 'T',
        code: 'x',
        created: 'c',
        modified: 'm',
        folder: 'f',
        isMultitrack: true,
        steps: [{ id: 's' }],
        activeStep: 1,
        user_id: 'u1',
        version: 'v1',
      },
    ]);
    expect(folders).toHaveLength(1);
  });

  it.each(['tracks', 'folders'])('fails as a whole when %s fail: never half a library', async (table) => {
    h.answers[table] = () => ({ data: null, error: { message: 'down' } });
    await expect(loadLibrary()).rejects.toThrow('down');
  });

  it('reads on past the server’s row limit', async () => {
    const all = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}` }));
    h.answers.tracks = (from) => ({ data: all.slice(from, from + 2), error: null, count: 5 });
    expect((await loadLibrary()).tracks.map((track) => track.id)).toEqual(['t0', 't1', 't2', 't3', 't4']);
  });

  it('fails when rows the server counted never come', async () => {
    h.answers.tracks = () => ({ data: [], error: null, count: 5 });
    await expect(loadLibrary()).rejects.toThrow('0 of 5');
  });

  it('without a session says so, and asks for nothing', async () => {
    h.sessions = [{ success: false, error: 'No active session', noSession: true }];
    await expect(loadLibrary()).rejects.toBeInstanceOf(NoSessionError);
    expect(h.asked).toEqual([]);
  });

  it('another account signing in meanwhile is an error, not an empty library', async () => {
    h.sessions = [signedIn('u1'), signedIn('u2')];
    h.answers.tracks = h.answers.folders = () => ({ data: [], error: null, count: 0 });
    await expect(loadLibrary()).rejects.toThrow('account changed');
  });
});

describe('the /repl page on the server', () => {
  it('never reads every track’s code: that is over the Worker’s CPU limit for a large library', () => {
    const page = readFileSync(resolve(__dirname, '../../pages/repl/[...trackPath].astro'), 'utf8');
    const reads = [...page.matchAll(/from\('tracks'\)\s*\.select\('([^']*)'\)/g)].map((m) => m[1]);
    expect(reads).toEqual(['id, name, folder, is_multitrack', 'steps']);
  });
  it('marks every library it sends without rows as still to load', () => {
    const page = readFileSync(resolve(__dirname, '../../pages/repl/[...trackPath].astro'), 'utf8');
    expect(page.match(/tracks: \[\]/g)).toHaveLength(2);
    expect(page.match(/libraryPending: true/g)).toHaveLength(2);
  });
});
