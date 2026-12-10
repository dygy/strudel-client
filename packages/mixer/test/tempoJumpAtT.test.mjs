/**
 * A tempo jump lands exactly on T, and a big tempo gap under Jump glides (fix: "BPM jumps hard when
 * switching original_trance (200 BPM) ↔ taka (135 BPM)"). Through the REAL @strudel/core repl +
 * Cyclist + TrackTransitionController, with `t` = the time each note is scheduled to sound.
 *
 * Before the fix the controller set the tempo from its own timer once the clock had passed T. The
 * clock had already queried ahead by then, so the jump landed up to a beat late and the beat across
 * it came off the grid (0.380 s between two quarters that should be 0.444 s or 0.300 s apart).
 *
 * @spec: 027-tempo-phrase-sync
 * @regression
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as core from '@strudel/core';
import { repl as createRepl, evalScope } from '@strudel/core';
import { TrackTransitionController, AUTO_GLIDE_RATIO, autoGlides } from '../TrackTransitionController.mjs';
import { MockAudioContext } from './webAudioMock.mjs';

const bpm = (b) => b / 60 / 4;
const track = (b, name) => `(setcps(${bpm(b)}), s(seq("${name}", "${name}", "${name}", "${name}")))`;

function setup(settings) {
  const played = [];
  const ctx = new MockAudioContext();
  ctx.currentTime = 100;
  let controller;
  const r = createRepl({
    getTime: () => Date.now() / 1000,
    defaultOutput: (hap, _deadline, _duration, cps, t) =>
      played.push({ s: hap.value.s, at: hap.whole.begin.valueOf(), cps, t }),
    editPattern: (p) => controller.editPattern(p),
  });
  controller = new TrackTransitionController({
    repl: r,
    audioContext: ctx,
    destinationGain: ctx.createGain(),
    getSettings: () => ({ type: 'crossfade', length: 2, snap: 1, tempo: 'jump', matchLoudness: false, ...settings }),
    eventTarget: new EventTarget(),
    voices: { getActiveSoundIds: () => [], releaseSounds: () => 0 },
  });
  return { r, controller, played };
}

async function switchBetween(fromBpm, toBpm, settings) {
  const env = setup(settings);
  await env.r.evaluate(track(fromBpm, 'o'));
  await vi.advanceTimersByTimeAsync(2600);
  const done = env.controller.switchTo(track(toBpm, 'n'));
  await vi.advanceTimersByTimeAsync(1);
  const state = env.controller.getState();
  await vi.advanceTimersByTimeAsync(14000);
  await done;
  env.r.stop();
  // one onset per quarter (the overlap plays both tracks on the same quarters)
  const quarters = new Map();
  for (const p of env.played) if (!quarters.has(p.at)) quarters.set(p.at, p);
  const notes = [...quarters.values()].sort((a, b) => a.at - b.at);
  return { ...state, notes };
}

/** Seconds between consecutive quarters, labelled with the quarter they lead to. */
const gaps = (notes) => notes.slice(1).map((p, i) => ({ at: p.at, dt: p.t - notes[i].t, cps: notes[i].cps }));

beforeAll(async () => {
  await evalScope(core);
});
beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Jump (a gap within AUTO_GLIDE_RATIO) lands exactly on T', () => {
  it.each([
    [120, 140],
    [140, 120],
  ])(
    '%i → %i BPM: every quarter before T at the old tempo, from T at the new one, no off-grid beat',
    async (from, to) => {
      const { T, notes } = await switchBetween(from, to);
      expect(Number.isInteger(T)).toBe(true); // snap 1: T is a cycle boundary
      for (const p of notes) {
        expect(p.cps).toBeCloseTo(p.at < T - 1e-9 ? bpm(from) : bpm(to), 9);
      }
      for (const { at, dt, cps } of gaps(notes)) {
        // a quarter before T lasts 0.25 / old cps; from T on, 0.25 / new cps — nothing in between
        expect(dt).toBeCloseTo(0.25 / cps, 6);
        expect(cps).toBeCloseTo(at <= T + 1e-9 ? bpm(from) : bpm(to), 9);
      }
    },
  );

  it('Dip: the new tempo lands exactly at T+L, in the silence', async () => {
    const { T, notes } = await switchBetween(120, 140, { type: 'dip', length: 1 });
    for (const p of notes) {
      expect(p.cps).toBeCloseTo(p.at < T + 1 - 1e-9 ? bpm(120) : bpm(140), 9);
    }
    for (const { dt, cps } of gaps(notes)) expect(dt).toBeCloseTo(0.25 / cps, 6);
  });
});

