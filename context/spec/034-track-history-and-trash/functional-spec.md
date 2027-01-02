# Functional Specification: Track History and Trash

- **Roadmap Item:** version history of tracks, and a trash for deleted ones. No GitHub issue.
- **Status:** In progress
- **Author:** Claude (for the owner, who asked for "all of it" on 2026-12-30). The numbers below (2 and 5 minutes, 100 versions, 30 days) are Claude's defaults.

## 1. Why

A bad save replaces the old code for good, and a delete can't be undone. So the owner keeps versions as separate tracks ("v006", "v007", "v012"). Assistants can write and delete through MCP too, which makes an undo matter more.

**Success:** any track can be put back to how it was earlier today or last week, and a deleted track can be brought back within 30 days, whoever changed or deleted it.

## 2. What

### 2.1 Versions are kept by themselves
- [ ] When a track's code or steps change, the replaced content is kept if it had stood for 2 minutes, if the last kept version is 5 minutes old, if the writer changes between the user and an assistant, or if a restore replaces it.
- [ ] Renaming and moving keep nothing. Empty content isn't kept.
- [ ] The newest 100 versions of a track are kept.
- [ ] Keeping a version never fails or blocks a save.

### 2.2 History of a track
- [ ] **History** in a track's context menu (sidebar, also on the compact layout) opens the list, newest first, with the time each version was saved.
- [ ] Choosing a version shows its code and what differs from the track now. For a multitrack, each step is shown.
- [ ] **Restore** puts the version back. What it replaces becomes a version too, so a restore can be undone.
- [ ] Unsaved edits are saved before a restore. If the track changed elsewhere meanwhile, nothing is written and the existing conflict message appears.
- [ ] If the track is open, the editor shows the restored code at once. **The music doesn't change until Update.**
- [ ] With no versions yet, the panel says when they appear.

### 2.3 Trash
- [ ] Every deleted track goes to the trash: one track, a folder's tracks, "delete all", an assistant's delete.
- [ ] **Trash** in the file manager lists deleted tracks, newest first, with the date and the days left.
- [ ] **Restore** brings a track back with its history and its place in sets, into its old folder. If the folder is gone it goes to the root; if the name is taken it becomes "name (2)".
- [ ] **Delete forever** (one, or empty the trash) asks first, and says it can't be undone.
- [ ] After 30 days a track is no longer shown or restorable.
- [ ] Deleting a folder deletes it for good, and its tracks go to the trash: all of it or nothing, and only what the dialog showed.
- [ ] If the open track's last edits can't be saved, it isn't deleted.
- [ ] The delete confirmations say the track goes to the trash for 30 days.

### 2.4 Access
- [ ] Only the owner sees versions and trash. An assistant can't delete forever.
- [ ] The admin read-only view shows neither.

## 3. Out of scope
Naming versions, branches, history of folders and sets, history of step deletions beyond the versions above.
