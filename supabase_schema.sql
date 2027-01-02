-- Create profiles table
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
    email TEXT,
    full_name TEXT,
    avatar_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    migrated_from_localstorage BOOLEAN DEFAULT FALSE
);

-- Create unified file system nodes table (graph-based)
CREATE TABLE IF NOT EXISTS public.file_system_nodes (
    id TEXT PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('folder', 'track')),
    parent_id TEXT REFERENCES file_system_nodes(id) ON DELETE CASCADE,
    created TEXT NOT NULL,
    modified TEXT NOT NULL,
    
    -- Track-specific fields (NULL for folders)
    code TEXT,
    is_multitrack BOOLEAN DEFAULT FALSE,
    steps JSONB,
    active_step INTEGER DEFAULT 0,
    
    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Enhanced tree_nodes table with optimizations (new scalable system)
CREATE TABLE IF NOT EXISTS public.tree_nodes (
  id TEXT PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('folder', 'track')),
  parent_id TEXT REFERENCES tree_nodes(id) ON DELETE CASCADE,
  created TEXT NOT NULL,
  modified TEXT NOT NULL,
  
  -- Track-specific fields
  code TEXT,
  is_multitrack BOOLEAN DEFAULT FALSE,
  steps JSONB,
  active_step INTEGER DEFAULT 0,
  
  -- Metadata for extensibility
  metadata JSONB DEFAULT '{}',
  
  -- Materialized path for fast queries (optional optimization)
  path_array TEXT[],
  depth INTEGER,
  
  -- Timestamps
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Adjacency list optimization table (for very large trees)
CREATE TABLE IF NOT EXISTS public.tree_relationships (
  ancestor_id TEXT REFERENCES tree_nodes(id) ON DELETE CASCADE,
  descendant_id TEXT REFERENCES tree_nodes(id) ON DELETE CASCADE,
  depth INTEGER NOT NULL,
  PRIMARY KEY (ancestor_id, descendant_id)
);

-- Tree metadata and statistics
CREATE TABLE IF NOT EXISTS public.tree_metadata (
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
  total_nodes INTEGER DEFAULT 0,
  max_depth INTEGER DEFAULT 0,
  last_modified TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  statistics JSONB DEFAULT '{}'
);

-- Legacy tables for backward compatibility during migration
CREATE TABLE IF NOT EXISTS public.tracks (
    id TEXT PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    created TEXT NOT NULL,
    modified TEXT NOT NULL,
    folder TEXT,
    is_multitrack BOOLEAN DEFAULT FALSE,
    steps JSONB,
    active_step INTEGER,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    -- Ensure unique track names within the same folder for the same user
    CONSTRAINT unique_track_name_per_folder UNIQUE (user_id, name, folder)
);

CREATE TABLE IF NOT EXISTS public.folders (
    id TEXT PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    parent TEXT,
    created TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Spec 022: a user's sets (ordered queues of tracks for a live set). Items are a JSONB array.
-- Migration: supabase/migrations/20261113000000_set_lists.sql
CREATE TABLE IF NOT EXISTS public.set_lists (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    name TEXT NOT NULL,
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    CONSTRAINT set_lists_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
    CONSTRAINT set_lists_items_array CHECK (jsonb_typeof(items) = 'array'),
    CONSTRAINT unique_set_name_per_user UNIQUE (user_id, name)
);

-- Enable Row Level Security
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.file_system_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tree_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tree_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tree_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tracks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.set_lists ENABLE ROW LEVEL SECURITY;

-- Create policies for profiles
CREATE POLICY "Users can view own profile" ON public.profiles
    FOR SELECT USING (auth.uid() = id);

CREATE POLICY "Users can update own profile" ON public.profiles
    FOR UPDATE USING (auth.uid() = id);

CREATE POLICY "Users can insert own profile" ON public.profiles
    FOR INSERT WITH CHECK (auth.uid() = id);

-- Create policies for tree_nodes
CREATE POLICY "Users can view own tree nodes" ON public.tree_nodes
    FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own tree nodes" ON public.tree_nodes
    FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own tree nodes" ON public.tree_nodes
    FOR UPDATE USING (auth.uid() = user_id);

CREATE POLICY "Users can delete own tree nodes" ON public.tree_nodes
    FOR DELETE USING (auth.uid() = user_id);

-- Create policies for tree_relationships
CREATE POLICY "Users can view own tree relationships" ON public.tree_relationships
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM tree_nodes 
            WHERE id = ancestor_id AND user_id = auth.uid()
        )
    );

