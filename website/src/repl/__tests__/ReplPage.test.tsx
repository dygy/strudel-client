// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// isolate:false: modules are mocked here and unmocked after, so no other file meets these fakes.
const h = { load: (async () => {}) as () => Promise<unknown>, mounted: [] as unknown[] };
class NoSession extends Error {}
const left: string[] = [];
const MOCKED = ['../Repl', '../../lib/loadLibrary', '../../lib/authCookies', '../../lib/authRedirect', '@src/i18n'];
let React: typeof import('react');
let createRoot: typeof import('react-dom/client').createRoot;
let ReplPage: typeof import('../ReplPage').ReplPage;
const act = (run: () => unknown) => React.act(async () => void (await run()));

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('../Repl', () => ({
    Repl: ({ ssrData }: { ssrData: unknown }) => {
      h.mounted.push(ssrData);
      return null;
    },
  }));
  vi.doMock('../../lib/loadLibrary', () => ({ loadLibrary: () => h.load(), NoSessionError: NoSession }));
  vi.doMock('../../lib/authCookies', () => ({ clearSessionCookies: () => left.push('cookies') }));
  // A hash: jsdom can't navigate.
  vi.doMock('../../lib/authRedirect', () => ({ loginUrlForCurrentLocation: () => '#login' }));
  const t = (key: string) => key;
  vi.doMock('@src/i18n', () => ({ useTranslation: () => ({ t }) }));
  React = await import('react');
  ({ createRoot } = await import('react-dom/client'));
  ({ ReplPage } = await import('../ReplPage'));
});
afterAll(() => {
  MOCKED.forEach((id) => vi.doUnmock(id));
  vi.resetModules();
});

const track = { id: 't', name: 'T', code: 'x', created: 'c', modified: 'm', folder: null, steps: [], activeStep: 0 };
const page = { libraryPending: true, tracks: [], folders: [], targetTrackId: 't', targetTrackSlug: 't' };

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.mounted = [];
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const show = (ssrData: unknown) => act(() => root.render(React.createElement(ReplPage, { ssrData: ssrData as never })));

describe('ReplPage', () => {
  it('mounts the REPL only once the library is here, with the track the server found', async () => {
    let arrive!: (library: unknown) => void;
    h.load = () => new Promise((resolve) => (arrive = resolve));
    await show(page);
    expect(h.mounted).toEqual([]);
    await act(() => arrive({ tracks: [track], folders: [] }));
    expect(h.mounted[0]).toMatchObject({ libraryPending: false, tracks: [track], targetTrackId: 't' });
    expect((h.mounted[0] as any).hierarchical.children).toHaveLength(1);
  });

  it('a failed load is never an empty library: it retries, then offers a button that works', async () => {
    const load = vi.fn().mockRejectedValue(new Error('down'));
    h.load = load;
    await show(page);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(load).toHaveBeenCalledTimes(3);
    expect(h.mounted).toEqual([]);
    load.mockResolvedValue({ tracks: [track], folders: [] });
    await act(() => host.querySelector('button')!.click());
    expect(h.mounted).toHaveLength(1);
  });

  it('a stalled load offers the button, and the answer it gave up on changes nothing', async () => {
    const arrive: Array<(library: unknown) => void> = [];
    h.load = () => new Promise((resolve) => arrive.push(resolve));
    await show(page);
    expect(host.querySelector('button')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await act(() => host.querySelector('button')!.click());
    await act(() => arrive[0]({ tracks: [], folders: [] }));
    expect(h.mounted).toEqual([]);
    await act(() => arrive[1]({ tracks: [track], folders: [] }));
    expect(h.mounted[0]).toMatchObject({ tracks: [track] });
  });

  it('no session in the browser: goes to sign in, without the cookie that would bring it back', async () => {
    h.load = vi.fn().mockRejectedValue(new NoSession());
    await show(page);
    expect(left).toEqual(['cookies']);
    expect(window.location.hash).toBe('#login');
    expect(h.load).toHaveBeenCalledOnce();
    window.history.replaceState(null, '', '/');
  });

  it('data that isn’t pending goes straight through', async () => {
    h.load = vi.fn();
    await show(null);
    expect(h.mounted).toEqual([null]);
    expect(h.load).not.toHaveBeenCalled();
  });
});
