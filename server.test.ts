import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  experimental_scanPublicSdkOnly,
} from "@get-bb/plugin-sdk/testing";
import { rm, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import plugin from "./server";
import { repository, commit } from "./test-repository";
import {
  conflictSchema,
  pushSchema,
  operationLogSchema,
  lineAuthorSchema,
  statesSchema,
} from "./contract";

let repo: Awaited<ReturnType<typeof repository>>;
let host: ReturnType<typeof createFakePluginHost>;
let hostId: string;
function stubSdk() {
  host.harness.sdk.stub("threads.get", () =>
    makeThreadResponse({
      id: "thread",
      projectId: "project",
      environmentId: "env",
    }),
  );
  host.harness.sdk.stub("environments.get", () => ({
    id: "env",
    hostId,
    path: repo.git.path,
  }));
  host.harness.sdk.stub("system.config", () => ({
    primaryHostId: "host-local",
  }));
  host.harness.sdk.stub("threads.spawn", () =>
    makeThreadResponse({ id: "resolver" }),
  );
}
beforeEach(async () => {
  repo = await repository();
  hostId = "host-local";
  host = createFakePluginHost({
    pluginId: "branch-update-push",
    settings: {
      providerId: "codex",
      model: "test-model",
      reasoningLevel: "high",
    },
  });
  stubSdk();
  await plugin(host.bb);
});
afterEach(async () => {
  await host.harness.lifecycle.dispose();
  await rm(repo.root, { recursive: true, force: true });
});
const input = { threadId: "thread" };
async function rpc(method: string, extra = {}) {
  return host.harness.behavior.callRpc(method, { ...input, ...extra });
}

it("creates an agent only from resolve_start and reuses the conflicted environment", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  await commit(repo.peer, "file.txt", "theirs");
  await repo.peer.run(["push"]);
  const result = conflictSchema.parse(
    await rpc("branch_update", { base: "staging" }),
  );
  expect(result.files).toEqual(["file.txt"]);
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  expect(conflictSchema.parse(await rpc("conflict_current"))).toEqual(result);
  await rpc("resolve_start");
  const calls = host.harness.inspection.sdk.callsTo("threads.spawn");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject([
    {
      environment: { type: "reuse", environmentId: "env" },
      providerId: "codex",
      model: "test-model",
      reasoningLevel: "high",
    },
  ]);
  expect(JSON.stringify(calls[0])).toContain("file.txt");
  expect(JSON.stringify(calls[0])).toContain("Do not push");
  await repo.git.run(["rev-parse", "MERGE_HEAD"]);
});
it("aborts conflicts through RPC without an agent", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  await commit(repo.peer, "file.txt", "theirs");
  await repo.peer.run(["push"]);
  await rpc("branch_update", { base: "staging" });
  await rpc("merge_abort");
  await repo.git.clean();
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
});
it("preparing push does not push; confirmation is single use", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  const preview = pushSchema.parse(
    await rpc("push_prepare", { force: false }),
  );
  expect(
    await repo.git.run(["ls-remote", "--heads", "origin", "feature"]),
  ).toBe("");
  await expect(rpc("push_confirm", { token: "fake" })).rejects.toThrow();
  await rpc("push_confirm", { token: preview.token });
  expect(
    await repo.git.run(["ls-remote", "--heads", "origin", "feature"]),
  ).toContain(await repo.git.head());
  await expect(rpc("push_confirm", { token: preview.token })).rejects.toThrow();
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
});
it("rejects force confirmation during the first two seconds on the server", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  const preview = pushSchema.parse(
    await rpc("push_prepare", { force: true }),
  );
  await expect(rpc("push_confirm", { token: preview.token })).rejects.toThrow(
    "2 seconds",
  );
});
it("blocks force on staging and rejects remote machines before running git", async () => {
  await expect(
    rpc("push_prepare", { force: true }),
  ).rejects.toThrow("disabled");
  hostId = "host-remote";
  await expect(rpc("project_update")).rejects.toThrow("another machine");
  await expect(rpc("branch_update", { base: "staging" })).rejects.toThrow(
    "another machine",
  );
  await expect(
    rpc("push_prepare", { force: false }),
  ).rejects.toThrow("another machine");
});
it("stores the project branch by projectId and uses bb--git branches RPC", async () => {
  await rpc("project_config", { branch: "release" });
  const states = await host.harness.behavior.callRpc("states", {
    threadIds: ["thread"],
  });
  expect(states).toMatchObject([{ projectBranch: "release" }]);
  host.harness.sdk.stub("plugins.callRpc", () => ({
    branches: ["staging"],
    remoteBranches: ["origin/feature"],
    branchesTruncated: false,
    remoteBranchesTruncated: false,
  }));
  expect(await rpc("branches", { query: "" })).toEqual({
    branches: ["staging", "feature"],
    truncated: false,
  });
  expect(
    host.harness.inspection.sdk.callsTo("plugins.callRpc")[0],
  ).toMatchObject([
    {
      pluginId: "bb--git",
      method: "branches",
      input: { environmentId: "env" },
    },
  ]);
});
it("has exactly one spawn call, lexically inside resolve_start", async () => {
  const source = await readFile(
    new URL("./server.ts", import.meta.url),
    "utf8",
  );
  const file = ts.createSourceFile(
    "server.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const owners: string[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(file) === "bb.sdk.threads.spawn"
    ) {
      let parent: ts.Node | undefined = node.parent;
      while (parent && !ts.isPropertyAssignment(parent)) parent = parent.parent;
      owners.push(
        parent && ts.isPropertyAssignment(parent)
          ? parent.name.getText(file)
          : "unknown",
      );
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  expect(owners).toEqual(["resolve_start"]);
});
it("uses only public SDK imports and registers no CLI", async () => {
  const scan = await experimental_scanPublicSdkOnly(
    fileURLToPath(new URL(".", import.meta.url)),
    {
      allow: [
        /^(typescript|vitest(?:\/config)?|react|react-dom|react\/.*|@testing-library\/react|sonner|@radix-ui\/.*|@pierre\/diffs(?:\/.*)?|class-variance-authority|clsx|tailwind-merge|vaul)$/u,
      ],
    },
  );
  expect(scan.violations).toEqual([]);
  expect(scan.privateDependencies).toEqual([]);
  expect(host.harness.registrations.cli).toBeNull();
});

it("retains conflict controls across plugin reload and discards externally aborted merges", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  await commit(repo.peer, "file.txt", "theirs");
  await repo.peer.run(["push"]);
  await rpc("branch_update", { base: "staging" });
  host = await host.harness.lifecycle.reload(plugin);
  stubSdk();
  expect(conflictSchema.parse(await rpc("conflict_current")).files).toEqual([
    "file.txt",
  ]);
  await repo.git.abort();
  expect(await rpc("conflict_current")).toBeNull();
  await repo.git.clean();
});

