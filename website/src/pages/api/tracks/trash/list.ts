import type { APIRoute } from 'astro';
import { getAuthenticatedUser, AuthError } from '../../_auth';
import { userClient } from '../../_userClient';
import { json, trashCutoff } from '../_history';

export const prerender = false;

interface DeletedRow {
  id: string;
  name: string;
  folder: string | null;
  deleted_at: string;
}

/**
 * GET /api/tracks/trash/list — the session user's tracks deleted in the last 30 days, newest first:
 * `200 { tracks: [{ id, name, folder, deletedAt }] }`.
 */
export const GET: APIRoute = async ({ request }) => {
  try {
    const { user, accessToken } = await getAuthenticatedUser(request);
    const { data, error } = await userClient(accessToken)
      .from('deleted_tracks')
      .select('id, name, folder, deleted_at')
      .eq('user_id', user.id)
      .gte('deleted_at', trashCutoff())
      .order('deleted_at', { ascending: false });
    if (error) {
      console.error('API /tracks/trash/list - database error:', error);
      return json({ error: 'Failed to load trash' }, 500);
    }
    const tracks = ((data ?? []) as DeletedRow[]).map((row) => ({
      id: row.id,
      name: row.name,
      folder: row.folder,
      deletedAt: row.deleted_at,
    }));
    return json({ tracks }, 200);
  } catch (error: unknown) {
    if (error instanceof AuthError) return json({ error: 'Not authenticated' }, 401);
    console.error('API /tracks/trash/list - unexpected error:', error);
    return json({ error: 'Internal server error' }, 500);
  }
};
