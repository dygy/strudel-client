import type { APIRoute } from 'astro';
import { getAuthenticatedUser, AuthError } from '../../_auth';
import { userClient } from '../../_userClient';
import { readJsonObject, invalidDataResponse } from '../../../../lib/apiBody';
import { trackNameClashes, type NamedTrack, type PathedFolder } from '../../../../lib/trackRename';
import { json } from '../_history';

export const prerender = false;

/** The track's name, or "name (2)" and so on, in the folder the database will put it in. */
function freeName(
  gone: { name: string; folder: string | null },
  trackId: string,
  tracks: NamedTrack[],
  folders: PathedFolder[],
): string {
  const folder = folders.some((f) => f.id === gone.folder || f.path === gone.folder) ? gone.folder : null;
  let name = gone.name;
  for (let n = 2; trackNameClashes(name, folder, trackId, tracks, folders); n++) name = `${gone.name} (${n})`;
  return name;
}

/**
 * POST /api/tracks/trash/restore — take a track out of the trash, under its old id. Body: `{ trackId }`.
 * It goes to its old folder, or the root if that's gone, as "name (2)" if the name is taken there by
 * the app's rule: two names with one slug share a URL. `200 { success, track }` in the shape `tracks/create` answers, or 404 when it isn't in the user's trash.
 */
export const POST: APIRoute = async ({ request }) => {
  try {
    const { user, accessToken } = await getAuthenticatedUser(request);

    const body = await readJsonObject(request);
    if (!body) return invalidDataResponse();
    const { trackId } = body;
    if (!trackId || typeof trackId !== 'string') return json({ error: 'Track ID is required' }, 400);

    const supabase = userClient(accessToken);
    const [gone, tracks, folders] = await Promise.all([
      supabase.from('deleted_tracks').select('name, folder').eq('id', trackId).eq('user_id', user.id).maybeSingle(),
      supabase.from('tracks').select('id, name, folder').eq('user_id', user.id),
      supabase.from('folders').select('id, name, path').eq('user_id', user.id),
    ]);
    const readError = gone.error ?? tracks.error ?? folders.error;
    if (readError) {
      console.error('API /tracks/trash/restore - database error:', readError);
      return json({ error: 'Failed to restore track' }, 500);
    }
    if (!gone.data) return json({ error: 'Track not found' }, 404);
    const name = freeName(
      gone.data as { name: string; folder: string | null },
      trackId,
      (tracks.data ?? []) as NamedTrack[],
      (folders.data ?? []) as PathedFolder[],
    );

    // The function only looks in the caller's own trash (auth.uid()).
    const { data, error } = await supabase.rpc('restore_deleted_track', { deleted_id: trackId, as_name: name });
    if (error) {
      console.error('API /tracks/trash/restore - database error:', error);
      return json({ error: 'Failed to restore track' }, 500);
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return json({ error: 'Track not found' }, 404);
    return json(
      {
        success: true,
        track: {
          id: row.id,
          name: row.name,
          code: row.code,
          created: row.created,
          modified: row.modified,
          folder: row.folder,
          isMultitrack: row.is_multitrack || false,
          steps: row.steps || [],
          activeStep: row.active_step || 0,
          user_id: row.user_id,
          version: row.updated_at,
        },
      },
      200,
    );
  } catch (error: unknown) {
    if (error instanceof AuthError) return json({ error: 'Not authenticated' }, 401);
    console.error('API /tracks/trash/restore - unexpected error:', error);
    return json({ error: 'Internal server error' }, 500);
  }
};
