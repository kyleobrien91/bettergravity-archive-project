# Archive Project (BetterGravity Plugin)

Archive and unarchive Antigravity projects cleanly without modifying, moving, or deleting any project folders or files on disk.

## Features

- **Sidebar & Switcher Filtering**: Hides archived projects from the default Projects sidebar and Projects switcher (`Search projects...`), with an `Only Archived` filter to browse and restore archived projects.
- **Snapshot-Preserving Conversation Sync**: Archiving a project snapshots and natively archives its active conversations. Unarchiving restores only that snapshot, leaving older manually archived conversations archived.
- **Auto-Unarchive**: Viewing an archived conversation read-only keeps the project archived; unarchiving a conversation or starting a new conversation inside an archived project automatically restores the project.
- **Recovery Screen**: Manage archived projects from BetterGravity Settings -> **Archived Projects**, including a local-only **Force Remove from Archive List** fallback.

## Local Installation

1. Enable **Developer Mode** in BetterGravity Settings (`Ctrl+Shift+G`).
2. Copy or link the `archive-project/` folder into `%APPDATA%\BetterGravity\plugins\archive-project` (or run `scripts/install-local.ps1` from the repository root).
3. Reload BetterGravity.

## Post-Uninstall Semantics

Disabling or uninstalling the plugin immediately restores all projects in the Projects sidebar. Conversations that were archived natively in Antigravity remain archived until unarchived individually.
