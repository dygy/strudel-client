// @vitest-environment jsdom
/**
 * @spec: 034-track-history-and-trash (functional 2.2, 2.3)
 * The two dialogs and where they're reached from, with text from the real locale files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const jsdomStorage = (globalThis as { jsdom?: { window: Window } }).jsdom?.window.localStorage;
  if (jsdomStorage && !globalThis.localStorage) {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: jsdomStorage });
  }
});

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import i18n from '@src/i18n/i18n';
import en from '@src/i18n/locales/en/files.json';
import { secureApi, type Track } from '@src/lib/secureApi';
import { toastActions } from '@src/stores/toastStore';
import { TrackHistoryDialog, type TrackHistoryActions } from '../TrackHistoryDialog';
import { TrashDialog, trashDaysLeft } from '../TrashDialog';
import { FileTree } from '../../sidebar/FileTree';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent?.trim() === text);
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
const click = async (el: HTMLElement | undefined) => {
  await act(async () => el!.click());
  await settle();
};
const escape = () => act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
const text = () => document.body.textContent ?? '';

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(node));
  await settle();
}

const track = (code: string) =>
  ({ id: 't1', name: 'Spiral', code, steps: [], isMultitrack: false }) as unknown as Track;
const info = (id: number, name = 'Spiral') => ({ id, name, savedAt: `2026-12-0${id}T10:00:00Z`, isMultitrack: false });
const content = (id: number, code: string) => ({ version: { ...info(id), code, steps: [], activeStep: 0 } });

let history: { [K in keyof TrackHistoryActions]: ReturnType<typeof vi.fn> };
let onClose: ReturnType<typeof vi.fn>;
let toasts: Record<'success' | 'warning' | 'error', ReturnType<typeof vi.spyOn>>;

beforeEach(async () => {
  await i18n.loadNamespaces(['files', 'common']);
  await i18n.changeLanguage('en');
  onClose = vi.fn();
  history = {
    sync: vi.fn(async () => {}),
    now: vi.fn(() => track('kick\nhats')),
    restore: vi.fn(async () => 'restored'),
  };
  toasts = {
    success: vi.spyOn(toastActions, 'success').mockImplementation(() => '' as never),
    warning: vi.spyOn(toastActions, 'warning').mockImplementation(() => '' as never),
    error: vi.spyOn(toastActions, 'error').mockImplementation(() => '' as never),
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = container = null;
  vi.restoreAllMocks();
});

describe('TrackHistoryDialog', () => {
  const show = (isOpen = true) =>
    render(
      <TrackHistoryDialog
        trackId="t1"
        trackName="Spiral"
        isOpen={isOpen}
        history={history as unknown as TrackHistoryActions}
        onClose={onClose}
      />,
    );
  beforeEach(() => {
    vi.spyOn(secureApi, 'getTrackHistory').mockResolvedValue({ versions: [info(3), info(2, 'Old name')] });
    vi.spyOn(secureApi, 'getTrackVersion').mockImplementation(async (id) =>
      content(id, id === 3 ? 'kick\nsnare' : 'x'),
    );
  });

  it('explains itself when there is no version yet', async () => {
    vi.mocked(secureApi.getTrackHistory).mockResolvedValue({ versions: [] });
    await show();
    expect(text()).toContain(en.trackHistory.empty);
  });

  it('says when it could not load, and tries again', async () => {
    vi.mocked(secureApi.getTrackHistory).mockRejectedValueOnce(new Error('x'));
    await show();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(en.trackHistory.loadFailed);
    expect(text()).not.toContain(en.trackHistory.empty);
    await click(button(en.trackHistory.retry)[0]);
    expect(all('history-version')).toHaveLength(2);
  });

  it('takes the focus from the editor', async () => {
    await show();
    expect(document.activeElement).toBe(all('track-history')[0]);
  });

  it('shows what restoring would change, then the code, always left to right', async () => {
    await show();
    expect(all('history-restore')).toHaveLength(0);
    await click(all('history-version')[0]);
    const lines = () => [...document.querySelectorAll<HTMLElement>('[data-line]')].map((l) => l.textContent);
    expect(lines()).toEqual([' kick', '−hats', '+snare']);
    await click(button(en.trackHistory.code)[0]);
    expect(lines()).toEqual(['kick', 'snare']);
    expect(document.querySelector('pre')?.getAttribute('dir')).toBe('ltr');
    expect(document.querySelector('pre')?.style.textAlign).toBe('left');
  });

  it('a slow answer for a version no longer chosen is not shown', async () => {
    let late = (_: ReturnType<typeof content>) => {};
    vi.mocked(secureApi.getTrackVersion).mockImplementation((id) =>
      id === 3 ? new Promise((resolve) => (late = resolve)) : Promise.resolve(content(2, 'x')),
    );
    await show();
    await click(all('history-version')[0]);
    await click(all('history-version')[1]);
    await act(async () => late(content(3, 'late')));
    await click(all('history-restore')[0]);
    expect(history.restore).toHaveBeenCalledExactlyOnceWith('t1', 2);
  });

  const restoreFirst = async () => {
    await click(all('history-version')[0]);
    await click(all('history-restore')[0]);
  };

  it('closes when restored, and says the music waits for Update', async () => {
    await show();
    await restoreFirst();
    expect(onClose).toHaveBeenCalledOnce();
    expect(toasts.success).toHaveBeenCalledWith(en.trackHistory.restoredOpen);
  });

  it("doesn't mention the music for a track that isn't open", async () => {
    await show(false);
    await restoreFirst();
    expect(toasts.success).toHaveBeenCalledWith(en.trackHistory.restored);
  });

  it('one press restores once', async () => {
    history.restore.mockReturnValue(new Promise(() => {}));
    await show();
    await restoreFirst();
    await click(all('history-restore')[0]);
    expect(history.restore).toHaveBeenCalledOnce();
  });

  it('a conflict closes it, to show the notice behind', async () => {
    history.restore.mockResolvedValue('conflict');
    await show();
    await restoreFirst();
    expect(onClose).toHaveBeenCalledOnce();
    expect(toasts.warning).toHaveBeenCalledWith(en.trackConflict.message);
  });

  it('changed elsewhere: stays, and compares with what is there now', async () => {
    history.restore.mockResolvedValue('changed');
    await show();
    await click(all('history-version')[0]);
    history.now.mockReturnValue(track('theirs'));
    await click(all('history-restore')[0]);
    expect(onClose).not.toHaveBeenCalled();
    expect(text()).toContain('−theirs');
  });

  it('a failure stays and says so', async () => {
    history.restore.mockResolvedValue('failed');
    await show();
    await restoreFirst();
    expect(onClose).not.toHaveBeenCalled();
    expect(text()).toContain(en.trackHistory.failed);
  });
});

describe('TrashDialog', () => {
  const NOW = Date.now();
  const deleted = (id: string, folder: string | null = null) => ({
    id,
    name: `Track ${id}`,
    folder,
    deletedAt: new Date(NOW - 2 * 86_400_000 + 60_000).toISOString(),
  });
  let restore: ReturnType<typeof vi.fn>;
  let purge: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    restore = vi.fn(async (id: string) => ({ ...track('x'), id, name: 'Track a (2)' }));
    purge = vi.spyOn(secureApi, 'purgeTrash').mockResolvedValue({ deleted: 1 });
    vi.spyOn(secureApi, 'getTrash').mockResolvedValue({ tracks: [deleted('a', 'f1'), deleted('b', 'gone')] });
    await render(
      <TrashDialog
        folderName={(folder) => (folder === 'f1' ? 'Sets/Old' : null)}
        restore={restore as never}
        onClose={onClose}
      />,
    );
  });

  it('names each track, its folder if it still exists, and the days left', () => {
    const [a, b] = all('trash-track').map((el) => el.textContent);
    expect(a).toContain('Sets/Old / Track a');
    expect(a).toContain('Days left: 29');
    expect(b).not.toContain('gone');
  });

  it('restores one, by the name it came back under', async () => {
    await click(all('trash-restore')[0]);
    expect(restore).toHaveBeenCalledExactlyOnceWith('a');
    expect(all('trash-track')).toHaveLength(1);
    expect(toasts.success).toHaveBeenCalledWith('"Track a (2)" is back in your library.');
  });

  it('deletes one for good only after a yes', async () => {
    await click(all('trash-purge')[0]);
    expect(text()).toContain('Delete "Track a" and its history forever? This cannot be undone.');
    expect(purge).not.toHaveBeenCalled();
    await click(button('Cancel')[0]);
    expect(purge).not.toHaveBeenCalled();
    await click(all('trash-purge')[0]);
    await click(button(en.trash.deleteForever).at(-1));
    expect(purge).toHaveBeenCalledExactlyOnceWith({ trackId: 'a' });
    expect(all('trash-track')).toHaveLength(1);
  });

  it('empties only after a yes', async () => {
    await click(all('trash-empty')[0]);
    expect(text()).toContain(en.trash.confirmAll);
    expect(purge).not.toHaveBeenCalled();
    await click(button(en.trash.emptyTrash).at(-1));
    expect(purge).toHaveBeenCalledExactlyOnceWith({ all: true });
    expect(text()).toContain(en.trash.empty);
  });

  it('Escape at the question answers no and leaves the trash open', async () => {
    await click(all('trash-purge')[0]);
    await escape();
    expect(text()).not.toContain('forever? This cannot be undone.');
    expect(onClose).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    await escape();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a failed delete says so and shows what is really there', async () => {
    purge.mockRejectedValueOnce(new Error('x'));
    vi.mocked(secureApi.getTrash).mockResolvedValue({ tracks: [deleted('b')] });
    await click(all('trash-purge')[0]);
    await click(button(en.trash.deleteForever).at(-1));
    expect(toasts.error).toHaveBeenCalledWith(en.trash.deleteFailed);
    expect(all('trash-track')).toHaveLength(1);
  });

  it.each([
    [0, 30],
    [0.5, 30],
    [1.5, 29],
    [29.5, 1],
    [31, 0],
  ])('%s days after deleting, %s are left', (ago, left) => {
    expect(trashDaysLeft(new Date(NOW - ago * 86_400_000).toISOString(), NOW)).toBe(left);
  });
});

describe('the track menu', () => {
  const noop = () => {};
  const menu = async (over: Record<string, unknown>) => {
    const props = {
      tracks: { t1: { ...track('x'), created: '', modified: '' } },
      folders: {},
      selectedTrack: 't1',
      activePattern: '',
      renameValue: '',
      emptySpaceContextItems: [],
      onTrackSelect: noop,
      onTrackInfo: noop,
      onTrackDownload: noop,
      setRenameValue: noop,
      onRenameFinish: noop,
      onRenameCancel: noop,
      ...over,
    };
    await render(<FileTree {...(props as unknown as React.ComponentProps<typeof FileTree>)} />);
    const label = [...container!.querySelectorAll('span')].find((el) => el.textContent === 'Spiral')!;
    await act(
      async () => void label.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 })),
    );
    await settle();
  };

  it('has History, which opens it for that track', async () => {
    const onTrackHistory = vi.fn();
    await menu({ onTrackHistory });
    await click(button(en.trackHistory.menu)[0]);
    expect(onTrackHistory.mock.calls[0][0].id).toBe('t1');
  });

  it('has none in the read-only view', async () => {
    await menu({ readOnly: true, onTrackHistory: vi.fn() });
    expect(text()).toContain('Spiral');
    expect(button(en.trackHistory.menu)).toHaveLength(0);
  });
});