it("does not overwrite or adopt a merge rejected by update preconditions", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  await commit(repo.peer, "file.txt", "theirs");
  await repo.peer.run(["push"]);
  await rpc("branch_update", { base: "staging" });
  await expect(rpc("branch_update", { base: "release" })).rejects.toThrow();
  expect(conflictSchema.parse(await rpc("conflict_current")).base).toBe(
    "staging",
  );
  await rpc("merge_abort");
  await repo.git.merge("staging");
  await expect(rpc("branch_update", { base: "release" })).rejects.toThrow();
  expect(await rpc("conflict_current")).toBeNull();
  await repo.git.abort();
});

it("records completed Git commands, their output, and the outcome", async () => {
  await rpc("project_update");
  const log = operationLogSchema.parse(await rpc("operation_log"));
  expect(log.status).toBe("success");
  expect(log.entries.join("\n")).toContain("pull --ff-only");
  expect(log.entries.join("\n")).toContain("Already up to date");
  expect(log.result).toContain(repo.git.path);
});
it("keeps failed operation logs and read calls do not overwrite them", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await repo.git.run([
    "config",
    "remote.origin.url",
    repo.root + "/missing.git",
  ]);
  await expect(rpc("branch_update", { base: "staging" })).rejects.toThrow();
  const failed = operationLogSchema.parse(await rpc("operation_log"));
  expect(failed.status).toBe("error");
  expect(failed.result).toContain("git fetch");
  await rpc("conflict_current");
  expect(operationLogSchema.parse(await rpc("operation_log"))).toEqual(failed);
});

