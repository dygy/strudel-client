/**
 * Shared helpers for API route tests (spec 015, tech §2.2).
 *
 * - `supabaseFake`: one shared in-memory Supabase client. Test files wire it in with
 *   `vi.mock('@supabase/supabase-js', ...)` and call `resetSupabaseFake()` in `beforeEach`.
 *   It is a single object on purpose: `batch-import.ts` caches its client at module scope,
 *   so the fake must stay the same instance and only its state is reset.
 * - `useTestEnv()`: placeholder env via `setRuntimeEnv`. Never real keys, never the network.
 * - `apiContext()`: an APIContext-shaped object carrying the token both as a `cookie` header
 *   (batch-import, admin/users) and through `cookies.get` (admin/users).
 */
import { vi } from 'vitest';
import { setRuntimeEnv } from '../../../lib/server-env';

export type Row = Record<string, any>;

export interface FakeUser {
  id: string;
  email?: string | null;
  app_metadata?: Record<string, unknown>;
}

interface FakeState {
  /** token -> user. A token missing from this map is an invalid session. */
  sessions: Map<string, FakeUser>;
  /** table -> rows returned by select (filtered by eq) */
  tables: Record<string, Row[]>;
  /** every insert, in order */
  inserts: Array<{ table: string; rows: Row[] }>;
  /** every update / upsert / delete, in order. Any entry here means an existing row could change. */
  mutations: Array<{
    table: string;
    op: 'update' | 'upsert' | 'delete';
    data?: Row | Row[];
    /** `eq` / `in` filters chained after the mutation call, in order (`in` values are an InList) */
    filters?: Array<[string, unknown]>;
  }>;
  /** Return an error message to make an update on `table` fail (rows stay unchanged). */
  failUpdate?: (table: string, data: Row, filters: Array<[string, unknown]>) => string | null;
  /** auth.admin.listUsers() result */
  authUsers: Row[];
  /** Database functions by name; one not listed answers with an error, like PostgREST. */
  functions: Record<string, (args: Row) => Row[]>;
}

const state: FakeState = {
  sessions: new Map(),
  tables: {},
  inserts: [],
  mutations: [],
  authUsers: [],
  functions: {},
};

/** The value of an `.in(column, values)` filter. */
export class InList {
  constructor(readonly values: unknown[]) {}
}

function queryBuilder(table: string) {
  let rows: Row[] | undefined;
  let filters: Array<[string, unknown]> = [];
  let atLeast: Array<[string, string]> = [];
  let inserted: Row[] | undefined;
  let mutation: FakeState['mutations'][number] | undefined;
  let updateData: Row | undefined;

  const matches = (r: Row) =>
    filters.every(([k, v]) => (v instanceof InList ? v.values.includes(r[k]) : r[k] === v)) &&
    atLeast.every(([k, v]) => r[k] >= v);
  const result = () => {
    if (inserted) return { data: inserted, error: null };
    if (updateData) {
      // Updates apply to the stored rows that match the eq filters, like a real table.
      const failure = state.failUpdate?.(table, updateData, filters) ?? null;
      if (failure) return { data: null, error: { message: failure } };
      const data = updateData;
      const updated: Row[] = [];
      state.tables[table] = (state.tables[table] ?? []).map((r) => {
        if (!matches(r)) return r;
        const next = { ...r, ...data };
        updated.push(next);
        return next;
      });
      updateData = undefined;
      return { data: updated, error: null };
    }
    const base = rows ?? state.tables[table] ?? [];
    return { data: base.filter(matches), error: null };
  };

  const builder: any = {
    select: vi.fn(() => builder),
    eq: vi.fn((col: string, val: unknown) => {
      filters = [...filters, [col, val]];
      if (mutation) mutation.filters = filters;
      return builder;
    }),
    in: vi.fn((col: string, vals: unknown[]) => {
      filters = [...filters, [col, new InList(vals)]];
      if (mutation) mutation.filters = filters;
      return builder;
    }),
    gte: vi.fn((col: string, val: string) => {
      atLeast = [...atLeast, [col, val]];
      return builder;
    }),
    limit: vi.fn(() => builder),
    insert: vi.fn((data: Row | Row[]) => {
      inserted = Array.isArray(data) ? data : [data];
      state.inserts.push({ table, rows: inserted });
      return builder;
    }),
    update: vi.fn((data: Row) => {
      mutation = { table, op: 'update', data, filters: [] };
      updateData = data;
      state.mutations.push(mutation);
      return builder;
    }),
    upsert: vi.fn((data: Row | Row[]) => {
      inserted = Array.isArray(data) ? data : [data];
      state.mutations.push({ table, op: 'upsert', data });
      return builder;
    }),
    delete: vi.fn(() => {
      // Records the eq/in filters chained after it, like update (the rows stay: tests read them).
      mutation = { table, op: 'delete', filters: [] };
      state.mutations.push(mutation);
      return builder;
    }),
    order: vi.fn(() => builder),
    // Resolve to the first matching row, like PostgREST's single object response.
    single: vi.fn(async () => {
      const r = result();
      const rows = Array.isArray(r.data) ? r.data : r.data ? [r.data] : [];
      return r.error ? r : { data: rows[0] ?? null, error: null };
    }),
    maybeSingle: vi.fn(async () => {
      const r = result();
      const rows = Array.isArray(r.data) ? r.data : r.data ? [r.data] : [];
      return r.error ? r : { data: rows[0] ?? null, error: null };
    }),
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject),
  };
  return builder;
}