CREATE POLICY "Users can insert own tree relationships" ON public.tree_relationships
    FOR INSERT WITH CHECK (
        EXISTS (
            SELECT 1 FROM tree_nodes 
            WHERE id = ancestor_id AND user_id = auth.uid()
        )
    );

CREATE POLICY "Users can update own tree relationships" ON public.tree_relationships
    FOR UPDATE USING (
        EXISTS (
            SELECT 1 FROM tree_nodes 
            WHERE id = ancestor_id AND user_id = auth.uid()
        )
    );

CREATE POLICY "Users can delete own tree relationships" ON public.tree_relationships
    FOR DELETE USING (
        EXISTS (
            SELECT 1 FROM tree_nodes 
            WHERE id = ancestor_id AND user_id = auth.uid()
        )
    );

-- Create policies for tree_metadata
CREATE POLICY "Users can view own tree metadata" ON public.tree_metadata
    FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own tree metadata" ON public.tree_metadata
    FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own tree metadata" ON public.tree_metadata
    FOR UPDATE USING (auth.uid() = user_id);

CREATE POLICY "Users can delete own tree metadata" ON public.tree_metadata
    FOR DELETE USING (auth.uid() = user_id);

-- Create policies for tracks
CREATE POLICY "Users can view own tracks" ON public.tracks
    FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own tracks" ON public.tracks
    FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own tracks" ON public.tracks
    FOR UPDATE USING (auth.uid() = user_id);

CREATE POLICY "Users can delete own tracks" ON public.tracks
    FOR DELETE USING (auth.uid() = user_id);

-- Create policies for folders
CREATE POLICY "Users can view own folders" ON public.folders
    FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own folders" ON public.folders
    FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own folders" ON public.folders
    FOR UPDATE USING (auth.uid() = user_id);

CREATE POLICY "Users can delete own folders" ON public.folders
    FOR DELETE USING (auth.uid() = user_id);

