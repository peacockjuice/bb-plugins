import { it, expect } from "vitest";
import { mkdir, writeFile, mkdtemp, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { github, githubCli, folderFiles } from "./github";
import { Library } from "./skills";

// Opt in only. This test downloads two real revisions and never runs the files in them.
const live = process.env.REGISTRY_LIVE;
it.runIf(live === "1" || live === "gh")(
  "upgrades and restores a skill from public GitHub in a sandbox",
  async ({ onTestFinished }) => {
    const remote = live === "gh" ? githubCli : github;
    const repo = "mattpocock/skills";
    const old = "3f599139104dfceabc7754eeb91319802f85e042";
    const name = "tdd";
    const folder = "skills/engineering/" + name;
    const signal = AbortSignal.timeout(80000);
    const root = await mkdtemp(join(tmpdir(), "registry-github-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const data = new Map<string, unknown>();
    const lib = new Library(
      root,
      {
        get: async <T>(k: string) => data.get(k) as T,
        set: async (k, v) => {
          data.set(k, v);
        },
        delete: async (k) => {
          data.delete(k);
        },
      },
      remote,
    );
    const tree = await remote.tree(repo, old, signal);
    for (const entry of folderFiles(tree, folder)) {
      const path = join(root, "skills", name, entry.file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(
        path,
        await remote.file(repo, old, folder + "/" + entry.file, signal),
      );
      await chmod(path, 0o644);
    }
    const initial = await lib.local(name);
    await lib.link(
      "https://github.com/" + repo + "/tree/" + old + "/" + folder,
      signal,
    );
    expect(await lib.check(signal)).toBe(0);
    const target = (await lib.get(name))!.latest!;
    expect(target.commit).not.toEqual(old);
    await lib.apply(name, target.commit, false, signal);
    expect(await lib.local(name)).toBe(target.digest);
    await lib.apply(name, old, true, signal);
    expect(await lib.local(name)).toBe(initial);
  },
  85000,
);
