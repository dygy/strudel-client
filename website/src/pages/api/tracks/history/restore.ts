import type { APIRoute } from 'astro';
import { getAuthenticatedUser, AuthError } from '../../_auth';
import { userClient } from '../../_userClient';
import { readJsonObject, invalidDataResponse } from '../../../../lib/apiBody';
import { invalidVersionResponse, isVersionToken, missOnVersion } from '../_version';
import { json, versionIdFrom, versionNotFoundResponse } from '../_history';

export const prerender = false;

/**
 * POST /api/tracks/history/restore — put a kept version's code and steps back into its track. Body:
 * `{ trackId, versionId, expectedVersion }`. The database keeps what this replaces as a version, so a
 * restore can be undone. `200 { success, track }` with the row, as `tracks/update` answers.
 * Nothing is written unless the track is still at `expectedVersion`: 409 `version_conflict` otherwise.
 * 404 `version_not_found` when the version isn't one of this track's, plain 404 when the track is gone.
 */
export const POST: APIRoute = async ({ request }) => {
  try {
    const { user, accessToken } = await getAuthenticatedUser(request);

    const body = await readJsonObject(request);
    if (!body) return invalidDataResponse();
    const { trackId, expectedVersion } = body;
    const versionId = versionIdFrom(body.versionId);
    if (!trackId || typeof trackId !== 'string') return json({ error: 'Track ID is required' }, 400);
    if (versionId === null) return json({ error: 'Version ID is required' }, 400);
    if (!isVersionToken(expectedVersion)) return invalidVersionResponse();

    const supabase = userClient(accessToken);
    // The function below finds the track through the version, so this is what ties it to `trackId`.
    const { data: version, error: versionError } = await supabase
      .from('track_versions')
      .select('id')
      .eq('id', versionId)
      .eq('track_id', trackId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (versionError) {
      console.error('API /tracks/history/restore - failed to find the version:', versionError);
      return json({ error: 'Failed to restore version' }, 500);
    }
    if (!version) return versionNotFoundResponse();

    // One UPDATE in there: the version check and the write can't be separated by another writer.
    const { data, error } = await supabase.rpc('restore_track_version', {
      version_id: versionId,
      expected_version: expectedVersion,
    });
    if (error) {
      console.error('API /tracks/history/restore - database error:', error);
      return json({ error: 'Failed to restore version' }, 500);
    }
    const track = Array.isArray(data) ? data[0] : data;
    if (!track) return missOnVersion(supabase, trackId, user.id);
    return json({ success: true, track }, 200);
  } catch (error: unknown) {
    if (error instanceof AuthError) return json({ error: 'Not authenticated' }, 401);
    console.error('API /tracks/history/restore - unexpected error:', error);
    return json({ error: 'Internal server error' }, 500);
  }
};