-- Create policies for set lists (UPDATE also has WITH CHECK: a row can't be handed to another user)
CREATE POLICY "Users can view own set lists" ON public.set_lists
    FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own set lists" ON public.set_lists
    FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own set lists" ON public.set_lists
    FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own set lists" ON public.set_lists
    FOR DELETE USING (auth.uid() = user_id);

-- Indexes for graph operations
CREATE INDEX IF NOT EXISTS idx_nodes_user_id ON public.file_system_nodes(user_id);
CREATE INDEX IF NOT EXISTS idx_nodes_parent_id ON public.file_system_nodes(parent_id);
CREATE INDEX IF NOT EXISTS idx_nodes_type ON public.file_system_nodes(type);
CREATE INDEX IF NOT EXISTS idx_nodes_user_parent ON public.file_system_nodes(user_id, parent_id);

-- Optimized indexes for tree operations
CREATE INDEX IF NOT EXISTS idx_tree_nodes_user_id ON public.tree_nodes(user_id);
CREATE INDEX IF NOT EXISTS idx_tree_nodes_parent_id ON public.tree_nodes(parent_id);
CREATE INDEX IF NOT EXISTS idx_tree_nodes_type ON public.tree_nodes(type);
CREATE INDEX IF NOT EXISTS idx_tree_nodes_user_parent ON public.tree_nodes(user_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_tree_nodes_path_array ON public.tree_nodes USING GIN(path_array);
CREATE INDEX IF NOT EXISTS idx_tree_nodes_depth ON public.tree_nodes(depth);
CREATE INDEX IF NOT EXISTS idx_tree_nodes_name ON public.tree_nodes(name);
CREATE INDEX IF NOT EXISTS idx_tree_nodes_metadata ON public.tree_nodes USING GIN(metadata);

CREATE INDEX IF NOT EXISTS idx_tree_rel_ancestor ON public.tree_relationships(ancestor_id);
CREATE INDEX IF NOT EXISTS idx_tree_rel_descendant ON public.tree_relationships(descendant_id);
CREATE INDEX IF NOT EXISTS idx_tree_rel_depth ON public.tree_relationships(depth);

-- Legacy indexes for backward compatibility
CREATE INDEX IF NOT EXISTS tracks_user_id_idx ON public.tracks(user_id);
CREATE INDEX IF NOT EXISTS tracks_modified_idx ON public.tracks(modified DESC);
CREATE INDEX IF NOT EXISTS tracks_folder_idx ON public.tracks(folder);
CREATE INDEX IF NOT EXISTS folders_user_id_idx ON public.folders(user_id);
CREATE INDEX IF NOT EXISTS folders_parent_idx ON public.folders(parent);
CREATE INDEX IF NOT EXISTS set_lists_user_updated_idx ON public.set_lists(user_id, updated_at DESC);

-- Function to handle user profile creation
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO public.profiles (id, email, full_name, avatar_url, migrated_from_localstorage)
    VALUES (
        NEW.id,
        NEW.email,
        NEW.raw_user_meta_data->>'full_name',
        NEW.raw_user_meta_data->>'avatar_url',
        FALSE
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Trigger to automatically create profile on user signup
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Function to update updated_at timestamp
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Triggers to update updated_at timestamp
CREATE TRIGGER update_profiles_updated_at
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_tracks_updated_at
    BEFORE UPDATE ON public.tracks
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_folders_updated_at
    BEFORE UPDATE ON public.folders
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE TRIGGER update_set_lists_updated_at
    BEFORE UPDATE ON public.set_lists
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Grant necessary permissions
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT ALL ON public.profiles TO authenticated;
GRANT ALL ON public.tracks TO authenticated;
GRANT ALL ON public.folders TO authenticated;
GRANT ALL ON public.set_lists TO authenticated;
GRANT ALL ON public.file_system_nodes TO authenticated;
GRANT ALL ON public.tree_nodes TO authenticated;
GRANT ALL ON public.tree_relationships TO authenticated;
GRANT ALL ON public.tree_metadata TO authenticated;

-- Spec 034: track history and trash. Triggers on `tracks` do the keeping, so every writer is covered.
-- Migration: supabase/migrations/20261230000000_track_history.sql (this is a copy: change both).

-- ---------------------------------------------------------------- tables

-- When, and by whom, the content (not the name or the folder) was last written. NULL: before this
-- migration. Set by a trigger below; the default is a separate step so existing rows stay NULL.
ALTER TABLE public.tracks ADD COLUMN IF NOT EXISTS content_saved_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.tracks ALTER COLUMN content_saved_at SET DEFAULT NOW();
ALTER TABLE public.tracks ADD COLUMN IF NOT EXISTS content_by_assistant BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.track_versions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    -- No foreign key: the versions of a deleted track stay for as long as it is in the trash.
    track_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    steps JSONB,
    is_multitrack BOOLEAN DEFAULT FALSE,
    active_step INTEGER,
    saved_at TIMESTAMP WITH TIME ZONE NOT NULL, -- when this content was saved, not when it was replaced
    replaced_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS track_versions_track_idx ON public.track_versions(track_id, id DESC);
CREATE INDEX IF NOT EXISTS track_versions_user_idx ON public.track_versions(user_id);

CREATE TABLE IF NOT EXISTS public.deleted_tracks (
    id TEXT NOT NULL, -- the track's own id: a restored track keeps it, so sets still find it
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    created TEXT NOT NULL,
    modified TEXT NOT NULL,
    folder TEXT,
    is_multitrack BOOLEAN DEFAULT FALSE,
    steps JSONB,
    active_step INTEGER,
    created_at TIMESTAMP WITH TIME ZONE,
    deleted_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, id) -- never the id alone: one user's delete must not touch another's row
);
CREATE INDEX IF NOT EXISTS deleted_tracks_user_idx ON public.deleted_tracks(user_id, deleted_at DESC);

-- ---------------------------------------------------------------- access: read your own; only the
-- functions below write. An assistant's token (it carries client_id) can't delete for good.

ALTER TABLE public.track_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deleted_tracks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own track versions" ON public.track_versions;
CREATE POLICY "Users can view own track versions" ON public.track_versions
    FOR SELECT USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can view own deleted tracks" ON public.deleted_tracks;
CREATE POLICY "Users can view own deleted tracks" ON public.deleted_tracks
    FOR SELECT USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can purge own deleted tracks" ON public.deleted_tracks;
CREATE POLICY "Users can purge own deleted tracks" ON public.deleted_tracks
    FOR DELETE USING ((SELECT auth.uid()) = user_id AND (SELECT auth.jwt()) ->> 'client_id' IS NULL);

REVOKE ALL ON public.track_versions, public.deleted_tracks FROM anon, authenticated;
GRANT SELECT ON public.track_versions TO authenticated;
GRANT SELECT, DELETE ON public.deleted_tracks TO authenticated;
GRANT ALL ON public.track_versions, public.deleted_tracks TO service_role;

-- ---------------------------------------------------------------- history

-- Autosave writes every few seconds, so not every save is kept. The replaced content is, when:
--   * it had stood for 2 minutes (what was there before this round of edits), or
--   * the last kept version is 5 minutes old (a long round of edits), or
--   * the writer changes between the user and an assistant (a run of assistant writes is throttled
--     like any other, so it can't push the user's own versions out), or
--   * a restore replaces it.
CREATE OR REPLACE FUNCTION public.written_by_assistant()
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'client_id', '') <> '';
$$;

CREATE OR REPLACE FUNCTION public.stamp_track_content()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.content_by_assistant := public.written_by_assistant();
    ELSIF OLD.code IS DISTINCT FROM NEW.code OR OLD.steps IS DISTINCT FROM NEW.steps
          OR OLD.is_multitrack IS DISTINCT FROM NEW.is_multitrack THEN
        NEW.content_saved_at := NOW();
        NEW.content_by_assistant := public.written_by_assistant();
    ELSE
        -- A rename or a move: the content is as old as it was.
        NEW.content_saved_at := COALESCE(OLD.content_saved_at, OLD.updated_at);
        NEW.content_by_assistant := OLD.content_by_assistant;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stamp_track_content ON public.tracks;
CREATE TRIGGER stamp_track_content
    BEFORE INSERT OR UPDATE ON public.tracks
    FOR EACH ROW EXECUTE FUNCTION public.stamp_track_content();

CREATE OR REPLACE FUNCTION public.keep_track_version()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    last_kept TIMESTAMP WITH TIME ZONE;
    stood_since TIMESTAMP WITH TIME ZONE := COALESCE(OLD.content_saved_at, OLD.updated_at, NOW());
    forced BOOLEAN;
BEGIN
    IF btrim(OLD.code) = '' AND COALESCE(OLD.steps, '[]'::jsonb) = '[]'::jsonb THEN
        RETURN NULL;
    END IF;
    forced := COALESCE(current_setting('app.keep_track_version', true), '') = 'on'
        OR OLD.content_by_assistant IS DISTINCT FROM NEW.content_by_assistant;
    IF NOT forced AND stood_since > NOW() - INTERVAL '2 minutes' THEN
        SELECT v.replaced_at INTO last_kept FROM public.track_versions v
            WHERE v.user_id = OLD.user_id AND v.track_id = OLD.id ORDER BY v.id DESC LIMIT 1;
        IF COALESCE(last_kept, OLD.created_at) > NOW() - INTERVAL '5 minutes' THEN
            RETURN NULL;
        END IF;
    END IF;

    INSERT INTO public.track_versions (user_id, track_id, name, code, steps, is_multitrack, active_step, saved_at)
    VALUES (OLD.user_id, OLD.id, OLD.name, OLD.code, OLD.steps, OLD.is_multitrack, OLD.active_step,
            stood_since);

    -- The newest 100 per track.
    DELETE FROM public.track_versions v WHERE v.user_id = OLD.user_id AND v.track_id = OLD.id AND v.id <= (
        SELECT o.id FROM public.track_versions o WHERE o.user_id = OLD.user_id AND o.track_id = OLD.id
        ORDER BY o.id DESC OFFSET 100 LIMIT 1);
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    -- History must never cost a save.
    RAISE WARNING 'keep_track_version(%): %', OLD.id, SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS keep_track_version ON public.tracks;
CREATE TRIGGER keep_track_version
    AFTER UPDATE ON public.tracks
    FOR EACH ROW
    WHEN (OLD.code IS DISTINCT FROM NEW.code OR OLD.steps IS DISTINCT FROM NEW.steps
          OR OLD.is_multitrack IS DISTINCT FROM NEW.is_multitrack)
    EXECUTE FUNCTION public.keep_track_version();

-- ---------------------------------------------------------------- trash

-- No exception handler here: a track that can't be put in the trash is not deleted either.
CREATE OR REPLACE FUNCTION public.trash_deleted_track()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    -- The account itself is being deleted (tracks go with it by cascade): keep nothing.
    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.user_id) THEN
        RETURN NULL;
    END IF;
    INSERT INTO public.deleted_tracks AS d (id, user_id, name, code, created, modified, folder, is_multitrack,
                                            steps, active_step, created_at)
    VALUES (OLD.id, OLD.user_id, OLD.name, OLD.code, OLD.created, OLD.modified, OLD.folder, OLD.is_multitrack,
            OLD.steps, OLD.active_step, OLD.created_at)
    ON CONFLICT (user_id, id) DO UPDATE SET
        name = EXCLUDED.name, code = EXCLUDED.code, created = EXCLUDED.created,
        modified = EXCLUDED.modified, folder = EXCLUDED.folder, is_multitrack = EXCLUDED.is_multitrack,
        steps = EXCLUDED.steps, active_step = EXCLUDED.active_step, created_at = EXCLUDED.created_at,
        deleted_at = NOW();
    -- Nothing runs on a timer: each delete clears what has been in this user's trash for 30 days.
    DELETE FROM public.deleted_tracks d
        WHERE d.user_id = OLD.user_id AND d.deleted_at < NOW() - INTERVAL '30 days';
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trash_deleted_track ON public.tracks;
CREATE TRIGGER trash_deleted_track
    AFTER DELETE ON public.tracks
    FOR EACH ROW EXECUTE FUNCTION public.trash_deleted_track();

