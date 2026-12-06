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
  const testGlobal = {
    __archiveProjectTestHooks: (hooks) => {
      captured = hooks;
    }
  };
  new Function("globalThis", source)(testGlobal);
  assert.ok(captured, "Expected __archiveProjectTestHooks to be invoked");
  return captured;
}

/**
 * Creates an in-memory PluginStorage mock.
 * @param {Record<string, unknown>} [initial] Initial entries.
 * @returns {{ get: (k: string, f?: unknown) => unknown, set: (k: string, v: unknown) => void, delete: (k: string) => void, keys: () => string[] }} Mock storage.
 */
function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get(key, fallback) {
      return map.has(key) ? map.get(key) : fallback;
    },
    set(key, value) {
      map.set(key, structuredClone(value));
    },
    delete(key) {
      map.delete(key);
    },
    keys() {
      return [...map.keys()];
    }
  };
}

describe("ArchiveStore", () => {
  const { createArchiveStore } = loadPluginHooks();
  const noopLogger = { info() {}, warn() {}, error() {} };

  it("initializes empty schemaVersion 1 state when storage is empty", () => {
    const storage = createMemoryStorage();
    const store = createArchiveStore(storage, noopLogger);
    const state = store.load();
    assert.equal(state.schemaVersion, 1);
    assert.deepEqual(state.archivedProjects, {});
    assert.equal(state.pendingTransaction, null);
  });

  it("falls back to clean defaults and warns on malformed storage data", () => {
    const warnings = [];
    const logger = { info() {}, warn: (msg) => warnings.push(msg), error() {} };
    const storage = createMemoryStorage({ "archive-project:state": "corrupt-json" });
    const store = createArchiveStore(storage, logger);
    const state = store.load();
    assert.equal(state.schemaVersion, 1);
    assert.deepEqual(state.archivedProjects, {});
    assert.equal(state.pendingTransaction, null);
    assert.equal(warnings.length, 1);
  });

  it("persists archived projects and 2-write pendingTransaction lifecycle", () => {
    const storage = createMemoryStorage();
    const store = createArchiveStore(storage, noopLogger);
    store.load();

    store.setPendingTransaction({
      opId: "op-1",
      kind: "archive",
      phase: "executing",
      projectId: "proj-1",
      displayName: "Project 1",
      targetConversationIds: ["c1", "c2"],
      attempts: 1,
      startedAt: "2026-12-06T00:00:00.000Z"
    });
    assert.equal(store.getPendingTransaction()?.opId, "op-1");

    store.setArchivedProject({
      projectId: "proj-1",
      displayName: "Project 1",
      archivedAt: "2026-12-06T00:00:01.000Z",
      cascadeArchivedConversationIds: ["c1", "c2"]
    });
    store.clearPendingTransaction();

    const reloaded = createArchiveStore(storage, noopLogger);
    reloaded.load();
    assert.equal(reloaded.isArchived("proj-1"), true);
    assert.equal(reloaded.getPendingTransaction(), null);
    assert.deepEqual(reloaded.getArchivedProject("proj-1")?.cascadeArchivedConversationIds, ["c1", "c2"]);

    reloaded.removeArchivedProject("proj-1");
    assert.equal(reloaded.isArchived("proj-1"), false);
  });

  it("appends, edits, and clears the persistent debug log", () => {
    const { createDebugLogStore } = loadPluginHooks();
    const storage = createMemoryStorage();
    const debugLog = createDebugLogStore(storage, noopLogger, () => true);

    debugLog.info("Started archive");
    debugLog.debug("Details");
    assert.match(debugLog.getText(), /\[INFO\] Started archive/);
    assert.match(debugLog.getText(), /\[DEBUG\] Details/);

    debugLog.setText("edited log line");
    assert.equal(debugLog.getText(), "edited log line");

    debugLog.clear();
    assert.equal(debugLog.getText(), "");
  });
});
