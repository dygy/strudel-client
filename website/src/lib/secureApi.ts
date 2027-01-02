/**
 * Secure API client that uses server-side API routes instead of direct Supabase calls
 * This ensures API keys are never exposed to the frontend
 */

import { ensureValidSession } from './authUtils';
import { loadLibrary } from './loadLibrary';
import { TreeDataTransformer } from './TreeDataTransformer';
import {
  sameContent,
  serverTrackFromRow,
  trackVersions,
  VersionConflictError,
  type ServerTrack,
} from '../repl/trackVersion';

export interface Track {
  id: string;
  name: string;
  code: string;
  created: string;
  modified: string;
  folder: string | null;
  isMultitrack: boolean;
  steps: any[];
  activeStep: number;
  user_id: string;
  /** The row's updated_at: what a save names as the version it read (spec 018). */
  version?: string;
}

export interface Folder {
  id: string;
  name: string;
  path: string;
  parent: string | null;
  created: string;
  user_id: string;
}

export interface User {
  id: string;
  email: string;
  name?: string;
  avatar?: string;
  /** From /api/auth/user (app_metadata.role); for showing the admin link only. */
  isAdmin?: boolean;
  user_metadata?: {
    full_name?: string;
    name?: string;
    given_name?: string;
    family_name?: string;
    avatar_url?: string;
    picture?: string;
    [key: string]: any;
  };
}

/** A kept version of a track, as the history list shows it (spec 034). */
export interface TrackVersionInfo {
  id: number;
  name: string;
  savedAt: string;
  isMultitrack: boolean;
}

export interface TrackVersionContent extends TrackVersionInfo {
  code: string;
  steps: any[];
  activeStep: number;
}

/** A track in the trash. */
export interface DeletedTrack {
  id: string;
  name: string;
  folder: string | null;
  deletedAt: string;
}

/** What a folder holds, itself included, and what became of deleting it. 'changed': nothing was deleted. */
export interface FolderTree {
  status: 'preview' | 'deleted' | 'changed';
  folders: Array<{ id: string; name: string }>;
  tracks: Array<{ id: string; name: string }>;
}

/** A refused request. The message is what callers always got; status and body are for those who ask. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Browsers refuse a keepalive body over 64 KiB, counting other keepalive requests still in flight. */
export const KEEPALIVE_MAX_BYTES = 60 * 1024;

class SecureApiClient {
  private baseUrl: string;

  constructor() {
    this.baseUrl = typeof window !== 'undefined' ? window.location.origin : '';
  }