-- A track gone for good takes its versions along; a restored one (its row is back) keeps them.
CREATE OR REPLACE FUNCTION public.drop_versions_with_trash()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    DELETE FROM public.track_versions v WHERE v.track_id = OLD.id AND v.user_id = OLD.user_id
        AND NOT EXISTS (SELECT 1 FROM public.tracks t WHERE t.id = OLD.id AND t.user_id = OLD.user_id);
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS drop_versions_with_trash ON public.deleted_tracks;
CREATE TRIGGER drop_versions_with_trash
    AFTER DELETE ON public.deleted_tracks
    FOR EACH ROW EXECUTE FUNCTION public.drop_versions_with_trash();

-- ---------------------------------------------------------------- restore

-- Puts a version's content back; what it replaces is kept as a version first. No rows: no such
-- version, or the track is no longer at `expected_version` (its updated_at).
CREATE OR REPLACE FUNCTION public.restore_track_version(version_id BIGINT, expected_version TIMESTAMP WITH TIME ZONE)
RETURNS SETOF public.tracks LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    PERFORM set_config('app.keep_track_version', 'on', true);
    RETURN QUERY UPDATE public.tracks t SET
        code = v.code, steps = v.steps, is_multitrack = v.is_multitrack, active_step = v.active_step,
        modified = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        FROM public.track_versions v
        WHERE v.id = version_id AND v.user_id = (SELECT auth.uid())
          AND t.id = v.track_id AND t.user_id = v.user_id AND t.updated_at = expected_version
        RETURNING t.*;
    PERFORM set_config('app.keep_track_version', '', true);
