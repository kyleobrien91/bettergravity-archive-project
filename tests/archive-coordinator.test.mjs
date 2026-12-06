import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Loads classic-script hooks from archive-project/index.js in an isolated globalThis scope.
 * @returns {Record<string, any>} Exported internal hooks.
 */
function loadPluginHooks() {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "archive-project/index.js"),
    "utf8"
  );
  /** @type {Record<string, any> | undefined} */
  let captured;
  new Function("globalThis", source)({
    __archiveProjectTestHooks: (hooks) => {
      captured = hooks;
    }
  });
  assert.ok(captured);
  return captured;
}

/**
 * Creates a fake Redux store, agentService, and UI harness for ArchiveCoordinator tests.
 * @param {{
 *   summaries?: Record<string, any>,
 *   projects?: Array<{ id: string, name: string }>,
 *   hasLoadedInitialSummaries?: boolean,
 *   storageInit?: Record<string, unknown>,
 *   confirmModal?: boolean
 * }} [opts] Harness options.
 */
function createHarness(opts = {}) {
  const hooks = loadPluginHooks();
  const storageMap = new Map(Object.entries(opts.storageInit ?? {}));
  const storage = {
    get: (k, f) => (storageMap.has(k) ? storageMap.get(k) : f),
    set: (k, v) => storageMap.set(k, structuredClone(v)),
    delete: (k) => storageMap.delete(k),
    keys: () => [...storageMap.keys()]
  };
  const logs = { info: [], warn: [], error: [] };
  const logger = {
    info: (...a) => logs.info.push(a.join(" ")),
    warn: (...a) => logs.warn.push(a.join(" ")),
    error: (...a) => logs.error.push(a.join(" "))
  };
  const toasts = [];
  const modalCalls = [];
  let confirmModal = opts.confirmModal ?? true;
  const ui = {
    toast: (t) => {
      toasts.push(t);
      return { dismiss() {} };
    },
    confirmArchiveWithLock: async (info, runWork) => {
      modalCalls.push(info);
      if (confirmModal) {
        await runWork();
      }
    },
    refreshSettings: () => {}
  };

  let rawState = {
    sidebarProjects: {
      enabled: true,
      projects: opts.projects ?? [
        { id: "outside-of-project", name: "Outside of Project" },
        { id: "p1", name: "Project One" },
        { id: "p2", name: "Project Two" }
      ]
    },
    trajectorySummaries: {
      hasLoadedInitialSummaries: opts.hasLoadedInitialSummaries ?? true,
      summaries: structuredClone(opts.summaries ?? {})
    }
  };

  const listeners = new Set();
  const stoppedCascades = [];
  let failOnCascade = null;
  let notFoundOnCascade = new Set();

  const store = {
    getState: () => rawState,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispatch: (action) => {
      if (action?.type === "@@archive-project/REFRESH") {
        for (const fn of listeners) fn();
      }
    }
  };

  const agentService = {
    updateConversationAnnotations: async (cid, annotations) => {
      const id = Array.isArray(cid) ? cid[0] : cid;
      if (notFoundOnCascade.has(id)) {
        const err = new Error(`Conversation ${id} not_found`);
        err.code = "not_found";
        throw err;
      }
      if (failOnCascade && failOnCascade(id, annotations)) {
        throw new Error(`Simulated failure on ${id}`);
      }
      const nextSummaries = { ...rawState.trajectorySummaries.summaries };
      const existing = nextSummaries[id];
      if (existing) {
        nextSummaries[id] = {
          ...existing,
          annotations: { ...(existing.annotations ?? {}), ...annotations }
        };
      }
      rawState = {
        ...rawState,
        trajectorySummaries: {
          ...rawState.trajectorySummaries,
          summaries: nextSummaries
        }
      };
      for (const fn of listeners) fn();
    },
    forceStopCascadeTree: async ({ conversationId }) => {
      stoppedCascades.push(conversationId);
    }
  };

  const archiveStore = hooks.createArchiveStore(storage, logger);
  archiveStore.load();

  let degraded = false;
  let revision = 0;
  const hostAdapter = {
    getRawState: () => rawState,
    isDegraded: () => degraded,
    setDegraded: (v) => {
      degraded = v;
    },
    bumpProjection: () => {
      revision += 1;
      store.dispatch({ type: "@@archive-project/REFRESH" });
    },
    getRevision: () => revision,
    updateConversationAnnotations: agentService.updateConversationAnnotations,
    forceStopCascadeTree: (cid) => agentService.forceStopCascadeTree({ conversationId: cid }),
    subscribeSummaries: (onChange) => {
      let prev = rawState.trajectorySummaries.summaries;
      return store.subscribe(() => {
        const next = rawState.trajectorySummaries.summaries;
        if (next === prev) return;
        const old = prev;
        prev = next;
        onChange(next, old, rawState.trajectorySummaries.hasLoadedInitialSummaries);
      });
    }
  };

  const coordinator = hooks.createArchiveCoordinator(archiveStore, hostAdapter, ui, logger);

  return {
    hooks,
    archiveStore,
    hostAdapter,
    coordinator,
    toasts,
    modalCalls,
    stoppedCascades,
    logs,
    setFailOnCascade: (fn) => {
      failOnCascade = fn;
    },
    setNotFoundOnCascade: (ids) => {
      notFoundOnCascade = new Set(ids);
    },
    setConfirmModal: (v) => {
      confirmModal = v;
    },
    mutateSummaries: (mutator) => {
      const next = mutator(structuredClone(rawState.trajectorySummaries.summaries));
      rawState = {
        ...rawState,
        trajectorySummaries: {
          ...rawState.trajectorySummaries,
          summaries: next
        }
      };
      for (const fn of listeners) fn();
    }
  };
}