  private async request(endpoint: string, options: RequestInit = {}) {
    // Ensure we have a valid session before making the request
    const sessionResult = await ensureValidSession();
    if (!sessionResult.success) {
      throw new Error(`Authentication failed: ${sessionResult.error}`);
    }

    // Get the access token from the session to include in headers
    const accessToken = sessionResult.session?.access_token;
    if (!accessToken) {
      throw new Error('No access token found');
    }

    const url = `${this.baseUrl}/api${endpoint}`;

    const response = await fetch(url, {
      ...options,
      credentials: 'include', // Include cookies for authentication
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`, // Include access token in header
        ...options.headers,
      },
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));

      // If it's an auth error, try to refresh session and retry once
      if (response.status === 401 && !options.headers?.['X-Retry-After-Refresh']) {
        console.log('Got 401, attempting session refresh and retry...');

        const retrySessionResult = await ensureValidSession();
        if (retrySessionResult.success && retrySessionResult.session?.access_token) {
          // Wait a moment for cookies to update
          await new Promise((resolve) => setTimeout(resolve, 100));

          // Retry the request once with a flag to prevent infinite loops
          return this.request(endpoint, {
            ...options,
            headers: {
              ...options.headers,
              'X-Retry-After-Refresh': 'true',
            },
          });
        } else {
          console.error('Session refresh failed or no access token after refresh');
          throw new Error('Session refresh failed');
        }
      }

      throw new ApiError(errorData.error || `HTTP ${response.status}`, response.status, errorData);
    }

    return response.json();
  }

  // Authentication
  async getUser(): Promise<{ user: User | null; session: any }> {
    return this.request('/auth/user');
  }

  // Tracks
  async getTracks(): Promise<{ tracks: Track[]; folders: Folder[] }> {
    // Not through /api/tracks/list: see loadLibrary. The same tree that route builds, flattened below,
    // so callers keep getting folder paths.
    const rows = await loadLibrary();
    const hierarchicalData = TreeDataTransformer.transformToTree(rows.tracks as never, rows.folders as never)
      .root as any;

    // Convert hierarchical data to flat format
    if (hierarchicalData && hierarchicalData.id === 'root' && hierarchicalData.children) {
      const tracks: Track[] = [];
      const folders: Folder[] = [];

      const processItems = (items: any[], parentPath: string | null = null) => {
        for (const item of items) {
          if (item.type === 'track') {
            tracks.push({
              ...item,
              folder: parentPath,
            });
          } else if (item.type === 'folder') {
            const folderPath = item.path || item.name;
            folders.push({
              ...item,
              path: folderPath,
              parent: parentPath,
            });

            if (item.children && item.children.length > 0) {
              processItems(item.children, folderPath);
            }
          }
        }
      };

      processItems(hierarchicalData.children);
      return { tracks, folders };
    }

    // Fallback for empty or invalid data
    return { tracks: [], folders: [] };
  }

  async createTrack(data: {
    name: string;
    code?: string;
    folder?: string | null;
    isMultitrack?: boolean;
    steps?: any[];
    activeStep?: number;
  }): Promise<{ track: Track }> {
    return this.request('/tracks/create', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  private sendTrackUpdate(trackId: string, updates: Partial<Track>, expectedVersion?: string) {
    return this.request('/tracks/update', {
      method: 'PUT',
      body: JSON.stringify({ trackId, updates, ...(expectedVersion ? { expectedVersion } : {}) }),
    });
  }

  /**
   * Every save goes through here (spec 018, tech 2.6). It names the version this tab last synced
   * with, so it can't overwrite a change made elsewhere, and moves that baseline to the version the
   * server returns. Raises VersionConflictError when the server holds different content, and an
   * ApiError with status 404 when the track is gone.
   *
   * `force` is for a user's explicit overwrite (import): no version check, and the baseline stays,
   * so an open tab still finds out that its copy is out of date.
   */
  async updateTrack(
    trackId: string,
    updates: Partial<Track>,
    { force = false }: { force?: boolean } = {},
  ): Promise<{ track: Track }> {
    if (force) {
      return trackVersions.serialize(trackId, () => this.sendTrackUpdate(trackId, updates));
    }
    const restoreCount = trackVersions.restoreCount(trackId);
    return trackVersions.serialize(trackId, async () => {
      if (trackVersions.isPaused(trackId)) throw new VersionConflictError(trackId, null);
      // Asked for before a restore that has run since: this text is from before it (spec 034).
      if (trackVersions.restoreCount(trackId) !== restoreCount) {
        throw new VersionConflictError(trackId, trackVersions.get(trackId) ?? null);
      }

      // At most one retry: after a conflict that turned out to change no content.
      for (let attempt = 0; ; attempt++) {
        const baseline = trackVersions.get(trackId);
        try {
          const result = await this.sendTrackUpdate(trackId, updates, baseline?.version);
          const saved = serverTrackFromRow(result.track);
          if (saved) trackVersions.set(trackId, saved);
          else trackVersions.forget(trackId);
          return result;
        } catch (error: unknown) {
          if (!(error instanceof ApiError) || error.status !== 409 || error.data.code !== 'version_conflict') {
            throw error;
          }
          const current = serverTrackFromRow(error.data.current);
          if (!current) throw new VersionConflictError(trackId, null);
          // The server already holds exactly what this save is writing (an earlier attempt landed
          // and its answer was lost): nothing can be overwritten and nothing is left to do.
          const merged = {
            code: updates.code ?? current.code,
            steps: updates.steps ?? current.steps,
            activeStep: updates.activeStep ?? current.activeStep,
          };
          if (sameContent(merged, current)) {
            trackVersions.set(trackId, current);
            return { track: error.data.current as Track };
          }
          // Only the version moved (a folder move or a rename): save again on top of it.
          if (attempt === 0 && baseline && sameContent(baseline, current)) {
            trackVersions.set(trackId, current);
            continue;
          }
          throw new VersionConflictError(trackId, current);
        }
      }
    });
  }

  /**
   * A save for a page that's going away: it starts synchronously, because nothing after the first
   * await is sure to run, and uses `keepalive`, because an ordinary fetch can be cancelled with the
   * page. Sign-in comes from the cookie, since getting a fresh token would need an await. The version
   * check still applies. Returns what happened to the request; anything but 'sent' means the caller's
   * draft is all there is.
   */
  saveOnUnload(
    trackId: string,
    updates: Partial<Track>,
    /** Always called once, if it was sent: with neither field when no useful answer came. */
    onAnswer: (answer: { saved?: Track; conflict?: ServerTrack | null }) => void = () => {},
  ): 'sent' | 'too-large' | 'busy' {
    if (trackVersions.isBusy(trackId) || trackVersions.isPaused(trackId)) return 'busy';
    const expectedVersion = trackVersions.get(trackId)?.version;
    const body = JSON.stringify({ trackId, updates, ...(expectedVersion ? { expectedVersion } : {}) });
    if (new TextEncoder().encode(body).length > KEEPALIVE_MAX_BYTES) return 'too-large';

    void trackVersions
      .serialize(trackId, async () => {
        const response = await fetch(`${this.baseUrl}/api/tracks/update`, {
          method: 'PUT',
          keepalive: true,
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body,
        });
        const data = await response.json().catch(() => ({}));
        // Only reached if the page stayed (a hidden tab), so it has to keep its baseline right.
        if (response.ok) {
          const saved = serverTrackFromRow(data.track);
          if (saved) trackVersions.set(trackId, saved);
          onAnswer({ saved: data.track });
        } else if (response.status === 409 && data.code === 'version_conflict') {
          onAnswer({ conflict: serverTrackFromRow(data.current) });
        } else {
          onAnswer({});
        }
      })
      .catch((error: unknown) => {
        console.warn('SecureApi - save on unload failed:', error);
        onAnswer({});
      });
    return 'sent';
  }

  async deleteTrack(trackId: string): Promise<{ success: boolean }> {
    return trackVersions.serialize(trackId, async () => {
      const result = await this.request('/tracks/delete', {
        method: 'DELETE',
        body: JSON.stringify({ trackId }),
      });
      trackVersions.forget(trackId);
      return result;
    });
  }

  async deleteAllTracks(): Promise<{ success: boolean }> {
    return trackVersions.bulk(() =>
      this.request('/tracks/delete-all', {
        method: 'DELETE',
      }),
    );
  }

  // History and trash (spec 034)
  async getTrackHistory(trackId: string): Promise<{ versions: TrackVersionInfo[] }> {
    return this.request(`/tracks/history/list?trackId=${encodeURIComponent(trackId)}`);
  }

  async getTrackVersion(versionId: number): Promise<{ version: TrackVersionContent }> {
    return this.request(`/tracks/history/get?versionId=${versionId}`);
  }

  /**
   * Puts an older version of a track back. In the same queue as its saves, so it names the version the
   * last of them made, and a save queued behind it is refused instead of undoing it. Raises
   * VersionConflictError when the server holds content this tab hasn't seen; nothing is written then.
   */
  async restoreTrackVersion(trackId: string, versionId: number): Promise<ServerTrack> {
    return trackVersions.serialize(trackId, async () => {
      if (trackVersions.isPaused(trackId)) throw new VersionConflictError(trackId, null);
      for (let attempt = 0; ; attempt++) {
        const baseline = trackVersions.get(trackId);
        // Every loaded track has one. Without it there's no saying what this would replace.
        if (!baseline) throw new Error('No known version of this track');
        try {
          const result = await this.request('/tracks/history/restore', {
            method: 'POST',
            body: JSON.stringify({ trackId, versionId, expectedVersion: baseline.version }),
          });
          const restored = serverTrackFromRow(result.track);
          if (!restored) throw new Error('Unreadable answer to a restore');
          trackVersions.set(trackId, restored);
          trackVersions.contentRestored(trackId);
          return restored;
        } catch (error: unknown) {
          if (!(error instanceof ApiError) || error.status !== 409 || error.data.code !== 'version_conflict') {
            throw error;
          }
          const current = serverTrackFromRow(error.data.current);
          // Only the version moved (a folder move or a rename): restore on top of it, once.
          if (attempt === 0 && current && sameContent(baseline, current)) {
            trackVersions.set(trackId, current);
            continue;
          }
          throw new VersionConflictError(trackId, current);
        }
      }
    });
  }

  async getTrash(): Promise<{ tracks: DeletedTrack[] }> {
    return this.request('/tracks/trash/list');
  }

  async restoreDeletedTrack(trackId: string): Promise<{ track: Track }> {
    return trackVersions.serialize(trackId, () =>
      this.request('/tracks/trash/restore', { method: 'POST', body: JSON.stringify({ trackId }) }),
    );
  }

  /** For good, with its history: one track, or everything in the trash. */
  async purgeTrash(what: { trackId: string } | { all: true }): Promise<{ deleted: number }> {
    return this.request('/tracks/trash/purge', { method: 'DELETE', body: JSON.stringify(what) });
  }

  // Folders
  async getFolders(): Promise<{ folders: Folder[] }> {
    return this.request('/folders/list');
  }

  /**
   * A folder with everything in it. Without `expected` it only says what's inside; with it, deletes if
   * that's still exactly what's there. In bulk: a check of the open track must not take this for news.
   */
  async deleteFolderTree(folderId: string, expected?: { folders: string[]; tracks: string[] }): Promise<FolderTree> {
    const send = () =>
      this.request('/folders/delete-tree', { method: 'POST', body: JSON.stringify({ folderId, expected }) });
    return expected ? trackVersions.bulk(send) : send();
  }

  async deleteAllFolders(): Promise<{ success: boolean }> {
    return this.request('/folders/delete-all', {
      method: 'DELETE',
    });
  }

  // Batch operations
  async batchImportLibrary(data: { tracks: any[]; folders: any[] }): Promise<{
    success: boolean;
    results: {
      tracksCreated: number;
      foldersCreated: number;
      totalCreated: number;
      errors: string[];
    };
  }> {
    return this.request('/library/batch-import', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }
}

// Export singleton instance
export const secureApi = new SecureApiClient();

// Legacy compatibility - create a db-like interface
export const db = {
  tracks: {
    getAll: async () => {
      const result = await secureApi.getTracks();
      // Return both tracks and folders since /tracks/list provides both
      return { data: { tracks: result.tracks, folders: result.folders }, error: null };
    },
    create: async (track: Omit<Track, 'id' | 'created' | 'modified' | 'user_id'>) => {
      try {
        const result = await secureApi.createTrack(track);
        return { data: result.track, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
    update: async (id: string, updates: Partial<Track>, options?: { force?: boolean }) => {
      try {
        const result = await secureApi.updateTrack(id, updates, options);
        return { data: result.track, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
    delete: async (id: string) => {
      try {
        await secureApi.deleteTrack(id);
        return { error: null };
      } catch (error) {
        return { error };
      }
    },
    deleteAll: async () => {
      try {
        await secureApi.deleteAllTracks();
        return { error: null };
      } catch (error) {
        return { error };
      }
    },
  },
  folders: {
    getAll: async () => {
      const result = await secureApi.getFolders();
      return { data: result.folders, error: null };
    },
    deleteAll: async () => {
      try {
        await secureApi.deleteAllFolders();
        return { error: null };
      } catch (error) {
        return { error };
      }
    },
  },
};

// Batch operations helper
export const batch = {
  importLibrary: async (data: { tracks: any[]; folders: any[] }) => {
    try {
      const result = await secureApi.batchImportLibrary(data);
      return { data: result, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },
};
