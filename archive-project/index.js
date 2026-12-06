(function initArchiveProject() {
  "use strict";

  const STORAGE_KEY = "archive-project:state";
  const DEBUG_LOG_KEY = "archive-project:debug-log";
  const MAX_DEBUG_LOG_LINES = 500;
  const SCHEMA_VERSION = 1;
  const OUTSIDE_OF_PROJECT_ID = "outside-of-project";

  /**
   * @typedef {{
   *   projectId: string,
   *   displayName: string,
   *   archivedAt: string,
   *   cascadeArchivedConversationIds: string[]
   * }} ArchivedProjectEntry
   */

  /**
   * @typedef {{
   *   opId: string,
   *   kind: "archive" | "unarchive",
   *   phase: "executing",
   *   projectId: string,
   *   displayName: string,
   *   targetConversationIds: string[],
   *   attempts: number,
   *   startedAt: string
   * }} PendingTransaction
   */

  /**
   * @typedef {{
   *   schemaVersion: number,
   *   archivedProjects: Record<string, ArchivedProjectEntry>,
   *   pendingTransaction: PendingTransaction | null
   * }} ArchiveState
   */

  /**
   * @typedef {{
   *   annotations?: { archived?: boolean },
   *   trajectoryMetadata?: {
   *     projectId?: string,
   *     parentConversationId?: string,
   *     isBattleModeFork?: boolean
   *   },
   *   trajectoryType?: number,
   *   notFullyIdle?: boolean,
   *   status?: number,
   *   killed?: boolean
   * }} ConversationSummary
   */

  /**
   * @typedef {{
   *   id: string,
   *   name: string,
   *   hideWhenEmpty?: boolean,
   *   folderUris?: string[]
   * }} SidebarProject
   */

  /**
   * @typedef {{
   *   enabled?: boolean,
   *   enableStandaloneConversations?: boolean,
   *   projects: SidebarProject[]
   * }} SidebarProjectsSlice
   */

  /**
   * Checks whether a value is a non-null plain object.
   * @param {unknown} value Value to inspect.
   * @returns {value is Record<string, unknown>} True when plain object.
   */
  function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  /**
   * Creates a default empty archive state.
   * @returns {ArchiveState} Fresh archive state.
   */
  function createEmptyState() {
    return {
      schemaVersion: SCHEMA_VERSION,
      archivedProjects: {},
      pendingTransaction: null
    };
  }

  /**
   * Creates the persistent store wrapper over plugin.storage.
   * @param {PluginStorage} storage BetterGravity storage handle.
   * @param {PluginLogger} logger Plugin logger.
   * @returns {{
   *   load: () => ArchiveState,
   *   isArchived: (projectId: string) => boolean,
   *   getArchivedProject: (projectId: string) => ArchivedProjectEntry | undefined,
   *   listArchivedProjects: () => ArchivedProjectEntry[],
   *   getArchivedSet: () => Set<string>,
   *   setArchivedProject: (entry: ArchivedProjectEntry) => void,
   *   removeArchivedProject: (projectId: string) => void,
   *   getPendingTransaction: () => PendingTransaction | null,
   *   setPendingTransaction: (tx: PendingTransaction) => void,
   *   clearPendingTransaction: () => void
   * }} Store API.
   */
  function createArchiveStore(storage, logger) {
    /** @type {ArchiveState} */
    let state = createEmptyState();

    /**
     * Persists the current in-memory state to plugin.storage.
     * @returns {void}
     */
    function persist() {
      storage.set(STORAGE_KEY, state);
    }

    /**
     * Loads and validates persisted state, falling back safely on corruption.
     * @returns {ArchiveState} Validated state.
     */
    function load() {
      const raw = storage.get(STORAGE_KEY);
      if (raw === undefined || raw === null) {
        state = createEmptyState();
        return state;
      }

      if (
        !isPlainObject(raw) ||
        raw.schemaVersion !== SCHEMA_VERSION ||
        !isPlainObject(raw.archivedProjects) ||
        (raw.pendingTransaction !== null &&
          raw.pendingTransaction !== undefined &&
          !isPlainObject(raw.pendingTransaction))
      ) {
        logger.warn("Malformed archive-project storage state; resetting to defaults.");
        state = createEmptyState();
        persist();
        return state;
      }

      /** @type {Record<string, ArchivedProjectEntry>} */
      const archivedProjects = {};
      for (const [key, entry] of Object.entries(raw.archivedProjects)) {
        if (
          isPlainObject(entry) &&
          typeof entry.projectId === "string" &&
          typeof entry.displayName === "string" &&
          typeof entry.archivedAt === "string" &&
          Array.isArray(entry.cascadeArchivedConversationIds)
        ) {
          archivedProjects[key] = {
            projectId: entry.projectId,
            displayName: entry.displayName,
            archivedAt: entry.archivedAt,
            cascadeArchivedConversationIds: entry.cascadeArchivedConversationIds.filter(
              (id) => typeof id === "string"
            )
          };
        }
      }

      /** @type {PendingTransaction | null} */
      let pendingTransaction = null;
      if (isPlainObject(raw.pendingTransaction)) {
        const tx = raw.pendingTransaction;
        if (
          typeof tx.opId === "string" &&
          (tx.kind === "archive" || tx.kind === "unarchive") &&
          typeof tx.projectId === "string" &&
          Array.isArray(tx.targetConversationIds)
        ) {
          pendingTransaction = {
            opId: tx.opId,
            kind: tx.kind,
            phase: "executing",
            projectId: tx.projectId,
            displayName: typeof tx.displayName === "string" ? tx.displayName : tx.projectId,
            targetConversationIds: tx.targetConversationIds.filter((id) => typeof id === "string"),
            attempts: typeof tx.attempts === "number" && Number.isFinite(tx.attempts) ? tx.attempts : 1,
            startedAt: typeof tx.startedAt === "string" ? tx.startedAt : new Date().toISOString()
          };
        }
      }

      state = {
        schemaVersion: SCHEMA_VERSION,
        archivedProjects,
        pendingTransaction
      };
      return state;
    }

    /**
     * Checks whether a project is archived.
     * @param {string} projectId Canonical project ID.
     * @returns {boolean} True if archived.
     */
    function isArchived(projectId) {
      return Object.prototype.hasOwnProperty.call(state.archivedProjects, projectId);
    }

    /**
     * Returns an archived project entry by ID.
     * @param {string} projectId Canonical project ID.
     * @returns {ArchivedProjectEntry | undefined} Archived entry if present.
     */
    function getArchivedProject(projectId) {
      return isArchived(projectId) ? state.archivedProjects[projectId] : undefined;
    }

    /**
     * Lists all archived project entries.
     * @returns {ArchivedProjectEntry[]} Array of archived entries.
     */
    function listArchivedProjects() {
      return Object.values(state.archivedProjects);
    }

    /**
     * Returns a Set of archived project IDs.
     * @returns {Set<string>} Set of archived project IDs.
     */
    function getArchivedSet() {
      return new Set(Object.keys(state.archivedProjects));
    }

    /**
     * Saves an archived project entry and persists.
     * @param {ArchivedProjectEntry} entry Archived project record.
     * @returns {void}
     */
    function setArchivedProject(entry) {
      state.archivedProjects[entry.projectId] = {
        projectId: entry.projectId,
        displayName: entry.displayName,
        archivedAt: entry.archivedAt,
        cascadeArchivedConversationIds: [...entry.cascadeArchivedConversationIds]
      };
      persist();
    }

    /**
     * Removes an archived project entry and persists.
     * @param {string} projectId Canonical project ID.
     * @returns {void}
     */
    function removeArchivedProject(projectId) {
      if (isArchived(projectId)) {
        delete state.archivedProjects[projectId];
        persist();
      }
    }

    /**
     * Returns the current pending transaction journal entry, if any.
     * @returns {PendingTransaction | null} Pending transaction or null.
     */
    function getPendingTransaction() {
      return state.pendingTransaction;
    }

    /**
     * Writes the pending transaction journal entry and persists.
     * @param {PendingTransaction} tx Transaction record.
     * @returns {void}
     */
    function setPendingTransaction(tx) {
      state.pendingTransaction = {
        ...tx,
        phase: "executing",
        targetConversationIds: [...tx.targetConversationIds]
      };
      persist();
    }

    /**
     * Clears the pending transaction journal entry and persists.
     * @returns {void}
     */
    function clearPendingTransaction() {
      if (state.pendingTransaction !== null) {
        state.pendingTransaction = null;
        persist();
      }
    }

    return {
      load,
      isArchived,
      getArchivedProject,
      listArchivedProjects,
      getArchivedSet,
      setArchivedProject,
      removeArchivedProject,
      getPendingTransaction,
      setPendingTransaction,
      clearPendingTransaction
    };
  }

  /**
   * Creates a persistent, editable debug log store backed by plugin.storage.
   * @param {PluginStorage} storage BetterGravity storage handle.
   * @param {PluginLogger} baseLogger Host plugin logger.
   * @param {() => boolean} [isDebugEnabled] Optional predicate for verbose debug entries.
   * @returns {PluginLogger & {
   *   debug: (...parts: readonly unknown[]) => void,
   *   getText: () => string,
   *   setText: (text: string) => void,
   *   clear: () => void
   * }} Debug log store and logger.
   */
  function createDebugLogStore(storage, baseLogger, isDebugEnabled = () => true) {
    /**
     * Reads the current log text from storage.
     * @returns {string} Stored log text.
     */
    function getText() {
      const val = storage.get(DEBUG_LOG_KEY, "");
      return typeof val === "string" ? val : "";
    }

    /**
     * Overwrites the stored log text (used by the Settings editor).
     * @param {string} text New log text.
     * @returns {void}
     */
    function setText(text) {
      const normalized = String(text ?? "");
      const lines = normalized.split(/\r?\n/);
      const trimmed =
        lines.length > MAX_DEBUG_LOG_LINES
          ? lines.slice(lines.length - MAX_DEBUG_LOG_LINES).join("\n")
          : normalized;
      storage.set(DEBUG_LOG_KEY, trimmed);
    }

    /**
     * Clears all stored debug log entries.
     * @returns {void}
     */
    function clear() {
      storage.set(DEBUG_LOG_KEY, "");
    }

    /**
     * Appends a formatted line to the persistent debug log.
     * @param {"INFO" | "WARN" | "ERROR" | "DEBUG"} level Severity label.
     * @param {readonly unknown[]} parts Log arguments.
     * @returns {void}
     */
    function append(level, parts) {
      if (level === "DEBUG" && !isDebugEnabled()) return;
      const line = `[${new Date().toISOString()}] [${level}] ${parts
        .map((p) => (p instanceof Error ? p.stack || p.message : typeof p === "string" ? p : JSON.stringify(p)))
        .join(" ")}`;
      const existing = getText();
      const combined = existing ? `${existing}\n${line}` : line;
      setText(combined);
    }

    return {
      info: (...parts) => {
        baseLogger.info(...parts);
        append("INFO", parts);
      },
      warn: (...parts) => {
        baseLogger.warn(...parts);
        append("WARN", parts);
      },
      error: (...parts) => {
        baseLogger.error(...parts);
        append("ERROR", parts);
      },
      debug: (...parts) => {
        if (isDebugEnabled()) {
          baseLogger.info(...parts);
          append("DEBUG", parts);
        }
      },
      getText,
      setText,
      clear
    };
  }

  /** Pure domain eligibility rules for projects and conversations. */
  const EligibilityPolicy = {
    /**
     * Determines whether a project ID represents a real, archivable project.
     * @param {unknown} projectId Candidate project ID.
     * @returns {projectId is string} True when archivable.
     */
    isArchivableProject(projectId) {
      return (
        typeof projectId === "string" &&
        projectId.trim().length > 0 &&
        projectId !== OUTSIDE_OF_PROJECT_ID
      );
    },

    /**
     * Determines whether a conversation summary is a top-level interactive conversation.
     * @param {unknown} summary Candidate summary object.
     * @returns {summary is ConversationSummary} True when eligible.
     */
    isEligibleConversation(summary) {
      if (!isPlainObject(summary)) {
        return false;
      }
      const meta = isPlainObject(summary.trajectoryMetadata) ? summary.trajectoryMetadata : null;
      if (meta && (meta.isBattleModeFork === true || Boolean(meta.parentConversationId))) {
        return false;
      }
      if (summary.trajectoryType === 2 || summary.trajectoryType === 3) {
        return false;
      }
      return true;
    },

    /**
     * Determines whether a conversation currently has an active running task.
     * @param {ConversationSummary} summary Conversation summary.
     * @returns {boolean} True when running.
     */
    isRunningTask(summary) {
      return Boolean(summary && !summary.killed && (summary.notFullyIdle || summary.status === 2));
    },

    /**
     * Collects active, eligible conversation IDs belonging to a project.
     * @param {Record<string, ConversationSummary>} summaries Trajectory summaries map.
     * @param {string} projectId Canonical project ID.
     * @returns {string[]} Active conversation IDs.
     */
    selectActiveProjectConversations(summaries, projectId) {
      if (!isPlainObject(summaries) || !EligibilityPolicy.isArchivableProject(projectId)) {
        return [];
      }
      /** @type {string[]} */
      const ids = [];
      for (const [cid, summary] of Object.entries(summaries)) {
        if (!EligibilityPolicy.isEligibleConversation(summary)) {
          continue;
        }
        if (summary.trajectoryMetadata?.projectId !== projectId) {
          continue;
        }
        if (summary.annotations?.archived === true) {
          continue;
        }
        ids.push(cid);
      }
      return ids;
    }
  };

  /**
   * Creates a memoized sub-slice projector for sidebarProjects.
   * @returns {(rawSidebarProjects: SidebarProjectsSlice | undefined, archivedSet: Set<string>, revision: number) => SidebarProjectsSlice | undefined} Projector function.
   */
  function createSidebarSliceProjector() {
    /** @type {SidebarProjectsSlice | undefined} */
    let lastRaw = undefined;
    /** @type {number} */
    let lastRevision = -1;
    /** @type {SidebarProjectsSlice | undefined} */
    let lastProjected = undefined;

    return function projectSidebar(rawSidebarProjects, archivedSet, revision) {
      if (
        !rawSidebarProjects ||
        !Array.isArray(rawSidebarProjects.projects) ||
        archivedSet.size === 0
      ) {
        return rawSidebarProjects;
      }
      if (rawSidebarProjects === lastRaw && revision === lastRevision && lastProjected !== undefined) {
        return lastProjected;
      }
      const filteredProjects = rawSidebarProjects.projects.filter(
        (proj) => !EligibilityPolicy.isArchivableProject(proj?.id) || !archivedSet.has(proj.id)
      );
      lastRaw = rawSidebarProjects;
      lastRevision = revision;
      if (filteredProjects.length === rawSidebarProjects.projects.length) {
        lastProjected = rawSidebarProjects;
      } else {
        lastProjected = {
          ...rawSidebarProjects,
          projects: filteredProjects
        };
      }
      return lastProjected;
    };
  }

  const projectSidebarState = createSidebarSliceProjector();

  /**
   * Creates a memoized root-state projector for store.getState() to preserve
   * Object.is reference stability for React 18 useSyncExternalStore.
   * @returns {<T extends Record<string, unknown>>(rawState: T, archivedSet: Set<string>, revision: number, inactive: boolean) => T} Root state projector.
   */
  function createStateProjector() {
    const projectSlice = createSidebarSliceProjector();
    /** @type {unknown} */
    let lastRawState = undefined;
    /** @type {number} */
    let lastRevision = -1;
    /** @type {unknown} */
    let lastProjectedState = undefined;

    return function projectRootState(rawState, archivedSet, revision, inactive) {
      if (inactive || archivedSet.size === 0 || !isPlainObject(rawState)) {
        return rawState;
      }
      if (rawState === lastRawState && revision === lastRevision && lastProjectedState !== undefined) {
        return /** @type {typeof rawState} */ (lastProjectedState);
      }
      const rawSidebar = /** @type {SidebarProjectsSlice | undefined} */ (rawState.sidebarProjects);
      const projectedSidebar = projectSlice(rawSidebar, archivedSet, revision);
      lastRawState = rawState;
      lastRevision = revision;
      if (projectedSidebar === rawSidebar) {
        lastProjectedState = rawState;
      } else {
        lastProjectedState = {
          ...rawState,
          sidebarProjects: projectedSidebar
        };
      }
      return /** @type {typeof rawState} */ (lastProjectedState);
    };
  }

  /**
   * Generates a unique operation ID for structured telemetry.
   * @returns {string} Operation UUID or fallback identifier.
   */
  function createOpId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  /**
   * Checks whether an error represents a gRPC / Connect NOT_FOUND status.
   * @param {unknown} err Caught error value.
   * @returns {boolean} True when NOT_FOUND.
   */
  function isNotFoundError(err) {
    if (isPlainObject(err) && (err.code === "not_found" || err.code === 5)) {
      return true;
    }
    const msg = err instanceof Error ? err.message : String(err);
    return /not.?found/i.test(msg);
  }

  /**
   * Wraps a promise with a timeout rejection.
   * @template T
   * @param {Promise<T>} promise Promise to race.
   * @param {number} ms Timeout in milliseconds.
   * @param {string} label Operation label for error reporting.
   * @returns {Promise<T>} Resolved value or timeout error.
   */
  function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`${label} timed out after ${ms}ms`));
      }, ms);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  /**
   * Checks whether a candidate object matches Antigravity's Redux store shape.
   * @param {unknown} candidate Candidate object.
   * @returns {candidate is { getState: () => Record<string, unknown>, subscribe: (fn: () => void) => () => void, dispatch: (action: unknown) => void }} True if store.
   */
  function isReduxStore(candidate) {
    return (
      isPlainObject(candidate) &&
      typeof candidate.getState === "function" &&
      typeof candidate.subscribe === "function" &&
      typeof candidate.dispatch === "function"
    );
  }

  /**
   * Checks whether a candidate object matches Antigravity's agentService shape.
   * @param {unknown} candidate Candidate object.
   * @returns {candidate is { updateConversationAnnotations: (ids: string | string[], ann: Record<string, unknown>, merge: boolean) => Promise<unknown>, forceStopCascadeTree?: (arg: { conversationId: string }) => Promise<unknown> }} True if agentService.
   */
  function isAgentService(candidate) {
    return (
      isPlainObject(candidate) &&
      typeof candidate.updateConversationAnnotations === "function"
    );
  }

  /**
   * Creates the isolated host-coupled adapter for Redux store, agentService, and drift probes.
   * @param {PluginContext} pluginApi BetterGravity plugin context.
   * @param {ReturnType<typeof createArchiveStore>} archiveStore Persistent archive store.
   * @returns {{
   *   bootstrap: () => Promise<boolean>,
   *   getRawState: () => Record<string, unknown>,
   *   isDegraded: () => boolean,
   *   setDegraded: (value: boolean, reason?: string) => void,
   *   bumpProjection: () => void,
   *   updateConversationAnnotations: (cid: string, ann: Record<string, unknown>) => Promise<unknown>,
   *   forceStopCascadeTree: (cid: string) => Promise<unknown>,
   *   subscribeSummaries: (onChange: (next: Record<string, ConversationSummary>, prev: Record<string, ConversationSummary>, loaded: boolean) => void) => () => void,
   *   findProjectsProvider: (dialogEl: Element) => { projects: SidebarProject[] } | null,
   *   dispose: () => void
   * }} HostAdapter API.
   */
  function createHostAdapter(pluginApi, archiveStore) {
    const stateProjector = createStateProjector();
    /** @type {ReturnType<typeof isReduxStore> extends false ? never : any} */
    let store = null;
    /** @type {any} */
    let agentService = null;
    /** @type {Unpatch | null} */
    let unpatchGetState = null;
    let degraded = false;
    let disposed = false;
    let bypassProjection = false;
    let projectionRevision = 0;

    /**
     * Marks the adapter degraded, unpatches store.getState, logs, and alerts the user.
     * @param {boolean} value Degraded state.
     * @param {string} [reason] Diagnostic reason.
     * @returns {void}
     */
    function setDegraded(value, reason) {
      degraded = value;
      if (value) {
        if (reason) {
          pluginApi.log.error(`Archive Project degraded (fail-open): ${reason}`);
        }
        if (unpatchGetState) {
          unpatchGetState();
          unpatchGetState = null;
        }
        if (store) {
          store.dispatch({ type: "@@archive-project/REFRESH" });
        }
        pluginApi.ui.toast({
          title: "Archive Project entered fail-open mode",
          body: reason || "Host UI contract changed; projects are shown unhidden.",
          kind: "warning"
        });
      }
    }

    /**
     * Scans a ReactFiber's props, alternate props, and context dependencies for store or agentService.
     * @param {ReactFiber} fiber Fiber node to inspect.
     * @returns {void}
     */
    function inspectFiber(fiber) {
      const propsList = [fiber.memoizedProps, fiber.alternate?.memoizedProps];
      for (const props of propsList) {
        if (!isPlainObject(props)) continue;
        if (!store && isReduxStore(props.store)) {
          store = props.store;
        }
        if (!agentService && isAgentService(props.agentService)) {
          agentService = props.agentService;
        }
        if (!agentService && isAgentService(props.value)) {
          agentService = props.value;
        }
        if (!agentService && isPlainObject(props.value) && isAgentService(props.value.agentService)) {
          agentService = props.value.agentService;
        }
      }
      let dep = fiber.dependencies?.firstContext ?? null;
      let guard = 0;
      while (dep && guard < 32) {
        const val = dep.memoizedValue;
        if (!agentService && isAgentService(val)) {
          agentService = val;
        }
        if (isPlainObject(val)) {
          if (!store && isReduxStore(val.store)) {
            store = val.store;
          }
          if (!agentService && isAgentService(val.agentService)) {
            agentService = val.agentService;
          }
        }
        dep = /** @type {typeof dep} */ (dep.next ?? null);
        guard += 1;
      }
    }

    /**
     * Locates store and agentService via React Fiber traversal across candidate anchors.
     * @returns {Promise<boolean>} True if both were found.
     */
    async function bootstrap() {
      const selectors = [
        "[data-testid=\"conversation-view\"]",
        "[data-testid=\"conversation-row-sidebar\"]",
        "[data-testid=\"agent-input-box\"]",
        "[data-testid=\"conversation-list-sidebar\"]",
        "[data-testid=\"project-header\"]"
      ];

      /**
       * Scans all currently mounted anchor elements and document.body.
       * @returns {void}
       */
      function scanAllAnchors() {
        /** @type {Element[]} */
        const anchors = [];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el) anchors.push(el);
        }
        if (document.body) anchors.push(document.body);

        for (const anchor of anchors) {
          if (store && agentService) break;
          pluginApi.react.findOwner(
            anchor,
            (fiber) => {
              inspectFiber(fiber);
              return Boolean(store && agentService);
            },
            120
          );
        }
      }

      scanAllAnchors();

      if (!store || !agentService) {
        try {
          await pluginApi.dom.waitFor(selectors.join(", "), { timeout: 10000 });
        } catch {
          // Proceed to final scan with whatever anchors are mounted
        }
        if (disposed) return false;
        scanAllAnchors();
      }

      if (!store || !agentService) {
        const missing = !store ? "Redux store" : "agentService";
        setDegraded(true, `Missing host dependency: ${missing}`);
        return false;
      }

      const raw = getRawState();
      const sidebarProjects = raw.sidebarProjects;
      const trajectorySummaries = raw.trajectorySummaries;
      if (
        !isPlainObject(sidebarProjects) ||
        !Array.isArray(sidebarProjects.projects) ||
        !isPlainObject(trajectorySummaries) ||
        !isPlainObject(trajectorySummaries.summaries)
      ) {
        setDegraded(true, "Missing sidebarProjects.projects or trajectorySummaries.summaries");
        return false;
      }

      unpatchGetState = pluginApi.patcher.after(store, "getState", ({ result }) => {
        return stateProjector(
          /** @type {Record<string, unknown>} */ (result),
          archiveStore.getArchivedSet(),
          projectionRevision,
          bypassProjection || degraded || disposed
        );
      });
      bumpProjection();
      return true;
    }

    /**
     * Reads unfiltered Redux state without triggering projection.
     * @returns {Record<string, unknown>} Raw host state.
     */
    function getRawState() {
      if (!store) return {};
      bypassProjection = true;
      try {
        return store.getState();
      } finally {
        bypassProjection = false;
      }
    }

    /**
     * Bumps projection revision, dispatches a Redux refresh action, and forces
     * Antigravity's sidebar React fiber to re-render immediately.
     * @returns {void}
     */
    function bumpProjection() {
      projectionRevision += 1;
      if (store && !disposed) {
        store.dispatch({ type: "@@archive-project/REFRESH" });
      }
      if (typeof document !== "undefined" && pluginApi.react?.forceUpdate) {
        const sidebarEl =
          document.querySelector("[data-testid=\"conversation-list-sidebar\"]") ??
          document.querySelector("[data-testid=\"project-header\"]");
        if (sidebarEl) {
          const owner = pluginApi.react.findOwner(
            sidebarEl,
            (fiber) => Boolean(fiber.stateNode) || typeof fiber.type === "function",
            8
          );
          if (owner) {
            pluginApi.react.forceUpdate(owner);
          } else {
            const direct = pluginApi.react.getFiber(sidebarEl);
            if (direct) {
              pluginApi.react.forceUpdate(direct);
            }
          }
        }
      }
    }

    /**
     * Subscribes to trajectorySummaries.summaries changes with reference short-circuiting.
     * @param {(next: Record<string, ConversationSummary>, prev: Record<string, ConversationSummary>, loaded: boolean) => void} onChange Callback.
     * @returns {() => void} Unsubscribe function.
     */
    function subscribeSummaries(onChange) {
      if (!store) return () => {};
      const initialRaw = getRawState();
      const initialTs = isPlainObject(initialRaw.trajectorySummaries)
        ? initialRaw.trajectorySummaries
        : null;
      let prevSummaries = /** @type {Record<string, ConversationSummary>} */ (
        initialTs && isPlainObject(initialTs.summaries) ? initialTs.summaries : {}
      );
      return store.subscribe(() => {
        if (disposed || degraded) return;
        const raw = getRawState();
        const ts = isPlainObject(raw.trajectorySummaries) ? raw.trajectorySummaries : null;
        if (!ts || !isPlainObject(ts.summaries)) return;
        const nextSummaries = /** @type {Record<string, ConversationSummary>} */ (ts.summaries);
        if (nextSummaries === prevSummaries) return;
        const old = prevSummaries;
        prevSummaries = nextSummaries;
        onChange(nextSummaries, old, Boolean(ts.hasLoadedInitialSummaries));
      });
    }

    /**
     * Locates projectsStateProvider or project items from the Projects switcher dialog Fiber.
     * @param {Element} dialogEl Switcher dialog element.
     * @returns {{ projects: SidebarProject[] } | null} Projects provider or null.
     */
    function findProjectsProvider(dialogEl) {
      /** @type {{ projects: SidebarProject[] } | null} */
      let found = null;
      pluginApi.react.findOwner(
        dialogEl,
        (fiber) => {
          const props = fiber.memoizedProps;
          if (isPlainObject(props) && isPlainObject(props.projectsStateProvider)) {
            found = /** @type {{ projects: SidebarProject[] }} */ (props.projectsStateProvider);
            return true;
          }
          if (isPlainObject(props) && Array.isArray(props.projects)) {
            found = /** @type {{ projects: SidebarProject[] }} */ (props);
            return true;
          }
          return false;
        },
        40
      );
      return found;
    }

    /**
     * Cleans up patched store methods and restores unfiltered host state.
     * @returns {void}
     */
    function dispose() {
      disposed = true;
      if (unpatchGetState) {
        unpatchGetState();
        unpatchGetState = null;
      }
      if (store) {
        store.dispatch({ type: "@@archive-project/REFRESH" });
      }
    }

    return {
      bootstrap,
      getRawState,
      isDegraded: () => degraded,
      setDegraded,
      bumpProjection,
      updateConversationAnnotations: (cid, ann) =>
        agentService.updateConversationAnnotations(cid, ann, true),
      forceStopCascadeTree: (cid) =>
        typeof agentService.forceStopCascadeTree === "function"
          ? agentService.forceStopCascadeTree({ conversationId: cid })
          : Promise.resolve(),
      subscribeSummaries,
      findProjectsProvider,
      dispose
    };
  }

  /**
   * Creates the serialized transaction coordinator for archiving, unarchiving, rollback, and recovery.
   * @param {ReturnType<typeof createArchiveStore>} archiveStore Persistent archive store.
   * @param {{
   *   getRawState: () => Record<string, unknown>,
   *   isDegraded?: () => boolean,
   *   bumpProjection: () => void,
   *   updateConversationAnnotations: (cid: string, ann: Record<string, unknown>) => Promise<unknown>,
   *   forceStopCascadeTree: (cid: string) => Promise<unknown>,
   *   subscribeSummaries: (onChange: (next: Record<string, ConversationSummary>, prev: Record<string, ConversationSummary>, loaded: boolean) => void) => () => void
   * }} hostAdapter Host adapter.
   * @param {{
   *   toast: (opts: ToastOptions) => ToastHandle,
   *   confirmArchiveWithLock: (info: { projectName: string, totalCount: number, runningCount: number }, runWork: () => Promise<void>) => Promise<void>,
   *   refreshSettings: () => void
   * }} ui UI callbacks.
   * @param {PluginLogger} logger Plugin logger.
   * @returns {{
   *   archiveProject: (projectId: string) => Promise<void>,
   *   unarchiveProject: (projectId: string, options?: { trigger?: string, alreadyUnarchivedId?: string, fromReconcile?: boolean }) => Promise<void>,
   *   forceRemoveArchivedProject: (projectId: string) => void,
   *   reconcileOnStartup: () => Promise<void>,
   *   attachAutoUnarchiveWatcher: () => () => void
   * }} Coordinator API.
   */
  function createArchiveCoordinator(archiveStore, hostAdapter, ui, logger) {
    const RPC_TIMEOUT_MS = 10000;
    /** @type {Promise<void>} */
    let queue = Promise.resolve();
    /** @type {string | null} */
    let activeProjectId = null;
    /** @type {Set<string>} */
    const suppressedIds = new Set();

    /**
     * Resolves a project's display name from live sidebarProjects or stored entry.
     * @param {string} projectId Canonical project ID.
     * @returns {string} Display name.
     */
    function resolveDisplayName(projectId) {
      const raw = hostAdapter.getRawState();
      const sidebar = isPlainObject(raw.sidebarProjects) ? raw.sidebarProjects : null;
      if (sidebar && Array.isArray(sidebar.projects)) {
        const match = sidebar.projects.find((p) => isPlainObject(p) && p.id === projectId);
        if (match && typeof match.name === "string" && match.name.trim().length > 0) {
          return match.name;
        }
      }
      return archiveStore.getArchivedProject(projectId)?.displayName ?? projectId;
    }

    /**
     * Enqueues a task on the global FIFO queue.
     * @param {() => Promise<void>} task Async task.
     * @returns {Promise<void>} Task completion promise.
     */
    function enqueue(task) {
      const next = queue.then(task, task);
      queue = next.catch(() => {});
      return next;
    }

    /**
     * Rolls back mutated conversation IDs with suppressedIds echo protection.
     * @param {string[]} mutatedIds IDs mutated so far.
     * @param {boolean} targetArchived Value to restore.
     * @param {string} opId Operation ID.
     * @returns {Promise<boolean>} True if all rollbacks succeeded.
     */
    async function rollbackIds(mutatedIds, targetArchived, opId) {
      if (mutatedIds.length === 0) return true;
      for (const cid of mutatedIds) {
        suppressedIds.add(cid);
      }
      let allOk = true;
      for (const cid of [...mutatedIds].reverse()) {
        try {
          await withTimeout(
            hostAdapter.updateConversationAnnotations(cid, { archived: targetArchived }),
            RPC_TIMEOUT_MS,
            `rollback(${cid})`
          );
        } catch (err) {
          if (!isNotFoundError(err)) {
            allOk = false;
            logger.error(`[${opId}] Rollback failed for ${cid}:`, err);
          }
        } finally {
          suppressedIds.delete(cid);
        }
      }
      return allOk;
    }

    /**
     * Archives a project and snapshots its active conversations.
     * @param {string} projectId Canonical project ID.
     * @returns {Promise<void>} Completion promise.
     */
    function archiveProject(projectId) {
      if (!EligibilityPolicy.isArchivableProject(projectId)) {
        return Promise.resolve();
      }
      if (hostAdapter.isDegraded?.()) {
        ui.toast({
          title: "Archive Project is in fail-open mode",
          body: "Host dependencies could not be discovered. Check the debug log in Settings.",
          kind: "warning"
        });
        return Promise.resolve();
      }
      if (activeProjectId === projectId) {
        ui.toast({ title: "Archive already in progress", kind: "info" });
        return Promise.resolve();
      }
      return enqueue(async () => {
        if (archiveStore.getPendingTransaction() !== null) {
          ui.toast({
            title: "Pending recovery transaction in progress",
            body: "Finish or clear the pending transaction in Settings before archiving another project.",
            kind: "warning"
          });
          return;
        }
        if (archiveStore.isArchived(projectId)) return;

        const raw = hostAdapter.getRawState();
        const ts = isPlainObject(raw.trajectorySummaries) ? raw.trajectorySummaries : null;
        const summaries = /** @type {Record<string, ConversationSummary>} */ (
          ts && isPlainObject(ts.summaries) ? ts.summaries : {}
        );
        const displayName = resolveDisplayName(projectId);
        const targetIds = EligibilityPolicy.selectActiveProjectConversations(summaries, projectId);
        const runningCount = targetIds.filter((cid) =>
          EligibilityPolicy.isRunningTask(summaries[cid])
        ).length;

        await ui.confirmArchiveWithLock(
          {
            projectName: displayName,
            totalCount: targetIds.length,
            runningCount
          },
          async () => {
            const opId = createOpId();
            activeProjectId = projectId;
            /** @type {string[]} */
            const mutatedIds = [];
            try {
              archiveStore.setPendingTransaction({
                opId,
                kind: "archive",
                phase: "executing",
                projectId,
                displayName,
                targetConversationIds: targetIds,
                attempts: 1,
                startedAt: new Date().toISOString()
              });

              for (const cid of targetIds) {
                await withTimeout(
                  hostAdapter.updateConversationAnnotations(cid, { archived: true }),
                  RPC_TIMEOUT_MS,
                  `archive(${cid})`
                );
                if (EligibilityPolicy.isRunningTask(summaries[cid])) {
                  await withTimeout(
                    hostAdapter.forceStopCascadeTree(cid),
                    RPC_TIMEOUT_MS,
                    `forceStopCascadeTree(${cid})`
                  );
                }
                mutatedIds.push(cid);
              }

              archiveStore.setArchivedProject({
                projectId,
                displayName,
                archivedAt: new Date().toISOString(),
                cascadeArchivedConversationIds: targetIds
              });
              archiveStore.clearPendingTransaction();
              hostAdapter.bumpProjection();
              ui.refreshSettings();
              logger.info(
                `[${opId}] Archived project "${displayName}" (${targetIds.length} conversations).`
              );
              ui.toast({ title: `Archived project "${displayName}"`, kind: "success" });
            } catch (err) {
              logger.error(`[${opId}] Archive failed for "${displayName}":`, err);
              const rolledBack = await rollbackIds(mutatedIds, false, opId);
              if (rolledBack) {
                archiveStore.clearPendingTransaction();
              }
              ui.toast({
                title: `Failed to archive "${displayName}"`,
                body: `Operation ${opId} failed and was rolled back.`,
                kind: "error"
              });
            } finally {
              activeProjectId = null;
            }
          }
        );
      });
    }

    /**
     * Unarchives a project and restores its snapshotted conversations.
     * @param {string} projectId Canonical project ID.
     * @param {{ trigger?: string, alreadyUnarchivedId?: string, fromReconcile?: boolean }} [options] Unarchive options.
     * @returns {Promise<void>} Completion promise.
     */
    function unarchiveProject(projectId, options = {}) {
      if (!EligibilityPolicy.isArchivableProject(projectId)) {
        return Promise.resolve();
      }
      if (hostAdapter.isDegraded?.()) {
        ui.toast({
          title: "Archive Project is in fail-open mode",
          body: "Host dependencies could not be discovered. Check the debug log in Settings.",
          kind: "warning"
        });
        return Promise.resolve();
      }
      if (activeProjectId === projectId) {
        return Promise.resolve();
      }
      return enqueue(async () => {
        const pending = archiveStore.getPendingTransaction();
        if (pending !== null && !options.fromReconcile) {
          ui.toast({
            title: "Pending recovery transaction in progress",
            body: "Finish or clear the pending transaction before unarchiving another project.",
            kind: "warning"
          });
          return;
        }
        const entry = archiveStore.getArchivedProject(projectId);
        if (!entry && !options.fromReconcile) return;

        const raw = hostAdapter.getRawState();
        const ts = isPlainObject(raw.trajectorySummaries) ? raw.trajectorySummaries : null;
        const summaries = /** @type {Record<string, ConversationSummary>} */ (
          ts && isPlainObject(ts.summaries) ? ts.summaries : {}
        );
        const displayName = entry?.displayName ?? resolveDisplayName(projectId);
        const snapshotIds = entry?.cascadeArchivedConversationIds ?? pending?.targetConversationIds ?? [];
        const targetIds = snapshotIds.filter(
          (cid) =>
            cid !== options.alreadyUnarchivedId &&
            Object.prototype.hasOwnProperty.call(summaries, cid) &&
            summaries[cid]?.annotations?.archived === true
        );

        const opId = options.fromReconcile && pending ? pending.opId : createOpId();
        activeProjectId = projectId;
        /** @type {string[]} */
        const mutatedIds = [];
        try {
          if (!options.fromReconcile) {
            archiveStore.setPendingTransaction({
              opId,
              kind: "unarchive",
              phase: "executing",
              projectId,
              displayName,
              targetConversationIds: targetIds,
              attempts: 1,
              startedAt: new Date().toISOString()
            });
          }

          for (const cid of targetIds) {
            try {
              await withTimeout(
                hostAdapter.updateConversationAnnotations(cid, { archived: false }),
                RPC_TIMEOUT_MS,
                `unarchive(${cid})`
              );
              mutatedIds.push(cid);
            } catch (err) {
              if (!isNotFoundError(err)) {
                throw err;
              }
            }
          }

          archiveStore.removeArchivedProject(projectId);
          archiveStore.clearPendingTransaction();
          hostAdapter.bumpProjection();
          ui.refreshSettings();
          logger.info(`[${opId}] Unarchived project "${displayName}".`);
          ui.toast({ title: `Unarchived project "${displayName}"`, kind: "info" });
        } catch (err) {
          logger.error(`[${opId}] Unarchive failed for "${displayName}":`, err);
          const rolledBack = await rollbackIds(mutatedIds, true, opId);
          if (rolledBack && !options.fromReconcile) {
            archiveStore.clearPendingTransaction();
          }
          ui.toast({
            title: `Failed to unarchive "${displayName}"`,
            body: `Operation ${opId} failed.`,
            kind: "error"
          });
        } finally {
          activeProjectId = null;
        }
      });
    }

    /**
     * Local-only escape hatch removing a project from archivedProjects without RPCs.
     * @param {string} projectId Canonical project ID.
     * @returns {void}
     */
    function forceRemoveArchivedProject(projectId) {
      archiveStore.removeArchivedProject(projectId);
      const pending = archiveStore.getPendingTransaction();
      if (pending && pending.projectId === projectId) {
        archiveStore.clearPendingTransaction();
      }
      hostAdapter.bumpProjection();
      ui.refreshSettings();
      ui.toast({ title: "Removed project from archive list", kind: "info" });
    }

    /**
     * Reconciles an unfinished pendingTransaction once after initial summaries load.
     * @returns {Promise<void>} Completion promise.
     */
    async function reconcileOnStartup() {
      const tx = archiveStore.getPendingTransaction();
      if (!tx) return;
      if (tx.attempts >= 3) {
        archiveStore.clearPendingTransaction();
        logger.error(`[${tx.opId}] Startup recovery exceeded 3 attempts for ${tx.projectId}.`);
        ui.toast({
          title: "Archive recovery stopped after 3 attempts",
          body: "Open BetterGravity Settings -> Archived Projects to recover manually.",
          kind: "warning"
        });
        return;
      }

      archiveStore.setPendingTransaction({
        ...tx,
        attempts: tx.attempts + 1
      });

      if (tx.kind === "archive") {
        const raw = hostAdapter.getRawState();
        const ts = isPlainObject(raw.trajectorySummaries) ? raw.trajectorySummaries : null;
        const summaries = /** @type {Record<string, ConversationSummary>} */ (
          ts && isPlainObject(ts.summaries) ? ts.summaries : {}
        );
        const toRestore = tx.targetConversationIds.filter(
          (cid) => summaries[cid]?.annotations?.archived === true
        );
        const ok = await rollbackIds(toRestore, false, tx.opId);
        if (ok) {
          archiveStore.clearPendingTransaction();
        }
      } else {
        await unarchiveProject(tx.projectId, { fromReconcile: true });
      }
    }

    /**
     * Watches trajectorySummaries for conversation unarchives or new conversations in archived projects.
     * @returns {() => void} Unsubscribe function.
     */
    function attachAutoUnarchiveWatcher() {
      /** @type {Map<string, boolean>} */
      const lastKnownArchived = new Map();
      let seeded = false;

      const raw = hostAdapter.getRawState();
      const ts = isPlainObject(raw.trajectorySummaries) ? raw.trajectorySummaries : null;
      if (ts && ts.hasLoadedInitialSummaries && isPlainObject(ts.summaries)) {
        const summaries = /** @type {Record<string, ConversationSummary>} */ (ts.summaries);
        for (const [cid, summary] of Object.entries(summaries)) {
          lastKnownArchived.set(cid, summary?.annotations?.archived === true);
        }
        seeded = true;
      }

      return hostAdapter.subscribeSummaries((nextSummaries, _prev, loaded) => {
        if (!loaded) return;
        if (!seeded) {
          for (const [cid, summary] of Object.entries(nextSummaries)) {
            lastKnownArchived.set(cid, summary?.annotations?.archived === true);
          }
          seeded = true;
          return;
        }

        /** @type {Map<string, string>} */
        const projectsToUnarchive = new Map();
        for (const [cid, summary] of Object.entries(nextSummaries)) {
          const isNowArchived = summary?.annotations?.archived === true;
          const wasKnown = lastKnownArchived.has(cid);
          const wasArchived = lastKnownArchived.get(cid) === true;
          lastKnownArchived.set(cid, isNowArchived);

          if (suppressedIds.has(cid)) {
            suppressedIds.delete(cid);
            continue;
          }
          if (!EligibilityPolicy.isEligibleConversation(summary)) continue;
          const pid = summary.trajectoryMetadata?.projectId;
          if (!pid || !archiveStore.isArchived(pid) || activeProjectId === pid) continue;

          const transitionedToActive = wasArchived && summary.annotations?.archived === false;
          const newActiveConversation = !wasKnown && summary.annotations?.archived !== true;
          if (transitionedToActive || newActiveConversation) {
            if (!projectsToUnarchive.has(pid)) {
              projectsToUnarchive.set(pid, cid);
            }
          }
        }

        for (const [pid, cid] of projectsToUnarchive.entries()) {
          void unarchiveProject(pid, {
            trigger: "conversation_unarchive",
            alreadyUnarchivedId: cid
          });
        }
      });
    }

    return {
      archiveProject,
      unarchiveProject,
      forceRemoveArchivedProject,
      reconcileOnStartup,
      attachAutoUnarchiveWatcher
    };
  }

  /**
   * Creates the UI controller for context menu, Projects switcher filter, settings section, and modals.
   * @param {PluginContext} pluginApi BetterGravity plugin context.
   * @param {ReturnType<typeof createArchiveStore>} archiveStore Persistent archive store.
   * @param {ReturnType<typeof createHostAdapter>} hostAdapter Host adapter.
   * @param {ReturnType<typeof createArchiveCoordinator>} coordinator Archive coordinator.
   * @param {ReturnType<typeof createDebugLogStore>} [debugLogStore] Optional editable debug log store.
   * @returns {{
   *   mount: () => void,
   *   confirmArchiveWithLock: (info: { projectName: string, totalCount: number, runningCount: number }, runWork: () => Promise<void>) => Promise<void>,
   *   refreshSettings: () => void,
   *   dispose: () => void
   * }} UI controller API.
   */
  function createUiSurfaceController(pluginApi, archiveStore, hostAdapter, coordinator, debugLogStore) {
    /** @type {Unpatch | null} */
    let unpatchContextMenu = null;
    /** @type {(() => void) | null} */
    let unobserveSwitcher = null;
    /** @type {SettingsSectionHandle | null} */
    let settingsHandle = null;
    /** @type {"active" | "only-archived"} */
    let filterMode = "active";
    /** @type {HTMLElement[]} */
    const injectedNodes = [];
    /** @type {Array<() => void>} */
    const cleanupCallbacks = [];
    let disposed = false;

    /**
     * Refreshes the Archived Projects settings section if mounted.
     * @returns {void}
     */
    function refreshSettings() {
      if (settingsHandle && !disposed) {
        settingsHandle.refresh();
      }
    }

    /**
     * Shows a confirmation dialog for archiving a project, locks the entire UI
     * and turns the confirm button into a non-clickable loader until work finishes.
     * @param {{ projectName: string, totalCount: number, runningCount: number }} info Project summary.
     * @param {() => Promise<void>} runWork Async archive operation to execute upon confirmation.
     * @returns {Promise<void>} Resolves when cancelled or after archive completes.
     */
    function confirmArchiveWithLock(info, runWork) {
      return new Promise((resolve) => {
        let isLocked = false;
        let settled = false;

        const backdrop = document.createElement("div");
        backdrop.className = "ag-archive-backdrop";
        const dialog = document.createElement("div");
        dialog.className = "ag-archive-dialog";
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");
        dialog.addEventListener("click", (ev) => ev.stopPropagation());

        const header = document.createElement("div");
        header.className = "ag-archive-dialog-header";
        const titleEl = document.createElement("h3");
        titleEl.className = "ag-archive-dialog-title";
        titleEl.textContent = `Archive "${info.projectName}"?`;
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = pluginApi.ui.classes.buttonQuiet;
        closeBtn.textContent = "×";
        closeBtn.setAttribute("aria-label", "Close");
        header.appendChild(titleEl);
        header.appendChild(closeBtn);

        const bodyEl = document.createElement("div");
        bodyEl.className = "ag-archive-dialog-body";
        bodyEl.textContent = `This will hide "${info.projectName}" from the sidebar and archive ${info.totalCount} active conversation(s). Project folders and files on disk will not be modified.`;

        dialog.appendChild(header);
        dialog.appendChild(bodyEl);

        if (info.runningCount > 0) {
          const warnEl = document.createElement("div");
          warnEl.className = "ag-archive-dialog-warning";
          warnEl.textContent = `${info.runningCount} active conversation(s) currently have running tasks that will be stopped.`;
          dialog.appendChild(warnEl);
        }

        const footer = document.createElement("div");
        footer.className = "ag-archive-dialog-footer";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = `${pluginApi.ui.classes.buttonQuiet} ag-archive-dialog-btn`;
        cancelBtn.textContent = "Cancel";

        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = `${pluginApi.ui.classes.button} ag-archive-dialog-btn`;
        confirmBtn.textContent = "Confirm Archive";

        footer.appendChild(cancelBtn);
        footer.appendChild(confirmBtn);
        dialog.appendChild(footer);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);

        /**
         * Blocks all user input across the entire window while archiving is in progress.
         * @param {Event} ev DOM event.
         * @returns {void}
         */
        function blockAllWhileLocked(ev) {
          if (!isLocked) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === "function") {
            ev.stopImmediatePropagation();
          }
        }

        /**
         * Handles Escape key while unlocked, or blocks all keys while locked.
         * @param {KeyboardEvent} ev Keyboard event.
         * @returns {void}
         */
        function onKeyDown(ev) {
          if (ev.key === "Escape" && !isLocked) {
            ev.preventDefault();
            ev.stopPropagation();
            cleanupAndResolve();
          } else if (isLocked) {
            ev.preventDefault();
            ev.stopPropagation();
            ev.stopImmediatePropagation();
          }
        }

        /**
         * Unmounts the backdrop and releases global event blockers.
         * @returns {void}
         */
        function forceClose() {
          isLocked = false;
          document.removeEventListener("keydown", onKeyDown, true);
          window.removeEventListener("pointerdown", blockAllWhileLocked, true);
          window.removeEventListener("mousedown", blockAllWhileLocked, true);
          window.removeEventListener("click", blockAllWhileLocked, true);
          window.removeEventListener("contextmenu", blockAllWhileLocked, true);
          if (backdrop.parentNode) {
            backdrop.parentNode.removeChild(backdrop);
          }
          if (!settled) {
            settled = true;
            resolve();
          }
        }

        /**
         * Closes the modal when cancelled before confirmation.
         * @returns {void}
         */
        function cleanupAndResolve() {
          if (isLocked) return;
          forceClose();
        }

        backdrop.addEventListener("click", cleanupAndResolve);
        closeBtn.addEventListener("click", cleanupAndResolve);
        cancelBtn.addEventListener("click", cleanupAndResolve);
        document.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("pointerdown", blockAllWhileLocked, true);
        window.addEventListener("mousedown", blockAllWhileLocked, true);
        window.addEventListener("click", blockAllWhileLocked, true);
        window.addEventListener("contextmenu", blockAllWhileLocked, true);

        confirmBtn.addEventListener("click", async () => {
          if (isLocked) return;
          isLocked = true;
          backdrop.classList.add("ag-archive-locked");
          closeBtn.disabled = true;
          closeBtn.style.visibility = "hidden";
          cancelBtn.disabled = true;
          cancelBtn.style.display = "none";
          confirmBtn.disabled = true;
          confirmBtn.textContent = "";
          const spinner = document.createElement("span");
          spinner.className = "ag-archive-spinner";
          const label = document.createElement("span");
          label.textContent = "Archiving…";
          confirmBtn.appendChild(spinner);
          confirmBtn.appendChild(label);

          try {
            await runWork();
          } finally {
            forceClose();
          }
        });
      });
    }

    /**
     * Resolves projectId from a DOM element's React Fiber props.
     * @param {Element} el DOM element.
     * @returns {string | undefined} Project ID if found.
     */
    function readProjectIdFromFiber(el) {
      /** @type {string | undefined} */
      let found;
      pluginApi.react.findOwner(
        el,
        (fiber) => {
          const props = fiber.memoizedProps;
          if (!isPlainObject(props)) return false;
          if (typeof props.projectId === "string") {
            found = props.projectId;
            return true;
          }
          if (isPlainObject(props.project) && typeof props.project.id === "string") {
            found = props.project.id;
            return true;
          }
          return false;
        },
        25
      );
      return found;
    }

    /**
     * Filters a project list according to the active switcher filterMode.
     * @param {SidebarProject[]} projects Raw projects list.
     * @returns {SidebarProject[]} Filtered list.
     */
    function filterSwitcherProjects(projects) {
      if (hostAdapter.isDegraded() || disposed) return projects;
      const archivedSet = archiveStore.getArchivedSet();
      if (filterMode === "only-archived") {
        return projects.filter(
          (p) => EligibilityPolicy.isArchivableProject(p?.id) && archivedSet.has(p.id)
        );
      }
      if (archivedSet.size === 0) return projects;
      return projects.filter(
        (p) => !EligibilityPolicy.isArchivableProject(p?.id) || !archivedSet.has(p.id)
      );
    }

    /**
     * Mounts the Projects switcher filter UI and data-boundary projection.
     * @param {Element} inputEl Search projects input element.
     * @returns {void}
     */
    function attachSwitcherFilter(inputEl) {
      const dialogEl = inputEl.closest("[role=\"dialog\"]") ?? inputEl.parentElement;
      if (!dialogEl) return;
      const activeDialog = dialogEl;

      void pluginApi.dom
        .waitFor("[role=\"listbox\"], [role=\"option\"]", { within: activeDialog, timeout: 500 })
        .catch(() => {
          if (!disposed && activeDialog.isConnected) {
            hostAdapter.setDegraded(true, "Projects switcher list anchor missing within 500ms.");
          }
        });

      const provider = hostAdapter.findProjectsProvider(activeDialog);
      if (provider && Array.isArray(provider.projects)) {
        const originalDescriptor = Object.getOwnPropertyDescriptor(provider, "projects");
        const baseProjects = provider.projects;
        try {
          Object.defineProperty(provider, "projects", {
            configurable: true,
            enumerable: true,
            get: () => filterSwitcherProjects(baseProjects)
          });
          cleanupCallbacks.push(() => {
            if (originalDescriptor) {
              Object.defineProperty(provider, "projects", originalDescriptor);
            } else {
              delete /** @type {Record<string, unknown>} */ (provider).projects;
              provider.projects = baseProjects;
            }
          });
        } catch {
          // Non-configurable provider; fail open cleanly
        }
      }

      const wrap = pluginApi.ui.element("div", { className: "ag-archive-filter-wrap" });
      const btn = pluginApi.ui.element(
        "button",
        {
          type: "button",
          className: "ag-archive-filter-btn",
          "aria-haspopup": "menu",
          "aria-expanded": "false",
          "aria-pressed": filterMode === "only-archived" ? "true" : "false"
        },
        [filterMode === "only-archived" ? "Only Archived" : "Filter"]
      );

      /** @type {HTMLElement | null} */
      let popover = null;

      /**
       * Closes the filter popover if open.
       * @returns {void}
       */
      function closePopover() {
        if (popover && popover.parentNode) {
          popover.parentNode.removeChild(popover);
        }
        popover = null;
        btn.setAttribute("aria-expanded", "false");
      }

      /**
       * Updates filterMode and refreshes inline row actions.
       * @param {"active" | "only-archived"} nextMode Next filter mode.
       * @returns {void}
       */
      function setFilterMode(nextMode) {
        filterMode = nextMode;
        btn.setAttribute("aria-pressed", nextMode === "only-archived" ? "true" : "false");
        btn.textContent = nextMode === "only-archived" ? "Only Archived" : "Filter";
        closePopover();
        hostAdapter.bumpProjection();
        if (nextMode === "only-archived") {
          for (const row of activeDialog.querySelectorAll("[role=\"option\"]")) {
            if (row.querySelector(".ag-archive-inline-unarchive")) continue;
            const pid = readProjectIdFromFiber(row);
            if (!pid || !archiveStore.isArchived(pid)) continue;
            const unarchiveBtn = pluginApi.ui.element(
              "button",
              { type: "button", className: "ag-archive-inline-unarchive" },
              ["Unarchive"]
            );
            unarchiveBtn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              void coordinator.unarchiveProject(pid);
            });
            row.appendChild(unarchiveBtn);
          }
        }
      }

      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (popover) {
          closePopover();
          return;
        }
        btn.setAttribute("aria-expanded", "true");
        const activeOpt = pluginApi.ui.element(
          "button",
          { type: "button", className: "ag-archive-filter-option" },
          ["Active Projects"]
        );
        activeOpt.addEventListener("click", () => setFilterMode("active"));
        const archivedOpt = pluginApi.ui.element(
          "button",
          { type: "button", className: "ag-archive-filter-option" },
          ["Only Archived"]
        );
        archivedOpt.addEventListener("click", () => setFilterMode("only-archived"));
        popover = pluginApi.ui.element("div", { className: "ag-archive-filter-popover", role: "menu" }, [
          activeOpt,
          archivedOpt
        ]);
        wrap.appendChild(popover);
      });

      const onDocClick = (/** @type {MouseEvent} */ ev) => {
        if (popover && !wrap.contains(/** @type {Node} */ (ev.target))) {
          closePopover();
        }
      };
      const onKeyDown = (/** @type {KeyboardEvent} */ ev) => {
        if (ev.key === "Escape") {
          closePopover();
        }
      };
      document.addEventListener("click", onDocClick);
      document.addEventListener("keydown", onKeyDown);
      cleanupCallbacks.push(() => {
        document.removeEventListener("click", onDocClick);
        document.removeEventListener("keydown", onKeyDown);
        filterMode = "active";
        closePopover();
      });

      wrap.appendChild(btn);
      inputEl.parentElement?.appendChild(wrap);
      injectedNodes.push(wrap);
    }

    /**
     * Registers all BetterGravity UI hooks (contextMenu, dom.observe, settings).
     * @returns {void}
     */
    function mount() {
      unpatchContextMenu = pluginApi.ui.contextMenu((menu) => {
        if (!menu.trigger || !menu.has("group-header-delete-item")) {
          return undefined;
        }
        const projectId = readProjectIdFromFiber(menu.trigger);
        if (!EligibilityPolicy.isArchivableProject(projectId)) {
          return undefined;
        }
        const archived = archiveStore.isArchived(projectId);
        return [
          {
            label: archived ? "Unarchive Project" : "Archive Project",
            icon: archived ? pluginApi.ui.icons.refresh : pluginApi.ui.icons.folder,
            onSelect: () => {
              if (archived) {
                void coordinator.unarchiveProject(projectId);
              } else {
                void coordinator.archiveProject(projectId);
              }
            }
          }
        ];
      });

      unobserveSwitcher = pluginApi.dom.observe(
        "input[placeholder=\"Search projects...\"]",
        (el) => attachSwitcherFilter(el)
      );

      pluginApi.settings.define({
        debugLogging: {
          type: "boolean",
          label: "Enable verbose debug logging",
          description: "Record detailed diagnostic entries in the editable debug log below.",
          default: true
        },
        status: {
          type: "note",
          label: "Status",
          read: () => (hostAdapter.isDegraded() ? "Degraded / Fail-Open" : "Active")
        }
      });

      settingsHandle = pluginApi.ui.settingsSection({
        label: "Archived Projects",
        render(container) {
          const entries = archiveStore.listArchivedProjects();
          if (entries.length === 0) {
            container.appendChild(
              pluginApi.ui.element("p", { className: pluginApi.ui.classes.subtitle }, [
                "No archived projects."
              ])
            );
          } else {
            const list = pluginApi.ui.element("div", { className: "ag-archive-settings-list" });
            for (const entry of entries) {
              const title = pluginApi.ui.element("strong", {}, [entry.displayName]);
              const metaText = `${entry.projectId} · ${entry.cascadeArchivedConversationIds.length} conversation(s)`;
              const meta = pluginApi.ui.element("span", { className: pluginApi.ui.classes.subtitle }, [
                metaText
              ]);
              const metaBox = pluginApi.ui.element("div", { className: "ag-archive-settings-meta" }, [
                title,
                meta
              ]);
              const unarchiveBtn = pluginApi.ui.element(
                "button",
                { type: "button", className: pluginApi.ui.classes.button },
                ["Unarchive"]
              );
              unarchiveBtn.addEventListener("click", () => {
                void coordinator.unarchiveProject(entry.projectId);
              });
              const forceRemoveBtn = pluginApi.ui.element(
                "button",
                { type: "button", className: pluginApi.ui.classes.buttonQuiet },
                ["Force Remove from Archive List"]
              );
              forceRemoveBtn.addEventListener("click", () => {
                coordinator.forceRemoveArchivedProject(entry.projectId);
              });
              const actions = pluginApi.ui.element("div", { className: "ag-archive-settings-actions" }, [
                unarchiveBtn,
                forceRemoveBtn
              ]);
              const row = pluginApi.ui.element("div", { className: "ag-archive-settings-row" }, [
                metaBox,
                actions
              ]);
              list.appendChild(row);
            }
            container.appendChild(list);
          }

          if (debugLogStore) {
            const debugSection = pluginApi.ui.element("div", { className: "ag-archive-debug-section" });
            const debugHeading = pluginApi.ui.element("strong", {}, ["Debug Log (archive-project-debug.log)"]);
            const textarea = /** @type {HTMLTextAreaElement} */ (
              pluginApi.ui.element("textarea", {
                className: "ag-archive-debug-textarea",
                spellcheck: "false"
              })
            );
            textarea.value = debugLogStore.getText();

            const saveBtn = pluginApi.ui.element(
              "button",
              { type: "button", className: pluginApi.ui.classes.button },
              ["Save Log"]
            );
            saveBtn.addEventListener("click", () => {
              debugLogStore.setText(textarea.value);
              pluginApi.ui.toast({ title: "Saved debug log", kind: "success" });
            });

            const downloadBtn = pluginApi.ui.element(
              "button",
              { type: "button", className: pluginApi.ui.classes.buttonQuiet },
              ["Download .log"]
            );
            downloadBtn.addEventListener("click", () => {
              const blob = new Blob([textarea.value], { type: "text/plain;charset=utf-8" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = "archive-project-debug.log";
              a.click();
              URL.revokeObjectURL(url);
            });

            const clearBtn = pluginApi.ui.element(
              "button",
              { type: "button", className: pluginApi.ui.classes.buttonQuiet },
              ["Clear Log"]
            );
            clearBtn.addEventListener("click", () => {
              debugLogStore.clear();
              textarea.value = "";
            });

            const debugActions = pluginApi.ui.element("div", { className: "ag-archive-settings-actions" }, [
              saveBtn,
              downloadBtn,
              clearBtn
            ]);
            debugSection.appendChild(debugHeading);
            debugSection.appendChild(textarea);
            debugSection.appendChild(debugActions);
            container.appendChild(debugSection);
          }
        }
      });
    }

    /**
     * Removes all registered UI hooks and injected DOM elements.
     * @returns {void}
     */
    function dispose() {
      disposed = true;
      filterMode = "active";
      if (unpatchContextMenu) {
        unpatchContextMenu();
        unpatchContextMenu = null;
      }
      if (unobserveSwitcher) {
        unobserveSwitcher();
        unobserveSwitcher = null;
      }
      if (settingsHandle) {
        settingsHandle.remove();
        settingsHandle = null;
      }
      for (const cb of cleanupCallbacks.splice(0)) {
        cb();
      }
      for (const node of injectedNodes.splice(0)) {
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      }
    }

    return {
      mount,
      confirmArchiveWithLock,
      refreshSettings,
      dispose
    };
  }

  /**
   * Bootstraps the Archive Project plugin inside BetterGravity's renderer page.
   * @returns {Promise<void>} Startup completion promise.
   */
  async function bootstrapPlugin() {
    const debugLogStore = createDebugLogStore(
      plugin.storage,
      plugin.log,
      () => plugin.settings.get("debugLogging") !== false
    );
    const archiveStore = createArchiveStore(plugin.storage, debugLogStore);
    archiveStore.load();
    const hostAdapter = createHostAdapter(plugin, archiveStore);

    /** @type {ReturnType<typeof createUiSurfaceController> | null} */
    let uiController = null;
    const coordinator = createArchiveCoordinator(
      archiveStore,
      hostAdapter,
      {
        toast: (opts) => plugin.ui.toast(opts),
        confirmArchiveWithLock: (info, runWork) =>
          uiController ? uiController.confirmArchiveWithLock(info, runWork) : Promise.resolve(),
        refreshSettings: () => uiController?.refreshSettings()
      },
      debugLogStore
    );

    uiController = createUiSurfaceController(plugin, archiveStore, hostAdapter, coordinator, debugLogStore);
    uiController.mount();

    const ready = await hostAdapter.bootstrap();
    /** @type {(() => void) | null} */
    let unsubscribeWatcher = null;
    if (ready) {
      unsubscribeWatcher = coordinator.attachAutoUnarchiveWatcher();
      await coordinator.reconcileOnStartup();
    }

    plugin.onDispose(() => {
      if (unsubscribeWatcher) {
        unsubscribeWatcher();
        unsubscribeWatcher = null;
      }
      uiController?.dispose();
      hostAdapter.dispose();
    });
  }

  if (typeof globalThis.__archiveProjectTestHooks === "function") {
    globalThis.__archiveProjectTestHooks({
      createArchiveStore,
      createDebugLogStore,
      EligibilityPolicy,
      projectSidebarState,
      createStateProjector,
      createHostAdapter,
      createArchiveCoordinator,
      createUiSurfaceController
    });
    return;
  }

  void bootstrapPlugin();
})();
