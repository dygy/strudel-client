/*
useReplContext.tsx - React context for Strudel REPL functionality
Copyright (C) 2022 Strudel contributors - see <https://codeberg.org/uzu/strudel/src/branch/main/repl/src/App.js>
This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public License for more details. You should have received a copy of the GNU Affero General Public License along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { getPerformanceTimeSeconds, logger, silence, repl as createRepl } from '@strudel/core';
import { getDrawContext } from '@strudel/draw';
import { transpiler } from '@strudel/transpiler';
import {
  getAudioContextCurrentTime,
  webaudioOutput,
  resetGlobalEffects,
  resetLoadedSounds,
  initAudioOnFirstClick,
  resetDefaults,
  getAudioContext,
  superdough,
  SuperdoughAudioController,
  getSuperdoughAudioController,
} from '@strudel/webaudio';
import { PreviewEngine, TrackTransitionController } from '@strudel/mixer';
import { setVersionDefaultsFrom } from './util';
import { StrudelMirror, defaultSettings } from '@strudel/codemirror';
import { clearHydra } from '@strudel/hydra';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { getTransitionSettings, parseBoolean, settingsMap, useSettings } from '../settings';
import {
  setActivePattern,
  getActivePattern,
  setLatestCode,
  createPatternID,
  userPattern,
  getViewingPatternData,
  setViewingPatternData,
  type PatternData,
} from '../user_pattern_utils';
import { superdirtOutput } from '@strudel/osc/superdirtoutput.js';
import { audioEngineTargets } from '../settings';
import { useStore } from '@nanostores/react';
import { prebake } from './prebake';
import { getRandomTune, initCode, loadModules, shareCode } from './util';
import './Repl.css';
import { setInterval, clearInterval } from 'worker-timers';
import { getMetadata } from '../metadata_parser';
import { TrackRouter } from '../routing';
import {
  setEditorInstance,
  setPendingCode,
  getPendingCode,
  clearPendingCode,
  setActiveCode,
  getEditorInstance,
} from '../stores/editorStore';
import { useAudioRecorder } from './recording/useAudioRecorder';
import { useScreenRecorder } from './recording/useScreenRecorder';
import { listenForSmoothTransitionErrors } from './smoothTransitionNotifier';
import { createEvaluationWatch, isMusicChanging } from './evaluationWatch';
import { createTrackSwitchController, type UpdateOutcome } from './trackSwitch';
import { installCanvasUnloadCleanup } from './canvasUnloadCleanup';
import type { TransitionOverride } from './transitionSettings';
import {
  evaluateNewTrack as runEvaluateNewTrack,
  type EvaluateNewTrackOptions,
  type SwitchResult,
} from './evaluateNewTrack';
import { installMainEqualizerWhenReady } from './mainEqualizer';
import { masterFxRuntime } from './masterFx/masterFxRuntime';
import { loudnessRuntime } from './meter/loudnessRuntime';
import { runRestoringAbandon } from './abandonedMix';
import { playingCodeEvaluated, playingStopped } from './playingEqProfile';
import { scratchRuntime } from './scratch/scratchRuntime';
import { createScratchReplHooks } from './scratch/scratchReplHooks';
import { installScratchShortcut } from './scratch/scratchShortcut';
import { createSetBridge, type SetBridge } from './sets/setBridge';
import { announceTrackIdReplaced } from './sets/trackIdRemap';
import { libraryCanOpen, libraryOpenStep, libraryOpenTrack } from './assistantControl/openTrack';

/** Options of one Update / switch. `force` and `transition`: a set's Go (spec 022). */
export interface UpdateOptions {
  reset?: boolean;
  force?: boolean;
  transition?: TransitionOverride | null;
  /** Spec 031: a crossfader mix (TrackTransitionController.beginManual) instead of a timed switch. */
  manual?: boolean;
}

/** Spec 031: how a crossfader mix of the editor's track ended. */
export type ManualMixOutcome = 'complete' | 'abandoned' | 'failed' | 'ignored';

/** Spec 031: what the crossfader may do to the main repl. */
export interface ManualMixControls {
  /** Whether the speakers play. */
  isPlaying: () => boolean;
  /** Mix the editor's track in by hand, through the Update path (stops a plain headphone preview as Update does). */
  beginEditor: () => Promise<ManualMixOutcome>;
  /** The fader's progress (TrackTransitionController.setManualProgress); false without a manual mix. */
  setProgress: (p: number) => boolean;
  /** Go during a manual mix (handManualToTimed); false without one. */
  handOver: () => boolean;
}

// Type definitions
interface ReplState {
  started?: boolean;
  isDirty?: boolean;
  error?: any;
  activeCode?: string;
  pending?: boolean;
  code?: string;
}

interface Module {
  packageName: string;
  [key: string]: any;
}

interface ReplContext {
  started?: boolean;
  pending?: boolean;
  isDirty?: boolean;
  activeCode?: string;
  readOnly?: boolean;
  handleTogglePlay: () => Promise<void>;
  handleUpdate: (patternData: Partial<PatternData> & { code: string }, reset?: boolean) => Promise<void>;
  handleShuffle: () => Promise<void>;
  handleShare: () => Promise<void>;
  handleEvaluate: () => void;
  init: () => void;
  error?: any;
  editorRef: MutableRefObject<any>;
  containerRef: MutableRefObject<HTMLDivElement | null>;
  trackRouter?: TrackRouter;
  authInfo?: {
    isAuthenticated: boolean;
    fileManagerHook?: any;
  };
  mixer?: any;
  isPreviewing?: boolean;
  handlePreviewToggle?: () => Promise<void>;
  previewEngine?: PreviewEngine | null;
  /** Switches the speakers between tracks with the selected transition type (spec 017). */
  transitionController?: TrackTransitionController | null;
  /** Which track is in the editor and which is playing, as Update sees them. */
  trackIds?: () => { editor: string | null; playing: string | null };
  /** For assistants: a switch or an evaluate is under way. Read-only: no human path looks at this. */
  isSwitching?: () => boolean;
  /** For assistants: resolves when the evaluates going now have finished. Nothing else waits for it. */
  evaluationsSettled?: () => Promise<void>;
  /** Update, without what the button also does to a headphone preview. */
  runUpdate?: (options?: UpdateOptions) => Promise<UpdateOutcome>;
  /** What a playing set may do to the REPL (spec 022): open, cue on the headphones, Go. */
  setBridge?: SetBridge;
  /** Spec 031: the crossfader's access to the main repl's manual mix. */
  manualMix?: ManualMixControls;
  /** The editor now holds track `id` without going through handleUpdate (e.g. same code already loaded). */
  setEditorTrackId?: (id: string | null | undefined) => void;
  replaceTrackId?: (oldId: string, newId: string) => void;
  isRecording?: boolean;
  recordingElapsedSeconds?: number;
  handleRecordToggle?: () => void;
  exportBlob?: Blob | null;
  clearExport?: () => void;
  isScreenRecording?: boolean;
  screenRecordingElapsedSeconds?: number;
  handleScreenRecordToggle?: () => void;
  isScreenRecordingSupported?: boolean;
}

