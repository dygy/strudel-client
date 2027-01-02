/**
 * Helpers shared by `/api/tracks/history/*` and `/api/tracks/trash/*` (spec 034). Not a route: Astro
 * ignores files starting with an underscore.
 */
export const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The database keeps this many versions of a track. */
export const MAX_VERSIONS = 100;

/** Deleted tracks older than this are neither listed nor restorable (`restore_deleted_track` agrees). */
export const trashCutoff = (now = Date.now()) => new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();

/** A version's id (a Postgres identity) from a query string or a JSON body; null for anything else. */
export function versionIdFrom(value: unknown): number | null {
  const id = typeof value === 'string' && /^\d{1,16}$/.test(value) ? Number(value) : value;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

export const versionNotFoundResponse = () => json({ error: 'Version not found', code: 'version_not_found' }, 404);