/** The fake's normal `from`. Tests that override it restore this, not getMockImplementation(). */
export function defaultFrom(table: string) {
  return queryBuilder(table);
}

export const supabaseFake = {
  auth: {
    getUser: vi.fn(async (token: string) => {
      const user = state.sessions.get(token);
      // An unknown token gets what the auth service answers for an expired/invalid JWT: an
      // AuthApiError with a 4xx status (api/_auth.ts maps only 4xx to AuthError -> 401).
      return user
        ? { data: { user }, error: null }
        : {
            data: { user: null },
            error: { name: 'AuthApiError', message: 'invalid JWT', status: 403, code: 'bad_jwt' },
          };
    }),
    admin: {
      listUsers: vi.fn(async () => ({ data: { users: state.authUsers }, error: null })),
    },
  },
  from: vi.fn(defaultFrom),
  rpc: vi.fn(async (name: string, args: Row) =>
    state.functions[name]
      ? { data: state.functions[name](args), error: null }
      : { data: null, error: { code: 'PGRST202', message: `no function ${name}` } },
  ),
};

export const createClientMock = vi.fn((..._args: unknown[]) => supabaseFake);

export const fakeState = state;

export function resetSupabaseFake(): void {
  state.sessions = new Map();
  state.tables = {};
  state.inserts = [];
  state.mutations = [];
  state.authUsers = [];
  state.failUpdate = undefined;
  state.functions = {};
  supabaseFake.rpc.mockClear();
  supabaseFake.auth.getUser.mockClear();
  supabaseFake.auth.admin.listUsers.mockClear();
  // The config runs files with isolate:false, so an override left by one file would leak into
  // the next; always put the normal implementation back.
  supabaseFake.from.mockClear();
  supabaseFake.from.mockImplementation(defaultFrom);
  createClientMock.mockClear();
}

/** Register a valid session token for a user. */
export function signIn(token: string, user: FakeUser): void {
  state.sessions.set(token, user);
}

/** update / upsert / delete calls on `table`. */
export function mutationsOn(table: string) {
  return state.mutations.filter((m) => m.table === table);
}

/** Rows inserted into `table` across all insert calls. */
export function insertedInto(table: string): Row[] {
  return state.inserts.filter((i) => i.table === table).flatMap((i) => i.rows);
}

export function useTestEnv(): void {
  setRuntimeEnv({
    PUBLIC_SUPABASE_URL: 'http://test',
    PUBLIC_SUPABASE_ANON_KEY: 'test-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  });
}

/** Drop the placeholder env so it can't leak into other files under `isolate: false`. */
export function clearTestEnv(): void {
  setRuntimeEnv({});
}

export interface ApiContextOptions {
  url: string;
  method?: string;
  /** access token; omitted means signed out */
  token?: string;
  /** JSON-serialised as the request body */
  body?: unknown;
  /** sent verbatim instead of `body` (e.g. unparseable JSON) */
  rawBody?: string;
}

export function apiContext({ url, method = 'GET', token, body, rawBody }: ApiContextOptions): any {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.cookie = `sb-access-token=${token}`;
  const request = new Request(url, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const jar: Record<string, string> = token ? { 'sb-access-token': token } : {};
  return {
    request,
    url: new URL(url),
    cookies: {
      get: (k: string) => (k in jar ? { value: jar[k] } : undefined),
    },
  };
}
