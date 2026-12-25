import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { repository, commit } from "./test-repository";
import { findLineAuthor } from "./line-author";

let repo: Awaited<ReturnType<typeof repository>>;
beforeEach(async () => {
  repo = await repository();
});
afterEach(async () => {
  await rm(repo.root, { recursive: true, force: true });
});
it("finds the last author of each line and returns the exact source", async () => {
  await commit(repo.git, "source.ts", "const first = 1;\nconst second = 2;");
  const firstCommit = await repo.git.head();
  await repo.git.run(["config", "user.name", "Second Author"]);
  await repo.git.run(["config", "user.email", "second@example.invalid"]);
  await commit(repo.git, "source.ts", "const first = 1;\nconst second = 3;");
  const first = await findLineAuthor(repo.git, "source.ts", 1);
  const second = await findLineAuthor(repo.git, "source.ts", 2);
  expect(first.author).toBe("Test Author");
  expect(first.commit).toBe(firstCommit);
  expect(second.author).toBe("Second Author");
  expect(second.email).toBe("second@example.invalid");
  expect(second.commit).toBe(await repo.git.head());
  expect(second.date).toBeTruthy();
  expect(second.content).toBe("const first = 1;\nconst second = 3;\n");
});
it("labels uncommitted lines and preserves blame after a local insertion", async () => {
  await writeFile(join(repo.git.path, "file.txt"), "new line\ninitial\n");
  const changed = await findLineAuthor(repo.git, "file.txt", 1);
  expect(changed.uncommitted).toBe(true);
  expect(changed.commit).toBeNull();
  expect(changed.date).toBeNull();
  const unchanged = await findLineAuthor(repo.git, "file.txt", 2);
  expect(unchanged.uncommitted).toBe(false);
  expect(unchanged.author).toBe("Test Author");
});
it("supports spaces and Unicode in a tracked file path", async () => {
  await mkdir(join(repo.git.path, "folder"));
  await commit(repo.git, "folder/数据 file.ts", "export const value = 1;");
  expect((await findLineAuthor(repo.git, "folder/数据 file.ts", 1)).author).toBe(
    "Test Author",
  );
});
it("rejects invalid line numbers and untracked files", async () => {
  await expect(findLineAuthor(repo.git, "file.txt", 0)).rejects.toThrow(
    "line number",
  );
  await expect(findLineAuthor(repo.git, "file.txt", 2)).rejects.toThrow(
    "The file has 1 line",
  );
  await writeFile(join(repo.git.path, "new.ts"), "new\n");
  await expect(findLineAuthor(repo.git, "new.ts", 1)).rejects.toThrow();
});
it("rejects outside paths, Git internals and symlinks before blame", async () => {
  await expect(findLineAuthor(repo.git, "../peer/file.txt", 1)).rejects.toThrow(
    "relative",
  );
  await expect(
    findLineAuthor(repo.git, join(repo.peer.path, "file.txt"), 1),
  ).rejects.toThrow("relative");
  await expect(findLineAuthor(repo.git, ".git/config", 1)).rejects.toThrow(
    ".git",
  );
  await symlink(
    join(repo.peer.path, "file.txt"),
    join(repo.git.path, "escape"),
  );
  await expect(findLineAuthor(repo.git, "escape", 1)).rejects.toThrow(
    "symbolic link",
  );
  await symlink(repo.peer.path, join(repo.git.path, "outside"));
  await expect(findLineAuthor(repo.git, "outside/file.txt", 1)).rejects.toThrow(
    "outside the worktree",
  );
});
it("bounds source size and rejects binary content", async () => {
  await writeFile(join(repo.git.path, "huge.ts"), "x".repeat(256 * 1024 + 1));
  await expect(findLineAuthor(repo.git, "huge.ts", 1)).rejects.toThrow(
    "256 KiB",
  );
  await writeFile(join(repo.git.path, "binary"), Buffer.from([0, 1, 2]));
  await expect(findLineAuthor(repo.git, "binary", 1)).rejects.toThrow(
    "binary",
  );
});
it("blames the displayed snapshot even if the working file changes during execution", async () => {
  const original = repo.git.run.bind(repo.git);
  const spy = vi
    .spyOn(repo.git, "run")
    .mockImplementation(async (args, maxBuffer, secrets) => {
      if (args.includes("blame"))
        await writeFile(
          join(repo.git.path, "file.txt"),
          "changed during query\n",
        );
      return original(args, maxBuffer, secrets);
    });
  try {
    const result = await findLineAuthor(repo.git, "file.txt", 1);
    expect(result.content).toBe("initial\n");
    expect(result.uncommitted).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

it("returns blame for every line with reused commit metadata", async () => {
  await commit(repo.git, "authors.ts", "one\ntwo\nthree");
  const original = await repo.git.head();
  await repo.git.run(["config", "user.name", "Second Author"]);
  await commit(repo.git, "authors.ts", "one\nchanged\nthree");
  const latest = await repo.git.head();
  const result = await findLineAuthor(repo.git, "authors.ts", 2);
  expect(result.lineCommits).toEqual([original, latest, original]);
  expect(result.credits[original]?.author).toBe("Test Author");
  expect(result.credits[latest]?.author).toBe("Second Author");
  expect(Object.keys(result.credits)).toHaveLength(2);
});
it("explains a missing file instead of showing a system error", async () => {
  await expect(findLineAuthor(repo.git, "Missing.tsx", 1)).rejects.toThrow(
    "Missing.tsx was not found in this worktree. Enter its path from the worktree root.",
  );
});
