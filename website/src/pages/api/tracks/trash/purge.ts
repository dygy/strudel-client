import type { APIRoute } from 'astro';
import { isAssistantToken } from '../../../../lib/adminAuth';
import { getAuthenticatedUser, AuthError } from '../../_auth';
import { userClient } from '../../_userClient';
import { readJsonObject, invalidDataResponse } from '../../../../lib/apiBody';
import { json } from '../_history';

export const prerender = false;

/**
 * DELETE /api/tracks/trash/purge — delete for good, with the track's history. Body: `{ trackId }`, or
 * `{ all: true }` to empty the trash. `200 { success, deleted }`; 404 when that track isn't in the
 * user's trash. Assistants are refused here, and by the table's policy.
 */
export const DELETE: APIRoute = async ({ request }) => {
  try {
    const { user, accessToken } = await getAuthenticatedUser(request);
    if (isAssistantToken(accessToken)) return json({ error: 'Not available to assistants' }, 403);

    const body = await readJsonObject(request);
    if (!body) return invalidDataResponse();
    const { trackId, all } = body;
    const one = typeof trackId === 'string' && trackId !== '';
    // Exactly one of the two: a request that says both, or neither, isn't clear enough to delete on.
    if (one === (all === true) || (trackId !== undefined && !one)) {
      return json({ error: 'Either trackId or all is required' }, 400);
    }

    const purge = userClient(accessToken).from('deleted_tracks').delete().eq('user_id', user.id);
    // `.select()`: RLS refusing a delete is zero rows, not an error, and must not look like success.
    const { data, error } = await (one ? purge.eq('id', trackId) : purge).select('id');
    if (error) {
      console.error('API /tracks/trash/purge - database error:', error);
      return json({ error: 'Failed to delete' }, 500);
    }
    const deleted = data?.length ?? 0;
    if (one && !deleted) return json({ error: 'Track not found' }, 404);
    return json({ success: true, deleted }, 200);
  } catch (error: unknown) {
    if (error instanceof AuthError) return json({ error: 'Not authenticated' }, 401);
    console.error('API /tracks/trash/purge - unexpected error:', error);
    return json({ error: 'Internal server error' }, 500);
  }
};
