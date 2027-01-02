# Technical Considerations: Track History and Trash

## Database (done: `supabase/migrations/20261230000000_track_history.sql`)
Triggers on `tracks`, so every writer is covered. Tables `track_versions` and `deleted_tracks`: users may read their own; only SECURITY DEFINER functions write; purging is refused to tokens with `client_id`. RPCs, both returning the `tracks` row or no rows:
- `restore_track_version(version_id bigint, expected_version timestamptz)`: no rows = no such version, or the track moved on.
- `restore_deleted_track(deleted_id text, as_name text)`: no rows = not in the trash. The API picks `as_name` by the app's slug rule.
- `delete_folder_tree(root_id, expected_folders, expected_tracks)`: a folder with everything in it, in one transaction, only if the contents are what the user was shown. Without the expected ids it previews. Until this spec the sidebar removed a folder only locally, and it came back on reload.

`tracks` gets `content_saved_at` and `content_by_assistant`: a rename doesn't reset the 2-minute clock, and a run of assistant writes is throttled so it can't push the user's versions out.

Mirror it in `supabase_schema.sql`. **Prod order: migration first (approved step), then the deploy.** If the tables are missing, the routes answer 500 and the panels show their load error; saving and deleting are unaffected.

## API (`website/src/pages/api/tracks/`)
Follow `api/sets/*` and `tracks/update.ts`: `getAuthenticatedUser` before the body, `userClient(accessToken)`, `readJsonObject`, `isVersionToken` / `missOnVersion`, `user_id` filter as a second guard.
- `GET history/list?trackId=` → `{ versions: [{ id, name, savedAt, isMultitrack }] }`, no code (100 large tracks would be megabytes).
- `GET history/get?versionId=` → `{ version: { id, name, code, steps, isMultitrack, activeStep, savedAt } }`.
- `POST history/restore` `{ trackId, versionId, expectedVersion }` → `{ track }` in the same shape as `update`; 409 `version_conflict` through `missOnVersion`; 404 for an unknown version.
- `GET trash/list` → `{ tracks: [{ id, name, folder, deletedAt }] }`, only the last 30 days.
- `POST /api/folders/delete-tree` `{ folderId, expected? }`: preview, or delete exactly the expected ids; assistants 403. `/api/folders/delete` stays for MCP.
- `POST trash/restore` `{ trackId }` → `{ track }`; 404.
- `DELETE trash/purge` `{ trackId }` or `{ all: true }`; assistants get 403.

## Client
- `secureApi` methods. History restore runs through `trackVersions.serialize` and sets the new version from the answer, like a save.
- Before a restore, flush the pending save of that track with the existing save path. A restore must not race autosave: autosave must not write the old editor text over the restored code. This is the highest-risk part.
- An open track gets the restored content through the same path the conflict dialog uses for "take the server's version" (editor text, steps, baseline; no evaluate).
- A restored deleted track is added to the tracks store as `create` does.
- Diff: a small line diff (LCS) in its own module, bounded for long files. No new dependency.
- Strings in all 9 locales. No evaluate and no sound anywhere.

## MCP
`packages/mcp-worker`: the "no trash" texts now say a deleted track stays in the user's trash for 30 days and that a replaced version is kept. Still "ask the user first". No new tools.
