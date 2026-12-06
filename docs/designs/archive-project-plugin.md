# BetterGravity Archive Project Plugin

*   **Author**: Kyle OBrien
*   **Status**: Proposed
*   **Date**: 2026-12-03

--------------------------------------------------------------------------------

## Overview

Google Antigravity lets users archive and filter individual conversations, but only lets users delete projects. This design specifies a standalone BetterGravity plugin that adds project archiving and unarchiving without modifying BetterGravity core or touching project folders or files on disk.

When a user archives a project, the plugin hides the project from the sidebar and default project search, archives the project's currently active conversations using Antigravity's native conversation-archive mechanism, and stores a snapshot of which conversations were archived with that project in plugin storage. Users view and restore archived projects through a Projects filter matching Antigravity's existing Conversations filter behavior (`Only Archived`). Unarchiving a project—either directly or by unarchiving or creating a conversation inside it—restores only the conversations snapshotted at project-archive time, leaving previously manually archived conversations archived.

## The Problem

Over time, active Antigravity users accumulate finished, paused, or seasonal projects in the Projects sidebar and project search list. Today, Antigravity forces a binary choice:

1.  **Keep inactive projects visible indefinitely**, cluttering the sidebar and default project search alongside active work.
2.  **Delete the project**, losing the project grouping and requiring manual reconstruction if the user returns to that work.

Antigravity already solves this problem for individual conversations through a native `archived` flag and an `Only Archived` filter. Projects lack an equivalent control. Because users may pause a project for weeks or months and later resume it, they need a reversible way to move a project—and its active conversations—out of view without risking files on disk or re-opening older conversations they had already archived manually.

To ship in the BetterGravity Community Catalogue, the plugin must run inside BetterGravity's renderer runtime with zero edits to BetterGravity's core codebase. It must also detect host UI drift and fail open if an upstream Antigravity update changes renderer contracts.

## Goals

