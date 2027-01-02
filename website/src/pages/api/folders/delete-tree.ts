import type { APIRoute } from 'astro';
import { isAssistantToken } from '../../../lib/adminAuth';
import { getAuthenticatedUser, AuthError } from '../_auth';
import { userClient } from '../_userClient';
import { readJsonObject, invalidDataResponse } from '../../../lib/apiBody';
import { json } from '../tracks/_history';

export const prerender = false;

const isIdList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string' && id !== '');

/**
 * POST /api/folders/delete-tree — a folder with everything in it: the tracks go to the trash, the
 * folders are gone (spec 034). `{ folderId }` only answers what's inside. `{ folderId, expected:
 * { folders, tracks } }` deletes if the contents are exactly those ids, all or nothing.
 * `200 { status: 'preview' | 'deleted' | 'changed', folders: [{ id, name }], tracks: [{ id, name }] }`,
 * where 'changed' deleted nothing; 404 for an unknown folder. Not for assistants, which delete one
 * empty folder at a time through /api/folders/delete.
 */
export const POST: APIRoute = async ({ request }) => {
  try {
    const { accessToken } = await getAuthenticatedUser(request);
    if (isAssistantToken(accessToken)) return json({ error: 'Not available to assistants' }, 403);

    const body = await readJsonObject(request);
    if (!body) return invalidDataResponse();
    const { folderId } = body;
    if (!folderId || typeof folderId !== 'string') return json({ error: 'Folder ID is required' }, 400);

    let expected: { expected_folders?: string[]; expected_tracks?: string[] } = {};
    if ('expected' in body) {
      // A malformed list must not turn into a preview, nor into "delete whatever is there".
      const { folders, tracks } = (body.expected ?? {}) as Record<string, unknown>;
      if (!isIdList(folders) || !folders.length || !isIdList(tracks)) {
        return json({ error: 'expected must list folder and track ids' }, 400);
      }
      expected = { expected_folders: folders, expected_tracks: tracks };
    }

    const { data, error } = await userClient(accessToken).rpc('delete_folder_tree', { root_id: folderId, ...expected });
    if (error || !data) {
      console.error('API /folders/delete-tree - database error:', error);
      return json({ error: 'Failed to delete folder' }, 500);
    }
    if (data.status === 'not_found') return json({ error: 'Folder not found' }, 404);
    return json({ status: data.status, folders: data.folders ?? [], tracks: data.tracks ?? [] }, 200);
  } catch (error: unknown) {
    if (error instanceof AuthError) return json({ error: 'Not authenticated' }, 401);
    console.error('API /folders/delete-tree - unexpected error:', error);
    return json({ error: 'Internal server error' }, 500);
  }
};