describe('Jump with a big gap glides instead (original_trance 200 BPM ↔ taka 135 BPM)', () => {
  it.each([
    [200, 135],
    [135, 200],
  ])('%i → %i BPM, Crossfade: the tempo moves in small steps over the overlap, never in one jump', async (from, to) => {
    const { T, end, notes } = await switchBetween(from, to, { length: 2 });
    const inside = notes.filter((p) => p.at > T && p.at < end);
    // heard between both tempos inside the transition
    expect(
      inside.some((p) => p.cps > Math.min(bpm(from), bpm(to)) + 1e-6 && p.cps < Math.max(bpm(from), bpm(to)) - 1e-6),
    ).toBe(true);
    // a quarter never moves more than a quarter of the gap (a jump moves all of it at once)
    const steps = notes.slice(1).map((p, k) => Math.abs(p.cps - notes[k].cps));
    expect(Math.max(...steps)).toBeLessThan(Math.abs(bpm(from) - bpm(to)) / 4);
    // monotonic, and at the new tempo after the end
    const cps = notes.map((p) => p.cps);
    const rising = to > from;
    cps
      .slice(1)
      .forEach((v, i) => (rising ? expect(v).toBeGreaterThanOrEqual(cps[i]) : expect(v).toBeLessThanOrEqual(cps[i])));
    expect(notes.at(-1).cps).toBeCloseTo(bpm(to), 9);
  });

  it('autoGlides: only Jump, only the overlapping types, only above the ratio', () => {
    const big = { oldCps: bpm(200), newCps: bpm(135) };
    expect(autoGlides({ tempo: 'jump', buildType: 'crossfade', ...big })).toBe(true);
    expect(autoGlides({ tempo: 'jump', buildType: 'crossfade', oldCps: bpm(135), newCps: bpm(200) })).toBe(true);
    // negatives
    expect(autoGlides({ tempo: 'jump', buildType: 'crossfade', oldCps: bpm(120), newCps: bpm(140) })).toBe(false);
    expect(autoGlides({ tempo: 'jump', buildType: 'crossfade', oldCps: 1, newCps: AUTO_GLIDE_RATIO })).toBe(false);
    for (const buildType of ['dip', 'cut', 'echoOut'])
      expect(autoGlides({ tempo: 'jump', buildType, ...big })).toBe(false);
    for (const tempo of ['glide', 'match', 'keep'])
      expect(autoGlides({ tempo, buildType: 'crossfade', ...big })).toBe(false);
  });

  it('negative: Cut with the same big gap still jumps, exactly at T', async () => {
    const { T, notes } = await switchBetween(200, 135, { type: 'cut' });
    for (const p of notes) expect(p.cps).toBeCloseTo(p.at < T - 1e-9 ? bpm(200) : bpm(135), 9);
    for (const { dt, cps } of gaps(notes)) expect(dt).toBeCloseTo(0.25 / cps, 6);
  });
});

/** Switch, then re-evaluate the incoming track (Ctrl+Enter) with another tempo at cycle `reAt`. */
async function retarget(fromBpm, toBpm, reBpm, reAt, settings) {
  const env = setup(settings);
  await env.r.evaluate(track(fromBpm, 'o'));
  await vi.advanceTimersByTimeAsync(2600);
  const done = env.controller.switchTo(track(toBpm, 'n'));
  await vi.advanceTimersByTimeAsync(1);
  const state = env.controller.getState();
  while (env.r.scheduler.now() < reAt(state)) await vi.advanceTimersByTimeAsync(10);
  await env.r.evaluate(track(reBpm, 'n'));
  await vi.advanceTimersByTimeAsync(14000);
  await done;
  env.r.stop();
  const quarters = new Map();
  for (const p of env.played) if (!quarters.has(p.at)) quarters.set(p.at, p);
  return { ...state, notes: [...quarters.values()].sort((a, b) => a.at - b.at) };
}

describe('a re-evaluate of the incoming track moves the scheduled jump', () => {
  it('before T (120 → 140, re-evaluated at 130): one change, exactly at T, to 130', async () => {
    const { T, notes } = await retarget(120, 140, 130, ({ T }) => T - 1.5, { snap: 4 });
    expect(T - 2.6 * bpm(120)).toBeGreaterThan(1.5); // the re-evaluate really came before T
    for (const p of notes) expect(p.cps).toBeCloseTo(p.at < T - 1e-9 ? bpm(120) : bpm(130), 9);
    for (const { dt, cps } of gaps(notes)) expect(dt).toBeCloseTo(0.25 / cps, 6);
  });

  it('before T, to a big gap (120 → 140, re-evaluated at 200): the scheduled jump is cancelled, it glides', async () => {
    const { T, end, notes } = await retarget(120, 140, 200, ({ T }) => T - 1.5, { snap: 4 });
    // never 140: the jump to it was cancelled
    expect(notes.some((p) => Math.abs(p.cps - bpm(140)) < 1e-9)).toBe(false);
    expect(notes.some((p) => p.at > T && p.at < end && p.cps > bpm(120) && p.cps < bpm(200))).toBe(true);
    expect(notes.at(-1).cps).toBeCloseTo(bpm(200), 9);
  });

  it('Dip, during the fade-down (120 → 140, re-evaluated at 130): one change, exactly at T+L, to 130', async () => {
    const { T, notes } = await retarget(120, 140, 130, ({ T }) => T + 0.5, { type: 'dip', length: 2 });
    for (const p of notes) expect(p.cps).toBeCloseTo(p.at < T + 2 - 1e-9 ? bpm(120) : bpm(130), 9);
    for (const { dt, cps } of gaps(notes)) expect(dt).toBeCloseTo(0.25 / cps, 6);
  });
});
