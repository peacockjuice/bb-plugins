import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Git, branchName, findGit, forceReason } from "./git";
import { repository, commit } from "./test-repository";

let root: string;
let git: Git;
let peer: Git;
beforeEach(async () => {
  ({ root, git, peer } = await repository());
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("Git operations on disposable local remotes", () => {
  it("fast-forwards the checked-out project branch", async () => {
    await commit(peer, "file.txt", "incoming");
    await peer.run(["push"]);
    expect(await git.updateProject("staging")).toBe(git.path);
    expect(await git.head()).toBe(await peer.head());
  });
  it("updates the base in a different worktree", async () => {
    await git.run(["switch", "-c", "feature"]);
    const path = join(root, "base");
    await git.run(["worktree", "add", path, "staging"]);
    await commit(peer, "other.txt", "incoming");
    await peer.run(["push"]);
    expect(await git.updateProject("staging")).toBe(path);
    expect(await new Git(git.executable, path).head()).toBe(await peer.head());
    expect(await git.branch()).toBe("feature");
  });
  it("fetches a base that has no worktree, refuses non-fast-forward", async () => {
    await git.run(["switch", "-c", "feature"]);
    await commit(peer, "other.txt", "incoming");
    await peer.run(["push"]);
    expect(await git.updateProject("staging")).toBe(git.path);
    expect((await git.run(["rev-parse", "staging"])).trim()).toBe(
      await peer.head(),
    );
    await peer.run(["reset", "--hard", "HEAD~1"]);
    await commit(peer, "diverge.txt", "divergence");
    await peer.run(["push", "--force-with-lease"]);
    const before = await git.run(["rev-parse", "staging"]);
    await expect(git.updateProject("staging")).rejects.toThrow();
    expect(await git.run(["rev-parse", "staging"])).toBe(before);
  });
  it("merges diverged clean histories without rebase", async () => {
    await git.run(["switch", "-c", "feature"]);
    const ancestor = await git.head();
    await commit(git, "local.txt", "local");
    const local = await git.head();
    await commit(peer, "remote.txt", "remote");
    await peer.run(["push"]);
    const result = await git.merge("staging");
    expect(result).toEqual({ kind: "merged", count: 2 });
    expect((await git.run(["rev-parse", "HEAD^1"])).trim()).toBe(local);
    expect((await git.run(["rev-parse", "HEAD^2"])).trim()).toBe(
      await peer.head(),
    );
    expect(await git.head()).not.toBe(ancestor);
  });
  it("keeps conflicts for resolution, bounds diff, and aborts", async () => {
    await git.run(["switch", "-c", "feature"]);
    await commit(git, "file.txt", "ours");
    const before = await git.head();
    await commit(peer, "file.txt", "theirs");
    await peer.run(["push"]);
    const result = await git.merge("staging");
    expect(result.kind).toBe("conflict");
    if (result.kind !== "conflict") throw new Error("Expected conflict");
    expect(result.files).toEqual(["file.txt"]);
    expect(result.diff).toContain("ours");
    expect(result.shown).toBeLessThanOrEqual(32000);
    expect(result.total).toBeGreaterThan(0);
    await git.abort();
    expect(await git.head()).toBe(before);
    await git.clean();
  });
  it("truncates a large conflict diff with an exact shown/total count", async () => {
    await git.run(["switch", "-c", "feature"]);
    await writeFile(join(git.path, "file.txt"), "ours".repeat(12000));
    await git.run(["add", "."]);
    await git.run(["commit", "-m", "large local"]);
    await writeFile(join(peer.path, "file.txt"), "theirs".repeat(12000));
    await peer.run(["add", "."]);
    await peer.run(["commit", "-m", "large remote"]);
    await peer.run(["push"]);
    const result = await git.merge("staging");
    if (result.kind !== "conflict") throw new Error("Expected conflict");
    expect(result.diff.length).toBe(32000);
    expect(result.shown).toBe(32000);
    expect(result.total).toBeGreaterThan(32000);
    await git.abort();
  });
  it("rejects dirty trees without changing HEAD", async () => {
    await writeFile(join(git.path, "untracked"), "dirty");
    const before = await git.head();
    await expect(git.merge("staging")).rejects.toThrow("uncommitted changes");
    await writeFile(join(git.path, "file.txt"), "edited");
    await expect(git.updateProject("staging")).rejects.toThrow("uncommitted changes");
    expect(await git.head()).toBe(before);
  });
  it("refuses divergent checked-out base without changing files", async () => {
    await commit(git, "local.txt", "local");
    const before = await git.head();
    await commit(peer, "remote.txt", "remote");
    await peer.run(["push"]);
    await expect(git.updateProject("staging")).rejects.toThrow();
    expect(await git.head()).toBe(before);
    await git.clean();
  });
  it("pushes a branch with no upstream only after push()", async () => {
    await git.run(["switch", "-c", "feature"]);
    await commit(git, "local.txt", "local");
    const preview = await git.previewPush(false, "staging", "staging");
    expect(preview.count).toBe(1);
    expect(await git.run(["ls-remote", "--heads", "origin", "feature"])).toBe(
      "",
    );
    await git.push(preview);
    expect(
      (await git.run(["rev-parse", "--abbrev-ref", "@{upstream}"])).trim(),
    ).toBe("origin/feature");
    expect(
      await git.run(["ls-remote", "--heads", "origin", "feature"]),
    ).toContain(await git.head());
  });
  it("force-with-lease refuses when the server advanced after preview", async () => {
    await git.run(["switch", "-c", "feature"]);
    await git.run(["push", "-u", "origin", "feature"]);
    await peer.run(["fetch", "origin"]);
    await peer.run(["switch", "--track", "origin/feature"]);
    await commit(git, "local.txt", "ours");
    const preview = await git.previewPush(true, "staging", "staging");
    await commit(peer, "remote.txt", "theirs");
    await peer.run(["push"]);
    await expect(git.push(preview)).rejects.toThrow();
    expect(
      await git.run(["ls-remote", "--heads", "origin", "feature"]),
    ).toContain(await peer.head());
  });
  it("allows a confirmed force-with-lease with an unchanged server", async () => {
    await git.run(["switch", "-c", "feature"]);
    await git.run(["push", "-u", "origin", "feature"]);
    await commit(git, "local.txt", "ours");
    await git.push(await git.previewPush(true, "staging", "staging"));
    expect(
      await git.run(["ls-remote", "--heads", "origin", "feature"]),
    ).toContain(await git.head());
  });
  it("blocks staging and every configured base", async () => {
    await expect(git.previewPush(true, "main", "release")).rejects.toThrow(
      "disabled",
    );
    expect(forceReason("main", "main", "release")).toBeTruthy();
    expect(forceReason("release", "main", "release")).toBeTruthy();
  });
  it.each([
    "-x",
    "a..b",
    "x.lock",
    "a/.x",
    "a//b",
    "a@{x}",
    "x;whoami",
    "x\nmain",
  ])("rejects unsafe branch %s", (name) => {
    expect(() => branchName(name)).toThrow();
  });
});

it("merges the remote-tracking ref even when a local branch shadows its short name", async () => {
  await git.run(["switch", "-c", "feature"]);
  await git.run(["branch", "origin/staging"]);
  await commit(peer, "incoming.txt", "incoming");
  await peer.run(["push"]);
  await git.merge("staging");
  expect(await git.head()).toBe(await peer.head());
});
it.each(["--squash", "--no-commit"])(
  "overrides branch.mergeOptions=%s",
  async (option) => {
    await git.run(["switch", "-c", "feature"]);
    await commit(git, "local.txt", "local");
    await git.run(["config", "branch.feature.mergeOptions", option]);
    await commit(peer, "incoming.txt", "incoming");
    await peer.run(["push"]);
    await git.merge("staging");
    await git.clean();
    expect((await git.run(["rev-parse", "HEAD^2"])).trim()).toBe(
      await peer.head(),
    );
  },
);
it("rejects an origin destination changed after confirmation", async () => {
  await git.run(["switch", "-c", "feature"]);
  const preview = await git.previewPush(false, "staging", "staging");
  const other = join(root, "other.git");
  await git.run(["init", "--bare", other]);
  await git.run(["config", "remote.origin.pushurl", other]);
  await expect(git.push(preview)).rejects.toThrow();
  expect(await git.run(["ls-remote", "--heads", other, "feature"])).toBe("");
});
it("previews the effective push URL instead of the fetch URL", async () => {
  await git.run(["switch", "-c", "feature"]);
  await git.run(["push", "-u", "origin", "feature"]);
  const other = join(root, "other.git");
  await git.run(["init", "--bare", other]);
  await git.run(["config", "remote.origin.pushurl", other]);
  const preview = await git.previewPush(false, "staging", "staging");
  expect(preview.count).toBe(1);
});
it("does not send tags enabled by push.followTags", async () => {
  await git.run(["switch", "-c", "feature"]);
  await git.run(["tag", "-a", "private-tag", "-m", "local only"]);
  await git.run(["config", "push.followTags", "true"]);
  await git.push(await git.previewPush(false, "staging", "staging"));
  expect(await git.run(["ls-remote", "--tags", "origin", "private-tag"])).toBe(
    "",
  );
});
it("sends only the confirmed commit if the branch advances during push preflight", async () => {
  await git.run(["switch", "-c", "feature"]);
  const preview = await git.previewPush(false, "staging", "staging");
  const run = git.run.bind(git);
  const spy = vi.spyOn(git, "run").mockImplementation(async (args, limit) => {
    const result = await run(args, limit);
    if (args[0] === "for-each-ref")
      await commit(git, "unconfirmed.txt", "unconfirmed");
    return result;
  });
  try {
    await git.push(preview);
  } finally {
    spy.mockRestore();
  }
  const remote = await git.run(["ls-remote", "--heads", "origin", "feature"]);
  expect(remote).toContain(preview.head);
  expect(remote).not.toContain(await git.head());
});

it("retains conflicts whose full diff exceeds eight MiB", async () => {
  await git.run(["switch", "-c", "feature"]);
  await writeFile(join(git.path, "file.txt"), "ours\n".repeat(1200000));
  await git.run(["add", "."]);
  await git.run(["commit", "-m", "large local"]);
  await writeFile(join(peer.path, "file.txt"), "theirs\n".repeat(1200000));
  await peer.run(["add", "."]);
  await peer.run(["commit", "-m", "large remote"]);
  await peer.run(["push"]);
  const result = await git.merge("staging");
  if (result.kind !== "conflict") throw new Error("Expected conflict");
  expect(result.total).toBeGreaterThan(8 * 1024 * 1024);
  expect(result.diff.length).toBe(32000);
  expect(await git.mergeHead()).toBeTruthy();
  await git.abort();
}, 30000);

it("keeps exact branch names when tags have identical names", async () => {
  await git.run(["tag", "staging"]);
  expect(await git.branch()).toBe("staging");
  await expect(git.previewPush(true, "staging", "staging")).rejects.toThrow(
    "disabled",
  );
  await git.run(["switch", "-c", "feature"]);
  await git.run(["tag", "feature"]);
  const preview = await git.previewPush(false, "staging", "staging");
  expect(preview.branch).toBe("feature");
  await git.push(preview);
  expect(
    await git.run(["ls-remote", "--heads", "origin", "refs/heads/feature"]),
  ).toContain(preview.head);
  expect(
    await git.run([
      "ls-remote",
      "--heads",
      "origin",
      "refs/heads/heads/feature",
    ]),
  ).toBe("");
});

it("redacts credentials from command logs and errors", async () => {
  const entries: string[] = [];
  git.log = (entry) => entries.push(entry);
  await expect(
    git.run([
      "fetch",
      "--invalid-value=https://user:topsecret@example.invalid",
    ]),
  ).rejects.not.toThrow("topsecret");
  expect(entries.join("\n")).not.toContain("topsecret");
  expect(entries.join("\n")).toContain("[redacted]");
});

describe("defects found in review", () => {
  it.each(["main", "master", "develop", "staging", "production"])(
    "blocks force push to the shared branch %s without any configuration",
    (branch) => {
      expect(forceReason(branch, "release", "release")).toBeTruthy();
    },
  );
  it("asks origin for its default branch before a force push", async () => {
    await git.run(["switch", "-c", "trunk"]);
    await git.run(["push", "-u", "origin", "trunk"]);
    await new Git(git.executable, join(root, "origin.git")).run([
      "symbolic-ref",
      "HEAD",
      "refs/heads/trunk",
    ]);
    // The local origin/HEAD still names staging, so only origin knows.
    expect(await git.defaultBranch()).toBe("staging");
    await expect(git.previewPush(true, "staging", "staging")).rejects.toThrow(
      "disabled",
    );
    await git.run(["switch", "-c", "feature"]);
    await git.previewPush(true, "staging", "staging");
  });
  it("counts only new commits when the branch is not on origin yet", async () => {
    await git.run(["switch", "-c", "feature"]);
    await commit(git, "local.txt", "local");
    const preview = await git.previewPush(false, "staging", "staging");
    expect(preview).toMatchObject({ count: 1, behind: 0, remote: "" });
  });
  it("leaves the branch level with origin after a repeated push", async () => {
    await git.run(["switch", "-c", "feature"]);
    await commit(git, "local.txt", "one");
    await git.push(await git.previewPush(false, "staging", "staging"));
    await commit(git, "local.txt", "two");
    await git.push(await git.previewPush(false, "staging", "staging"));
    expect((await git.run(["status", "-sb"])).trim()).toBe(
      "## feature...origin/feature",
    );
  });
  it("refuses a normal push before confirmation when origin has other commits", async () => {
    await commit(peer, "remote.txt", "remote");
    await peer.run(["push"]);
    await commit(git, "local.txt", "local");
    await expect(git.previewPush(false, "main", "main")).rejects.toThrow(
      "origin/staging has 1 commit that your branch does not",
    );
  });
  it("suggests a force push, not a merge, when the pushed commit was amended", async () => {
    await git.run(["switch", "-c", "feature"]);
    await commit(git, "local.txt", "one");
    await git.run(["push", "-u", "origin", "feature"]);
    await git.run(["commit", "--amend", "-m", "reworded"]);
    await expect(git.previewPush(false, "staging", "staging")).rejects.toThrow(
      "If you rewrote these commits, use Force push.",
    );
  });
  it("does not suggest a force push on a shared branch", async () => {
    await commit(peer, "remote.txt", "remote");
    await peer.run(["push"]);
    await expect(git.previewPush(false, "main", "main")).rejects.not.toThrow(
      "Force push",
    );
  });
  it("explains a detached HEAD", async () => {
    await git.run(["checkout", "--detach"]);
    await expect(git.branch()).rejects.toThrow("Check out a branch first");
  });
  it("reports how many commits on origin a force push removes", async () => {
    await git.run(["switch", "-c", "feature"]);
    await git.run(["push", "-u", "origin", "feature"]);
    await peer.run(["fetch", "origin"]);
    await peer.run(["switch", "--track", "origin/feature"]);
    await commit(peer, "remote.txt", "one");
    await commit(peer, "remote.txt", "two");
    await peer.run(["push"]);
    await commit(git, "local.txt", "ours");
    const preview = await git.previewPush(true, "staging", "staging");
    expect(preview).toMatchObject({ count: 1, behind: 2 });
  });
  it("undoes a merge that a Git hook stopped", async () => {
    await git.run(["switch", "-c", "feature"]);
    await commit(git, "local.txt", "local");
    await commit(peer, "remote.txt", "remote");
    await peer.run(["push"]);
    const before = await git.head();
    await hook("commit-msg", "echo 'hook says no' >&2; exit 1");
    await expect(git.merge("staging")).rejects.toThrow(/undone[\s\S]*hook says no/u);
    expect(await git.mergeHead()).toBeNull();
    expect(await git.head()).toBe(before);
    await git.clean();
  });
  it("gives transfers more time than local reads and names the timeout", async () => {
    await git.run(["switch", "-c", "feature"]);
    expect(git.transferTimeout).toBeGreaterThanOrEqual(600_000);
    git.transferTimeout = 700;
    await hook("pre-push", "exec sleep 2");
    const preview = await git.previewPush(false, "staging", "staging");
    await expect(git.push(preview)).rejects.toThrow("stopped after");
  });
  it("updates the project branch when the checkout only has untracked files", async () => {
    await writeFile(join(git.path, "note.txt"), "mine");
    await commit(peer, "remote.txt", "remote");
    await peer.run(["push"]);
    await git.updateProject("staging");
    expect(await git.head()).toBe(await peer.head());
  });
  it("keeps an untracked file that an incoming commit would overwrite", async () => {
    await writeFile(join(git.path, "remote.txt"), "mine");
    await commit(peer, "remote.txt", "remote");
    await peer.run(["push"]);
    await expect(git.updateProject("staging")).rejects.toThrow("remote.txt");
    expect(await readFile(join(git.path, "remote.txt"), "utf8")).toBe("mine");
  });
  it("looks for the Git executable once", () => {
    expect(findGit()).toBe(findGit());
  });
  it("finds the default branch of origin", async () => {
    expect(await git.defaultBranch()).toBe("staging");
    await git.run(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    await git.run(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    expect(await git.defaultBranch()).toBe("main");
  });
  it("finds a conventional default branch when origin/HEAD is missing", async () => {
    await git.run(["update-ref", "refs/remotes/origin/master", "HEAD"]);
    await git.run(["update-ref", "-d", "refs/remotes/origin/staging"]);
    expect(await git.defaultBranch()).toBe("master");
  });
  it("shows Git's own message instead of the full command line", async () => {
    await expect(git.updateProject("missing")).rejects.toThrow(
      /couldn't find remote ref missing/u,
    );
    await expect(git.updateProject("missing")).rejects.not.toThrow(
      /Command failed/u,
    );
  });
});
async function hook(name: string, body: string) {
  const path = join(git.path, ".git", "hooks", name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}
