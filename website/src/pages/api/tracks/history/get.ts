import type { APIRoute } from 'astro';
import { getAuthenticatedUser, AuthError } from '../../_auth';
import { userClient } from '../../_userClient';
import { json, versionIdFrom, versionNotFoundResponse } from '../_history';

export const prerender = false;

/**
 * GET /api/tracks/history/get?versionId= — one kept version with its content:
 * `200 { version: { id, name, code, steps, isMultitrack, activeStep, savedAt } }`, or 404 when no such
 * version is the user's.
 */
export const GET: APIRoute = async ({ request }) => {
  try {
    const { user, accessToken } = await getAuthenticatedUser(request);
    const versionId = versionIdFrom(new URL(request.url).searchParams.get('versionId'));
    if (versionId === null) return json({ error: 'Version ID is required' }, 400);

    const { data, error } = await userClient(accessToken)
      .from('track_versions')
      .select('id, name, code, steps, is_multitrack, active_step, saved_at')
      .eq('id', versionId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) {
      console.error('API /tracks/history/get - database error:', error);
      return json({ error: 'Failed to load version' }, 500);
    }
    if (!data) return versionNotFoundResponse();
    return json(
      {
        version: {
          id: data.id,
          name: data.name,
          code: data.code ?? '',
          steps: data.steps ?? [],
          isMultitrack: Boolean(data.is_multitrack),
          activeStep: data.active_step ?? 0,
          savedAt: data.saved_at,
        },
      },
      200,
    );
  } catch (error: unknown) {
    if (error instanceof AuthError) return json({ error: 'Not authenticated' }, 401);
    console.error('API /tracks/history/get - unexpected error:', error);
    return json({ error: 'Internal server error' }, 500);
  }
};
