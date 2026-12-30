/**
 * Bug (2026-10-29): picking another track in the library and pressing Update hot-swapped
 * it into the old track's timeline (no fades, same cycle position). Update must tell a
 * track switch from an in-place update of the playing track.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { createTrackSwitchController, getUpdateAction } from '../trackSwitch';

describe('getUpdateAction (Update / Ctrl+U)', () => {
  it('a different track in the editor while one is playing is a track switch', () => {
    expect(getUpdateAction({ isPlaying: true, playingTrackId: 'track-a', editorTrackId: 'track-b' })).toBe('switch');
  });

  it('a library track picked while untracked code (e.g. from a URL) is playing is a track switch', () => {
    expect(getUpdateAction({ isPlaying: true, playingTrackId: null, editorTrackId: 'track-b' })).toBe('switch');
  });

  it('the playing track in the editor is an in-place hot-swap, never a switch', () => {
    expect(getUpdateAction({ isPlaying: true, playingTrackId: 'track-a', editorTrackId: 'track-a' })).toBe('hot-swap');
  });

  it('with nothing playing, Update just evaluates (no fade, no restart)', () => {
    expect(getUpdateAction({ isPlaying: false, playingTrackId: null, editorTrackId: 'track-b' })).toBe('hot-swap');
    expect(getUpdateAction({ isPlaying: false, playingTrackId: 'track-a', editorTrackId: 'track-b' })).toBe('hot-swap');
  });

  it('an editor track with no id is never treated as a different track', () => {
    expect(getUpdateAction({ isPlaying: true, playingTrackId: 'track-a', editorTrackId: '' })).toBe('hot-swap');
    expect(getUpdateAction({ isPlaying: true, playingTrackId: 'track-a', editorTrackId: undefined })).toBe('hot-swap');
  });
});

// ---------------------------------------------------------------------------
// The controller useReplContext drives (review of the 2026-10-29 fix): which track is
// playing, captured when its evaluate starts; double Updates during a switch.
// ---------------------------------------------------------------------------

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

/** A StrudelMirror stand-in: evaluate() is async and calls afterEval when the pattern lands. */
function setup() {
  const tracks = createTrackSwitchController();
  const repl = { started: false };
  let land = deferred();
  const editor = {
    code: '',
    evaluate: async () => {
      const code = editor.code; // StrudelMirror reads this.code when evaluate starts
      await land.promise; // transpile, samples(), setPattern…
      repl.started = true;
      tracks.evaluated(code); // afterEval
    },
  };
  tracks.attachEditor(editor);
  const load = (id: string, code: string) => {
    tracks.setEditorTrack(id); // handleUpdate(…, false)
    editor.code = code;
  };
  const play = async (id: string, code: string) => {
    load(id, code);
    land.resolve();
    await editor.evaluate();
    land = deferred();
  };
  const stop = ({ switching = false } = {}) => {
    repl.started = false;
    tracks.stopped({ switching }); // onToggle(false)
  };
  const hotSwap = vi.fn(async () => {
    land.resolve();
    await editor.evaluate();
    land = deferred();
  });
  const update = (switchTrack: (code: string) => Promise<void> | void, reset = false) =>
    tracks.update({ reset, isPlaying: repl.started, code: editor.code, hotSwap, switchTrack });
  return { tracks, repl, editor, load, play, stop, hotSwap, update, landNow: () => land.resolve() };
}

