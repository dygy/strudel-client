import type { APIRoute } from 'astro';
import { getAuthenticatedUser, AuthError } from '../../_auth';
import { userClient } from '../../_userClient';
import { json, MAX_VERSIONS } from '../_history';

export const prerender = false;

interface VersionRow {
  id: number;
  name: string;
  saved_at: string;
  is_multitrack: boolean | null;
}

/**
 * GET /api/tracks/history/list?trackId= — the kept versions of one of the session user's tracks, newest
 * first: `200 { versions: [{ id, name, savedAt, isMultitrack }] }`. No code: 100 large tracks would be
 * megabytes. Another user's track, or one with no versions, is an empty list.
 */
export const GET: APIRoute = async ({ request }) => {
  try {
    const { user, accessToken } = await getAuthenticatedUser(request);
    const trackId = new URL(request.url).searchParams.get('trackId');
    if (!trackId) return json({ error: 'Track ID is required' }, 400);

    // As the user, so RLS applies; the user_id filter is a second guard.
    const { data, error } = await userClient(accessToken)
      .from('track_versions')
      .select('id, name, saved_at, is_multitrack')
      .eq('track_id', trackId)
      .eq('user_id', user.id)
      .order('id', { ascending: false })
      .limit(MAX_VERSIONS);
    if (error) {
      console.error('API /tracks/history/list - database error:', error);
      return json({ error: 'Failed to load history' }, 500);
    }
    const versions = ((data ?? []) as VersionRow[]).map((row) => ({
      id: row.id,
      name: row.name,
      savedAt: row.saved_at,
      isMultitrack: Boolean(row.is_multitrack),
    }));
    return json({ versions }, 200);
  } catch (error: unknown) {
    if (error instanceof AuthError) return json({ error: 'Not authenticated' }, 401);
    console.error('API /tracks/history/list - unexpected error:', error);
    return json({ error: 'Internal server error' }, 500);
  }
};
