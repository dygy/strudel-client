/**
 * What Update / Ctrl+U should do with the code in the editor.
 *
 * - `'hot-swap'`: the editor holds the track that is playing (or nothing is playing, or the
 *   editor's track is unknown). Swap the code into the running scheduler in place: no fade,
 *   no canvas or Hydra cleanup, no stop. The cycle position and tempo carry on (spec 009
 *   Requirement 0).
 * - `'switch'`: something is playing and the editor holds a DIFFERENT track (picked in the
 *   library, then Update). Fade the old track out (when smooth transitions are on), restart
 *   the clock at cycle 0 while silent, evaluate the new track, fade it in.
 */
export type UpdateAction = 'hot-swap' | 'switch';

export interface UpdateActionInput {
  /** Whether the main (speakers) scheduler is running right now. */
  isPlaying: boolean;
  /** Id of the track whose code the main scheduler is playing, if known. */
  playingTrackId: string | null | undefined;
  /** Id of the track loaded in the editor (handleUpdate's patternData.id), if known. */
  editorTrackId: string | null | undefined;
}

export function getUpdateAction({ isPlaying, playingTrackId, editorTrackId }: UpdateActionInput): UpdateAction {
  // Unknown editor track: we can't tell it is a different track, so never break the groove.
  if (!isPlaying || !editorTrackId) {
    return 'hot-swap';
  }
  return editorTrackId === playingTrackId ? 'hot-swap' : 'switch';
}

/** What `update()` did: hot-swapped in place, switched tracks, or ignored a repeat. */
export type UpdateOutcome = 'hot-swap' | 'switch' | 'ignored';

export interface UpdateRequest {
  /**
   * The caller loads a track and wants it reset (handleUpdate(…, true): PatternsTab, strict
   * file manager). With nothing playing that is a switch (reset, then evaluate) rather than
   * a plain evaluate. With the same track playing it is still an in-place hot-swap.
   */
  reset?: boolean;
  /**
   * A set's Go (spec 022): always a real switch, even when the editor holds the track that is
   * playing (a repeated item, two steps of one multitrack) or nothing plays (then it is the instant
   * path: no transition). Only the set player passes it; a plain Update keeps the hot-swap rule.
   * The in-flight repeat guard still applies.
   */
  force?: boolean;
  /** Whether the main (speakers) scheduler is running right now. */
  isPlaying: boolean;
  /** The editor's code, read at the moment of the Update. */
  code: string | undefined;
  /** Evaluate the editor's code in place (editor.evaluate()). */
  hotSwap: () => Promise<void> | void;
  /**
   * Switch to `code`: fade/restart/evaluate. Resolves when the switch has finished. `played()`:
   * whether the track came in (another one may have taken the switch over before it did).
   */
  switchTrack: (code: string, options: { reset: boolean; played: () => boolean }) => Promise<void> | void;
}

/** The subset of StrudelMirror this controller wraps. */
export interface EvaluatingEditor {
  code: string;
  evaluate: (...args: any[]) => Promise<unknown> | unknown;
}

interface Switch {
  target: string | null;
  code: string | null;
  played: boolean;
}

/**
 * Bookkeeping for Update / Ctrl+U on the main repl: which track is playing, which is in the
 * editor, and whether a switch is in flight.
 *
 * - The id of a playing track is captured when its evaluate STARTS (an evaluate can take
 *   seconds: fade down, transpile, samples(), setPattern) and stamped when it lands
 *   (`afterEval`). Picking another track meanwhile doesn't relabel what's playing.
 * - While a switch to track X is in flight, further Updates for X with the same code are ignored
 *   (a double press or a held Ctrl+U must not fade X out and restart it again). Edited code goes
 *   through: before X plays it takes the switch over, once X plays it is a hot-swap (issue #4).
 *   Updates for another track still switch (the transition controller queues or replaces).
 * - Only the latest switch counts as in flight: an older one it overtook may never finish (issue #5).
 * - `stopped()` clears the playing track, and the same code may then be started again.
 *
 * useReplContext owns one instance and calls it from handleUpdate, handleEvaluate,
 * handleShuffle, afterEval and onToggle.
 */
