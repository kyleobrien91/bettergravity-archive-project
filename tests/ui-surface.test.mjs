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

describe("UiSurfaceController", () => {
  const hooks = loadPluginHooks();

  it("gates contextMenu on group-header-delete-item and EligibilityPolicy", () => {
    let menuContributor = null;
    const archivedIds = new Set(["p1"]);
    const archiveStore = {
      isArchived: (id) => archivedIds.has(id),
      listArchivedProjects: () => []
    };
    const hostAdapter = {
      isDegraded: () => false,
      setDegraded() {},
      bumpProjection() {},
      findProjectsProvider: () => null
    };
    const unarchiveCalls = [];
    const archiveCalls = [];
    const coordinator = {
      archiveProject: async (id) => archiveCalls.push(id),
      unarchiveProject: async (id) => unarchiveCalls.push(id),
      forceRemoveArchivedProject() {}
    };

    const pluginApi = {
      react: {
        findOwner: (trigger, pred) => {
          const fakeFiber = { memoizedProps: { projectId: trigger.projectId } };
          pred(fakeFiber);
          return fakeFiber;
        }
      },
      dom: {
        observe: () => () => {},
        waitFor: async () => ({})
      },
      settings: { define: () => ({}) },
      ui: {
        contextMenu: (fn) => {
          menuContributor = fn;
          return () => {};
        },
        settingsSection: () => ({ refresh() {}, remove() {} }),
        icons: { folder: "M0", refresh: "M1" },
        classes: { button: "b", buttonQuiet: "bq", subtitle: "sub" },
        element: () => ({}),
        modal() {}
      }
    };

    const ui = hooks.createUiSurfaceController(pluginApi, archiveStore, hostAdapter, coordinator);
    ui.mount();
    assert.ok(menuContributor);

    // Missing trigger is ignored
    assert.equal(menuContributor({ trigger: undefined, has: () => true }), undefined);

    // outside-of-project is suppressed
    assert.equal(
      menuContributor({ trigger: { projectId: "outside-of-project" }, has: (id) => id === "group-header-delete-item" }),
      undefined
    );

    // Archived project shows Unarchive Project
    const archivedItems = menuContributor({
      trigger: { projectId: "p1" },
      has: (id) => id === "group-header-delete-item"
    });
    assert.equal(archivedItems[0].label, "Unarchive Project");
    archivedItems[0].onSelect();
    assert.deepEqual(unarchiveCalls, ["p1"]);

    // Active project shows Archive Project
    const activeItems = menuContributor({
      trigger: { projectId: "p2" },
      has: (id) => id === "group-header-delete-item"
    });
    assert.equal(activeItems[0].label, "Archive Project");
    activeItems[0].onSelect();
    assert.deepEqual(archiveCalls, ["p2"]);

    ui.dispose();
  });
});
