# Tasks: Track History and Trash

- [x] **Slice 1: database.** Migration, checked on a local Postgres (PGlite), 19 checks.
- [x] **Slice 2: API and client** [Agent: strudel-web-engineer]
  - [x] `supabase_schema.sql` mirrors the migration
  - [x] History and trash routes, with tests (positive and refused)
  - [x] `secureApi` methods, restore serialized with saves
- [x] **Slice 3: interface** [Agent: strudel-web-engineer]
  - [x] History dialog: list, diff, restore
  - [x] Trash dialog: list, restore, delete forever
  - [x] Delete confirmations, 9 locales, compact layout
  - [x] MCP texts
- [x] **Slice 4: verification.** Suites, prod build, browser, review
- [ ] **Slice 5: prod.** Migration (approved), push (approved), prod check
