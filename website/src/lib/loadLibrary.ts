/**
 * The signed-in user's whole library, read by the browser straight from Supabase (RLS: own rows only).
 * It doesn't go through the Worker: a library can be many megabytes of code, and parsing and writing
 * that out again is over the Worker's CPU limit (Cloudflare error 1102, a 503 on every page load).
 */
import { supabase } from './supabase';
import { ensureValidSession } from './authUtils';
import type { Folder, Track } from './secureApi';

/** The browser has no session, though the page's cookie was still good. Only signing in helps. */
export class NoSessionError extends Error {}

const TRACK_COLUMNS =
  'id, name, code, created, modified, folder, is_multitrack, steps, active_step, user_id, updated_at';
const FOLDER_COLUMNS = 'id, name, path, parent, created, user_id';

async function currentUserId(): Promise<string> {
  const session = await ensureValidSession();
  if (session.noSession) throw new NoSessionError('No active session');
  const id = session.session?.user?.id;
  if (!session.success || !id) throw new Error(`Authentication failed: ${session.error ?? 'no user'}`);
  return id;
}

/** Every row, or an error: never a partial answer, which would look like deleted tracks. */
async function allRows(
  table: 'tracks' | 'folders',
  columns: string,
  userId: string,
  order: { column: string; ascending: boolean },
): Promise<any[]> {
  const rows: any[] = [];
  for (;;) {
    // The server cuts an answer at its row limit without saying so; the count tells.
    const { data, error, count } = await supabase
      .from(table)
      .select(columns, { count: 'exact' })
      .eq('user_id', userId)
      .order(order.column, { ascending: order.ascending })
      .order('id')
      .range(rows.length, rows.length + 999);
    if (error) throw new Error(`Failed to load the library: ${error.message}`);
    rows.push(...(data ?? []));
    if (count == null || rows.length >= count) return rows;
    if (!data?.length) throw new Error(`Failed to load the library: ${rows.length} of ${count} ${table}`);
  }
}

export async function loadLibrary(): Promise<{ tracks: Track[]; folders: Folder[] }> {
  const userId = await currentUserId();
  const [tracks, folders] = await Promise.all([
    allRows('tracks', TRACK_COLUMNS, userId, { column: 'modified', ascending: false }),
    allRows('folders', FOLDER_COLUMNS, userId, { column: 'created', ascending: true }),
  ]);
  // Signed out or switched accounts meanwhile (another tab): RLS answers that with no rows, not an error.
  if ((await currentUserId()) !== userId) throw new Error('The account changed while the library was loading');
  return {
    tracks: tracks.map((row) => ({
      id: row.id,
      name: row.name,
      code: row.code || '',
      created: row.created,
      modified: row.modified,
      folder: row.folder ?? null,
      isMultitrack: row.is_multitrack || false,
      steps: row.steps || [],
      activeStep: row.active_step || 0,
      user_id: row.user_id,
      version: row.updated_at,
    })),
    folders: folders.map((row) => ({ ...row, parent: row.parent ?? null })) as Folder[],
  };
}