*   **Standalone BetterGravity distribution**: Ship as a plain JavaScript plugin (`plugin.json`, `index.js`, `styles/archive-project.css`, `README.md`) with zero edits to BetterGravity core and eligibility for the BetterGravity Community Catalogue.
*   **Zero filesystem impact**: Archiving, viewing, or unarchiving a project never modifies, moves, zips, or deletes any project directory or file on disk.
*   **Canonical project-level archiving**: Archive and unarchive real projects by canonical `projectId` stored in versioned plugin storage, while structurally preventing non-project buckets (such as `Outside of Project`) from being archived.
*   **Native UX and filter parity**: Hide archived projects from the sidebar and default project search, and expose a Projects filter matching the existing Conversations filter (`Only Archived`).
*   **Snapshot-preserving conversation coupling**: Archiving a project snapshots and natively archives its currently active conversations (stopping any running tasks via Antigravity's native cascade-stop mechanism). Unarchiving the project restores only that snapshot, preserving any conversations that were already individually archived prior to project archival.
*   **Compensating rollback and crash recovery**: Mid-batch failures roll back conversations already mutated in that operation immediately, backed by an intent journal in plugin storage so interrupted operations recover on next startup.
*   **Antigravity-aligned auto-unarchive**: Viewing an archived conversation read-only leaves its project archived; any action Antigravity treats as unarchiving a conversation inside an archived project (or starting a new conversation in that project) automatically unarchives the entire project and notifies the user.
*   **Safe degradation and recovery**: Detect host-contract drift on startup and when opening the Projects switcher, fail open (stop hiding projects) if host hooks break after an Antigravity update, clean up on plugin disable or hot-reload, and provide a settings-panel unarchive list as a recovery fallback.

## Non-Goals

*   **Filesystem management**: Moving, renaming, compressing, backing up, or deleting project directories or files on disk.
*   **Core host patches**: Modifying BetterGravity core source code or Antigravity upstream binaries.
*   **Cross-device sync**: Synchronizing local project-archive state across multiple machines or cloud profiles.
*   **Extended organization taxonomy**: Custom archive folders, tags, nested archive groups, or multi-select bulk project archiving in v1.
*   **Post-uninstall native rollback**: Automatically unarchiving native Antigravity conversations after a user disables or uninstalls the plugin (uninstalling unhides projects in the sidebar while leaving conversations in their native Antigravity state).

## Open Questions

None. All pre-design host contracts were verified against the live Antigravity renderer and BetterGravity runtime (`packages/plugin-api`, `packages/runtime`, `packages/marketplace`); verified contracts are documented in the Host Contract Table under the Detailed Implementation Plan.

## Critical User Journeys (CUJs)

### CUJ 1: Archive an Active Project

*   **Given**: A user has a real project `P` with 5 active conversations, 3 previously manually archived conversations, and files on disk. None of the active conversations are blocked.
*   **When**: The user triggers **Archive Project** on `P` from the Project options menu.
*   **Then**:
    *   `P` disappears from the default Projects sidebar and default Projects switcher search results.
    *   The 5 active conversations are archived natively in Antigravity and recorded in `P`'s snapshot inside plugin storage.
    *   The 3 previously archived conversations remain archived and are not added to `P`'s snapshot.
    *   Project folders and files on disk are untouched.

### CUJ 2: Find and Unarchive an Archived Project

*   **Given**: Project `P` is archived with a snapshot of 5 conversations (while 3 older conversations in `P` were manually archived earlier).
*   **When**: The user opens the Projects switcher, selects `Only Archived` in the injected Projects filter, locates `P`, and clicks **Unarchive** on `P`'s switcher row (or unarchives `P` from the `"Archived Projects"` settings screen).
*   **Then**:
    *   `P` returns to the default Projects sidebar and default Projects switcher search results.
    *   The 5 snapshotted conversations are unarchived natively in Antigravity.
    *   The 3 previously manually archived conversations remain archived.

### CUJ 3: View vs. Unarchive a Single Conversation Inside an Archived Project

*   **Given**: Project `P` is archived with 5 snapshotted conversations.
*   **When**:
    1.  The user filters `Conversations` by `Only Archived` and clicks one of `P`'s conversations to read its history.
    2.  The user then triggers an action that Antigravity treats as unarchiving that conversation (or starts a new conversation targeting `P`).
*   **Then**:
    1.  During read-only viewing, `P` and its conversations remain archived.
    2.  Upon conversation unarchive (or new conversation creation), `P` is automatically unarchived, its snapshotted conversations (plus the triggered conversation if it was manually archived earlier) are unarchived, and a brief toast informs the user that `P` was unarchived.

### CUJ 4: Handle Mid-Batch Failure or Active Running Tasks Safely

*   **Given**: Project `P` has 6 active conversations, and either (a) one conversation has a running task, or (b) archiving conversation #4 fails due to an error.
*   **When**: The user triggers **Archive Project** on `P`.
*   **Then**:
    *   If any active conversation has a running task, the plugin prompts once for confirmation; if confirmed, it archives the conversation and stops its running cascade tree (`forceStopCascadeTree`). If cancelled, `P` remains active.
    *   If a failure occurs mid-batch, the plugin restores conversations #1–#3 to active, leaves `P` unarchived, logs the failure with `opId`, and displays an error toast.

### CUJ 5: Protect Non-Project Buckets and Recover After Host Updates

*   **Given**: Antigravity displays `Outside of Project` alongside real projects, and an upstream Antigravity update later changes a UI selector or filter anchor.
*   **When**:
    1.  The user inspects `Outside of Project` in the Projects view.
    2.  Antigravity restarts after an update that breaks the plugin's Redux slice or Projects switcher filter anchor.
*   **Then**:
    1.  `Outside of Project` never offers an Archive action and cannot be archived via any code path.
    2.  On startup (or when the Projects switcher opens and the filter anchor fails to mount), the plugin logs the broken contract, notifies the user, fails open so projects are not hidden from view, and exposes all stored archived projects in BetterGravity settings with an Unarchive action.

## Technical Plan (Architecture)

### Architectural Overview

The plugin ships as a standalone plain JavaScript folder (`archive-project/`) containing `plugin.json`, `index.js`, `styles/archive-project.css`, and `README.md`. BetterGravity evaluates `index.js` directly inside Antigravity's renderer page with `plugin` (`PluginContext`) and `BetterGravity` in scope, requiring zero modifications to BetterGravity core and zero runtime dependencies (`node_modules` is disallowed by `packages/marketplace`).

Because BetterGravity's `plugin.net.onFetch` intercepts binary protobuf Connect-RPC payloads in the renderer (whereas the external CLI endpoint `product.v1.ConversationService` uses Connect HTTP+JSON), the plugin operates at Antigravity's in-page **Redux store and `agentService` boundary**—the same integration seam used by BetterGravity's `fork-chat` and `gemini-app` plugins—isolated behind a single `HostAdapter` section so domain state and transaction logic stay decoupled from host internals.

```text
+-----------------------------------------------------------------------+
| BetterGravity Host (Antigravity Renderer Page)                        |
|                                                                       |
|  [Projects Sidebar]  [Projects Switcher/Search]  [Conversations View] |
|          ^                       ^                         |          |
|          | (sub-slice projection)| (data/Fiber projection) |          |
|  +-------+-----------------------+-------------------------v-------+  |
|  | HostAdapter (isolated host-coupled boundary)                    |  |
|  |  - Fiber lookup -> Redux store & agentService                   |  |
|  |  - plugin.patcher on store.getState (memoized root + sidebar)   |  |
|  |  - Data-boundary projection on projectsStateProvider            |  |
|  |  - store.subscribe diffing on trajectorySummaries.summaries     |  |
|  |  - Native conversation archive + running-task stop              |  |
|  |  - Startup + lazy switcher probe -> fail-open on drift          |  |
|  +----+-----------------------^-----------------------------+------+  |
|       |                       |                             |         |
|       v                       |                             v         |
|  +----+----------------+  +---+--------------------+  +-----+------+  |
|  | UiSurfaceController |  | ArchiveCoordinator     |  |ArchiveStore|  |
|  | - contextMenu hook  |  | - Global FIFO queue    |  | - plugin.  |  |
|  | - Switcher filter & |  | - Eligibility guard    |  |   storage  |  |
|  |   unarchive rows    |  | - Sequential RPCs      |  | - schemaV1 |  |
|  | - settingsSection   |  | - Cascade rollback     |  | - 2-write  |  |
|  |   recovery screen   |  | - NOT_FOUND skip/prune |  |   journal  |  |
|  +---------------------+  +------------------------+  +------------+  |
+-----------------------------------------------------------------------+
```

### Internal Component Decomposition

All runtime logic lives in five internal sections within `index.js`:

1.  **`ArchiveStore` (Persistence & 2-Write Intent Journal)**:
    *   Wraps `plugin.storage` (synchronous snapshot reads with background disk persistence) under a single versioned key (`archive-project:state`).
    *   Stores `schemaVersion: 1`, `archivedProjects` (map keyed by canonical `projectId`), and `pendingTransaction` (single nullable intent journal). Structured `opId` telemetry is emitted exclusively through `plugin.log` rather than persisted in `plugin.storage`.
2.  **`EligibilityPolicy` (Pure Domain Rules)**:
    *   Determines whether a project entry can be archived: rejects empty or non-string IDs, the `"outside-of-project"` sentinel, and any synthetic/non-project entry.
    *   Determines which conversations belong to a project's archive snapshot: selects active, top-level interactive conversations belonging to `projectId` and excludes already archived conversations, child/subagent trajectories, and battle-mode forks.
3.  **`HostAdapter` (Redux Store, `agentService`, & Drift Probes)**:
    *   Discovers Antigravity's Redux `store` and `agentService` via React Fiber traversal starting from observed `data-testid` anchors (with `document.body` fallback) using `plugin.dom.waitFor`.
    *   Runs a startup capability probe verifying required Redux slices and `agentService` methods, plus a lazy runtime check when the Projects switcher opens to verify the switcher data/filter anchor. On mismatch, logs the missing contract key via `plugin.log.error`, shows a warning toast, unpatches `store.getState` and `projectsStateProvider`, and fails open.
    *   Provides `getRawState()` via a re-entrancy bypass flag so internal plugin reads always inspect unfiltered host state.
4.  **`ArchiveCoordinator` (Serialized Queue, Rollback & Auto-Unarchive)**:
    *   Serializes all archive, unarchive, and startup-recovery operations through a single global FIFO queue and single `pendingTransaction` slot, blocking new operations on other projects while an unresolved `pendingTransaction` exists.
    *   Checks for running tasks before archiving and prompts once via `plugin.ui.modal` before calling `forceStopCascadeTree`.
    *   Executes conversation archive/unarchive calls sequentially with a per-RPC timeout, tracks mutated IDs in memory for immediate rollback, prunes/skips `NOT_FOUND` (deleted) conversations during unarchive, and reconciles interrupted `pendingTransaction` journals on startup.
5.  **`UiSurfaceController` (Native UI Hooks & Teardown)**:
    *   Registers **Archive Project** / **Unarchive Project** in Antigravity's Project options menu via `plugin.ui.contextMenu`, deriving the label from `ArchiveStore.isArchived(projectId)`.
    *   Observes the Projects switcher (`Search projects...`) via `plugin.dom.observe` to inject the `Only Archived` filter button/popover, drive `projectsStateProvider` filtering by `active` vs. `only-archived`, and render an inline **Unarchive** icon button on archived project rows in `Only Archived` mode.
    *   Registers the `"Archived Projects"` recovery panel via `plugin.ui.settingsSection` (listing each archived project with **Unarchive** and local-only **Force Remove from Archive List** fallback buttons) and a live `status` note via `plugin.settings.define`.
    *   Registers cleanup in `plugin.onDispose`.

### Persistent Storage Schema (`plugin.storage`)

```json
{
  "schemaVersion": 1,
  "archivedProjects": {
    "<canonical-project-id>": {
      "projectId": "<canonical-project-id>",
      "displayName": "example-project",
      "archivedAt": "2026-12-03T01:30:00.000Z",
      "cascadeArchivedConversationIds": [
        "<cascade-id-1>",
        "<cascade-id-2>"
      ]
    }
  },
  "pendingTransaction": null
}
```

When an archive or unarchive operation is in flight, `pendingTransaction` is written once before execution and cleared once on completion:

```json
{
  "opId": "<uuid>",
  "kind": "archive",
  "phase": "executing",
  "projectId": "<canonical-project-id>",
  "displayName": "example-project",
  "targetConversationIds": ["<cascade-id-1>", "<cascade-id-2>"],
  "attempts": 1,
  "startedAt": "2026-12-03T01:30:00.000Z"
}
```

### Project Visibility & Filtering

Live inspection of Antigravity revealed that the sidebar and the Projects switcher read from two separate sources: the sidebar reads `store.getState().sidebarProjects`, whereas the Projects switcher (`Search projects...`) reads from an internal `projectsStateProvider` passed into the palette component.

1.  **Sidebar Filtering (Memoized Root & Sub-Slice `store.getState()` Projection)**:
    *   Patched with `plugin.patcher.after(store, "getState", ...)`.
    *   Returns `rawState` directly (zero allocation) when `disposed`, `degraded` (failed open), or `archivedProjects` is empty.
    *   Memoizes both `sidebarProjects` and the **projected root state object** against `(rawState, projectionRevision)` so unrelated Redux dispatches (such as LLM token streaming) return the exact same root-state and `sidebarProjects` references in `O(1)` time, preserving React 18 `useSyncExternalStore` (`Object.is`) stability and preventing infinite render loops.
    *   Removes archived `projectId`s from `sidebarProjects.projects` while preserving `"outside-of-project"` and leaving `trajectorySummaries.summaries` and workspace/tab state untouched so reading an archived conversation never breaks host lookups.
    *   When `archivedProjects` changes, the plugin increments `projectionRevision` and dispatches `{ type: "@@archive-project/REFRESH" }` through `store.dispatch`, triggering React-Redux `<Provider>` subscribers natively without shadow listener registries or `forceUpdate` workarounds.
2.  **Projects Switcher Filtering (`Only Archived` at the `projectsStateProvider` Boundary)**:
    *   Observed via `plugin.dom.observe` when `input[placeholder="Search projects..."]` mounts inside `[role="dialog"]`.
    *   Injects a filter button and popover (`Filter: Only Archived`) beside the switcher input, matching Antigravity's Conversations filter UI.
    *   Walks the switcher Fiber from `[role="dialog"]` to locate `projectsStateProvider` (or the switcher's project-list props) and projects the item list at the data boundary before React renders rows—filtering to active projects in `"active"` mode or archived projects in `"only-archived"` mode—so keyboard navigation and top-K search results stay accurate.
    *   In `Only Archived` mode, renders an inline **Unarchive** button on each archived project row (keyed by the row's `projectId` from Fiber/data props) matching Antigravity's native conversation-restore icon.
    *   Resets `filterMode` to `"active"` whenever the Projects switcher closes or switches away from `Projects`.

### Transactional Archive, Rollback & Auto-Unarchive Data Flow

```text
User triggers "Archive Project" (projectId)
  |
  +-> 1. EligibilityPolicy.isArchivableProject(projectId)? (reject "outside-of-project")
  +-> 2. Enqueue onto global FIFO transaction queue; read unfiltered raw state
  +-> 3. Collect active eligible conversations -> targetConversationIds
  +-> 4. Write pendingTransaction ONCE { kind: "archive", phase: "executing", targetConversationIds }
  +-> 5. Sequential loop (10s per-RPC timeout):
  |        For each cid in targetConversationIds:
  |          await archiveConversation(cid) (and stop running cascade tree if active)
  |          push cid to in-memory mutatedIds
  |
  +---[All succeeded]--------------------------------------------+
  |   Commit archivedProjects[projectId] w/ snapshot             |
  |   Clear pendingTransaction (write 2); bump projectionRevision|
  |   Dispatch refresh; log opId; show success toast             |
  +--------------------------------------------------------------+
  |
  +---[Any call failed]------------------------------------------+
  |   Reverse every cid in in-memory mutatedIds (unarchive)      |
  |   If rollback succeeds: clear pendingTransaction (write 2)   |
  |   If rollback fails: keep pendingTransaction for startup     |
  |   Leave archivedProjects unchanged; log opId; show err toast |
  +--------------------------------------------------------------+
```

*   **Project Unarchive Flow**: Enqueues onto the global FIFO queue (blocked if an unresolved `pendingTransaction` exists for another project), filters `cascadeArchivedConversationIds` against hydrated live state to skip already active or deleted IDs, writes `pendingTransaction` (`kind: "unarchive"`) once, and unarchives remaining IDs sequentially (10s timeout). Any `NOT_FOUND` response is treated as a converged skip and pruned; any other failure rolls back in-memory mutated IDs back to archived (adding them to a state-cleared `suppressedIds` set so `store.subscribe` ignores rollback echoes). On success, deletes `archivedProjects[projectId]`, clears `pendingTransaction`, refreshes the store projection and settings screen, and shows a confirmation toast.
*   **Auto-Unarchive on Conversation Unarchive or Creation**:
    *   `HostAdapter` attaches a single `store.subscribe` listener that short-circuits immediately when `rawState.trajectorySummaries.summaries === prevSummaries`.
    *   After initial hydration completes (`hasLoadedInitialSummaries === true`), it seeds `lastKnownArchived`. On subsequent changes, if any eligible conversation belonging to an archived `projectId` is not in `suppressedIds` and either transitions `lastKnownArchived.get(cid)` from `true` to `false` (`annotations.archived === false`) OR appears as a new active conversation (`!lastKnownArchived.has(cid) && summary.annotations?.archived !== true`), AND the coordinator is not currently executing a transaction for that `projectId`:
        *   `ArchiveCoordinator` enqueues `unarchiveProject(projectId, { trigger: "conversation_unarchive", alreadyUnarchivedId: cid })`, skipping `cid`, unarchiving the remaining snapshotted conversations, and showing a toast (`"Unarchived project '<name>'"`).
    *   Clicking an archived conversation to view it read-only does not change `annotations.archived`, so the project stays archived.
*   **Startup Reconciliation**:
    *   Runs once after `hasLoadedInitialSummaries` is `true` and resolves only an unfinished `pendingTransaction` (`phase: "executing"`) left behind by a crash or failed rollback:
        *   For `kind: "archive"`: increments `attempts` and persists `pendingTransaction`, rolls back any conversation in `targetConversationIds` whose live `annotations.archived === true`, then clears `pendingTransaction`.
        *   For `kind: "unarchive"`: if `attempts < 3`, increments `attempts` in `pendingTransaction` and retries unarchiving remaining archived IDs in `targetConversationIds`, skipping `NOT_FOUND`; if `attempts >= 3`, clears `pendingTransaction`, logs an error under `opId`, and shows a warning toast directing the user to Settings recovery.

### UI Integration, Settings Recovery & Teardown

*   **Context Menu (`plugin.ui.contextMenu`)**: Guards against missing `menu.trigger`, detects Antigravity's Project options menu via `menu.has("group-header-delete-item")`, walks React Fiber up from `menu.trigger` to read `projectId`, suppresses the item if `!isArchivableProject(projectId)`, and adds **Archive Project** or **Unarchive Project** based on `ArchiveStore.isArchived(projectId)`.
*   **Settings Recovery Screen (`plugin.ui.settingsSection` + `plugin.settings.define`)**:
    *   Registers `"Archived Projects"` in Antigravity's Settings sidebar listing every entry in `archivedProjects` (`displayName`, `projectId`, archived date, snapshotted conversation count, an **Unarchive** button, and a local-only **Force Remove from Archive List** fallback button for when `agentService` is unavailable). Calls `settingsSectionHandle.refresh()` whenever `archivedProjects` or `degraded` state changes.
    *   Declares a live `status` note (`Active` vs. `Degraded / Fail-Open`) via `plugin.settings.define`.
*   **Hot-Reload & Disable Teardown (`plugin.onDispose`)**: Because BetterGravity executes cleanups in LIFO order, `onDispose` sets `disposed = true`, explicitly invokes its `unpatchGetState()` and switcher patch disposers, unsubscribes its `store.subscribe` listener, removes injected filter UI, clears memoized caches, and dispatches `{ type: "@@archive-project/REFRESH" }` so all projects immediately reappear.

## Alternatives Considered

### Alternative A: UI-Only Project Hiding in v1 (No Native Conversation Sync)

*   **Pros**: Stores only a set of `archivedProjectIds` in `plugin.storage`, eliminating multi-conversation RPC calls, cascade rollback transactions, and post-uninstall drift between project visibility and native conversation state.
*   **Cons**: Leaves every conversation belonging to an archived project visible in Antigravity's default `Conversations` list, breaking the user's primary goal of moving paused work out of view until resumed.
*   **Reason for Rejection**: Leaving archived projects' conversations cluttering the `Conversations` list fails the core workflow. Full bidirectional sync with Antigravity's native conversation archive stays in v1, mitigated by snapshot tracking, compensating cascade rollback, and startup intent-journal reconciliation.

### Alternative B: Connect-RPC Binary Protobuf Mediation (`plugin.net.onFetch`)

*   **Pros**: Decouples project filtering from React Fiber and Redux store internals without patching `store.getState`.
*   **Cons**: BetterGravity's `plugin.net.onFetch` intercepts binary protobuf Connect-RPC payloads in the renderer. Decoding and re-encoding protobuf in plain JavaScript adds wire-format parser complexity that breaks on upstream field-number changes, requires forcing client refetches whenever `Only Archived` toggles, and risks breaking host lookups for open tabs unless direct-by-ID responses are exempted.
*   **Reason for Rejection**: Operating at Antigravity's in-page Redux store and UI switcher boundary avoids binary protobuf parsing and lets Antigravity's native React components handle filter toggles and sidebar rendering immediately.

### Alternative C: Post-Render DOM/CSS Row Hiding (`plugin.dom.observe` + Scoped CSS)

*   **Pros**: Follows a simple DOM observation pattern with zero risk of interfering with Redux state references.
*   **Cons**: Hiding sidebar rows after React renders breaks group counts, leaves hidden entries reachable during keyboard navigation, causes visual flicker on re-render, and truncates top-K project search results.
*   **Reason for Rejection**: Filtering `sidebarProjects` at the Redux store boundary and `projectsStateProvider` at the switcher data boundary mirrors Antigravity's native rendering pipeline and avoids DOM-hiding flicker, broken counts, and truncated search results.

### Alternative D: Unconditional Unarchive-All on Project Unarchive (No Snapshot)

*   **Pros**: Simplifies plugin storage by avoiding per-project `cascadeArchivedConversationIds` tracking.
*   **Cons**: Unarchiving every conversation in a project re-opens older conversations that the user had manually archived months prior to archiving the project, overwriting prior manual archive state.
*   **Reason for Rejection**: Recording a snapshot (`cascadeArchivedConversationIds`) of the active conversations transitioned at project-archive time is minimal extra state and prevents re-opening previously manually archived threads.

### Alternative E: Best-Effort Batch Archiving Without Cascade Rollback

*   **Pros**: Avoids implementing compensating rollback transactions and an intent journal in `plugin.storage`.
*   **Cons**: Any mid-batch error or rejected conversation leaves the project in a partially archived state—hidden while some conversations remain active, or visible with half of its conversations archived.
*   **Reason for Rejection**: Any mid-batch failure must roll back all conversations already mutated in that cascade, backed by a persisted intent journal for crash recovery.

### Alternative F: Single-Conversation Unarchive Restoring Only the Project Container

*   **Pros**: Less surprising if a user only wanted to reactivate one thread while keeping sibling threads archived.
*   **Cons**: Leaves the rest of the project's active working context archived even though the project itself was restored, contradicting the user's expectation that a project's snapshotted threads pause and resume as a unit.
*   **Reason for Rejection**: Any action Antigravity treats as unarchiving a conversation inside an archived project must automatically unarchive the entire project and restore its snapshotted conversations (paired with a toast notice), while read-only viewing leaves the project archived.

--------------------------------------------------------------------------------

## Risks & Limits

*   **Private Host Contract Fragility**: The plugin depends on undocumented Antigravity internals (`sidebarProjects`, `trajectorySummaries`, `agentService.updateConversationAnnotations`, `agentService.forceStopCascadeTree`, and Projects switcher DOM/Fiber shapes). Upstream Antigravity updates may break these contracts; startup and lazy runtime probes detect drift and fail open so projects remain accessible.
*   **Per-RPC Timeout & Startup Retry Cap**: Each `agentService` call has a 10,000 ms timeout so a stalled language-server call cannot wedge the global FIFO queue indefinitely. Startup reconciliation caps recovery attempts for an unfinished `pendingTransaction` at 3 boots before clearing the journal and alerting the user, preventing infinite boot-time loops on permanent backend errors.
*   **Single-Window & Async Persistence Window**: `plugin.storage` uses an in-memory snapshot per window with asynchronous main-process disk persistence. If Antigravity terminates immediately after an in-memory write (`pendingTransaction` or `archivedProjects`) before the background IPC flush completes, the latest state may not be on disk. Concurrent archive mutations across multiple open Antigravity windows targeting the same `projectId` are also not coordinated in v1.
*   **Storage Footprint**: Each archived project stores its ID, name, timestamp, and snapshotted conversation UUIDs (~50 bytes per conversation), staying well under normal local storage limits.
*   **Post-Uninstall Behavior**: Disabling or uninstalling the plugin immediately restores sidebar visibility for all projects, while conversations already archived natively in Antigravity remain archived until unarchived individually.

## Non-Functional Requirements

*   **Security & Privacy**: Runs strictly locally inside Antigravity's renderer with zero remote network calls, zero external CDN/font imports in CSS (enforced by `packages/marketplace`), zero credentials stored, and zero filesystem access to project directories.
*   **Performance & Latency**: Root-state and sub-slice memoization on `rawState` / `rawState.sidebarProjects` and reference short-circuiting on `rawState.trajectorySummaries.summaries` run in `O(1)` reference checks during LLM token streaming without repeated array cloning.
*   **Observability & Debuggability**: Every archive, unarchive, rollback, and reconciliation run carries a unique `opId` logged via `plugin.log` (`info`/`warn`/`error`). Capability-probe failures log the missing contract key.
*   **Rollout, Compatibility & Rollback**: Community Catalogue compliant—folder ID `archive-project` (`^[a-z0-9]+(-[a-z0-9]+)*$`), LF line endings (`.gitattributes`) for deterministic SHA-256 hashes under `scripts/community.mjs check`, total folder size must stay under the 4 MB limit, and zero `node_modules`.

--------------------------------------------------------------------------------

## Additional Resources

*   BetterGravity Plugin API contract: [packages/plugin-api/src/index.ts](https://github.com/YashjitPal/BetterGravity/blob/main/packages/plugin-api/src/index.ts) and [docs/plugin-api.md](https://github.com/YashjitPal/BetterGravity/blob/main/docs/plugin-api.md)
*   BetterGravity Community Catalogue validation: [packages/marketplace/src/index.ts](https://github.com/YashjitPal/BetterGravity/blob/main/packages/marketplace/src/index.ts) and [scripts/community.mjs](https://github.com/YashjitPal/BetterGravity/blob/main/scripts/community.mjs)
*   BetterGravity reference community plugins: [fork-chat/index.js](https://github.com/YashjitPal/BetterGravity/blob/main/community/plugins/fork-chat/index.js) and [gemini-app/index.js](https://github.com/YashjitPal/BetterGravity/blob/main/community/plugins/gemini-app/index.js)
*   Upstream ideation brief: [concepts_brief.md](../../concepts_brief.md)

## Future Improvements

*   **Bulk multi-project archiving**: Allow selecting and archiving multiple projects at once from the Projects switcher or settings screen.
*   **Export/import archive registry**: Allow exporting and importing the `archivedProjects` JSON snapshot for users moving between machines.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Verified Host Contract Table

All host contracts below were verified directly against the live Antigravity renderer (`main.js`) and BetterGravity (`packages/plugin-api/src/index.ts`, `packages/runtime/src/world/context.ts`, `packages/runtime/src/world/hooks/patcher.ts`):

| Contract | Verified Shape / Signature | Notes |
| :--- | :--- | :--- |
| **`store.getState().sidebarProjects`** | `{ enabled: boolean, enableStandaloneConversations: boolean, projects: Array<{ id: string, name: string, hideWhenEmpty: boolean, folderUris: string[] }> }` | Feeds sidebar project groups (`ep`/`dp` selectors). `"outside-of-project"` is an entry in `projects`. |
| **`store.getState().trajectorySummaries`** | `{ summaries: Record<cascadeId, Summary>, hasLoadedInitialSummaries: boolean, ... }` | Conversations keyed by `cascadeId`. Wait for `hasLoadedInitialSummaries === true` before reconciliation. |
| **`Summary` fields** | `summary.annotations?.archived` (`boolean \| undefined`), `summary.trajectoryMetadata?.projectId` (`string`), `summary.trajectoryMetadata?.parentConversationId` (`string`), `summary.trajectoryMetadata?.isBattleModeFork` (`boolean`), `summary.trajectoryType` (`number`: `2` = side question, `3` = commit message generation), `summary.notFullyIdle` (`boolean`), `summary.status` (`number`: `2` = `RUNNING`), `summary.killed` (`boolean`) | Running task predicate: `!summary.killed && (summary.notFullyIdle \|\| summary.status === 2)`. |
| **`agentService.updateConversationAnnotations`** | `(cascadeIds: string \| string[], annotations: { archived?: boolean, ... }, mergeAnnotations: boolean) => Promise<unknown>` | Passing `true` for 3rd arg (`mergeAnnotations`) preserves `title`, `pinned`, `starred`, and `tags`. |
| **`agentService.forceStopCascadeTree`** | `({ conversationId: string }) => Promise<unknown>` | Called natively by Antigravity when archiving a running conversation (`VIc`). |
| **Project options menu & Fiber `projectId`** | Menu identified by `menu.has("group-header-delete-item")`. Walking `menu.trigger` Fiber up via `plugin.react.findOwner(trigger, f => typeof f.memoizedProps?.projectId === "string")` yields `projectId`. | Sidebar header anchor: `[data-testid="project-header"]`; conversation list anchor: `[data-testid="conversation-list-sidebar"]`. |
| **Projects switcher (`DJc`)** | Mounted when `input[placeholder="Search projects..."]` appears inside `[role="dialog"]`. Fiber walk from `[role="dialog"]` locates `projectsStateProvider` (or switcher project-list props) and row `projectId`s (`[role="listbox"]` / `[role="option"]`). | Filter button mounts beside `input[placeholder="Search projects..."]`; if `projectsStateProvider` or filter anchor is missing within 500 ms via `plugin.dom.waitFor`, fail open (`degraded = true`). |
| **`plugin.storage` & `plugin.patcher` & `plugin.onDispose`** | `storage.get(key, fallback)` / `storage.set(key, value)` are synchronous in-memory with background IPC persist. `patcher.after(target, method, ({ self, args, result }) => replacedResult)` replaces return value when non-`undefined` and returns `Unpatch`. `onDispose` cleanups run LIFO. | In `onDispose`, explicitly call `unpatchGetState()` before `store.dispatch({ type: "@@archive-project/REFRESH" })`. |

### Classic-Script Module & Test Export Seam

Because BetterGravity evaluates `./archive-project/index.js` as a classic script body (`new Function("BetterGravity", "plugin", "module", "exports", source)`) with no ES `export` syntax, `index.js` wraps its implementation in an IIFE `(function initArchiveProject() { ... })();`. When `globalThis.__archiveProjectTestHooks` is a function (injected only by unit/integration tests), `index.js` passes `{ createArchiveStore, EligibilityPolicy, projectSidebarState, createStateProjector, createHostAdapter, createArchiveCoordinator, createUiSurfaceController }` to that callback and skips auto-bootstrapping. In production BetterGravity, `__archiveProjectTestHooks` is `undefined`, so `index.js` bootstraps immediately and pollutes zero globals.

### Incremental Implementation Phases

#### Phase 1: Repository Scaffold, Type Contracts & Catalogue Pre-Flight
*   **Files**:
    1.  `./.gitattributes` (Create): Pin `* text=auto eol=lf` and `archive-project/** text eol=lf` so Windows checkouts use LF line endings matching Linux CI SHA-256 checks.
    2.  `./.gitignore` (Create): Exclude `node_modules/`, `package-lock.json`, `coverage/`, `.DS_Store`, and `Thumbs.db`.
    3.  `./package.json` (Create): `"type": "module"`, `"engines": { "node": ">=22.0.0" }`, devDependencies (`"typescript": "^5.7.0"`, `"eslint": "^9.15.0"`, `"@eslint/js": "^9.15.0"`, `"globals": "^25.0.0"`), scripts: `"test": "node --test tests"`, `"typecheck": "tsc --noEmit"`, `"lint": "eslint archive-project/index.js tests scripts"`, `"validate:catalogue": "node scripts/validate-catalogue.mjs"`.
    4.  `./types/bettergravity-plugin-api.d.ts` (Create): Copy upstream `YashjitPal/BetterGravity/packages/plugin-api/src/index.ts` interfaces (pinned to BetterGravity `main` commit) with top-level `export` keywords stripped—or globals wrapped in `declare global { const plugin: PluginContext; const BetterGravity: BetterGravityGlobal; var __archiveProjectTestHooks: ... }`—so `tsc --noEmit` resolves `plugin` and `BetterGravity` in classic script scope without `Cannot find name 'plugin'`. Augment `ReactFiber` with `alternate?: ReactFiber | null;` and `dependencies?: { firstContext?: { memoizedValue?: unknown; next?: unknown } | null } | null;`.
    5.  `./tsconfig.json` (Create): `"compilerOptions": { "target": "ES2023", "lib": ["ES2023", "DOM", "DOM.Iterable"], "types": [], "allowJs": true, "checkJs": true, "strict": true, "noEmit": true }`, `"include": ["archive-project/index.js", "types/**/*.d.ts"]`. (No `/// <reference>` inside `index.js`.)
    6.  `./eslint.config.mjs` (Create): Split config blocks: (a) `archive-project/index.js` with `sourceType: "script"`, `globals.browser`, readonly `plugin` and `BetterGravity`, `@eslint/js` recommended, and `no-eval`, `no-implied-eval`, `no-new-func`; (b) `tests/**/*.mjs` and `scripts/**/*.mjs` with `sourceType: "module"` and `globals.node`.
    7.  `./scripts/validate-catalogue.mjs` (Create): Lightweight pre-flight check (deferring full validation to BetterGravity's `scripts/community.mjs check` in CI) verifying `archive-project/plugin.json` required fields, folder ID regex (`^[a-z0-9]+(-[a-z0-9]+)*$`), zero `node_modules`, LF line endings, and total size `< 4 MB`.
*   **Phase 1 Checkpoint**: `npm run lint` exits 0.

#### Phase 2: Domain Core (`ArchiveStore`, `EligibilityPolicy`) & Pure Unit Tests
*   **Files**:
    8.  `./archive-project/index.js` (Create — Part 1: `createArchiveStore`, `EligibilityPolicy`, `projectSidebarState`, `createStateProjector`):
        *   `createArchiveStore(storage, logger)`: Exposes `load()`, `isArchived(projectId)`, `getArchivedProject(projectId)`, `listArchivedProjects()`, `setArchivedProject(entry)`, `removeArchivedProject(projectId)`, `getPendingTransaction()`, `setPendingTransaction(tx)`, and `clearPendingTransaction()`. Handles missing/malformed JSON at `archive-project:state` by falling back to `{ schemaVersion: 1, archivedProjects: {}, pendingTransaction: null }` and logging a warning.
        *   `EligibilityPolicy`: Exposes `isArchivableProject(projectId)` (`typeof projectId === "string" && projectId.trim().length > 0 && projectId !== "outside-of-project"`), `isEligibleConversation(summary)` (non-null, `!summary.trajectoryMetadata?.isBattleModeFork`, `!summary.trajectoryMetadata?.parentConversationId`, `summary.trajectoryType !== 2 && summary.trajectoryType !== 3`), `selectActiveProjectConversations(summaries, projectId)`, and `isRunningTask(summary)` (`!summary.killed && (summary.notFullyIdle || summary.status === 2)`).
        *   `projectSidebarState(rawSidebarProjects, archivedSet, revision)` & `createStateProjector()`: Memoizes both `sidebarProjects` and the projected root state object against `(rawState, projectionRevision)`, returning `rawState` directly (zero allocation) when `disposed`, `degraded`, or `archivedSet.size === 0` so React 18 `useSyncExternalStore` (`Object.is`) never triggers infinite render loops.
    9.  `./tests/archive-store.test.mjs` (Create): Tests `schemaVersion: 1` serialization, malformed-storage fallback, `pendingTransaction` write/clear lifecycle, and orphan-ID tolerance.
    10. `./tests/eligibility-and-projection.test.mjs` (Create): Tests `"outside-of-project"` and empty/null rejection, `trajectoryType === 2 || trajectoryType === 3` and `isBattleModeFork` exclusion, root-state and sub-slice memoization identity across simulated LLM streaming updates (plus zero-allocation passthrough when `archivedSet` is empty), and `active` filtering preserving `"outside-of-project"`.
*   **Phase 2 Checkpoint**: `npm run typecheck`, `npm run lint`, and `npm test` pass all Phase 2 unit tests.

#### Phase 3: `HostAdapter`, `ArchiveCoordinator` & Integration Tests
*   **Files**:
    *   `./archive-project/index.js` (Modify — Part 2: `createHostAdapter`, `createArchiveCoordinator`):
        *   `createHostAdapter(plugin)`: Uses `plugin.dom.waitFor` (up to 10,000 ms, cancelled via `AbortController` on `onDispose`) on `[data-testid="conversation-list-sidebar"]`, `[data-testid="project-header"]`, `[data-testid="conversation-row-sidebar"]`, `[data-testid="conversation-view"]`, and `document.body`. Traverses React Fibers (checking `fiber` and `fiber.alternate`) with `plugin.react.findOwner` / bounded walk using explicit predicates:
            *   Redux `store`: `fiber.memoizedProps?.store` or context `fiber.dependencies?.firstContext` (`dep.memoizedValue?.store`) where `getState`, `subscribe`, and `dispatch` are functions.
            *   `agentService`: `fiber.memoizedProps?.agentService`, `fiber.memoizedProps?.value?.agentService`, or context `dep.memoizedValue?.agentService` where `updateConversationAnnotations` is a function.
        *   Runs `probeCapabilities()` checking `store.getState`, `store.subscribe`, `store.dispatch`, `sidebarProjects.projects`, `trajectorySummaries.summaries`, and `agentService.updateConversationAnnotations`. On failure, logs missing key, toasts warning, sets `degraded = true`, and leaves `store.getState` unpatched.
        *   Patches `store.getState` via `plugin.patcher.after` using `createStateProjector()`, bypassing projection when `bypassProjection === true` (`getRawState()`), `degraded === true`, or `disposed === true`.
        *   Attaches a single `store.subscribe` listener short-circuited on `summaries === prevSummaries`, seeding `lastKnownArchived` once `hasLoadedInitialSummaries === true` and emitting auto-unarchive events when an eligible conversation belonging to an archived `projectId` is not in `suppressedIds` and either transitions `lastKnownArchived.get(cid) === true && summary.annotations?.archived === false` OR appears as a new active conversation (`!lastKnownArchived.has(cid) && summary.annotations?.archived !== true`).
        *   `createArchiveCoordinator(archiveStore, hostAdapter, ui, logger)`:
            *   Global FIFO queue; rejects duplicate clicks on the currently active `projectId` with an info toast, and blocks new operations on other projects while an unresolved `pendingTransaction` exists.
            *   `archiveProject(projectId)`: Resolves `displayName` from `sidebarProjects` (fallback `projectId`), collects `targetConversationIds` (succeeding with `[]` if 0 active conversations). If any target conversation satisfies `isRunningTask(summary)`, prompts once via `plugin.ui.modal` before proceeding. Writes `pendingTransaction` once, sequentially calls `updateConversationAnnotations(cid, { archived: true }, true)` (10s timeout) + `forceStopCascadeTree({ conversationId: cid })` if running, tracks mutated IDs in memory, and commits on full success. On error, adds mutated IDs to a state-cleared `suppressedIds` set, reverses them (`{ archived: false }`), clears `pendingTransaction` if rollback succeeds (or retains for startup if rollback fails), and shows error toast.
            *   `unarchiveProject(projectId, options)`: Pre-filters `cascadeArchivedConversationIds` against live summaries (skipping `options.alreadyUnarchivedId` and missing IDs), writes `pendingTransaction` once, sequentially calls `updateConversationAnnotations(cid, { archived: false }, true)` (10s timeout), skips/prunes `isNotFoundError(err)` (`err?.code === "not_found" || err?.code === 5 || /not.?found/i.test(String(err?.message ?? err))`), and rolls back in-memory mutated IDs on non-`NOT_FOUND` errors (with `suppressedIds` protection).
            *   `reconcileOnStartup()`: Runs once after `hasLoadedInitialSummaries === true` solely to resolve an unfinished `pendingTransaction` (`phase === "executing"`). Increments `attempts` in `pendingTransaction` before retrying (capped at `attempts < 3`).
    11. `./tests/archive-coordinator.test.mjs` (Create): Dependency-injected tests covering:
        *   CUJ 1 & CUJ 2: Snapshot archive & snapshot-only unarchive (previously manually archived conversations remain archived).
        *   0-conversation project archive.
        *   Running task (`notFullyIdle` / `status === 2`) prompts via `plugin.ui.modal` and triggers `forceStopCascadeTree` on confirm (or aborts on cancel).
        *   Mid-batch archive/unarchive error rolls back all in-memory mutated IDs (without triggering `store.subscribe` rollback echo) and leaves `archivedProjects` consistent.
        *   Deleted conversation (`NOT_FOUND`) during unarchive is skipped and pruned without deadlocking.
        *   Startup recovery for interrupted `archive` and `unarchive` `pendingTransaction`s, `attempts` increment, 3-attempt cap, and blocking other projects while unresolved.
        *   CUJ 3: Read-only viewing leaves project archived; `annotations.archived: true -> false` (even on a previously manually archived conversation) or new conversation creation unarchives the project with no re-entrancy loop.
        *   Queue lock contention handling and capability-probe fail-open mode.
*   **Phase 3 Checkpoint**: `npm run typecheck`, `npm run lint`, and `npm test` pass all unit and integration suites.

#### Phase 4: `UiSurfaceController`, Styles, Manifest & Catalogue Validation
*   **Files**:
    *   `./archive-project/index.js` (Modify — Part 3: `createUiSurfaceController`):
        *   Registers Project options menu entry (`Archive Project` / `Unarchive Project`) via `plugin.ui.contextMenu` when `menu.trigger` is present, `menu.has("group-header-delete-item")`, and `EligibilityPolicy.isArchivableProject(projectId)`.
        *   Observes `input[placeholder="Search projects..."]` inside `[role="dialog"]` via `plugin.dom.observe` to inject the `Only Archived` filter button/popover (outside-click & `Escape` dismiss, `aria-expanded` / `aria-haspopup="menu"`), project `projectsStateProvider` items at the data/Fiber boundary, render inline **Unarchive** icon buttons on `Only Archived` rows, and reset `filterMode` to `"active"` on palette close or mode switch. Triggers `degraded = true` fail-open if expected palette data/filter anchor fails to mount within 500 ms via `plugin.dom.waitFor`.
        *   Registers `"Archived Projects"` settings screen via `plugin.ui.settingsSection` (with per-project **Unarchive** and local-only **Force Remove from Archive List** buttons, calling `settingsSectionHandle.refresh()` on state/degraded changes) and live `status` note via `plugin.settings.define`.
        *   Registers `plugin.onDispose` to set `disposed = true`, abort `waitFor` / cancel timers, call `unpatchGetState()` and switcher patch disposers, unsubscribe `store.subscribe`, remove injected filter DOM, and dispatch `{ type: "@@archive-project/REFRESH" }`.
    12. `./archive-project/styles/archive-project.css` (Create): Styles for filter button, active badge, popover, inline unarchive button, and settings recovery rows using Antigravity CSS custom properties with zero remote URLs.
    13. `./archive-project/plugin.json` (Create): Community Catalogue manifest (`name: "Archive Project"`, `description`, `version: "1.0.0"`, `author: "Kyle OBrien"`, `main: "index.js"`, `styles: ["styles/archive-project.css"]`).
    14. `./tests/ui-surface.test.mjs` (Create): Tests `UiSurfaceController` context menu gating (including `"outside-of-project"` suppression), `Only Archived` filter toggle/reset, and settings recovery Unarchive callback using lightweight `PluginContext` & DOM stubs.
*   **Phase 4 Checkpoint**: `npm run typecheck`, `npm run lint`, `npm test`, and `npm run validate:catalogue` must all exit 0.

#### Phase 5: Documentation, Local Install Script & Manual Live Verification
*   **Files**:
    15. `./archive-project/README.md` (Create): End-user install guide (enabling Developer Mode in BetterGravity Settings -> `Ctrl+Shift+G`), usage, no-disk-modification behavior, post-uninstall semantics, and Settings recovery.
    16. `./scripts/install-local.ps1` (Create): Typed PowerShell helper (`[string]$Destination`, `[switch]$Link`, `[switch]$Force`) using `New-Item -ItemType Junction` when `-Link` is set (no elevation required on Windows) and replacing existing targets cleanly when `-Force` is passed.
    17. `./README.md` (Create): Root repository README documenting layout, verification commands, local installation, and Community Catalogue PR submission.
*   **Phase 5 Checkpoint**: Run all automated checks (`npm run typecheck`, `npm run lint`, `npm test`, `npm run validate:catalogue`), install via `./scripts/install-local.ps1`, and complete the manual live verification steps below.

### Verification Plan

*   **Static Type Checking (`@ts-check`)**: Exit criterion: `npm run typecheck` (`tsc --noEmit`) must exit 0 with 0 errors across `./archive-project/index.js`.
*   **Linting**: Exit criterion: `npm run lint` (`eslint archive-project/index.js tests scripts`) must exit 0 with 0 warnings and 0 errors.
*   **Unit & Integration Tests**: Exit criterion: `npm test` (`node --test tests`) must exit 0 with all tests passing across `archive-store`, `eligibility-and-projection`, `archive-coordinator`, and `ui-surface`.
*   **Community Catalogue Validation**: Exit criterion: `npm run validate:catalogue` (`node scripts/validate-catalogue.mjs`) must exit 0, confirming `plugin.json` required fields, folder ID format, LF line endings, zero `node_modules` inside `./archive-project/`, and total folder size under 4 MB (deferring full validation to `scripts/community.mjs check` in CI).
*   **Manual Live Verification in Antigravity (BetterGravity Developer Mode enabled via `Ctrl+Shift+G`)**:
    *   Install via `./scripts/install-local.ps1` into `%APPDATA%\BetterGravity\plugins\archive-project`, reload BetterGravity, and execute CUJ 1–5 against a test project with active conversations, pre-archived conversations, a running task, and `Outside of Project`.
    *   Verify project folder and files on disk have unchanged timestamps and contents before and after archive/unarchive.
    *   Toggle the plugin off and back on in BetterGravity settings to verify all projects reappear on disable, injected filter DOM nodes are removed, and archive state rehydrates on re-enable.

--------------------------------------------------------------------------------

*Drafted with EGM*