let modulesLoading: Promise<Module[]> | undefined;
let presets: Promise<void> | undefined;
let drawContext: CanvasRenderingContext2D | undefined;
let clearCanvas: (() => void) | undefined;
let audioReady: Promise<void> | undefined;
// Spec 019: where the REPL lets go of the platter (see scratchReplHooks.ts).
const scratchHooks = createScratchReplHooks(scratchRuntime);

// Canvas cleanup utility
const cleanupCanvasElements = async () => {
  if (typeof window === 'undefined') return;

  try {
    console.log('[canvas-cleanup] Starting comprehensive canvas cleanup');

    // 1. Cancel global animation frame (from animate.mjs)
    if ((window as any).frame) {
      cancelAnimationFrame((window as any).frame);
      (window as any).frame = null;
      console.log('[canvas-cleanup] Cancelled global window.frame');
    }

    // 2. Use the proper cleanupDraw function from @strudel/draw
    try {
      const drawModule = await import('@strudel/draw');
      // @ts-ignore - TypeScript doesn't recognize cleanupDraw but it exists
      if (drawModule.cleanupDraw) {
        // @ts-ignore
        drawModule.cleanupDraw(true); // clearScreen = true, no specific id = cleanup all
        console.log('[canvas-cleanup] Used cleanupDraw to stop animations and clear canvas');
      }
    } catch (error) {
      console.warn('[canvas-cleanup] Could not use cleanupDraw:', error);
    }

    // 3. Clear Hydra properly (this already works well)
    try {
      clearHydra();
      console.log('[canvas-cleanup] Cleared Hydra canvases');
    } catch (error) {
      console.warn('[canvas-cleanup] Error clearing hydra:', error);
    }

    // 4. Clear the main draw context if it exists
    if (clearCanvas) {
      clearCanvas();
      console.log('[canvas-cleanup] Cleared main draw context');
    }

    // 5. Only remove duplicate or orphaned test-canvas elements, not the main one
    const testCanvases = document.querySelectorAll('canvas[id="test-canvas"]');
    if (testCanvases.length > 1) {
      // Keep the first one, remove duplicates
      for (let i = 1; i < testCanvases.length; i++) {
        console.log(`[canvas-cleanup] Removing duplicate test-canvas #${i}`);
        testCanvases[i].remove();
      }
    }

    // 6. Remove any orphaned graphics canvases that don't have proper cleanup
    const orphanedSelectors = [
      'canvas[id*="graphics"]:not(#test-canvas):not(#hydra-canvas)',
      'canvas[id*="visual"]:not(#test-canvas):not(#hydra-canvas)',
      'canvas[style*="position:fixed"]:not(#test-canvas):not(#hydra-canvas)',
    ];

    let cleanedCount = 0;
    orphanedSelectors.forEach((selector) => {
      const elements = document.querySelectorAll(selector);
      elements.forEach((element) => {
        console.log(`[canvas-cleanup] Removing orphaned canvas: ${element.id || element.className}`);
        element.remove();
        cleanedCount++;
      });
    });

    if (cleanedCount > 0) {
      console.log(`[canvas-cleanup] Removed ${cleanedCount} orphaned canvas elements`);
    }

    console.log('[canvas-cleanup] Comprehensive canvas cleanup completed');
  } catch (error) {
    console.error('[canvas-cleanup] Error during canvas cleanup:', error);
  }
};

if (typeof window !== 'undefined') {
  const { maxPolyphony, audioDeviceName, multiChannelOrbits } = settingsMap.get();
  audioReady = initAudioOnFirstClick({
    maxPolyphony,
    audioDeviceName,
    multiChannelOrbits: parseBoolean(multiChannelOrbits),
  });
  modulesLoading = loadModules();
  presets = prebake();
  drawContext = getDrawContext();
  clearCanvas = () => drawContext?.clearRect(0, 0, drawContext.canvas.height, drawContext.canvas.width);
}

async function getModule(name: string): Promise<Module | undefined> {
  if (!modulesLoading) {
    return;
  }
  const modules = await modulesLoading;
  return modules.find((m) => m.packageName === name);
}

const initialCode = ``;

interface UseReplContextOptions {
  readOnly?: boolean;
}