describe("ArchiveCoordinator", () => {
  it("archives active conversations only and unarchives only the snapshot (CUJ 1 & 2)", async () => {
    const h = createHarness({
      summaries: {
        c1: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: false } },
        c2: { trajectoryMetadata: { projectId: "p1" }, annotations: {} },
        cOld: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } }
      }
    });

    await h.coordinator.archiveProject("p1");
    assert.equal(h.archiveStore.isArchived("p1"), true);
    assert.deepEqual(
      h.archiveStore.getArchivedProject("p1").cascadeArchivedConversationIds,
      ["c1", "c2"]
    );
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.c1.annotations.archived, true);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.cOld.annotations.archived, true);

    await h.coordinator.unarchiveProject("p1");
    assert.equal(h.archiveStore.isArchived("p1"), false);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.c1.annotations.archived, false);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.c2.annotations.archived, false);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.cOld.annotations.archived, true);
  });

  it("handles 0-conversation project archive cleanly", async () => {
    const h = createHarness({ summaries: {} });
    await h.coordinator.archiveProject("p1");
    assert.equal(h.archiveStore.isArchived("p1"), true);
    assert.deepEqual(h.archiveStore.getArchivedProject("p1").cascadeArchivedConversationIds, []);
  });

  it("prompts once via modal for running tasks and stops cascade on confirm, or aborts on cancel", async () => {
    const h = createHarness({
      summaries: {
        cRun: { trajectoryMetadata: { projectId: "p1" }, notFullyIdle: true, status: 2 }
      },
      confirmModal: false
    });
    await h.coordinator.archiveProject("p1");
    assert.equal(h.modalCalls.length, 1);
    assert.equal(h.archiveStore.isArchived("p1"), false);
    assert.deepEqual(h.stoppedCascades, []);

    h.setConfirmModal(true);
    await h.coordinator.archiveProject("p1");
    assert.equal(h.modalCalls.length, 2);
    assert.equal(h.archiveStore.isArchived("p1"), true);
    assert.deepEqual(h.stoppedCascades, ["cRun"]);
  });

  it("rolls back mutated IDs on mid-batch archive failure without echo", async () => {
    const h = createHarness({
      summaries: {
        c1: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: false } },
        c2: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: false } }
      }
    });
    h.setFailOnCascade((id, ann) => id === "c2" && ann.archived === true);

    await h.coordinator.archiveProject("p1");
    assert.equal(h.archiveStore.isArchived("p1"), false);
    assert.equal(h.archiveStore.getPendingTransaction(), null);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.c1.annotations.archived, false);
    assert.ok(h.toasts.some((t) => t.kind === "error"));
  });

  it("skips and prunes NOT_FOUND conversations during unarchive", async () => {
    const h = createHarness({
      summaries: {
        c1: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } },
        c2: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } }
      },
      storageInit: {
        "archive-project:state": {
          schemaVersion: 1,
          archivedProjects: {
            p1: {
              projectId: "p1",
              displayName: "Project One",
              archivedAt: "2026-12-06T00:00:00.000Z",
              cascadeArchivedConversationIds: ["c1", "c2"]
            }
          },
          pendingTransaction: null
        }
      }
    });
    h.setNotFoundOnCascade(["c1"]);
    await h.coordinator.unarchiveProject("p1");
    assert.equal(h.archiveStore.isArchived("p1"), false);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.c2.annotations.archived, false);
  });

  it("reconciles interrupted transactions on startup, increments attempts, and blocks other projects while unresolved", async () => {
    const h = createHarness({
      summaries: {
        c1: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } }
      },
      storageInit: {
        "archive-project:state": {
          schemaVersion: 1,
          archivedProjects: {},
          pendingTransaction: {
            opId: "op-crash",
            kind: "archive",
            phase: "executing",
            projectId: "p1",
            displayName: "Project One",
            targetConversationIds: ["c1"],
            attempts: 1,
            startedAt: "2026-12-06T00:00:00.000Z"
          }
        }
      }
    });

    // While pendingTransaction exists, archiving another project is blocked
    await h.coordinator.archiveProject("p2");
    assert.equal(h.archiveStore.isArchived("p2"), false);

    // Startup reconciliation rolls back c1 and clears pendingTransaction
    await h.coordinator.reconcileOnStartup();
    assert.equal(h.archiveStore.getPendingTransaction(), null);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.c1.annotations.archived, false);
  });

  it("caps startup unarchive retries at attempts >= 3", async () => {
    const h = createHarness({
      summaries: {
        c1: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } }
      },
      storageInit: {
        "archive-project:state": {
          schemaVersion: 1,
          archivedProjects: {
            p1: {
              projectId: "p1",
              displayName: "Project One",
              archivedAt: "2026-12-06T00:00:00.000Z",
              cascadeArchivedConversationIds: ["c1"]
            }
          },
          pendingTransaction: {
            opId: "op-stuck",
            kind: "unarchive",
            phase: "executing",
            projectId: "p1",
            displayName: "Project One",
            targetConversationIds: ["c1"],
            attempts: 3,
            startedAt: "2026-12-06T00:00:00.000Z"
          }
        }
      }
    });

    await h.coordinator.reconcileOnStartup();
    assert.equal(h.archiveStore.getPendingTransaction(), null);
    assert.ok(h.toasts.some((t) => t.kind === "warning"));
  });

  it("auto-unarchives project when a conversation is unarchived or newly created (CUJ 3)", async () => {
    const h = createHarness({
      summaries: {
        c1: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } },
        c2: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } }
      },
      storageInit: {
        "archive-project:state": {
          schemaVersion: 1,
          archivedProjects: {
            p1: {
              projectId: "p1",
              displayName: "Project One",
              archivedAt: "2026-12-06T00:00:00.000Z",
              cascadeArchivedConversationIds: ["c1", "c2"]
            }
          },
          pendingTransaction: null
        }
      }
    });
    h.coordinator.attachAutoUnarchiveWatcher();

    // Read-only metadata touch without changing archived leaves p1 archived
    h.mutateSummaries((s) => {
      s.c1.notFullyIdle = false;
      return s;
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.archiveStore.isArchived("p1"), true);

    // Unarchiving c1 auto-unarchives p1 and c2
    h.mutateSummaries((s) => {
      s.c1.annotations.archived = false;
      return s;
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(h.archiveStore.isArchived("p1"), false);
    assert.equal(h.hostAdapter.getRawState().trajectorySummaries.summaries.c2.annotations.archived, false);
  });
});
