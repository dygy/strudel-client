import { useCallback, useRef } from 'react';
import { toastActions } from '@src/stores/toastStore';
import { tracksActions, tracksSelectors } from '@src/stores/tracksStore';
import { nanoid } from 'nanoid';
import { DEFAULT_TRACK_CODE } from '@src/constants/defaultCode';
import { getActivePattern, setActivePattern } from '@src/user_pattern_utils';
import { generateTrackUrlPath, trackNameToSlug } from '@src/lib/slugUtils';
import {
  applyRenameToFolders,
  applyRenameToTracks,
  findFolderByPathOrId,
  invertFolderRenamePlan,
  planFolderMove,
  planFolderRename,
  resolveParentId,
  wouldCreateCycle,
  renamedTrackUrl,
  type FolderRenameError,
  type FolderRenamePlan,
} from '@src/lib/folderRename';
import { validateTrackName, generateUniqueTrackName } from '@src/lib/trackValidation';
import { followedTrackUrl, resolveTrackFolder, trackNameClashes } from '@src/lib/trackRename';
import { stepFileNames } from '@src/lib/multitrackZip';
import type { FolderTree } from '@src/lib/secureApi';
import type { FolderContents } from './useSupabaseFileManager';
import { trackVersions } from '../../../trackVersion';
import type { Track, TrackStep, Folder } from '../types/fileManager';

interface UseFileManagerOperationsProps {
  tracks: Record<string, Track>;
  folders: Record<string, Folder>;
  selectedTrack: string | null;
  trackToDelete: string | null;
  newTrackName: string;
  newFolderName: string;
  newItemParentPath: string;
  newStepName: string;
  renamingTrack: string | null;
  renamingFolder: string | null;
  renamingStep: { trackId: string; stepIndex: number } | null;
  renameValue: string;
  folderToDelete: string | null;
  folderContents: FolderContents;
  setTracks: (tracks: Record<string, Track> | ((prev: Record<string, Track>) => Record<string, Track>)) => void;
  setFolders: (folders: Record<string, Folder> | ((prev: Record<string, Folder>) => Record<string, Folder>)) => void;
  setSelectedTrack: (trackId: string | null) => void;
  setNewTrackName: (name: string) => void;
  setNewFolderName: (name: string) => void;
  setNewItemParentPath: (path: string) => void;
  setIsCreating: (creating: boolean) => void;
  setIsCreatingFolder: (creating: boolean) => void;
  setIsCreatingStep: (creating: boolean) => void;
  setNewStepName: (name: string) => void;
  setSelectedStepTrack: (trackId: string | null) => void;
  setTrackToDelete: (trackId: string | null) => void;
  setShowDeleteModal: (show: boolean) => void;
  setFolderToDelete: (folderPath: string | null) => void;
  setShowDeleteFolderModal: (show: boolean) => void;
  setFolderContents: (contents: FolderContents) => void;
  setRenamingTrack: (trackId: string | null) => void;
  setRenamingFolder: (folderPath: string | null) => void;
  setRenamingStep: (step: { trackId: string; stepIndex: number } | null) => void;
  setRenameValue: (value: string) => void;
  loadTrack: (track: Track) => void;
  saveCurrentTrack: (showToast?: boolean) => Promise<boolean>;
  isDeletingTrackRef: React.MutableRefObject<boolean>;
  isDeletingFolderRef: React.MutableRefObject<Set<string>>;
  context: any;
  t: (key: string, options?: Record<string, unknown>) => string;
  // API functions
  deleteTrack?: (trackId: string) => Promise<boolean>;
  /** What's in a folder, or deletes exactly that: see useSupabaseFileManager. */
  deleteFolderTree?: (
    folderId: string,
    expected?: { folders: string[]; tracks: string[] },
  ) => Promise<FolderTree | null>;
  /** The track in the editor now, for a caller that waited for something. */
  getOpenTrackId?: () => string | null;
  getTrack?: (trackId: string) => Track | undefined;
  /** A step change that reaches the server: see useSupabaseFileManager. */
  applyStepChange?: (
    trackId: string,
    change: (track: Track) => Partial<Track>,
    options?: { quiet?: boolean },
  ) => Track | null;
  /**
   * PUT /api/folders/update (useSupabaseFileManager). Resolves falsy after it has reported the
   * failure, or `{ rollbackIncomplete: true }` when the server could not undo a partial rename.
   */
  updateFolder?: (
    folderId: string,
    updates: { parent?: string | null; name?: string },
  ) => Promise<{ id: string; name: string; path: string } | { rollbackIncomplete: true } | null | void>;
  /** Reload tracks and folders from Supabase (useSupabaseFileManager). */
  refreshFromSupabase?: () => Promise<void>;
  // Read-only mode (for admin viewing other users' repls)
  readOnly?: boolean;
}

const FOLDER_RENAME_ERROR_KEYS: Record<FolderRenameError, string> = {
  notFound: 'files:errors.renameFailed',
  empty: 'files:errors.folderNameEmpty',
  slash: 'files:errors.folderNameSlash',
  duplicate: 'files:errors.folderNameTaken',
};

/** Mirror a folder rename or move into the global tracks store (URL routing reads it). */
function syncRenameToTracksStore(plan: FolderRenamePlan) {
  for (const change of plan.pathChanges) {
    const stored = tracksSelectors.getFolder(change.id);
    if (stored) {
      tracksActions.addFolder({
        ...stored,
        path: change.newPath,
        ...(change.id === plan.folderId ? { name: plan.newName } : {}),
        ...(change.parentFix ? { parent: change.parentFix.newParent } : {}),
        ...(change.id === plan.folderId && plan.parentChange ? { parent: plan.parentChange.newParent } : {}),
      });
    }
  }
  const remap = new Map(plan.trackFolderRemaps.map((r) => [r.oldPath, r.newPath]));
  for (const track of tracksSelectors.getTracks()) {
    const next = track.folder ? remap.get(track.folder) : undefined;
    if (next) tracksActions.updateTrack(track.id, { folder: next });
  }
}

