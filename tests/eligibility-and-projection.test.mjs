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

describe("EligibilityPolicy & State Projection", () => {
  const { EligibilityPolicy, projectSidebarState, createStateProjector } = loadPluginHooks();

  it("rejects outside-of-project, empty strings, and non-strings", () => {
    assert.equal(EligibilityPolicy.isArchivableProject("outside-of-project"), false);
    assert.equal(EligibilityPolicy.isArchivableProject(""), false);
    assert.equal(EligibilityPolicy.isArchivableProject("   "), false);
    assert.equal(EligibilityPolicy.isArchivableProject(null), false);
    assert.equal(EligibilityPolicy.isArchivableProject("proj-abc"), true);
  });

  it("excludes subagents, battle-mode forks, and synthetic trajectory types", () => {
    const summaries = {
      active1: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: false } },
      alreadyArchived: { trajectoryMetadata: { projectId: "p1" }, annotations: { archived: true } },
      fork: { trajectoryMetadata: { projectId: "p1", isBattleModeFork: true } },
      child: { trajectoryMetadata: { projectId: "p1", parentConversationId: "active1" } },
      sideQuestion: { trajectoryMetadata: { projectId: "p1" }, trajectoryType: 2 },
      commitMsg: { trajectoryMetadata: { projectId: "p1" }, trajectoryType: 3 },
      otherProj: { trajectoryMetadata: { projectId: "p2" } }
    };
    assert.deepEqual(EligibilityPolicy.selectActiveProjectConversations(summaries, "p1"), ["active1"]);
    assert.deepEqual(EligibilityPolicy.selectActiveProjectConversations(summaries, "outside-of-project"), []);
  });

  it("preserves root-state and sub-slice reference identity across unrelated updates", () => {
    const projectRootState = createStateProjector();
    const sidebarProjects = {
      enabled: true,
      projects: [
        { id: "outside-of-project", name: "Outside of Project" },
        { id: "p1", name: "Project 1" },
        { id: "p2", name: "Project 2" }
      ]
    };
    const rawState = { sidebarProjects, streamingTokenCount: 1 };
    const archivedSet = new Set(["p1"]);

    // Zero-allocation passthrough when archivedSet is empty or inactive
    assert.equal(projectRootState(rawState, new Set(), 0, false), rawState);
    assert.equal(projectRootState(rawState, archivedSet, 1, true), rawState);

    // Filtered projection
    const projected1 = projectRootState(rawState, archivedSet, 1, false);
    assert.notEqual(projected1, rawState);
    assert.deepEqual(
      projected1.sidebarProjects.projects.map((p) => p.id),
      ["outside-of-project", "p2"]
    );

    // Same rawState + revision returns exact same root-state reference
    const projected2 = projectRootState(rawState, archivedSet, 1, false);
    assert.equal(projected2, projected1);
    assert.equal(projected2.sidebarProjects, projected1.sidebarProjects);

    // Direct sub-slice helper also memoizes and preserves outside-of-project
    const slice1 = projectSidebarState(sidebarProjects, archivedSet, 1);
    const slice2 = projectSidebarState(sidebarProjects, archivedSet, 1);
    assert.equal(slice1, slice2);
  });
});