export function useReplContext(options: UseReplContextOptions = {}): ReplContext {
  const { readOnly = false } = options;
  const { isSyncEnabled, audioEngineTarget } = useSettings();
  const shouldUseWebaudio = audioEngineTarget !== audioEngineTargets.osc;
  const defaultOutput = shouldUseWebaudio ? webaudioOutput : superdirtOutput;
  const getTime = shouldUseWebaudio ? getAudioContextCurrentTime : getPerformanceTimeSeconds;

  const init = useCallback(() => {
    if (!containerRef.current) {
      console.error('[repl] init called but containerRef.current is null!');
      return;
    }

    const drawTime = [-2, 2];
    const drawContext = getDrawContext();
    // Spec 019 choke points: beforeEval (every evaluate) and onToggle (every start and stop) let go
    // of the platter first.
    const editor = new StrudelMirror(
      scratchHooks.replOptions({
        sync: isSyncEnabled,
        defaultOutput,
        getTime,
        setInterval,
        clearInterval,
        transpiler,
        autodraw: false,
        root: containerRef.current,
        initialCode,
        pattern: silence,
        // Spec 017: every setPattern passes through the transition controller (a pure pass-through
        // until the first switch; then the track origin shift, or the combined transition pattern).
        // Spec 023: then the speakers' scratch offset (0 until a scratch moves the track).
        editPattern: (pattern: any) =>
          scratchRuntime.editMainPattern(pattern, (p: any) => transitionControllerRef.current?.editPattern(p) ?? p),
        drawTime,
        drawContext,
        readOnly,
        prebake: async () => Promise.all([modulesLoading, presets]),
        onUpdateState: (state: any) => {
          setReplState({ ...state });
        },
        onToggle: (playing: boolean) => {
          console.log('[canvas-cleanup] onToggle called, playing:', playing);
          // Spec 033: Play after Stop resets the loudness meter; the instant switch's stop/start does
          // not. isSmoothTransitioningRef is set only during that synchronous repl.stop(), which is
          // where this runs, so it is read here and not in an effect on `started`.
          loudnessRuntime.setPlaying(playing, { switching: isSmoothTransitioningRef.current });
          if (!playing) {
            console.log('[canvas-cleanup] Pattern stopped, cleaning up canvas elements and resetting CPS');

            // Nothing is playing on the speakers any more.
            trackSwitch.stopped({ switching: isSmoothTransitioningRef.current });
            // Spec 024: no recommendation while nothing plays.
            playingStopped();
            // The next start is at cycle 0: drop the track origin, cancel a running transition.
            transitionControllerRef.current?.stopped();

            // Reset CPS to default to prevent BPM from carrying over between tracks
            if (editor?.repl?.setCps) {
              editor.repl.setCps(0.5);
              console.log('[canvas-cleanup] Reset CPS to default 0.5');
            }

            clearHydra();

            // IMPORTANT: Don't clean up canvases when the instant switch restarts the scheduler:
            // evaluateNewTrack runs its own (awaited) cleanup right after.
            if (!isSmoothTransitioningRef.current) {
              // Clean up canvas elements when stopping
              cleanupCanvasElements().catch((error) => {
                console.warn('[canvas-cleanup] Error during cleanup:', error);
              });
            } else {
              console.log('[canvas-cleanup] Skipping cleanup during smooth transition');
            }
          }
        },
        beforeEval: () => audioReady,
        afterEval: (all: any) => {
          const { code } = all;
          //post to iframe parent (like Udels) if it exists...
          (window.parent as any)?.postMessage(code);

          // The main repl now plays this code; its track id was captured when the evaluate started.
          trackSwitch.evaluated(code);
          // Spec 024: the EQ panel offers this code's `// @eq-profile` recommendation (never applied by itself).
          playingCodeEvaluated(code);
          // A set's Go moves on as soon as its code plays (spec 022).
          setBridgeRef.current?.evaluated(code);

          setLatestCode(code);
          setDocumentTitle(code);
          const viewingPatternData = getViewingPatternData();
          setVersionDefaultsFrom(code);
          const data = { ...viewingPatternData, code };
          let id = data.id;
          const isExamplePattern = viewingPatternData.collection !== userPattern.collection;

          if (isExamplePattern) {
            const codeHasChanged = code !== viewingPatternData.code;
            if (codeHasChanged) {
              // fork example
              const newPattern = userPattern.duplicate(data);
              id = newPattern.id;
              setViewingPatternData(newPattern.data);
            }
          } else {
            id = userPattern.isValidID(id) ? id : createPatternID();
            setViewingPatternData(userPattern.update(id, data).data);
          }
          // NOTE: Don't set activePattern here - it should only be set by navigation actions
          // setActivePattern(id); // REMOVED: This was overwriting URL-based activePattern
        },
        bgFill: false,
      }),
    );

    console.log('[repl] StrudelMirror created:', !!editor, 'root element:', !!containerRef.current);
    setEditorInstance(editor);
    // Capture the editor's track id whenever an evaluate starts (Play, Ctrl+Enter, Update).
    trackSwitch.attachEditor(editor);
    // Only so that assistants can tell (spec 018): it watches, and changes nothing about an evaluate.
    if (editor.repl) evaluationWatch.watch(editor.repl);
    // Spec 023: a settled scratch shifts this repl; never while a track switch is under way.
    scratchRuntime.setMainRepl(editor.repl, {
      isBusy: () => (transitionControllerRef.current?.getState().phase ?? 'idle') !== 'idle',
    });

    // Store editor in editorRef for component access
    editorRef.current = editor;
    console.log('[repl] Editor stored in refs and nano store');

    // DEBUG: Add global function to test CodeMirror
    if (typeof window !== 'undefined') {
      (window as any).testCodeMirror = (testCode = 'console.log("test from nano store")') => {
        console.log('Testing CodeMirror with code:', testCode);
        if (editor && editor.setCode) {
          editor.setCode(testCode);
          setActiveCode(testCode);
          console.log('CodeMirror setCode called successfully');
        } else {
          console.error('CodeMirror editor or setCode method not available');
        }
      };
    }

    // init settings
    initCode().then(async (decoded) => {
      let code: string;
      let msg: string;

      // Check if there's an active pattern and corresponding track
      const currentActivePattern = getActivePattern();

      console.log('[repl] Debug - currentActivePattern:', currentActivePattern);
      console.log('[repl] Debug - Authentication required - no localStorage access');

      // Authentication is required - all track loading is handled by Supabase FileManager
      // No localStorage fallback - users must be authenticated

      if (decoded) {
        code = decoded;
        msg = `I have loaded the code from the URL.`;
      } else {
        // Check for pending code first
        const pendingCode = getPendingCode();
        if (pendingCode) {
          code = pendingCode;
          msg = `I have loaded the code from pending track.`;
          console.log('[repl] Using pending code for initialization:', code.substring(0, 50) + '...');
          clearPendingCode(); // Clear it
        } else {
          // Don't set default code - wait for tracks to load
          console.log('[repl] No code to load yet, waiting for tracks...');
          return; // Exit early, don't set any code
        }
      }
      editor.setCode(code);
      setDocumentTitle(code);
      logger(
        `Welcome to Strudel! ${msg} Press play or hit ctrl+enter to run it! New shortcuts: Ctrl+U (update), Ctrl+P (play/pause)`,
        'highlight',
      );
    });

    editorRef.current = editor;
  }, [isSyncEnabled, defaultOutput, getTime, readOnly]);

  const [replState, setReplState] = useState<ReplState>({});
  const { started, isDirty, error, activeCode, pending } = replState;
  const editorRef = useRef<any>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mixerRef = useRef<PreviewEngine | null>(null);
  // Created on the first track switch (getTransitionController), after the editor's repl exists.
  const transitionControllerRef = useRef<TrackTransitionController | null>(null);
  const cleanupDrawCanvasesRef = useRef<(() => void) | null>(null);
  // Set while the instant switch stops the scheduler, so onToggle(false) skips its own cleanup.
  const isSmoothTransitioningRef = useRef<boolean>(false);
  // Which track the main (speakers) repl is playing, which is in the editor, and whether a
  // switch is in flight: tells a track switch from an in-place update (see trackSwitch.ts).
  // One instance for the component's life, because handleUpdate is useCallback([]) and
  // init's callbacks outlive renders.
  const [trackSwitch] = useState(createTrackSwitchController);
  const [evaluationWatch] = useState(() => createEvaluationWatch());
  const [mixer, setMixer] = useState<PreviewEngine | null>(null);
  const [isPreviewing, setIsPreviewingState] = useState(false);
  // Read by the set bridge and by callbacks that outlive a render.
  const isPreviewingRef = useRef(false);
  const setIsPreviewing = (previewing: boolean) => {
    isPreviewingRef.current = previewing;
    setIsPreviewingState(previewing);
  };
  // Spec 022: the set bridge, one per component life (see below where it is built).
  const setBridgeRef = useRef<SetBridge | null>(null);

  // Audio & screen recorder hooks (Req 8.1, 8.2: mutual exclusion via ref)
  const screenRecordingRef = useRef(false);
  const audioRecorder = useAudioRecorder(screenRecordingRef.current);
  const screenRecorder = useScreenRecorder(audioRecorder.isRecording);

  // Spec 019: the platter turns (and can be grabbed) only while its deck plays.
  useEffect(() => {
    scratchRuntime.setPlaying('main', Boolean(started));
  }, [started]);
  // Spec 032: Stop releases every Master FX hold and fades the delay / reverb tails.
  useEffect(() => {
    masterFxRuntime.setPlaying(Boolean(started));
  }, [started]);
  useEffect(() => {
    scratchRuntime.setPlaying('preview', isPreviewing);
  }, [isPreviewing]);

  // Keep ref in sync so audioRecorder sees latest screen recording state
  useEffect(() => {
    screenRecordingRef.current = screenRecorder.isScreenRecording;
  }, [screenRecorder.isScreenRecording]);

  // Initialize PreviewEngine — creates an independent audio chain
  // (its own SuperdoughAudioController + repl) for preview on headphones.
  // The live audio chain (main StrudelMirror repl) is untouched.
  useEffect(() => {
    // The speakers' EQ (spec 008), with the saved settings applied, so it is heard without
    // opening the settings panel. Installed once initAudio has applied the output device (it
    // creates superdough's controller, which sizes the channels for that device); registered
    // now, so it runs before beforeEval's await of the same promise, i.e. before the first note.
    const releaseMainEqualizer = installMainEqualizerWhenReady(audioReady);
    // Spec 032: the Master FX stage goes into superdough's master insert slot (before the EQ) at the
    // same point, so it is in place before the first note.
    const releaseMasterFx = masterFxRuntime.installWhenReady(audioReady);
    // Spec 033: the loudness meter listens to the speakers output (after the EQ) once audio is ready.
    const releaseLoudness = loudnessRuntime.installWhenReady(audioReady);

    const initPreview = async () => {
      try {
        const audioContext = getAudioContext();
        if (!audioContext) {
          console.warn('AudioContext not available, preview engine skipped');
          return;
        }

        const engine = new PreviewEngine(audioContext, {
          superdough,
          repl: createRepl,
          getTime: () => audioContext.currentTime,
          SuperdoughAudioController,
          transpiler,
        });

        await engine.initialize();
        // Spec 019: the headphone deck's scratch node, created by the engine.
        scratchRuntime.attachPreview(engine);

        // Restore saved preview device from localStorage
        try {
          const stored = localStorage.getItem('strudel-preview-device');
          if (stored) {
            await engine.setDevice(stored);
          }
        } catch (e) {
          /* non-fatal */
        }

        mixerRef.current = engine;
        setMixer(engine);
        console.log('[PreviewEngine] ready — independent audio chain for headphones');
      } catch (err) {
        console.error('Failed to initialize PreviewEngine:', err);
      }
    };

    initPreview();

    return () => {
      releaseMainEqualizer();
      releaseMasterFx();
      releaseLoudness();
      if (mixerRef.current) {
        scratchRuntime.detachPreview();
        mixerRef.current.destroy();
        mixerRef.current = null;
        setMixer(null);
      }
    };
  }, []);

  // Vinyl scratch (spec 019): the speakers' scratch node goes in once audio is initialised (the
  // worklet loads after the first click). A remembered MIDI jog reconnects right away.
  useEffect(() => {
    let cancelled = false;
    scratchRuntime.restoreMidi().catch((error: unknown) => console.warn('[scratch] MIDI jog restore failed:', error));
    audioReady
      ?.then(async () => {
        if (!cancelled) await scratchRuntime.attachMain(getAudioContext(), getSuperdoughAudioController());
      })
      .catch((error: unknown) => console.warn('[scratch] could not attach the speakers deck:', error));
    return () => {
      cancelled = true;
      scratchRuntime.detachMain();
    };
  }, []);

  // The scratch keys (Alt+Shift+←/→), installed once so a held key survives re-renders.
  useEffect(() => installScratchShortcut(scratchRuntime), []);

  // Spec 032: Master FX reads the main repl's tempo and the playing track's grid (Snap's: the transition
  // origin plus the speakers' scratch shift), and brakes through the scratch runtime.
  useEffect(() => {
    const disconnectRepl = masterFxRuntime.setReplSource({
      scheduler: () => editorRef.current?.repl?.scheduler ?? null,
      origin: () => {
        const origin = transitionControllerRef.current?.getState().origin ?? 0;
        const shift = scratchRuntime.mainShift();
        // A pending shift (an Update during a spin-up) moves the track only from its atCycle on.
        const now = Number(editorRef.current?.repl?.scheduler?.now?.() ?? 0);
        const pending = shift.pending && now >= shift.pending.atCycle ? shift.pending.cycles : 0;
        return origin + shift.cycles + pending;
      },
    });
    const disconnectBrake = masterFxRuntime.setBrakeTarget({
      brake: (down) => scratchRuntime.brake(down),
      watchBraking: (listener) => scratchRuntime.store.listen((state) => listener(state.braking)),
    });
    return () => {
      disconnectRepl();
      disconnectBrake();
    };
  }, []);

  // Track transitions (spec 017). The controller itself is created on the first switch
  // (getTransitionController); here: its visuals cleanup and the error toasts.
  useEffect(() => {
    let cancelled = false;
    import('@strudel/draw')
      .then(({ cleanupDraw }) => {
        if (cancelled) return;
        // A specialized cleanup function that only cleans draw canvases (not Hydra)
        const cleanupDrawCanvases = () => {
          console.log('[TrackTransition-cleanup] Cleaning draw canvases only');

          // 0. Clear Hydra. This used to happen implicitly via repl.stop() -> onToggle(false);
          // a transition never stops the scheduler, so do it here, just before the new
          // code evaluates (the controller's cleanupCanvases step).
          try {
            clearHydra();
          } catch (error) {
            console.warn('[TrackTransition-cleanup] Error clearing hydra:', error);
          }

          // 1. Cancel global animation frame
          if ((window as any).frame) {
            cancelAnimationFrame((window as any).frame);
            (window as any).frame = null;
          }

          // 2. Use cleanupDraw to stop animations and clear the test-canvas
          cleanupDraw(true);

          // 3. Clear the main draw context if it exists
          if (clearCanvas) {
            clearCanvas();
          }

          // 4. Remove duplicate test-canvas elements (keep the first one)
          const testCanvases = document.querySelectorAll('canvas[id="test-canvas"]');
          if (testCanvases.length > 1) {
            for (let i = 1; i < testCanvases.length; i++) {
              console.log(`[TrackTransition-cleanup] Removing duplicate test-canvas #${i}`);
              testCanvases[i].remove();
            }
          }

          // 5. Remove orphaned graphics canvases (but NOT hydra-canvas)
          const orphanedSelectors = [
            'canvas[id*="graphics"]:not(#test-canvas):not(#hydra-canvas)',
            'canvas[id*="visual"]:not(#test-canvas):not(#hydra-canvas)',
            'canvas[style*="position:fixed"]:not(#test-canvas):not(#hydra-canvas)',
          ];

          orphanedSelectors.forEach((selector) => {
            const elements = document.querySelectorAll(selector);
            elements.forEach((element) => {
              console.log(`[TrackTransition-cleanup] Removing orphaned canvas: ${element.id || element.className}`);
              element.remove();
            });
          });

          console.log('[TrackTransition-cleanup] Draw canvas cleanup complete');
        };

        cleanupDrawCanvasesRef.current = cleanupDrawCanvases;
      })
      .catch((error: unknown) => console.warn('[TrackTransition] draw cleanup unavailable:', error));
    // Show the user when a track switch fails (broken new code, or a fallback to an instant switch).
    const stopListeningForTransitionErrors = listenForSmoothTransitionErrors();

    return () => {
      cancelled = true;
      stopListeningForTransitionErrors();
      transitionControllerRef.current?.destroy();
      transitionControllerRef.current = null;
    };
  }, []);

  // Initialize TrackRouter
  const trackRouterRef = useRef<TrackRouter | null>(null);

  // Initialize TrackRouter on first render
  useEffect(() => {
    if (!trackRouterRef.current) {
      trackRouterRef.current = new TrackRouter({
        onTrackChange: (trackId, previousTrackId) => {
          // Update activePattern to trigger FileManager synchronization
          if (trackId) {
            setActivePattern(trackId);
          }
        },
        onNavigationStart: (trackId) => {},
        onNavigationComplete: (trackId) => {},
        onNavigationError: (error, trackId) => {
          console.error('TrackRouter - navigation error:', error, trackId);
        },
      });

      // Initialize the router
      trackRouterRef.current.initialize().catch((error) => {
        console.error('TrackRouter - initialization failed:', error);
      });
    }

    return () => {
      if (trackRouterRef.current) {
        trackRouterRef.current.destroy();
        trackRouterRef.current = null;
      }
    };
  }, []);

  // this can be simplified once SettingsTab has been refactored to change codemirrorSettings directly!
  // this will be the case when the main repl is being replaced
  const _settings = useStore(settingsMap, { keys: Object.keys(defaultSettings) });
  const allSettings = useSettings(); // Get all settings including Prettier settings

  useEffect(() => {
    let editorSettings: any = {};
    Object.keys(defaultSettings).forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(_settings, key)) {
        editorSettings[key] = (_settings as any)[key];
      }
    });
    editorRef.current?.updateSettings(editorSettings);

    // Make all settings available globally for Prettier
    if (typeof window !== 'undefined') {
      (window as any).strudelSettings = allSettings;
    }
  }, [_settings, allSettings]);

  // Canvas cleanup on component unmount and when the page really goes. Not on beforeunload: that
  // also fires when the user answers "Stay" to the close-tab guard, and the visuals would be
  // cleared while the music plays on (spec 030 review #1).
  useEffect(() => {
    const uninstall = installCanvasUnloadCleanup(() => {
      console.log('[canvas-cleanup] Cleaning up on page exit');
      return cleanupCanvasElements();
    });

    // Cleanup function for component unmount
    return () => {
      console.log('[canvas-cleanup] Cleaning up on component unmount');
      cleanupCanvasElements(); // Don't await in cleanup function
      uninstall();
    };
  }, []);

  //
  // UI Actions
  //

  const setDocumentTitle = (code: string) => {
    const meta = getMetadata(code);
    document.title = (meta.title ? `${meta.title} - ` : '') + 'Strudel REPL';
  };

  const handleTogglePlay = async (): Promise<void> => {
    // Spec 022: while a set item is cued the editor's evaluate plays on the headphones; Play always
    // means the speakers.
    const bridge = setBridgeRef.current;
    if (bridge?.isRedirected() && !editorRef.current?.repl?.scheduler?.started) {
      await bridge.evaluateOnSpeakers();
      return;
    }
    editorRef.current?.toggle();
  };

  const resetEditor = async (): Promise<void> => {
    (await getModule('@strudel/tonal'))?.resetVoicings();
    resetDefaults();
    resetGlobalEffects();

    // Use proper draw cleanup instead of just clearing canvas
    try {
      const drawModule = await import('@strudel/draw');
      // @ts-ignore - TypeScript doesn't recognize cleanupDraw but it exists
      if (drawModule.cleanupDraw) {
        // @ts-ignore
        drawModule.cleanupDraw(true); // Clear screen and stop all animations
        console.log('[resetEditor] Used cleanupDraw to stop animations and clear canvas');
      } else if (clearCanvas) {
        clearCanvas(); // Fallback to basic clear
      }
    } catch (error) {
      console.warn('[resetEditor] Could not cleanup draw properly:', error);
      if (clearCanvas) {
        clearCanvas(); // Fallback
      }
    }

    clearHydra();

    // Clean up any accumulated canvas elements (now uses proper cleanup)
    await cleanupCanvasElements();

    resetLoadedSounds();

    // Only reset CPS if editor is initialized
    if (editorRef.current && editorRef.current.repl && editorRef.current.repl.setCps) {
      editorRef.current.repl.setCps(0.5);
    }

    await prebake(); // declare default samples
  };

  const handleUpdate = useCallback(
    async (patternData: Partial<PatternData> & { code: string }, reset = false): Promise<void> => {
      const fullPatternData: PatternData = {
        id: patternData.id || '',
        code: patternData.code,
        ...patternData,
      };
      setViewingPatternData(fullPatternData);
      trackSwitch.setEditorTrack(patternData.id);

      console.log('[repl] handleUpdate called with code:', patternData.code.substring(0, 50) + '...');

      // Store code in nano store as backup
      setPendingCode(patternData.code);
      setActiveCode(patternData.code);

      // CRITICAL: Only update CodeMirror if the code is actually different
      // This prevents unnecessary re-renders and editor destruction
      const currentEditorCode = editorRef.current?.code || '';
      if (currentEditorCode !== patternData.code) {
        console.log('[repl] Setting code in editor via setCode');

        // Method 1: Standard setCode
        if (editorRef.current?.setCode) {
          editorRef.current.setCode(patternData.code);
        }

        // Method 2: Use stored editor instance as backup
        const storedEditor = getEditorInstance();
        if (storedEditor?.setCode) {
          console.log('[repl] Setting code via stored editor instance');
          storedEditor.setCode(patternData.code);
        }
      } else {
        console.log('[repl] Skipping setCode, code is the same');
      }

      if (reset && editorRef.current?.repl) {
        // Loading a track with reset (PatternsTab, strict file manager). A different track is a
        // switch: reset the old track's tempo/effects/canvases while silent, start at cycle 0.
        // The track that is already playing is an in-place hot-swap (no reset, no restart).
        await runUpdate({ reset: true });
      }
    },
    [],
  );

  // Update / Ctrl+U and handleUpdate(…, true), via the track-switch controller:
  // - the CURRENT track (or nothing playing, for Update): a pure hot-swap, exactly like
  //   Ctrl+Enter. No fade, no canvas or Hydra cleanup, no stop: cycle position and tempo carry on.
  // - a DIFFERENT track while one is playing: a switch (evaluateNewTrack), fading the old track
  //   out and starting the new one at cycle 0.
  // - the same switch again while it is still in flight (double press): ignored.
  // - a set's Go (spec 022): `force` makes it a switch even on the same track id, and `transition`
  //   is the item's type and length for this switch only.
  //   `onSwitchResult` hears whether a switch's new code evaluated (the set player's Go needs it).
  //   `manual` (spec 031): the crossfader's mix; an abandoned one leaves the old track playing.
  const runUpdate = async (
    { reset = false, force = false, transition = null, manual = false }: UpdateOptions = {},
    onSwitchResult?: (result: SwitchResult) => void,
  ): Promise<UpdateOutcome> => {
    // Spec 019: an Update or a track switch never starts from a held platter.
    scratchHooks.beforeUpdate();
    const outcome = await trackSwitch.update({
      reset,
      force,
      isPlaying: Boolean(editorRef.current?.repl?.scheduler?.started),
      code: editorRef.current?.code,
      hotSwap: async () => {
        await editorRef.current?.evaluate?.();
      },
      switchTrack: async (code, { reset: resetOldTrack, played }) => {
        console.log('[repl] Update: track switch', { from: trackSwitch.playingTrackId, to: trackSwitch.editorTrackId });
        // Spec 031: an abandoned manual mix puts the old pattern back without an evaluate; what the
        // new code's afterEval stamped (track id, EQ recommendation, title, activeCode) goes back too.
        let result = await runRestoringAbandon(
          () =>
            evaluateNewTrack(code, {
              restart: true,
              prepare: resetOldTrack ? resetEditor : undefined,
              transition,
              // A set's Go never silences the speakers for a broken track (spec 022 §2.5).
              keepOldOnFailure: force,
              manual,
            }),
          {
            playingTrackId: () => trackSwitch.playingTrackId,
            playingCode: () => editorRef.current?.repl?.state?.activeCode,
            restorePlayingTrack: (id) => trackSwitch.restorePlaying(id),
            restorePlayingCode: (playing) => {
              playingCodeEvaluated(playing);
              setDocumentTitle(playing);
              setLatestCode(playing);
              const repl = editorRef.current?.repl;
              if (repl?.state) {
                repl.state.activeCode = playing;
                repl.setCode?.(repl.state.code); // recomputes isDirty and reports the state
              }
            },
          },
        );
        // Another track took this switch over before it played: a set's Go must not count as done.
        if (result === 'ok' && !played()) result = 'cancelled';
        onSwitchResult?.(result);
      },
    });
    if (outcome === 'ignored') {
      console.log('[repl] Update ignored: already switching to this track');
    }
    return outcome;
  };

  const handleEvaluate = async (): Promise<void> => {
    // Spec 031: Update during a crossfader mix is Go: it completes as the timed transition from here.
    if (transitionControllerRef.current?.handManualToTimed()) return;
    // Spec 022: Update while a set item is cued is the set's Go (its transition, and the set moves on).
    if (setBridgeRef.current?.routeUpdate()) return;
    // Spec 019: let go of the platter before the preview stops and the code evaluates.
    scratchHooks.beforeEvaluate();
    // If previewing, "Update" means: stop preview, push code to live speakers
    if (isPreviewingRef.current && mixerRef.current) {
      mixerRef.current.stop();
      setIsPreviewing(false);
      console.log('[Preview] Stopped preview, pushing code to live');
    }
    await runUpdate();
  };

  // The transition controller on the main repl, created on first use. It follows a replaced
  // repl (init re-ran) and superdough's output, which resetGlobalEffects() rebuilds.
  const getTransitionController = (): TrackTransitionController | null => {
    const repl = editorRef.current?.repl;
    if (!repl) return null;
    const audioContext = getAudioContext();
    const destinationGain = getSuperdoughAudioController()?.output?.destinationGain ?? undefined;
    let controller = transitionControllerRef.current;
    if (controller && controller.repl !== repl && !controller.busy) {
      controller.destroy();
      controller = null;
    }
    if (!controller) {
      controller = new TrackTransitionController({
        repl,
        audioContext,
        destinationGain,
        getSettings: getTransitionSettings,
        cleanupCanvases: () => cleanupDrawCanvasesRef.current?.(),
        // Spec 027: snap boundaries count from the playing track's cycle 0, which includes the
        // speakers deck's scratch shift; the controller reads it when a switch begins.
        getTrackShift: () => scratchRuntime.mainShift(),
      });
      transitionControllerRef.current = controller;
    } else {
      controller.setOutput({ audioContext, destinationGain });
    }
    return controller;
  };

  // The reset before a transition's evaluate. The old track keeps sounding until the transition
  // ends, so unlike resetEditor this keeps superdough's output (resetGlobalEffects would cut every
  // sounding note and replace destinationGain), the loaded sounds and the tempo (captured anyway).
  // Canvases and Hydra are cleaned by the controller's cleanupCanvases step.
  const resetBeforeTransition = async (): Promise<void> => {
    (await getModule('@strudel/tonal'))?.resetVoicings();
    resetDefaults();
  };

  // Switch to a DIFFERENT track's `code` (spec 017; the override and the result: spec 022). The
  // logic lives in ./evaluateNewTrack.ts; here are the REPL's pieces it works with.
  const evaluateNewTrack = (code: string, options: EvaluateNewTrackOptions = {}): Promise<SwitchResult> =>
    runEvaluateNewTrack(
      {
        repl: editorRef.current?.repl,
        globalSettings: getTransitionSettings,
        controllerBusy: () => Boolean(transitionControllerRef.current?.busy),
        getController: getTransitionController,
        flash: () => editorRef.current?.flash?.(),
        resetBeforeTransition,
        cleanupCanvases: cleanupCanvasElements,
        setRestarting: (restarting) => {
          isSmoothTransitioningRef.current = restarting;
        },
        // Spec 033: a failed instant switch leaves the speakers stopped; the next Play resets the meter.
        switchEnded: (restarted) => loudnessRuntime.switchEnded(restarted),
      },
      code,
      options,
    );

  const handleShuffle = async (): Promise<void> => {
    const patternData = await getRandomTune();
    if (!patternData || !patternData.id) return;

    const code = patternData.code;
    logger(`[repl] ✨ loading random tune "${patternData.id}"`);
    setActivePattern(patternData.id);
    setViewingPatternData(patternData);
    trackSwitch.setEditorTrack(patternData.id);

    // Clean up canvas elements before loading new pattern
    await cleanupCanvasElements();

    await resetEditor();

    // Only set code and evaluate if editor is initialized
    if (editorRef.current && editorRef.current.setCode) {
      editorRef.current.setCode(code);

      if (editorRef.current.repl && editorRef.current.repl.evaluate) {
        trackSwitch.evaluationStarted(code, patternData.id);
        editorRef.current.repl.evaluate(code);
      }
    }
  };

  const handleShare = async (): Promise<void> => shareCode();

  // Preview toggle: "Play Preview" evaluates current editor code on an
  // independent audio engine routed to headphones. The live pattern on
  // speakers keeps playing untouched. "Stop Preview" stops the preview engine.
  // "Update" stops preview and evaluates the code on the main (live) repl.
  const handlePreviewToggle = async (): Promise<void> => {
    const engine = mixerRef.current;
    if (!engine || !engine.isInitialized) {
      console.warn('[Preview] PreviewEngine not initialized');
      return;
    }

    try {
      if (!isPreviewing) {
        // Play Preview: evaluate current editor code on the preview engine (headphones)
        // The main repl (speakers) keeps playing whatever it was playing
        const code = editorRef.current?.code;
        if (!code) {
          console.warn('[Preview] No code to preview');
          return;
        }
        await engine.evaluate(code);
        setIsPreviewing(true);
        console.log('[Preview] Started — code playing on headphones, live untouched on speakers');
      } else {
        // Stop Preview: stop the preview engine, live continues
        scratchHooks.previewStopping(engine);
        engine.stop();
        setIsPreviewing(false);
        console.log('[Preview] Stopped — headphones silent, speakers continue');
        // Spec 022: stopping the preview while a set item is cued cancels the cue.
        setBridgeRef.current?.previewStoppedByUser();
      }
    } catch (err) {
      console.error('[Preview] Failed to toggle:', err);
    }
  };

  // The set bridge (spec 022, tech §2.4): built once, reading the REPL through refs, so the set
  // player can hold on to it across renders. Its runSwitch is the latest render's (the functions
  // above close over refs only, so any render's will do).
  const runUpdateRef = useRef(runUpdate);
  runUpdateRef.current = runUpdate;
  if (!setBridgeRef.current) {
    setBridgeRef.current = createSetBridge({
      previewEngine: () => mixerRef.current,
      isPreviewing: () => isPreviewingRef.current,
      setPreviewing: (previewing) => setIsPreviewing(previewing),
      isPlaying: () => Boolean(editorRef.current?.repl?.scheduler?.started),
      editor: () => editorRef.current,
      runSwitch: async (options) => {
        let result: SwitchResult = 'ok';
        const outcome = await runUpdateRef.current(options, (switched) => {
          result = switched;
        });
        return { outcome, result };
      },
      scratch: {
        beforeEvaluate: () => scratchHooks.beforeEvaluate(),
        previewStopping: (engine) => scratchHooks.previewStopping(engine as PreviewEngine),
      },
      canOpen: libraryCanOpen,
      openTrack: (track) => libraryOpenTrack(track),
      openStep: (target) => libraryOpenStep(target),
      // The same decision runUpdate makes, without making it (review 022 #2).
      goWouldBeIgnored: () =>
        trackSwitch.decide(
          Boolean(editorRef.current?.repl?.scheduler?.started),
          false,
          true,
          editorRef.current?.code,
        ) === 'ignored',
      handOverManual: () => transitionControllerRef.current?.handManualToTimed() ?? false,
      isManualMixing: () => Boolean(transitionControllerRef.current?.getState().manual),
    });
  }
  const setBridge = setBridgeRef.current;

  // Spec 031: the crossfader's way to the main repl, built once (it reads refs only).
  const manualMixRef = useRef<ManualMixControls | null>(null);
  if (!manualMixRef.current) {
    manualMixRef.current = {
      isPlaying: () => Boolean(editorRef.current?.repl?.scheduler?.started),
      beginEditor: async () => {
        // As Update: let go of the platter, and a plain headphone preview stops (the code goes live).
        scratchHooks.beforeEvaluate();
        if (isPreviewingRef.current && mixerRef.current) {
          mixerRef.current.stop();
          setIsPreviewing(false);
        }
        let result: SwitchResult | null = null;
        const outcome = await runUpdateRef.current({ force: true, manual: true }, (switched) => {
          result = switched;
        });
        if (outcome !== 'switch' || result === null) return 'ignored';
        const ended: SwitchResult = result;
        if (ended === 'ok') return 'complete';
        if (ended === 'abandoned' || ended === 'ignored') return ended;
        if (ended === 'cancelled') return 'ignored';
        return 'failed';
      },
      setProgress: (p) => transitionControllerRef.current?.setManualProgress(p) ?? false,
      handOver: () => transitionControllerRef.current?.handManualToTimed() ?? false,
    };
  }
  const manualMix = manualMixRef.current;
  // A recreated track is the same music: sets follow it too (useSets listens).
  const replaceTrackId = useCallback(
    (oldId: string, newId: string) => {
      trackSwitch.replaceTrackId(oldId, newId);
      announceTrackIdReplaced(oldId, newId);
    },
    [trackSwitch],
  );

  // Global keyboard shortcuts - placed after function declarations. One listener for the component's
  // life, reading the latest handlers: re-adding it per render lost a Ctrl+U pressed right after an
  // edit, because React swapped the listener while that very key press was being dispatched.
  const shortcutsRef = useRef({ handleEvaluate, handleTogglePlay });
  shortcutsRef.current = { handleEvaluate, handleTogglePlay };
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Check if we're in an input field or textarea to avoid interfering with typing
      const target = event.target as HTMLElement;
      const isInputField =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.contentEditable === 'true';

      // Only handle shortcuts when Ctrl (or Cmd on Mac) is pressed
      const isCtrlOrCmd = event.ctrlKey || event.metaKey;

      if (!isCtrlOrCmd) return;

      switch (event.key.toLowerCase()) {
        case 'u':
          // Ctrl+U for update/evaluate
          event.preventDefault();
          // A held Ctrl+U auto-repeats: one Update per press, never a burst of switches.
          if (event.repeat) break;
          shortcutsRef.current.handleEvaluate();
          break;
        case 'p':
          // Ctrl+P for play/pause
          event.preventDefault();
          shortcutsRef.current.handleTogglePlay();
          break;
        default:
          // Don't prevent default for other shortcuts
          break;
      }
    };

    // Add the event listener
    document.addEventListener('keydown', handleKeyDown);

    // Cleanup
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const context: ReplContext = {
    started,
    pending,
    isDirty,
    activeCode,
    readOnly,
    handleTogglePlay,
    handleUpdate,
    handleShuffle,
    handleShare,
    handleEvaluate,
    init,
    error,
    editorRef,
    containerRef,
    trackRouter: trackRouterRef.current,
    mixer: mixer, // PreviewEngine instance for Header button visibility
    isPreviewing,
    handlePreviewToggle,
    previewEngine: mixer,
    transitionController: transitionControllerRef.current,
    setEditorTrackId: trackSwitch.setEditorTrack,
    trackIds: () => ({ editor: trackSwitch.editorTrackId, playing: trackSwitch.playingTrackId }),
    isSwitching: () =>
      isMusicChanging(evaluationWatch, {
        transitionActive: ['waiting', 'running'].includes(transitionControllerRef.current?.getState().phase ?? 'idle'),
        switchUnderWay: trackSwitch.switchTarget !== null || Boolean(transitionControllerRef.current?.busy),
      }),
    evaluationsSettled: () => evaluationWatch.settled(),
    runUpdate,
    setBridge,
    manualMix,
    replaceTrackId,
    isRecording: audioRecorder.isRecording,
    recordingElapsedSeconds: audioRecorder.elapsedSeconds,
    handleRecordToggle: audioRecorder.handleRecordToggle,
    exportBlob: audioRecorder.exportBlob,
    clearExport: audioRecorder.clearExport,
    isScreenRecording: screenRecorder.isScreenRecording,
    screenRecordingElapsedSeconds: screenRecorder.screenRecordingElapsedSeconds,
    handleScreenRecordToggle: screenRecorder.handleScreenRecordToggle,
    isScreenRecordingSupported: screenRecorder.isScreenRecordingSupported,
  };

  return context;
}
