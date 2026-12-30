/**
 * Update while a switch is under way (issues #3, #4, #5), against the real @strudel/core repl: slow
 * code, code that never finishes, edits before and after the new track plays. Always one transition.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as core from '@strudel/core';
import { repl as createRepl, evalScope } from '@strudel/core';
import { TrackTransitionController } from '../TrackTransitionController.mjs';

beforeAll(async () => {
  await evalScope(core);
});
beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  globalThis.wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  globalThis.never = () => new Promise(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  delete globalThis.wait;
  delete globalThis.never;
});

const track = (name, before = '') => `${before}; return s(seq("${name}", "${name}", "${name}", "${name}"))`;
const SLOW = 'await wait(3000)';
const HANGS = 'await never()';

async function setup() {
  const played = [];
  const events = [];
  const target = new EventTarget();
  for (const name of ['waiting', 'start', 'end', 'error']) {
    target.addEventListener(`track-transition-${name}`, () => events.push(name));
  }
  let controller;
  const r = createRepl({
    getTime: () => Date.now() / 1000,
    defaultOutput: (hap) => played.push(hap.value.s),
    transpiler: (code) => ({ output: code }),
    editPattern: (pattern) => controller.editPattern(pattern),
    // as the website does: the controller first, then the tempo reset
    onToggle: (started) => {
      if (started) return;
      controller?.stopped();
      r.setCps(0.5);
    },
  });
  controller = new TrackTransitionController({
    repl: r,
    eventTarget: target,
    getSettings: () => ({ type: 'crossfade', length: 1, snap: 0, tempo: 'jump', matchLoudness: false }),
  });
  await r.evaluate(track('old'));
  await vi.advanceTimersByTimeAsync(2000);
  const soundsIn = async (ms) => {
    played.length = 0;
    await vi.advanceTimersByTimeAsync(ms);
    return [...new Set(played)];
  };
  return { r, controller, events, soundsIn };
}

describe('Update while the new track’s code still evaluates', () => {
  for (const [what, before] of [
    ['slow', SLOW],
    ['never finishes', HANGS],
  ]) {
    it(`${what}: the edited code takes over, in one transition, and stays`, async () => {
      const { controller, events, soundsIn } = await setup();
      const first = controller.switchTo(track('new', before));
      await vi.advanceTimersByTimeAsync(500);
      const second = controller.switchTo(track('edited'));
      await vi.advanceTimersByTimeAsync(8000);
      expect(events).toEqual(['waiting', 'start', 'end']);
      expect(await soundsIn(2000)).toEqual(['edited']);
      expect(await first).toEqual(await second);
      expect(controller.busy).toBe(false);
    });

    it(`${what}: Ctrl+Enter on the edit makes the transition too`, async () => {
      const { r, controller, events, soundsIn } = await setup();
      controller.switchTo(track('new', before));
      await vi.advanceTimersByTimeAsync(500);
      await r.evaluate(track('edited'));
      await vi.advanceTimersByTimeAsync(8000);
      expect(events).toEqual(['waiting', 'start', 'end']);
      expect(await soundsIn(2000)).toEqual(['edited']);
      expect(controller.busy).toBe(false);
    });
  }

  it('a slow edit over a slow track still comes in with a transition', async () => {
    const { r, controller, events, soundsIn } = await setup();
    controller.switchTo(track('new', 'await wait(1000)'));
    await vi.advanceTimersByTimeAsync(500);
    r.evaluate(track('edited', SLOW)); // the first one ends long before this
    expect(await soundsIn(2000)).toEqual(['old']);
    await vi.advanceTimersByTimeAsync(8000);
    expect(events).toEqual(['waiting', 'start', 'end']);
    expect(await soundsIn(2000)).toEqual(['edited']);
  });

  it('after a Stop, fixed code plays, and so does the same code again', async () => {
    for (const next of [track('fixed'), track('hung', 'if (globalThis.ready) {} else await never()')]) {
      const { r, controller, soundsIn } = await setup();
      delete globalThis.ready;
      controller.switchTo(track('hung', 'if (globalThis.ready) {} else await never()'));
      await vi.advanceTimersByTimeAsync(500);
      r.stop();
      globalThis.ready = true;
      expect(await controller.switchTo(next)).toEqual({ immediate: true });
      expect(await soundsIn(2000)).toHaveLength(1);
      r.stop();
      delete globalThis.ready;
    }
  });

  it('after a Stop the fixed code starts at its own tempo, not at the old track’s', async () => {
    const { r, controller } = await setup();
    r.setCps(2);
    controller.switchTo(track('hung', HANGS));
    await vi.advanceTimersByTimeAsync(500);
    r.stop();
    await controller.switchTo(track('fixed'));
    expect(r.scheduler.cps).toBe(0.5);
    r.stop();
    await controller.switchTo(track('fast', 'setcps(1)'));
    expect(r.scheduler.cps).toBe(1);
  });

  it('a replacement that fails leaves the old track playing at its tempo, with one error', async () => {
    const { r, controller, events, soundsIn } = await setup();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setCps = r.scheduler.setCps;
    const first = controller.switchTo(track('new', `setcps(2); ${HANGS}`)).catch((e) => e);
    await vi.advanceTimersByTimeAsync(100);
    const second = controller.switchTo('throw new Error("broken")').catch((e) => e);
    expect((await second).evaluateFailed).toBe(true);
    expect(await first).toBe(await second);
    expect(events).toEqual(['error']);
    expect(await soundsIn(2000)).toEqual(['old']);
    expect(r.scheduler.cps).toBe(0.5);
    expect(r.scheduler.setCps).toBe(setCps);
    errorSpy.mockRestore();
  });

  it('negative: the same code again is ignored while it loads', async () => {
    const { controller, events, soundsIn } = await setup();
    controller.switchTo(track('new', SLOW));
    await vi.advanceTimersByTimeAsync(500);
    expect(await controller.switchTo(track('new', SLOW))).toEqual({ ignored: true });
    await vi.advanceTimersByTimeAsync(9000);
    expect(events).toEqual(['waiting', 'start', 'end']);
    expect(await soundsIn(1000)).toEqual(['new']);
  });
});

describe('an edit once the new track is in', () => {
  it('goes into the running transition; no second one follows', async () => {
    const { r, controller, events, soundsIn } = await setup();
    controller.switchTo(track('new'));
    await vi.advanceTimersByTimeAsync(300);
    await r.evaluate(track('edited')); // what a hot-swap runs
    await vi.advanceTimersByTimeAsync(8000);
    expect(events).toEqual(['waiting', 'start', 'end']);
    expect(await soundsIn(2000)).toEqual(['edited']);
  });

  it('a slow edit that lands after the transition brings its own tempo', async () => {
    const { r, controller } = await setup();
    controller.switchTo(track('new'));
    await vi.advanceTimersByTimeAsync(300);
    r.evaluate(track('edited', `setcps(0.6); ${SLOW}; ${SLOW}`));
    await vi.advanceTimersByTimeAsync(5000);
    expect(controller.busy).toBe(false);
    expect(r.scheduler.cps).toBe(0.5);
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.scheduler.cps).toBe(0.6);
  });

  it('negative: another track is still queued behind the running transition', async () => {
    const { controller, events, soundsIn } = await setup();
    controller.switchTo(track('new'));
    await vi.advanceTimersByTimeAsync(300);
    controller.switchTo(track('third'));
    await vi.advanceTimersByTimeAsync(10000);
    expect(events).toEqual(['waiting', 'start', 'end', 'waiting', 'start', 'end']);
    expect(await soundsIn(2000)).toEqual(['third']);
  });
});
