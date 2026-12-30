// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import i18n from '@src/i18n/i18n';
import { FileTree } from '../FileTree';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// Opening /repl/<folder>/<subfolder>/<track> left the library collapsed: tracks store their folder's
// id, and the tree looked that value up among folder paths only.
const folder = (id: string, path: string, parent: string | null) =>
  ({ id, name: path.split('/').pop(), path, parent, created: '' }) as any;
const track = (id: string, name: string, inFolder?: string) =>
  ({ id, name, code: '', created: '', modified: '', folder: inFolder, isMultitrack: false }) as any;

const byId = {
  top: folder('top', 'midi-grep', null),
  sub: folder('sub', 'midi-grep/rebuild', 'top'),
  other: folder('other', 'midi-grep/other', 'top'),
};
const tracks = { a: track('a', 'solteira', 'sub'), b: track('b', 'elsewhere', 'other') };

const noop = () => {};
const props = (over: Record<string, unknown> = {}) =>
  ({
    tracks,
    folders: byId,
    selectedTrack: 'a',
    activePattern: '',
    onTrackSelect: noop,
    onTrackInfo: noop,
    onTrackDownload: noop,
    onFolderDownload: noop,
    renamingTrack: null,
    renamingFolder: null,
    renameValue: '',
    setRenameValue: noop,
    onRenameFinish: noop,
    onRenameCancel: noop,
    emptySpaceContextItems: [],
    onSwitchStep: noop,
    renamingStep: null,
    onRenameStepFinish: noop,
    onRenameStepCancel: noop,
    ...over,
  }) as any;

beforeAll(async () => {
  await i18n.loadNamespaces(['files', 'common']);
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const render = (over?: Record<string, unknown>) => {
  if (!root) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  act(() => root!.render(<FileTree {...props(over)} />));
};
const label = (text: string) =>
  [...container!.querySelectorAll('span')].find((el) => el.textContent === text) as HTMLElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = container = null;
});

describe('the library reveals the open track', () => {
  it('expands every folder above it when folders are stored by id', () => {
    render();
    expect(label('solteira')).toBeTruthy();
    expect(container!.querySelector('[aria-current="true"]')?.textContent).toContain('solteira');
    expect(label('elsewhere')).toBeUndefined();
  });

  it('expands them when older rows store the folder and its parent as paths', () => {
    render({
      tracks: { a: track('a', 'solteira', 'midi-grep/rebuild') },
      folders: { ...byId, sub: folder('sub', 'midi-grep/rebuild', 'midi-grep') },
    });
    expect(label('solteira')).toBeTruthy();
  });

  it('expands them when the folders arrive after the tracks', () => {
    render({ folders: {}, isLoading: true });
    render();
    expect(label('solteira')).toBeTruthy();
  });

  it('leaves a folder the user closed closed when a save changes the tracks', () => {
    render();
    act(() => label('midi-grep')!.click());
    expect(label('solteira')).toBeUndefined();
    render({ tracks: { ...tracks, a: { ...tracks.a, code: 's("bd")' } } });
    expect(label('solteira')).toBeUndefined();
  });

  it('reveals the next track when another one is opened', () => {
    render();
    render({ selectedTrack: 'b' });
    expect(label('elsewhere')).toBeTruthy();
  });

  it('keeps it in view when a folder above it moves into a closed one', () => {
    const closed = folder('closed', 'closed', null);
    render({ folders: { ...byId, closed } });
    render({ folders: { ...byId, closed, sub: folder('sub', 'closed/rebuild', 'closed') } });
    expect(label('solteira')).toBeTruthy();
  });

  it('survives folders that are each other’s parent', () => {
    render({ folders: { top: folder('top', 'x', 'sub'), sub: folder('sub', 'x/y', 'top') } });
    expect(container).toBeTruthy();
  });

  const withOffScreenRow = (check: () => void) => {
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect;
    const originalRect = Element.prototype.getBoundingClientRect;
    const originalHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
    Element.prototype.getBoundingClientRect = function () {
      return this.getAttribute('aria-current') ? rect(1000, 20) : rect(100, 400);
    };
    Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 });
    try {
      check();
    } finally {
      Element.prototype.getBoundingClientRect = originalRect;
      Object.defineProperty(Element.prototype, 'clientHeight', originalHeight);
    }
  };
  const scroller = () => container!.querySelector('.overflow-auto') as HTMLElement;

  it('scrolls an off-screen row to the middle once, and not again on a save', () => {
    withOffScreenRow(() => {
      render();
      expect(scroller().scrollTop).toBe(710); // 900 below the view's top, less (400 - 20) / 2
      scroller().scrollTop = 0;
      render({ tracks: { ...tracks } });
      expect(scroller().scrollTop).toBe(0);
    });
  });

  it('does not move the list when the track was clicked in it', () => {
    withOffScreenRow(() => {
      const near = { ...tracks, c: track('c', 'neighbour', 'sub') };
      render({ tracks: near });
      scroller().scrollTop = 0;
      act(() => label('neighbour')!.click());
      render({ tracks: near, selectedTrack: 'c' });
      expect(scroller().scrollTop).toBe(0);
    });
  });
});