describe('createTrackSwitchController', () => {
  it('Update on the track that is playing hot-swaps it in place', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('a', 's("bd sd")');
    const switchTrack = vi.fn();

    expect(await t.update(switchTrack)).toBe('hot-swap');
    expect(t.hotSwap).toHaveBeenCalledTimes(1);
    expect(switchTrack).not.toHaveBeenCalled();
  });

  it('Update after picking another track while one plays is a switch to that track', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    const switchTrack = vi.fn();

    expect(await t.update(switchTrack)).toBe('switch');
    expect(switchTrack).toHaveBeenCalledWith('s("hh")', expect.objectContaining({ reset: false }));
    expect(t.hotSwap).not.toHaveBeenCalled();
  });

  it('the playing track is the one whose evaluate started, even if another track is picked before it lands', async () => {
    const t = setup();
    t.load('a', 's("bd")');
    const evaluating = t.editor.evaluate(); // Play / Ctrl+Enter on track A
    t.load('b', 's("hh")'); // the user picks B while A is still evaluating
    t.landNow();
    await evaluating;

    expect(t.tracks.playingTrackId).toBe('a');
    expect(t.tracks.decide(true)).toBe('switch'); // Update now switches A -> B, not hot-swaps B into A
  });

  it('a switch labels the track it switched to, even if another track is picked during the fade', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    const fade = deferred();
    const switching = t.update(async (code) => {
      await fade.promise; // fade down…
      t.tracks.evaluated(code); // …then the new pattern lands
    });
    t.load('c', 's("cp")'); // picked mid-fade
    fade.resolve();
    await switching;

    expect(t.tracks.playingTrackId).toBe('b');
  });

  it('a second Update for the same track during a switch is ignored, so it never restarts twice', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    const fade = deferred();
    const switchTrack = vi.fn(async (code: string) => {
      t.stop({ switching: true }); // the restart stops the scheduler mid-switch
      await fade.promise;
      t.tracks.evaluated(code);
    });

    const first = t.update(switchTrack);
    expect(await t.update(switchTrack)).toBe('ignored'); // double press / held Ctrl+U
    expect(switchTrack).toHaveBeenCalledTimes(1);
    expect(t.hotSwap).not.toHaveBeenCalled();
    fade.resolve();
    await first;

    // Once it has landed, Update on B is an ordinary in-place edit again.
    t.repl.started = true;
    expect(t.tracks.decide(true)).toBe('hot-swap');
  });

  it('Update for yet another track during a switch is still a switch (queued), not a hot-swap', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    const fade = deferred();
    const switchTrack = vi.fn(async () => {
      t.stop();
      await fade.promise;
    });
    const first = t.update(switchTrack);
    t.load('c', 's("cp")');

    expect(t.tracks.decide(false)).toBe('switch');
    fade.resolve();
    await first;
  });

  it('stopping clears the playing track, so the next Update just evaluates', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.stop();

    expect(t.tracks.playingTrackId).toBeNull();
    t.load('b', 's("hh")');
    expect(t.tracks.decide(t.repl.started)).toBe('hot-swap');
  });

  it('re-loading the playing track with reset (PatternsTab) is an in-place hot-swap, not a restart', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    const switchTrack = vi.fn();

    expect(await t.update(switchTrack, true)).toBe('hot-swap');
    expect(switchTrack).not.toHaveBeenCalled();
  });

  it('loading a track with reset while nothing plays resets and evaluates it (switch path)', async () => {
    const t = setup();
    t.load('a', 's("bd")');
    const switchTrack = vi.fn();

    expect(await t.update(switchTrack, true)).toBe('switch');
    expect(switchTrack).toHaveBeenCalledWith('s("bd")', expect.objectContaining({ reset: true }));
  });
});

describe('replaceTrackId (spec 018: a deleted track saved again under a new id)', () => {
  it('keeps the next Update a hot-swap, with the same music playing', () => {
    const controller = createTrackSwitchController();
    controller.setEditorTrack('old');
    controller.evaluationStarted('code');
    controller.evaluated('code');
    controller.replaceTrackId('old', 'new');
    expect(controller.playingTrackId).toBe('new');
    expect(controller.editorTrackId).toBe('new');
    expect(controller.decide(true)).toBe('hot-swap');
  });

  it('an evaluate already under way lands on the new id', () => {
    const controller = createTrackSwitchController();
    controller.setEditorTrack('old');
    controller.evaluationStarted('code');
    controller.replaceTrackId('old', 'new');
    controller.evaluated('code');
    expect(controller.playingTrackId).toBe('new');
  });

  it('leaves other tracks alone', () => {
    const controller = createTrackSwitchController();
    controller.setEditorTrack('other');
    controller.evaluationStarted('code');
    controller.evaluated('code');
    controller.replaceTrackId('old', 'new');
    expect(controller.playingTrackId).toBe('other');
  });
});