END;
$$;

-- Takes a track out of the trash under its old id. Its folder may be gone (then: the root), and its
-- name taken (then: "name (2)"). `as_name`: a name the caller found free by the app's rules (by slug,
-- ignoring case); it is still checked here for an exact clash.
CREATE OR REPLACE FUNCTION public.restore_deleted_track(deleted_id TEXT, as_name TEXT DEFAULT NULL)
RETURNS SETOF public.tracks LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    gone public.deleted_tracks;
    target TEXT;
    free_name TEXT;
    n INTEGER := 1;
BEGIN
    SELECT * INTO gone FROM public.deleted_tracks d
        WHERE d.id = deleted_id AND d.user_id = (SELECT auth.uid())
          AND d.deleted_at >= NOW() - INTERVAL '30 days'
        FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;

    SELECT gone.folder INTO target WHERE EXISTS (
        SELECT 1 FROM public.folders f WHERE f.user_id = gone.user_id AND gone.folder IN (f.id, f.path));
    gone.name := COALESCE(NULLIF(btrim(as_name), ''), gone.name);
    free_name := gone.name;
    WHILE EXISTS (SELECT 1 FROM public.tracks t WHERE t.user_id = gone.user_id AND t.name = free_name
                  AND t.folder IS NOT DISTINCT FROM target) LOOP
        n := n + 1;
        free_name := gone.name || ' (' || n || ')';
    END LOOP;

    RETURN QUERY INSERT INTO public.tracks AS t (id, user_id, name, code, created, modified, folder, is_multitrack,
                                                 steps, active_step, created_at)
        VALUES (gone.id, gone.user_id, free_name, gone.code, gone.created, gone.modified, target, gone.is_multitrack,
                gone.steps, gone.active_step, COALESCE(gone.created_at, NOW()))
        RETURNING t.*;
    DELETE FROM public.deleted_tracks d WHERE d.id = gone.id AND d.user_id = gone.user_id;
