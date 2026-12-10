/**
 * Fork addition: Cyclist.setCpsAt changes the tempo exactly at a cycle, even inside a window the
 * clock queries ahead. @regression
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Cyclist } from '../cyclist.mjs';
import { pure, sequence } from '../pattern.mjs';

function run() {
  const played = [];
  const sch = new Cyclist({
    getTime: () => Date.now() / 1000,
    onTrigger: (hap, _deadline, _duration, cps, t) => played.push({ at: hap.whole.begin.valueOf(), cps, t }),
  });
  sch.setPattern(sequence(...[1, 2, 3, 4].map((n) => pure(n))));
  return { sch, played };
}

beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

describe('Cyclist.setCpsAt', () => {
  it('haps before the cycle keep the old tempo, from it on the new one; every quarter on the grid', async () => {
    const { sch, played } = run();
    await sch.start();
    await vi.advanceTimersByTimeAsync(1500);
    const at = Math.ceil(sch.now()) + 1;
    sch.setCpsAt(0.8, at);
    await vi.advanceTimersByTimeAsync(6000);
    sch.stop();
    const notes = played.sort((a, b) => a.at - b.at);
    for (const p of notes) expect(p.cps).toBe(p.at < at ? 0.5 : 0.8);
    notes.slice(1).forEach((p, i) => expect(p.t - notes[i].t).toBeCloseTo(0.25 / notes[i].cps, 9));
    expect(sch.cps).toBe(0.8);
  });

  it('negative: plain setCps lands wherever the clock is (the reason setCpsAt exists)', async () => {
    const { sch, played } = run();
    await sch.start();
    await vi.advanceTimersByTimeAsync(1530);
    sch.setCps(0.8);
    await vi.advanceTimersByTimeAsync(4000);
    sch.stop();
    const notes = played.sort((a, b) => a.at - b.at);
    const offGrid = notes.slice(1).filter((p, i) => {
      const dt = p.t - notes[i].t;
      return Math.abs(dt - 0.5) > 1e-6 && Math.abs(dt - 0.3125) > 1e-6;
    });
    expect(offGrid.length).toBeGreaterThan(0);
  });

  it('a later setCps cancels it; setCpsAt without a tempo only cancels; stop drops it', async () => {
    const { sch } = run();
    await sch.start();
    sch.setCpsAt(0.8, 10);
    sch.setCps(0.6);
    expect(sch.pendingCps).toBeUndefined();
    sch.setCpsAt(0.8, 10);
    sch.setCpsAt(undefined);
    expect(sch.pendingCps).toBeUndefined();
    sch.setCpsAt(0.8, 10);
    sch.stop();
    expect(sch.pendingCps).toBeUndefined();
  });

  it('a cycle already queried changes the tempo at the next tick', async () => {
    const { sch, played } = run();
    await sch.start();
    await vi.advanceTimersByTimeAsync(1500);
    sch.setCpsAt(0.8, 0);
    await vi.advanceTimersByTimeAsync(2000);
    sch.stop();
    expect(sch.cps).toBe(0.8);
    expect(played.at(-1).cps).toBe(0.8);
  });

  it('the new window keeps the scheduled tempo even when a `.cps()` hap in the old window resets it', async () => {
    const played = [];
    const sch = new Cyclist({
      getTime: () => Date.now() / 1000,
      onTrigger: (hap, _deadline, _duration, cps) => played.push({ at: hap.whole.begin.valueOf(), cps }),
    });
    // 256 onsets a cycle, each carrying cps 0.5
    sch.setPattern(pure({ n: 1, cps: 0.5 })._fast(256));
    await sch.start();
    await vi.advanceTimersByTimeAsync(1500);
    // half a tick (0.05 s × 0.5 cps) past what is queried: the next window splits with onsets on both sides
    const at = sch.lastEnd + 0.0125;
    sch.setCpsAt(0.8, at);
    await vi.advanceTimersByTimeAsync(200);
    sch.stop();
    expect(played.some((p) => p.at < at && p.at >= at - 0.0125)).toBe(true);
    // the first onset at the scheduled cycle is placed on the new tempo line
    expect(played.find((p) => p.at >= at).cps).toBe(0.8);
  });
});