// @spec: 022-set-playlist (tech §2.4): a set's Go is a real switch even on the same track id.
describe('force (spec 022: a set Go)', () => {
  const forced = (t: ReturnType<typeof setup>, switchTrack: (code: string) => Promise<void> | void) =>
    t.tracks.update({ force: true, isPlaying: t.repl.started, code: t.editor.code, hotSwap: t.hotSwap, switchTrack });

  it('switches even when the editor holds the track that is playing (a repeated item, a second step)', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('a', 's("bd*2")'); // another step of the same multitrack
    const switchTrack = vi.fn();

    expect(await forced(t, switchTrack)).toBe('switch');
    expect(switchTrack).toHaveBeenCalledWith('s("bd*2")', expect.objectContaining({ reset: false }));
    expect(t.hotSwap).not.toHaveBeenCalled();
  });

  it('a plain Update on the same track still hot-swaps (memory: update-must-hot-swap)', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('a', 's("bd*2")');
    const switchTrack = vi.fn();

    expect(await t.update(switchTrack)).toBe('hot-swap');
    expect(switchTrack).not.toHaveBeenCalled();
  });

  it('with nothing playing, a forced Go goes the switch path (the instant one, no transition)', async () => {
    const t = setup();
    t.load('a', 's("bd")');
    const switchTrack = vi.fn();
    expect(await forced(t, switchTrack)).toBe('switch');
    expect(switchTrack).toHaveBeenCalledTimes(1);
  });

  it('a second forced Go for the same target while one is in flight is ignored', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('a', 's("bd*2")');
    const fade = deferred();
    const switchTrack = vi.fn(async () => {
      await fade.promise;
    });
    const first = forced(t, switchTrack);
    expect(await forced(t, switchTrack)).toBe('ignored');
    expect(switchTrack).toHaveBeenCalledTimes(1);
    fade.resolve();
    await first;
  });

  // Review 022 #2: the next step of the same multitrack (or a repeated track with edits) during a
  // running transition was ignored because only the track id was compared.
  it('a forced Go with other code for the same track while one is in flight is a (queued) switch', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('a', 's("bd*2")'); // step 2 of multitrack a
    const fade = deferred();
    const switchTrack = vi.fn(async () => {
      await fade.promise;
    });
    const first = forced(t, switchTrack);
    t.load('a', 's("bd*4")'); // step 3 of the same multitrack, Go'd while step 2's transition runs
    expect(t.tracks.decide(true, false, true, 's("bd*4")')).toBe('switch');
    const second = forced(t, switchTrack);
    expect(switchTrack).toHaveBeenCalledTimes(2);
    expect(switchTrack).toHaveBeenLastCalledWith('s("bd*4")', expect.objectContaining({ reset: false }));
    fade.resolve();
    expect(await first).toBe('switch');
    expect(await second).toBe('switch');
  });

  it('a plain Update for the same track and code while a switch is in flight is still ignored', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    const fade = deferred();
    const first = t.update(async () => {
      await fade.promise;
    });
    expect(t.tracks.decide(true, false, false, 's("hh")')).toBe('ignored');
    fade.resolve();
    await first;
  });
});

describe('an edited or repeated Update while a switch is in flight (issues #4, #5)', () => {
  it('edited before the new track plays: takes the switch over; once it plays: a hot-swap', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    const switching = deferred();
    const first = t.update(() => switching.promise);
    expect(t.tracks.decide(true, false, false, 's("hh*2")')).toBe('switch');
    t.tracks.evaluated('s("hh")'); // B is in; its transition still runs
    expect(t.tracks.decide(true, false, false, 's("hh*2")')).toBe('hot-swap');
    expect(t.tracks.decide(true, false, false, 's("hh")')).toBe('ignored');
    switching.resolve();
    await first;
  });

  it('after a Stop the same code is no repeat', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    void t.update(() => new Promise<void>(() => {})); // never finishes
    t.stop();
    expect(t.tracks.decide(false, false, false, 's("hh")')).toBe('switch');
  });

  it('a switch that never finishes stops counting once a newer one has', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 'await never');
    void t.update(() => new Promise<void>(() => {}));
    t.load('b', 's("hh")');
    expect(await t.update((code) => t.tracks.evaluated(code))).toBe('switch');
    expect(t.tracks.switchTarget).toBeNull();
    expect(t.tracks.decide(true, false, false, 's("hh")')).toBe('hot-swap');
  });

  it('played() says whether the track came in, also once another one plays', async () => {
    const t = setup();
    await t.play('a', 's("bd")');
    t.load('b', 's("hh")');
    let played!: () => boolean;
    const switching = deferred();
    const first = t.tracks.update({
      isPlaying: true,
      code: t.editor.code,
      hotSwap: t.hotSwap,
      switchTrack: (_code, options) => {
        played = options.played;
        return switching.promise;
      },
    });
    expect(played()).toBe(false);
    t.tracks.evaluated('s("hh")');
    await t.play('c', 's("cp")'); // Ctrl+Enter on another track while B's mix goes on
    expect(played()).toBe(true);
    switching.resolve();
    await first;
  });
});

// In the source, as playingEqProfile does: rendering the REPL is too slow. A listener re-added on each
// render was swapped by React during a key press's own dispatch, and that Ctrl+U was lost.
describe('useReplContext wiring: Ctrl+U', () => {
  it('has one keydown listener for the component’s life, reading the latest handlers', () => {
    const source = readFileSync(resolve(__dirname, '../useReplContext.tsx'), 'utf8');
    const effect = source.slice(source.indexOf('const shortcutsRef'), source.indexOf('const context: ReplContext'));
    expect(effect).toContain('shortcutsRef.current.handleEvaluate()');
    expect(effect).toMatch(/\}, \[\]\);\s*$/);
  });
});