END;
$$;

-- ---------------------------------------------------------------- folders

-- Deletes a folder with everything in it, all or nothing: the tracks go to the trash, the folders don't.
-- Call it without the expected ids to see what's inside. It deletes only if the contents are exactly
-- what the user was shown, else it answers 'changed' with the contents as they are now.
-- Runs as the caller, so RLS applies. `tracks.folder` and `folders.parent` hold an id or, on older
-- rows, a path.
CREATE OR REPLACE FUNCTION public.delete_folder_tree(
    root_id TEXT, expected_folders TEXT[] DEFAULT NULL, expected_tracks TEXT[] DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    me UUID := (SELECT auth.uid());
    folder_ids TEXT[];
    track_ids TEXT[];
    contents JSONB;
BEGIN
    IF public.written_by_assistant() THEN
        RAISE EXCEPTION 'not available to assistants' USING ERRCODE = '42501';
    END IF;
    IF expected_folders IS NOT NULL THEN
        -- Nothing may move in or out between the comparison and the delete.
        LOCK TABLE public.folders, public.tracks IN SHARE ROW EXCLUSIVE MODE;
    END IF;

    WITH RECURSIVE tree AS (
        SELECT f.id, f.path FROM public.folders f WHERE f.user_id = me AND f.id = root_id
        UNION
        SELECT f.id, f.path FROM public.folders f JOIN tree ON f.id <> tree.id
            AND (f.parent IN (tree.id, tree.path) OR starts_with(f.path, tree.path || '/'))
        WHERE f.user_id = me
    ) SELECT array_agg(tree.id) INTO folder_ids FROM tree;
    IF folder_ids IS NULL THEN
        RETURN jsonb_build_object('status', 'not_found');
    END IF;
    SELECT COALESCE(array_agg(t.id), '{}') INTO track_ids FROM public.tracks t
        WHERE t.user_id = me AND t.folder IN (
            SELECT unnest(ARRAY[f.id, f.path]) FROM public.folders f WHERE f.user_id = me AND f.id = ANY (folder_ids));

    contents := jsonb_build_object(
        'folders', (SELECT jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name) ORDER BY f.path)
                    FROM public.folders f WHERE f.user_id = me AND f.id = ANY (folder_ids)),
        'tracks', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.name), '[]'::jsonb)
                   FROM public.tracks t WHERE t.user_id = me AND t.id = ANY (track_ids)));

    IF expected_folders IS NULL THEN
        RETURN contents || '{"status": "preview"}';
    END IF;
    IF NOT (folder_ids @> expected_folders AND folder_ids <@ expected_folders
            AND track_ids @> COALESCE(expected_tracks, '{}') AND track_ids <@ COALESCE(expected_tracks, '{}')) THEN
        RETURN contents || '{"status": "changed"}';
    END IF;

    DELETE FROM public.tracks t WHERE t.user_id = me AND t.id = ANY (track_ids);
    DELETE FROM public.folders f WHERE f.user_id = me AND f.id = ANY (folder_ids);
    RETURN contents || '{"status": "deleted"}';
END;
$$;

REVOKE ALL ON FUNCTION public.keep_track_version(), public.stamp_track_content(), public.trash_deleted_track(),
    public.drop_versions_with_trash()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_track_version(BIGINT, TIMESTAMP WITH TIME ZONE), public.restore_deleted_track(TEXT, TEXT),
    public.delete_folder_tree(TEXT, TEXT[], TEXT[])
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_track_version(BIGINT, TIMESTAMP WITH TIME ZONE), public.restore_deleted_track(TEXT, TEXT),
    public.delete_folder_tree(TEXT, TEXT[], TEXT[])
    TO authenticated;