it("finds a line author without creating an agent and rejects remote environments", async () => {
  const result = lineAuthorSchema.parse(
    await rpc("line_author", { path: "file.txt", line: 1 }),
  );
  expect(result.author).toBe("Test Author");
  expect(result.line).toBe(1);
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  hostId = "host-remote";
  await expect(
    rpc("line_author", { path: "file.txt", line: 1 }),
  ).rejects.toThrow("another machine");
});

async function state() {
  const [first] = statesSchema.parse(
    await host.harness.behavior.callRpc("states", { threadIds: ["thread"] }),
  );
  if (!first) throw new Error("No state");
  return first;
}
it("uses the default branch of origin until a branch is configured", async () => {
  await repo.git.run(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  await repo.git.run([
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/main",
  ]);
  expect(await state()).toMatchObject({ projectBranch: "main", base: "main" });
  await rpc("project_config", { branch: "release" });
  expect(await state()).toMatchObject({
    projectBranch: "release",
    base: "main",
  });
});
it("marks threads without a Git worktree as not applicable", async () => {
  expect(await state()).toMatchObject({ available: true, applicable: true });
  hostId = "host-remote";
  expect(await state()).toMatchObject({ available: false, applicable: true });
  hostId = "host-local";
  await rm(repo.git.path + "/.git", { recursive: true });
  expect(await state()).toMatchObject({ available: false, applicable: false });
  host.harness.sdk.stub("threads.get", () =>
    makeThreadResponse({
      id: "thread",
      projectId: "project",
      environmentId: null,
    }),
  );
  expect(await state()).toMatchObject({ available: false, applicable: false });
});
it("keeps a conflict available after its resolver thread starts", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  await commit(repo.peer, "file.txt", "theirs");
  await repo.peer.run(["push"]);
  await rpc("branch_update", { base: "staging" });
  expect(await rpc("conflict_current")).toMatchObject({
    resolverThreadId: null,
  });
  await rpc("resolve_start");
  expect(await rpc("conflict_current")).toMatchObject({
    files: ["file.txt"],
    resolverThreadId: "resolver",
  });
  await expect(rpc("resolve_start")).rejects.toThrow("already");
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
  await rpc("merge_abort");
  await repo.git.clean();
  expect(await rpc("conflict_current")).toBeNull();
});
it("offers only the line author in a repository without origin", async () => {
  expect(await state()).toMatchObject({ environmentId: "env", originReason: null });
  await repo.git.run(["remote", "remove", "origin"]);
  expect(await state()).toMatchObject({
    available: true,
    originReason: "This repository has no remote named origin",
  });
});
it("allows a force push after the branch merged its own copy on origin", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await repo.git.run(["push", "-u", "origin", "feature"]);
  await rpc("branch_update", { base: "feature" });
  pushSchema.parse(await rpc("push_prepare", { force: true }));
});
it("protects the default branch of origin when both base settings name other branches", async () => {
  await repo.git.run(["switch", "-c", "trunk"]);
  await repo.git.run(["push", "-u", "origin", "trunk"]);
  await repo.git.run(["remote", "set-head", "origin", "trunk"]);
  await host.harness.behavior.setSettings({
    defaultBase: "release",
    projectBranches: JSON.stringify({ project: "release" }),
  });
  expect(await state()).toMatchObject({
    branch: "trunk",
    projectBranch: "release",
    base: "release",
    forceReason: "Force push is disabled for shared branches",
  });
});
it("ships a skill that links to no file outside its own folder", async () => {
  // bb copies only the skill folder to agents, so ../../README.md is not there.
  const skill = await readFile(
    fileURLToPath(
      new URL("./skills/branch-update-push/SKILL.md", import.meta.url),
    ),
    "utf8",
  );
  expect(skill).not.toContain("../");
});