export function createTrackSwitchController() {
  let editorTrackId: string | null = null;
  let playingTrackId: string | null = null;
  // code -> id of the track it belonged to when its evaluate started
  const startedEvaluations = new Map<string, string | null>();
  // The latest switch in flight. `code` is null once a Stop came: the same code is then no repeat.
  let current: Switch | null = null;
  const inFlight = new Set<Switch>();

  const evaluationStarted = (code: string | undefined, trackId: string | null = editorTrackId) => {
    if (typeof code === 'string') {
      startedEvaluations.set(code, trackId);
    }
  };

  const controller = {
    get editorTrackId() {
      return editorTrackId;
    },
    get playingTrackId() {
      return playingTrackId;
    },
    get switchTarget() {
      return current?.target ?? null;
    },

    /** The editor now holds track `id` (handleUpdate, the library, shuffle). */
    setEditorTrack(id: string | null | undefined) {
      editorTrackId = id || null;
    },

    /**
     * A deleted track was saved again under a new id (spec 018): the same music, so what plays and
     * what's in the editor stay the same track, and the next Update stays a hot-swap.
     */
    replaceTrackId(oldId: string, newId: string) {
      if (playingTrackId === oldId) playingTrackId = newId;
      if (editorTrackId === oldId) editorTrackId = newId;
      for (const [code, id] of startedEvaluations) {
        if (id === oldId) startedEvaluations.set(code, newId);
      }
    },

    /** An evaluate of `code` starts now, for `trackId` (default: the editor's track). */
    evaluationStarted,

    /**
     * Route every editor.evaluate() (Play, Ctrl+Enter, Update) through `evaluationStarted`, so
     * the track id is captured when the evaluate starts. Wraps the instance, not the class.
     */
    attachEditor(editor: EvaluatingEditor) {
      const evaluate = editor.evaluate.bind(editor);
      editor.evaluate = (...args: any[]) => {
        evaluationStarted(editor.code);
        return evaluate(...args);
      };
    },

    /** afterEval: the main repl now plays `code`. */
    evaluated(code: string) {
      if (startedEvaluations.has(code)) {
        playingTrackId = startedEvaluations.get(code) ?? null;
        startedEvaluations.delete(code);
      } else {
        // An evaluate nobody announced (should not happen): best guess is the editor's track.
        playingTrackId = editorTrackId;
      }
      for (const entry of inFlight) {
        if (entry.target === playingTrackId) entry.played = true;
      }
    },

    /**
     * Spec 031: an abandoned manual mix put the old track's pattern back without an evaluate, after
     * the new code's afterEval had already stamped the new track as playing: `id` plays again.
     */
    restorePlaying(id: string | null) {
      playingTrackId = id;
    },

    /**
     * onToggle(false): nothing is playing on the speakers any more. `switching`: it is the instant
     * switch's own stop, not the user's.
     */
    stopped({ switching = false } = {}) {
      playingTrackId = null;
      if (current && !switching) current.code = null;
    },

    /**
     * Decide what Update does right now, without doing it. `force`: a set's Go (see UpdateRequest);
     * `code`: the editor's code, which tells an edit, or a forced Go to the next step of the same
     * track, from a double press (the same code: ignored).
     */
    decide(isPlaying: boolean, reset = false, force = false, code?: string): UpdateOutcome {
      if (current) {
        // The scheduler may be stopped mid-switch, so `isPlaying` is not meaningful here.
        const sameTarget = editorTrackId !== null && editorTrackId === current.target;
        if (!sameTarget) return 'switch';
        if (code === undefined || code === current.code) return 'ignored';
        return !force && playingTrackId === editorTrackId ? 'hot-swap' : 'switch';
      }
      if (force) {
        return 'switch';
      }
      const action = getUpdateAction({ isPlaying, playingTrackId, editorTrackId });
      if (action === 'hot-swap' && reset && !isPlaying) {
        return 'switch'; // loading a track with nothing playing: reset, then evaluate
      }
      return action;
    },

    /** Update / Ctrl+U / handleUpdate(…, true): hot-swap, switch, or ignore a repeat. */
    async update({
      reset = false,
      force = false,
      isPlaying,
      code,
      hotSwap,
      switchTrack,
    }: UpdateRequest): Promise<UpdateOutcome> {
      const outcome = controller.decide(isPlaying, reset, force, code);
      if (outcome === 'ignored') {
        return outcome;
      }
      if (outcome === 'hot-swap' || !code) {
        await hotSwap();
        return 'hot-swap';
      }
      const target = editorTrackId;
      evaluationStarted(code, target);
      const mine: Switch = { target, code, played: false };
      current = mine;
      inFlight.add(mine);
      try {
        await switchTrack(code, { reset, played: () => mine.played });
      } finally {
        inFlight.delete(mine);
        if (current === mine) current = null;
      }
      return 'switch';
    },
  };
  return controller;
}

export type TrackSwitchController = ReturnType<typeof createTrackSwitchController>;
