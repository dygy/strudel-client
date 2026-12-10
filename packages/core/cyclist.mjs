/*
cyclist.mjs - event scheduler for a single strudel instance. for multi-instance scheduler, see - see <https://codeberg.org/uzu/strudel/src/branch/main/packages/core/neocyclist.mjs>
Copyright (C) 2022 Strudel contributors - see <https://codeberg.org/uzu/strudel/src/branch/main/packages/core/cyclist.mjs>
This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public License for more details. You should have received a copy of the GNU Affero General Public License along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import createClock from './zyklus.mjs';
import { errorLogger, logger } from './logger.mjs';

export class Cyclist {
  constructor({
    interval,
    onTrigger,
    onToggle,
    onError,
    getTime,
    latency = 0.1,
    setInterval,
    clearInterval,
    beforeStart,
  }) {
    this.started = false;
    this.beforeStart = beforeStart;
    this.cps = 0.5;
    this.num_ticks_since_cps_change = 0;
    this.lastTick = 0; // absolute time when last tick (clock callback) happened
    this.lastBegin = 0; // query begin of last tick
    this.lastEnd = 0; // query end of last tick
    this.getTime = getTime; // get absolute time
    this.num_cycles_at_cps_change = 0;
    this.seconds_at_cps_change; // clock phase when cps was changed
    this.onToggle = onToggle;
    this.latency = latency; // fixed trigger time offset
    this.clock = createClock(
      getTime,
      // called slightly before each cycle
      (phase, duration, _, t) => {
        if (this.num_ticks_since_cps_change === 0) {
          this.num_cycles_at_cps_change = this.lastEnd;
          this.seconds_at_cps_change = phase;
        }
        this.num_ticks_since_cps_change++;
        const seconds_since_cps_change = this.num_ticks_since_cps_change * duration;
        const num_cycles_since_cps_change = seconds_since_cps_change * this.cps;

        try {
          const begin = this.lastEnd;
          this.lastBegin = begin;
          let end = this.num_cycles_at_cps_change + num_cycles_since_cps_change;
          // Fork (strudel-client): a tempo change scheduled with setCpsAt lands exactly on its cycle.
          // The window is split there: [begin, at) keeps the old tempo, [at, end) uses the new one.
          let windows = [[begin, end, this.cps, this.num_cycles_at_cps_change, this.seconds_at_cps_change]];
          const pending = this.pendingCps;
          if (pending && pending.cycle < end) {
            this.pendingCps = undefined;
            const at = Math.max(pending.cycle, begin);
            const secondsAt = (at - this.num_cycles_at_cps_change) / this.cps + this.seconds_at_cps_change;
            const oldWindow = [begin, at, this.cps, this.num_cycles_at_cps_change, this.seconds_at_cps_change];
            this.cps = pending.cps;
            // Anchor the new tempo line at this tick's phase, so the next ticks continue it unchanged.
            this.num_cycles_at_cps_change = at - (secondsAt - phase) * this.cps;
            this.seconds_at_cps_change = phase;
            this.num_ticks_since_cps_change = 1;
            end = this.num_cycles_at_cps_change + duration * this.cps;
            // Every window carries its own tempo line: a `.cps()` hap in the first one may change
            // this.cps before the second is queried.
            windows = [oldWindow, [at, end, this.cps, this.num_cycles_at_cps_change, this.seconds_at_cps_change]];
          }
          this.lastEnd = end;
          this.lastTick = phase;

          if (phase < t) {
            // avoid querying haps that are in the past anyway
            console.log(`skip query: too late`);
            return;
          }

          for (const [from, to, cps, cyclesAt, secondsAt] of windows) {
            if (to > from) {
              this._queryWindow(from, to, cps, cyclesAt, secondsAt, phase, latency, onTrigger);
            }
          }
        } catch (e) {
          errorLogger(e);
          onError?.(e);
        }
      },
      interval, // duration of each cycle
      0.1,
      0.1,
      setInterval,
      clearInterval,
    );
  }
  _queryWindow(begin, end, cps, cyclesAt, secondsAt, phase, latency, onTrigger) {
    // query the pattern for events
    const haps = this.pattern.queryArc(begin, end, { _cps: cps, cyclist: 'cyclist' });

    haps.forEach((hap) => {
      if (hap.hasOnset()) {
        const targetTime = (hap.whole.begin - cyclesAt) / cps + secondsAt + latency;
        const duration = hap.duration / cps;
        // the following line is dumb and only here for backwards compatibility
        // see https://codeberg.org/uzu/strudel/pulls/1004
        const deadline = targetTime - phase;
        // this onTrigger has another signature
        onTrigger?.(hap, deadline, duration, cps, targetTime);
        if (hap.value.cps !== undefined && this.cps != hap.value.cps) {
          this.cps = hap.value.cps;
          this.num_ticks_since_cps_change = 0;
        }
      }
    });
  }
  now() {
    if (!this.started) {
      return 0;
    }
    const secondsSinceLastTick = this.getTime() - this.lastTick - this.clock.duration;
    return this.lastBegin + secondsSinceLastTick * this.cps; // + this.clock.minLatency;
  }
  setStarted(v) {
    this.started = v;
    this.onToggle?.(v);
  }
  async start() {
    await this.beforeStart?.();
    this.num_ticks_since_cps_change = 0;
    this.num_cycles_at_cps_change = 0;
    if (!this.pattern) {
      throw new Error('Scheduler: no pattern set! call .setPattern first.');
    }
    logger('[cyclist] start');
    this.clock.start();
    this.setStarted(true);
  }
  pause() {
    logger('[cyclist] pause');
    this.clock.pause();
    this.setStarted(false);
  }
  stop() {
    logger('[cyclist] stop');
    this.clock.stop();
    this.lastEnd = 0;
    this.pendingCps = undefined;
    this.setStarted(false);
  }
  async setPattern(pat, autostart = false) {
    this.pattern = pat;
    if (autostart && !this.started) {
      await this.start();
    }
  }
  setCps(cps = 0.5) {
    this.pendingCps = undefined; // an immediate change replaces a scheduled one
    if (this.cps === cps) {
      return;
    }
    this.cps = cps;
    this.num_ticks_since_cps_change = 0;
  }
  /**
   * Fork addition (strudel-client): change the tempo exactly at cycle `cycle` instead of at the
   * next tick. Haps before `cycle` keep the current tempo, haps from `cycle` on get the new one,
   * even when the clock queries a window that spans the cycle. A cycle that has already been
   * queried changes the tempo at the next tick, as setCps does. A later setCps or setCpsAt
   * replaces it; without a valid tempo and cycle it only cancels the scheduled change.
   *
   * @param {number} cps the new tempo, in cycles per second
   * @param {number} cycle the cycle where it starts
   */
  setCpsAt(cps, cycle) {
    this.pendingCps = cps > 0 && Number.isFinite(cycle) ? { cps, cycle } : undefined;
  }
  log(begin, end, haps) {
    const onsets = haps.filter((h) => h.hasOnset());
    console.log(`${begin.toFixed(4)} - ${end.toFixed(4)} ${Array(onsets.length).fill('I').join('')}`);
  }
}
