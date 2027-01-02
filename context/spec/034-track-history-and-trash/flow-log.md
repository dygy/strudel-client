# Flow Log: 034 Track History and Trash

- 2026-12-30: spec written inline. Migration written and run twice (idempotent) on PGlite with stub `auth` and the real `tracks`/`folders` definitions: throttling, RLS for another user and for an assistant's token, restore, name and folder clashes, purge, 30 days, the 100 cap, account deletion. 19/19. Not applied to prod.
- 2026-12-31: slices 2-3 by strudel-web-engineer. Review: 0 blockers, 5 Major, 6 Minor, all accepted. Migration reworked (owner in the trash key, content clock, assistant runs, atomic folder delete), 27/27 on PGlite. Client findings sent back to the same agent.
- 2026-12-31: review findings fixed. Node 24.12 suite 5897/5897, lint, format, typecheck and the prod build pass. The app's routes ran end to end on PGlite with the real migration (7 scenarios), then history restore, delete and trash restore in a browser: restoring while playing kept 196 Hz until Update (131 Hz). Prod schema read: compatible, 86 tracks, 1.6 MB.