export function useFileManagerOperations({
  tracks,
  folders,
  selectedTrack,
  trackToDelete: trackToDeleteId,
  newTrackName,
  newFolderName,
  newItemParentPath,
  newStepName,
  renamingTrack,
  renamingFolder,
  renamingStep,
  renameValue,
  folderToDelete,
  folderContents,
  setTracks,
  setFolders,
  setSelectedTrack,
  setNewTrackName,
  setNewFolderName,
  setNewItemParentPath,
  setIsCreating,
  setIsCreatingFolder,
  setIsCreatingStep,
  setNewStepName,
  setSelectedStepTrack,
  setTrackToDelete,
  setShowDeleteModal,
  setFolderToDelete,
  setShowDeleteFolderModal,
  setFolderContents,
  setRenamingTrack,
  setRenamingFolder,
  setRenamingStep,
  setRenameValue,
  loadTrack,
  saveCurrentTrack,
  isDeletingTrackRef,
  isDeletingFolderRef,
  context,
  t,
  deleteTrack: deleteTrackAPI,
  deleteFolderTree,
  getOpenTrackId,
  getTrack,
  applyStepChange,
  updateFolder: updateFolderAPI,
  refreshFromSupabase,
  readOnly = false,
}: UseFileManagerOperationsProps) {
  // Enter and the input's blur can both finish the same rename; only the first one counts.
  const folderRenameInFlightRef = useRef(false);
  // Enter then blur both finish a track rename; only the first one is sent.
  const trackRenameInFlightRef = useRef(false);

  const createNewTrack = useCallback(
    (parentPath?: string) => {
      if (!newTrackName.trim()) return;

      const targetFolder = parentPath || newItemParentPath || undefined;

      // Validate track name
      const validationError = validateTrackName(newTrackName, targetFolder, tracks);
      if (validationError) {
        toastActions.error(validationError);
        return;
      }

      const trackId = nanoid();
      const newTrack: Track = {
        id: trackId,
        name: newTrackName.trim(),
        code: DEFAULT_TRACK_CODE,
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        folder: targetFolder,
      };

      setTracks((prev) => ({ ...prev, [trackId]: newTrack }));
      setNewTrackName('');
      setNewItemParentPath('');
      setIsCreating(false);
      loadTrack(newTrack);
    },
    [
      newTrackName,
      newItemParentPath,
      tracks,
      setTracks,
      setNewTrackName,
      setNewItemParentPath,
      setIsCreating,
      loadTrack,
    ],
  );

  const createNewFolder = useCallback(
    (parentPath?: string) => {
      if (!newFolderName.trim()) return;

      const folderId = nanoid();
      const targetParent = parentPath || newItemParentPath;
      const folderPath = targetParent ? `${targetParent}/${newFolderName.trim()}` : newFolderName.trim();

      const newFolder: Folder = {
        id: folderId,
        name: newFolderName.trim(),
        path: folderPath,
        parent: targetParent || undefined,
        created: new Date().toISOString(),
      };

      setFolders((prev) => ({ ...prev, [folderPath]: newFolder }));
      setNewFolderName('');
      setNewItemParentPath('');
      setIsCreatingFolder(false);
    },
    [newFolderName, newItemParentPath, setFolders, setNewFolderName, setNewItemParentPath, setIsCreatingFolder],
  );

  const handleTrackSelect = useCallback(
    async (picked: Track) => {
      let track = picked;
      console.log('FileManager - handleTrackSelect called for:', track.name);

      // Already open: pressing it (a multitrack's row also expands its steps) must not put the last
      // saved text back over what's been typed.
      const openId = getOpenTrackId ? getOpenTrackId() : selectedTrack;
      if (openId === track.id) return;

      // Clear step selection when selecting a regular track
      setSelectedStepTrack(null);

      // Save current track before switching if autosave is enabled
      if (openId) {
        console.log('FileManager - force saving current track before switching:', tracks[openId]?.name);
        await saveCurrentTrack(false);
        // It may have changed during that save (an older version restored): its old text, put in the
        // editor now, would be saved over that.
        track = getTrack?.(track.id) ?? track;
      }

      // Generate the track URL path (pass folders map to convert UUIDs to paths)
      let trackUrl = generateTrackUrlPath(track.name, track.folder, folders);

      // For multitrack tracks, handle step parameter
      if (track.isMultitrack && track.steps && track.steps.length > 0) {
        // Check if there's already a step parameter in the current URL
        const currentUrl = typeof window !== 'undefined' ? window.location.search : '';
        const hasStepParam = currentUrl.includes('step=');

        if (hasStepParam) {
          // Preserve the existing step parameter (user is navigating between steps)
          trackUrl = `${trackUrl}${currentUrl}`;
          console.log('FileManager - preserving existing step parameter:', currentUrl);
        } else {
          // Add the first step parameter (user is opening a multitrack for the first time)
          const firstStepName = track.steps[0].name;
          const firstStepSlug = trackNameToSlug(firstStepName);
          trackUrl = `${trackUrl}?step=${firstStepSlug}`;
          console.log('FileManager - multitrack detected, adding first step to URL:', firstStepSlug);
        }
      }
      // For regular tracks, don't add any step parameter (even if one exists in current URL)

      console.log('FileManager - smooth navigation to track:', track.name, 'URL:', trackUrl, 'readOnly:', readOnly);

      // In read-only mode (admin viewing other users' repls), use admin URL format
      if (readOnly) {
        // Extract userId from current URL (format: /{userId}/repl/...)
        const currentPath = typeof window !== 'undefined' ? window.location.pathname : '';
        const adminMatch = currentPath.match(/^\/([a-f0-9-]{36})\/repl/);

        if (adminMatch) {
          const userId = adminMatch[1];
          // Convert /repl/... to /{userId}/repl/...
          const adminUrl = trackUrl.replace('/repl/', `/${userId}/repl/`);

          console.log('FileManager - admin view URL update:', adminUrl);

          // Update browser URL without affecting app state
          window.history.pushState({ trackId: track.id, trackName: track.name, adminView: true }, '', adminUrl);

          // Update document title with admin prefix
          document.title = `Admin View - ${track.name}`;
        }
      } else {
        // Normal mode - update URL and app state
        // CRITICAL: Update activePattern (strip /repl/ prefix)
        const trackPath = trackUrl.replace('/repl/', '');
        setActivePattern(trackPath);

        // Use history API for smooth navigation without page reload
        window.history.pushState({ trackId: track.id, trackName: track.name }, '', trackUrl);

        // Update document title
        if (track.isMultitrack && track.steps && track.steps.length > 0) {
          // Try to get step name from URL if present
          const stepMatch = trackUrl.match(/step=([^&]+)/);
          const stepSlug = stepMatch ? stepMatch[1] : null;
          if (stepSlug) {
            const step = track.steps.find((s) => trackNameToSlug(s.name) === stepSlug);
            if (step) {
              document.title = `Strudel REPL - ${track.name} (${step.name})`;
            } else {
              document.title = `Strudel REPL - ${track.name} (${track.steps[0].name})`;
            }
          } else {
            document.title = `Strudel REPL - ${track.name} (${track.steps[0].name})`;
          }
        } else {
          document.title = `Strudel REPL - ${track.name}`;
        }

        // Dispatch custom event to update the page content
        window.dispatchEvent(
          new CustomEvent('strudel-navigate-track', {
            detail: { track, url: trackUrl },
          }),
        );
      }

      // Load the track immediately (always needed, even in read-only mode)
      loadTrack(track);
    },
    [
      selectedTrack,
      tracks,
      saveCurrentTrack,
      getTrack,
      getOpenTrackId,
      loadTrack,
      setSelectedStepTrack,
      folders,
      readOnly,
    ],
  );

  const duplicateTrack = useCallback(
    (track: Track) => {
      const trackId = nanoid();

      // Generate a unique name for the duplicate
      const baseName = `${track.name} (copy)`;
      const uniqueName = generateUniqueTrackName(baseName, track.folder, tracks);

      const duplicatedTrack: Track = {
        ...track,
        id: trackId,
        name: uniqueName,
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        folder: track.folder,
        steps: track.steps
          ? track.steps.map((step) => ({
              ...step,
              id: `${trackId}-${step.id}`,
            }))
          : undefined,
      };

      setTracks((prev) => ({ ...prev, [trackId]: duplicatedTrack }));
      toastActions.success(t('files:trackDuplicated'));
    },
    [tracks, setTracks, t],
  );

  const deleteTrack = useCallback(
    (trackId: string) => {
      setTrackToDelete(trackId);
      setShowDeleteModal(true);
    },
    [setTrackToDelete, setShowDeleteModal],
  );

  /**
   * The open track was deleted: opens another one. It stays open until the server has deleted it, so a
   * refusal leaves the editor as it was.
   */
  const leaveDeleted = useCallback(
    async (gone: Set<string>, wasShown: boolean) => {
      const openId = getOpenTrackId ? getOpenTrackId() : selectedTrack;
      if (openId ? !gone.has(openId) : !wasShown) return;
      const next = Object.keys(tracks)
        .filter((id) => !gone.has(id))
        .map((id) => (getTrack ? getTrack(id) : tracks[id]))
        .find((track) => track !== undefined);
      if (next) return handleTrackSelect(next);

      setSelectedTrack(null);
      context.editorRef?.current?.setCode?.('');
      window.history.pushState({}, '', '/repl');
      document.title = 'Strudel REPL';
      setTimeout(() => window.dispatchEvent(new CustomEvent('strudel-all-tracks-deleted')), 100);
    },
    [tracks, selectedTrack, getOpenTrackId, getTrack, handleTrackSelect, setSelectedTrack, context],
  );

  const confirmDelete = useCallback(async () => {
    const track = trackToDeleteId ? tracks[trackToDeleteId] : undefined;
    if (!track || !deleteTrackAPI || isDeletingTrackRef.current) return;
    isDeletingTrackRef.current = true;
    try {
      const url = generateTrackUrlPath(track.name, track.folder, folders);
      const wasShown = selectedTrack === track.id || window.location.pathname === url;
      // If it's refused, deleteTrack has already said why.
      if (await deleteTrackAPI(track.id)) await leaveDeleted(new Set([track.id]), wasShown);
    } finally {
      isDeletingTrackRef.current = false;
    }
  }, [tracks, folders, trackToDeleteId, selectedTrack, isDeletingTrackRef, deleteTrackAPI, leaveDeleted]);

  const cancelCreate = useCallback(() => {
    setIsCreating(false);
    setIsCreatingFolder(false);
    setNewTrackName('');
    setNewFolderName('');
    setNewItemParentPath('');
  }, [setIsCreating, setIsCreatingFolder, setNewTrackName, setNewFolderName, setNewItemParentPath]);

  const cancelCreateStep = useCallback(() => {
    setIsCreatingStep(false);
    setNewStepName('');
    setSelectedStepTrack(null);
  }, [setIsCreatingStep, setNewStepName, setSelectedStepTrack]);

  const handleTrackCreate = useCallback(
    (parentPath?: string) => {
      setNewItemParentPath(parentPath || '');
      setIsCreating(true);
    },
    [setNewItemParentPath, setIsCreating],
  );

  const handleFolderCreate = useCallback(
    (parentPath?: string) => {
      setNewItemParentPath(parentPath || '');
      setIsCreatingFolder(true);
    },
    [setNewItemParentPath, setIsCreatingFolder],
  );

  const handleTrackRename = useCallback(
    (trackId: string) => {
      setRenamingTrack(trackId);
      setRenameValue(tracks[trackId]?.name || '');
    },
    [setRenamingTrack, setRenameValue, tracks],
  );

  const handleFolderRename = useCallback(
    (folderPathOrId: string) => {
      // The tree identifies the folder by path (it shows the input where renamingFolder ===
      // node.path); the folders map is keyed by id, so resolve either.
      setRenamingFolder(folderPathOrId);
      setRenameValue(findFolderByPathOrId(folders, folderPathOrId)?.name || '');
    },
    [setRenamingFolder, setRenameValue, folders],
  );

  const addStep = useCallback(
    (trackId: string) => {
      const track = tracks[trackId];
      if (!track || !track.isMultitrack) return;

      const stepNumber = (track.steps?.length || 0) + 1;
      const newStep: TrackStep = {
        id: `${trackId}-step-${stepNumber}`,
        name: newStepName.trim() || `Step ${stepNumber}`,
        code: '// New step\n',
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
      };

      if (!applyStepChange?.(trackId, (current) => ({ steps: [...(current.steps || []), newStep] }))) return;

      setNewStepName('');
      setIsCreatingStep(false);
      setSelectedStepTrack(null);
      toastActions.success(t('files:stepAdded'));
    },
    [tracks, newStepName, applyStepChange, setNewStepName, setIsCreatingStep, setSelectedStepTrack, t],
  );

  const cancelRename = useCallback(() => {
    setRenamingTrack(null);
    setRenamingFolder(null);
    setRenamingStep(null);
    setRenameValue('');
  }, [setRenamingTrack, setRenamingFolder, setRenamingStep, setRenameValue]);

  /**
   * Persist a track rename or move: apply it optimistically (sidebar, tracks store and the open
   * track's URL — the autosave guard resolves the open track from the URL), send it to
   * /api/tracks/update, and undo it if the server refuses.
   */
  const commitTrackChange = useCallback(
    async (
      trackId: string,
      local: { name?: string; folder?: string },
      server: { name?: string; folder?: string | null },
      successKey: string,
      failKey: string,
    ) => {
      const before = tracks[trackId];
      if (!before) return;
      const previous = { name: before.name, folder: before.folder };
      const next = { ...previous, ...local };

      const oldUrl = typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '';
      const oldActivePattern = getActivePattern();
      const newUrl =
        typeof window !== 'undefined'
          ? followedTrackUrl(window.location, Object.values(tracks), Object.values(folders), trackId, next)
          : null;

      const applyLocally = (values: { name?: string; folder?: string }, url: string | null, pattern: string | null) => {
        setTracks((prev) =>
          prev[trackId]
            ? { ...prev, [trackId]: { ...prev[trackId], ...values, modified: new Date().toISOString() } }
            : prev,
        );
        if (tracksSelectors.getTrack(trackId)) tracksActions.updateTrack(trackId, values);
        if (url) {
          // replaceState: same track, same audio — no navigation, no reload.
          window.history.replaceState(window.history.state, '', url);
          if (pattern !== null) setActivePattern(pattern);
        }
      };

      applyLocally(local, newUrl, newUrl ? newUrl.replace(/^\/repl\//, '') : null);

      let failure: 'duplicate' | 'failed' | null = null;
      try {
        const response = await fetch('/api/tracks/update', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ trackId, updates: server }),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          console.error('FileManager - track update refused:', response.status, data);
          failure = response.status === 409 ? 'duplicate' : 'failed';
        } else {
          // The rename moved the version; if the content is what this tab knows, nothing else did.
          const data = await response.json().catch(() => ({}));
          trackVersions.adoptIfSameContent(trackId, data.track);
        }
      } catch (error: unknown) {
        console.error('FileManager - track update failed:', error);
        failure = 'failed';
      }

      if (!failure) {
        toastActions.success(t(successKey));
        return;
      }
      // Only undo the URL if nothing navigated away from it meanwhile.
      const atNewUrl = newUrl !== null && `${window.location.pathname}${window.location.search}` === newUrl;
      applyLocally(previous, atNewUrl ? oldUrl : null, atNewUrl ? oldActivePattern : null);
      toastActions.error(failure === 'duplicate' ? t('files:errors.trackNameTaken', { name: next.name }) : t(failKey));
    },
    [tracks, folders, setTracks, t],
  );

  const finishRename = useCallback(async () => {
    const trackId = renamingTrack;
    const newName = renameValue.trim();
    const track = trackId ? tracks[trackId] : undefined;
    const closeInput = () => {
      setRenamingTrack(null);
      setRenameValue('');
    };
    if (trackRenameInFlightRef.current) return;
    if (readOnly || !trackId || !track || !newName || track.name === newName) {
      closeInput();
      return;
    }

    // Empty / too long / characters that break URLs, then a sibling with the same name or URL.
    const error = trackNameClashes(newName, track.folder, trackId, Object.values(tracks), Object.values(folders))
      ? t('files:errors.trackNameTaken', { name: newName })
      : validateTrackName(newName, track.folder, tracks, trackId);
    if (error) {
      // Keep the input open so the name can be corrected.
      toastActions.error(error);
      return;
    }

    closeInput();
    trackRenameInFlightRef.current = true;
    try {
      await commitTrackChange(
        trackId,
        { name: newName },
        { name: newName },
        'files:trackRenamed',
        'files:errors.renameFailed',
      );
    } finally {
      trackRenameInFlightRef.current = false;
    }
  }, [readOnly, renamingTrack, renameValue, tracks, folders, setRenamingTrack, setRenameValue, commitTrackChange, t]);

  /**
   * Persist a folder rename or move: apply it optimistically (folders, path-holding tracks, the
   * tracks store and the open track's URL), send it, and undo it if the server refuses.
   */
  const commitFolderPlan = useCallback(
    async (
      plan: FolderRenamePlan,
      updates: { name?: string; parent?: string | null },
      successKey: string,
      failKey: string,
    ) => {
      folderRenameInFlightRef.current = true;

      // The open track's URL carries the folder slug, and the autosave guard resolves the open
      // track from the URL — move the URL along with the folder or autosave silently stops.
      const nextFolders = applyRenameToFolders(folders, plan);
      const nextTracks = applyRenameToTracks(tracks, plan);
      const oldUrl = typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '';
      const oldActivePattern = getActivePattern();
      const newUrl =
        typeof window !== 'undefined'
          ? renamedTrackUrl(window.location, { tracks, folders }, { tracks: nextTracks, folders: nextFolders }, plan)
          : null;

      const applyLocally = (p: FolderRenamePlan, url: string | null, activePattern: string | null) => {
        setFolders((prev) => applyRenameToFolders(prev, p));
        setTracks((prev) => applyRenameToTracks(prev, p));
        syncRenameToTracksStore(p);
        if (url) {
          // replaceState: same track, same audio — no navigation, no reload.
          window.history.replaceState(window.history.state, '', url);
          if (activePattern !== null) setActivePattern(activePattern);
        }
      };

      applyLocally(plan, newUrl, newUrl ? newUrl.replace(/^\/repl\//, '') : null);

      try {
        const saved = updateFolderAPI ? await updateFolderAPI(plan.folderId, updates) : null;
        if (saved && 'rollbackIncomplete' in saved) {
          // The server state is unknown: put the URL back and reload what the server has
          // rather than guessing locally. updateFolder has already shown the toast.
          revertUrl();
          await refreshFromSupabase?.();
          return;
        }
        if (!saved) {
          if (!updateFolderAPI) toastActions.error(t(failKey));
          // Otherwise updateFolder has already reported why.
          revert();
          return;
        }
        toastActions.success(t(successKey));
      } catch (error: unknown) {
        console.error('FileManager - folder update failed:', error);
        toastActions.error(t(failKey));
        revert();
      } finally {
        folderRenameInFlightRef.current = false;
      }

      // Only undo the URL if nothing navigated away from it meanwhile.
      function urlToRestore(): string | null {
        return newUrl !== null && `${window.location.pathname}${window.location.search}` === newUrl ? oldUrl : null;
      }

      function revert() {
        const url = urlToRestore();
        applyLocally(invertFolderRenamePlan(plan), url, url ? oldActivePattern : null);
      }

      function revertUrl() {
        const url = urlToRestore();
        if (!url) return;
        window.history.replaceState(window.history.state, '', url);
        setActivePattern(oldActivePattern);
      }
    },
    [folders, tracks, setFolders, setTracks, updateFolderAPI, refreshFromSupabase, t],
  );

  const finishRenameFolder = useCallback(async () => {
    if (readOnly || !renamingFolder || folderRenameInFlightRef.current) return;

    const closeInput = () => {
      setRenamingFolder(null);
      setRenameValue('');
    };

    const folder = findFolderByPathOrId(folders, renamingFolder);
    const newName = renameValue.trim();
    if (!folder) {
      closeInput();
      toastActions.error(t('files:errors.renameFailed'));
      return;
    }
    if (newName === folder.name) {
      closeInput();
      return;
    }

    const result = planFolderRename(Object.values(folders), folder.id, newName);
    if ('error' in result) {
      // Keep the input open so the name can be corrected.
      toastActions.error(t(FOLDER_RENAME_ERROR_KEYS[result.error], { name: newName }));
      return;
    }
    const plan = result.plan;

    closeInput();
    await commitFolderPlan(plan, { name: plan.newName }, 'files:folderRenamed', 'files:errors.renameFailed');
  }, [readOnly, renamingFolder, renameValue, folders, setRenamingFolder, setRenameValue, commitFolderPlan, t]);

  const handleMoveItem = useCallback(
    async (itemId: string, itemType: 'track' | 'folder', targetId: string) => {
      console.log('handleMoveItem called:', {
        itemId,
        itemType,
        targetId,
        availableFolders: Object.keys(folders),
        foldersData: Object.entries(folders).map(([key, folder]) => ({
          key,
          id: folder.id,
          name: folder.name,
          path: typeof folder.path === 'string' ? folder.path : '[CORRUPTED]',
        })),
      });

      if (itemType === 'track') {
        const originalTrack = tracks[itemId];
        if (!originalTrack) return;

        // The sidebar keeps the folder PATH locally; the database stores the folder id.
        const targetFolder = targetId
          ? folders[targetId] || Object.values(folders).find((f) => f.id === targetId)
          : undefined;
        const targetPath = targetFolder ? targetFolder.path : targetId || undefined;
        if (
          resolveTrackFolder(originalTrack.folder, Object.values(folders)) ===
          resolveTrackFolder(targetPath, Object.values(folders))
        ) {
          return; // dropped where it already is
        }
        if (trackNameClashes(originalTrack.name, targetPath, itemId, Object.values(tracks), Object.values(folders))) {
          toastActions.error(t('files:errors.trackNameTaken', { name: originalTrack.name }));
          return;
        }

        await commitTrackChange(
          itemId,
          { folder: targetPath },
          { folder: targetId || null },
          'files:trackMoved',
          'files:errors.moveFailed',
        );
      } else if (itemType === 'folder') {
        // Handle folder moving
        const originalFolder = folders[itemId];
        if (!originalFolder) {
          console.error('handleMoveItem - Source folder not found:', itemId);
          toastActions.error('Source folder not found');
          return;
        }

        // Prevent moving folder into itself or its descendants
        if (targetId === itemId) {
          console.error('handleMoveItem - Cannot move folder into itself');
          toastActions.error('Cannot move folder into itself');
          return;
        }

        // Check for circular dependency (`parent` may hold an id or, on older rows, a path)
        if (wouldCreateCycle(Object.values(folders), itemId, targetId || null)) {
          console.error('handleMoveItem - Circular dependency detected');
          toastActions.error('Cannot move folder into its own subfolder');
          return;
        }

        // A move rebuilds the folder's path (and its descendants' and path-holding tracks') under
        // the new parent, exactly like a rename; the open track's URL follows it.
        // Dropped back where it already is: nothing to do.
        if (resolveParentId(originalFolder, Object.values(folders)) === (targetId || null)) return;
        if (folderRenameInFlightRef.current) {
          // Another folder rename or move is still saving; say so rather than snap back silently.
          toastActions.error(t('files:errors.moveFailed'));
          return;
        }
        const result = planFolderMove(Object.values(folders), originalFolder.id, targetId || null);
        if ('error' in result) {
          toastActions.error(t(FOLDER_RENAME_ERROR_KEYS[result.error], { name: originalFolder.name }));
          return;
        }
        await commitFolderPlan(
          result.plan,
          { parent: result.plan.parentChange!.newParent },
          'files:folderMoved',
          'files:errors.moveFailed',
        );
      }
      // Implementation complete - removed TODO comment
    },
    [folders, tracks, t, commitFolderPlan, commitTrackChange],
  );

  const convertToMultitrack = useCallback(
    (track: Track) => {
      const updatedTrack: Track = {
        ...track,
        isMultitrack: true,
        steps: [
          {
            id: `${track.id}-step-1`,
            name: 'Step 1',
            code: track.code,
            created: new Date().toISOString(),
            modified: new Date().toISOString(),
          },
        ],
        activeStep: 0,
        modified: new Date().toISOString(),
      };

      const { isMultitrack, steps, activeStep } = updatedTrack;
      if (!applyStepChange?.(track.id, () => ({ isMultitrack, steps, activeStep }))) return;
      toastActions.success(t('files:convertedToMultitrack'));
    },
    [applyStepChange, t],
  );

  const switchToStep = useCallback(
    async (trackId: string, stepIndex: number) => {
      const track = tracks[trackId];
      if (!track || !track.isMultitrack || !track.steps) return;

      console.log('FileManager - switchToStep called for track:', track.name, 'step:', stepIndex);

      // Clicking a step of another track leaves that track's editor text behind: save it first.
      if (selectedTrack && selectedTrack !== trackId) {
        await saveCurrentTrack(false);
      }

      // Text being left goes into its step and reaches the server with the switch, so nothing typed
      // depends on an autosave that the switch would cancel. A step click with nothing typed writes
      // nothing: it isn't a change, so the library's order, `modified` and other tabs stay as they are.
      // A reload finds the step from the URL, and the next real save records it as active.
      const leaving = track.steps[track.activeStep ?? 0];
      const editorText = context.editorRef?.current?.code ?? '';
      const nothingTyped = selectedTrack !== trackId || !editorText.trim() || editorText === leaving?.code;
      const updatedTrack = applyStepChange?.(
        trackId,
        (current) => ({ activeStep: stepIndex, code: current.steps?.[stepIndex]?.code ?? '' }),
        { quiet: nothingTyped },
      );
      if (!updatedTrack) return;

      // Set step selection state when switching to a step
      setSelectedStepTrack(trackId);

      // Load the new step immediately
      console.log('FileManager - loading step code:', updatedTrack.code.substring(0, 50) + '...');
      loadTrack(updatedTrack);

      // Update URL with step information using step name. Autosave finds the open track from the URL,
      // so it has to follow when this step belongs to another track too.
      {
        try {
          console.log('FileManager - updating URL for step:', stepIndex);

          // Generate track URL with step name parameter
          const trackUrl = generateTrackUrlPath(track.name, track.folder, folders);
          const stepName = track.steps[stepIndex].name;
          const stepSlug = trackNameToSlug(stepName);
          let stepUrl = `${trackUrl}?step=${stepSlug}`;

          if (readOnly) {
            // In read-only mode, use admin URL format
            const currentPath = typeof window !== 'undefined' ? window.location.pathname : '';
            const adminMatch = currentPath.match(/^\/([a-f0-9-]{36})\/repl/);

            if (adminMatch) {
              const userId = adminMatch[1];
              stepUrl = stepUrl.replace('/repl/', `/${userId}/repl/`);
              console.log('FileManager - admin view step URL:', stepUrl);

              window.history.replaceState(
                { trackId: track.id, trackName: track.name, step: stepSlug, adminView: true },
                '',
                stepUrl,
              );

              document.title = `Admin View - ${track.name} (${stepName})`;
            }
          } else {
            // Normal mode
            const stepPath = stepUrl.replace('/repl/', '');
            setActivePattern(stepPath);

            window.history.replaceState({ trackId: track.id, trackName: track.name, step: stepSlug }, '', stepUrl);

            document.title = `Strudel REPL - ${track.name} (${stepName})`;
          }

          console.log('FileManager - step URL updated to:', stepUrl);
        } catch (error) {
          console.error('FileManager - Failed to update URL for step:', error);
        }
      }
    },
    [
      tracks,
      selectedTrack,
      saveCurrentTrack,
      applyStepChange,
      context,
      loadTrack,
      setSelectedStepTrack,
      folders,
      readOnly,
    ],
  );

  const startRenameStep = useCallback(
    (trackId: string, stepIndex: number) => {
      const track = tracks[trackId];
      if (!track || !track.isMultitrack || !track.steps) return;

      setRenamingStep({ trackId, stepIndex });
      setRenameValue(track.steps[stepIndex].name);
    },
    [tracks, setRenamingStep, setRenameValue],
  );

  const finishRenameStep = useCallback(() => {
    if (renamingStep && renameValue.trim()) {
      const { trackId, stepIndex } = renamingStep;
      const track = tracks[trackId];
      const step = track?.steps?.[stepIndex];
      const newName = renameValue.trim();

      if (step && step.name !== newName) {
        const renamed = applyStepChange?.(trackId, (current) => ({
          steps: current.steps!.map((other, i) =>
            i === stepIndex ? { ...other, name: newName, modified: new Date().toISOString() } : other,
          ),
        }));
        if (renamed) {
          // The URL names the open step, and a reload has to find it again.
          if (renamed.activeStep === stepIndex && selectedTrack === trackId && typeof window !== 'undefined') {
            const url = `${generateTrackUrlPath(renamed.name, renamed.folder, folders)}?step=${trackNameToSlug(newName)}`;
            window.history.replaceState(window.history.state, '', url);
            if (!readOnly) setActivePattern(url.replace('/repl/', ''));
          }
          toastActions.success(t('files:stepRenamed'));
        }
      }
    }
    setRenamingStep(null);
    setRenameValue('');
  }, [
    renamingStep,
    renameValue,
    tracks,
    applyStepChange,
    selectedTrack,
    folders,
    readOnly,
    setRenamingStep,
    setRenameValue,
    t,
  ]);

  const deleteStep = useCallback(
    (trackId: string, stepIndex: number) => {
      const track = tracks[trackId];
      if (!track || !track.isMultitrack || !track.steps || track.steps.length <= 1) {
        toastActions.error(t('files:cannotDeleteLastStep'));
        return;
      }

      const deletingOpenStep = selectedTrack === trackId && track.activeStep === stepIndex;
      const next = applyStepChange?.(trackId, (current) => {
        const steps = current.steps!.filter((_, index) => index !== stepIndex);
        const active = current.activeStep ?? 0;
        const activeStep = active === stepIndex ? 0 : active > stepIndex ? active - 1 : active;
        return { steps, activeStep, code: steps[activeStep].code };
      });
      if (!next) return;

      // The editor held the step that's gone, and would save its text over the one now active.
      if (deletingOpenStep) {
        setSelectedStepTrack(trackId);
        loadTrack(next);
        if (typeof window !== 'undefined') {
          const stepName = next.steps![next.activeStep ?? 0].name;
          const url = `${generateTrackUrlPath(next.name, next.folder, folders)}?step=${trackNameToSlug(stepName)}`;
          window.history.replaceState(window.history.state, '', url);
          if (!readOnly) setActivePattern(url.replace('/repl/', ''));
        }
      }

      toastActions.success(t('files:stepDeleted'));
    },
    [tracks, selectedTrack, applyStepChange, loadTrack, setSelectedStepTrack, folders, readOnly, t],
  );

  const downloadTrack = useCallback(
    async (track: Track) => {
      if (track.isMultitrack && track.steps) {
        // Download as ZIP for multitrack
        const JSZip = (await import('jszip')).default;
        const zip = new JSZip();

        // Add each step as a separate file
        const stepFiles = stepFileNames(track.steps.map((step) => step.name));
        track.steps.forEach((step, i) => {
          zip.file(stepFiles[i], step.code);
        });

        // Add metadata file
        const metadata = {
          trackName: track.name,
          isMultitrack: true,
          steps: track.steps.map((step) => ({
            name: step.name,
            created: step.created,
            modified: step.modified,
          })),
          created: track.created,
          modified: track.modified,
        };
        zip.file('metadata.json', JSON.stringify(metadata, null, 2));

        const content = await zip.generateAsync({ type: 'blob' });
        const url = URL.createObjectURL(content);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${track.name}.zip`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        toastActions.success(t('files:multitrackDownloaded'));
      } else {
        // Regular single file download
        const blob = new Blob([track.code], { type: 'text/javascript' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${track.name}.js`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        toastActions.success(t('files:trackDownloaded'));
      }
    },
    [t],
  );

  const downloadFolder = useCallback(
    async (folderPath: string) => {
      try {
        const JSZip = (await import('jszip')).default;
        const zip = new JSZip();

        // Get all tracks in this folder and its subfolders, or all tracks if folderPath is empty
        // track.folder holds a folder id on most rows (a raw path on older ones): export by path,
        // or the ZIP gets id-named directories and an import puts the tracks in junk folders.
        const folderList = Object.values(folders);
        const pathOf = (track: Track) => resolveTrackFolder(track.folder, folderList);
        const folderTracks =
          folderPath === ''
            ? Object.values(tracks) // Export all tracks
            : Object.values(tracks).filter(
                (track) => pathOf(track) === folderPath || pathOf(track).startsWith(`${folderPath}/`),
              );

        if (folderTracks.length === 0) {
          toastActions.error(folderPath === '' ? t('files:noTracksToExport') : t('files:emptyFolder'));
          return;
        }

        // Add each track to the ZIP
        folderTracks.forEach((track) => {
          const trackFolderPath = pathOf(track);
          const relativePath =
            folderPath === ''
              ? trackFolderPath // Keep full folder structure for export all
              : trackFolderPath.slice(folderPath.length).replace(/^\//, '');
          const trackPath = relativePath ? `${relativePath}/` : '';

          if (track.isMultitrack && track.steps) {
            // Create multitrack folder
            const multitrackFolder = zip.folder(`${trackPath}${track.name}`);

            // Add each step
            const stepFiles = stepFileNames(track.steps.map((step) => step.name));
            track.steps.forEach((step, i) => {
              multitrackFolder?.file(stepFiles[i], step.code);
            });

            // Add multitrack metadata
            const metadata = {
              name: track.name,
              isMultitrack: true,
              activeStep: track.activeStep || 0,
              created: track.created,
              modified: track.modified,
              steps: track.steps.map((step) => ({
                id: step.id,
                name: step.name,
                created: step.created,
                modified: step.modified,
              })),
            };
            multitrackFolder?.file('metadata.json', JSON.stringify(metadata, null, 2));
          } else {
            // Regular track
            const fileName = `${trackPath}${track.name.replace(/[^a-zA-Z0-9]/g, '_')}.js`;
            zip.file(fileName, track.code);
          }
        });

        // Generate and download ZIP
        const content = await zip.generateAsync({ type: 'blob' });
        const url = URL.createObjectURL(content);
        const a = document.createElement('a');
        a.href = url;
        const folderName = folderPath === '' ? 'strudel-library' : folderPath.split('/').pop() || 'folder';
        a.download = `${folderName}-${new Date().toISOString().split('T')[0]}.zip`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        toastActions.success(folderPath === '' ? t('files:libraryExported') : t('files:folderDownloaded'));
      } catch (error) {
        console.error('Folder download failed:', error);
        toastActions.error('Folder download failed');
      }
    },
    [tracks, folders, t],
  );

  const askAboutFolder = useCallback(
    (folderId: string, tree: FolderTree) => {
      setFolderToDelete(folderId);
      setFolderContents({ folders: tree.folders, tracks: tree.tracks, changed: tree.status === 'changed' });
      setShowDeleteFolderModal(true);
    },
    [setFolderToDelete, setFolderContents, setShowDeleteFolderModal],
  );

  /** Deletes the folder if it holds exactly this. If it doesn't any more, asks again about what it holds. */
  const performFolderDeletion = useCallback(
    async (folderId: string, contents: Pick<FolderTree, 'folders' | 'tracks'>) => {
      if (!deleteFolderTree || isDeletingFolderRef.current.has(folderId)) return;
      isDeletingFolderRef.current.add(folderId);
      try {
        const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);
        const trackIds = ids(contents.tracks);
        const wasShown = selectedTrack !== null && trackIds.includes(selectedTrack);
        const tree = await deleteFolderTree(folderId, { folders: ids(contents.folders), tracks: trackIds });
        // Otherwise deleteFolderTree has already said why.
        if (tree?.status === 'changed') askAboutFolder(folderId, tree);
        if (tree?.status !== 'deleted') return;
        toastActions.success(t('files:folderDeleted'));
        await leaveDeleted(new Set(ids(tree.tracks)), wasShown);
      } finally {
        isDeletingFolderRef.current.delete(folderId);
      }
    },
    [selectedTrack, isDeletingFolderRef, deleteFolderTree, askAboutFolder, leaveDeleted, t],
  );

  const deleteFolder = useCallback(
    async (key: string) => {
      const folderId = findFolderByPathOrId(folders, key)?.id;
      if (!folderId || !deleteFolderTree || isDeletingFolderRef.current.has(folderId)) return;
      // What the server has, not this list: it may have changed in another tab.
      const tree = await deleteFolderTree(folderId);
      if (!tree) return;
      // Only itself: nothing to ask about.
      if (tree.folders.length === 1 && tree.tracks.length === 0) return performFolderDeletion(folderId, tree);
      askAboutFolder(folderId, tree);
    },
    [folders, isDeletingFolderRef, deleteFolderTree, performFolderDeletion, askAboutFolder],
  );

  const confirmFolderDelete = useCallback(() => {
    if (folderToDelete) void performFolderDeletion(folderToDelete, folderContents);
    setShowDeleteFolderModal(false);
  }, [folderToDelete, folderContents, performFolderDeletion, setShowDeleteFolderModal]);

  const deleteAllTracks = useCallback(() => {
    const trackIds = Object.keys(tracks);
    const folderIds = Object.keys(folders);

    if (trackIds.length === 0 && folderIds.length === 0) return;

    // Clear all tracks from localStorage
    if (trackIds.length > 0) {
      localStorage.removeItem('strudel_tracks');
      setTracks({});
    }

    // Clear all folders from localStorage
    if (folderIds.length > 0) {
      localStorage.removeItem('strudel_folders');
      setFolders({});
    }

    // Clear selected track
    setSelectedTrack(null);

    // Clear editor
    if (context.editorRef?.current?.setCode) {
      context.editorRef.current.setCode('');
    }

    // Update success message to reflect both tracks and folders
    const message =
      trackIds.length > 0 && folderIds.length > 0
        ? t('files:allTracksAndFoldersDeleted')
        : trackIds.length > 0
          ? t('files:allTracksDeleted')
          : t('files:allFoldersDeleted');

    toastActions.success(message);

    // Dispatch event for other components
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('strudel-all-tracks-deleted'));
    }, 100);
  }, [tracks, folders, setTracks, setFolders, setSelectedTrack, context, t]);

  return {
    createNewTrack,
    createNewFolder,
    handleTrackSelect,
    duplicateTrack,
    handleDeleteTrack: deleteTrack, // Alias for compatibility
    deleteTrack,
    confirmDelete,
    cancelCreate,
    cancelCreateStep,
    handleTrackCreate,
    handleFolderCreate,
    handleTrackRename,
    handleFolderRename,
    addStep,
    cancelRename,
    finishRename,
    finishRenameFolder,
    handleMoveItem,
    convertToMultitrack,
    switchToStep,
    startRenameStep,
    finishRenameStep,
    deleteStep,
    downloadTrack,
    downloadFolder,
    deleteFolder,
    performFolderDeletion,
    confirmFolderDelete,
    deleteAllTracks,
  };
}
