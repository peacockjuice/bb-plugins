import { it, expect } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  symlink,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Library } from "./skills";
import { blob, folderFiles, parseSource, type Tree } from "./github";

const before = "1".repeat(40),
  after = "2".repeat(40);
const signal = new AbortController().signal;
const url = "https://github.com/owner/pack";
const doc = (v: string) =>
  Buffer.from("---\nname: demo\ndescription: Demo\n---\n" + v);
const code = Buffer.from("#!/usr/bin/env node\n");
function tree(v: string): Tree {
  return {
    sha: v,
    truncated: false,
    tree: [
      {
        type: "blob",
        mode: "100644",
        path: "skills/demo/SKILL.md",
        size: doc(v).length,
        sha: blob(doc(v)),
      },
      {
        type: "blob",
        mode: "100755",
        path: "skills/demo/scripts/test.sh",
        size: code.length,
        sha: blob(code),
      },
      {
        type: "blob",
        mode: "100644",
        path: "other.txt",
        size: 10,
        sha: blob(doc(v)),
      },
    ],
  };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "registry-test-"));
  const dir = join(root, "skills/demo"),
    file = join(dir, "SKILL.md");
  await mkdir(join(dir, "scripts"), { recursive: true });
  await writeFile(file, doc(before));
  await writeFile(join(dir, "scripts/test.sh"), code, { mode: 0o644 });
  const map = new Map<string, unknown>();
  const control = { bad: false, fail: false, version: before };
  const lib = new Library(
    root,
    {
      get: async <T>(k: string) => map.get(k) as T,
      set: async (k, v) => {
        if (control.fail) throw Error("write failed");
        map.set(k, v);
      },
      delete: async (k) => {
        map.delete(k);
      },
    },
    {
      tree: async (_, ref) => tree(ref === "HEAD" ? control.version : ref),
      file: async (_, v, path) =>
        control.bad ? Buffer.from("bad") : path.endsWith(".md") ? doc(v) : code,
    },
  );
  await expect(lib.link(url, signal)).resolves.toEqual(["demo"]);
  control.version = after;
  await lib.check(signal);
  return { dir, file, lib, control };
}
it("updates a ZIP install, preserves its rollback and tests the exact files", async () => {
  const { dir, file, lib } = await fixture();
  expect((await lib.get("demo"))?.latest?.commit).toBe(after);
  await lib.apply("demo", after, false, signal);
  expect(await readFile(file)).toEqual(doc(after));
  expect((await stat(join(dir, "scripts/test.sh"))).mode & 0o111).toBe(0o111);
  expect((await readdir(dir)).sort()).toEqual(["SKILL.md", "scripts"]);
  await lib.apply("demo", before, true, signal);
  expect(await readFile(file)).toEqual(doc(before));
  expect((await stat(join(dir, "scripts/test.sh"))).mode & 0o111).toBe(0);
});
it("refuses modified local files, mismatched sources and invalid revisions", async () => {
  const { file, lib } = await fixture();
  await expect(lib.apply("demo", before, false, signal)).rejects.toThrow();
  await writeFile(file, "my changes");
  await expect(lib.apply("demo", after, false, signal)).rejects.toThrow(
    /local edits/,
  );
  await expect(lib.link(url, signal)).rejects.toThrow(/No matches/);
  expect(await readFile(file, "utf8")).toBe("my changes");
});
it("leaves the original on disk after corrupt downloads or failed metadata commits", async () => {
  const { file, lib, control } = await fixture();
  control.bad = true;
  await expect(lib.apply("demo", after, false, signal)).rejects.toThrow(
    /does not match/,
  );
  expect(await readFile(file)).toEqual(doc(before));
  control.bad = false;
  control.fail = true;
  await expect(lib.apply("demo", after, false, signal)).rejects.toThrow(
    /write failed/,
  );
  expect(await readFile(file)).toEqual(doc(before));
});
it("rejects unsafe URLs, symlinks and path traversal", async () => {
  for (const x of [
    "http://github.com/a/b",
    "https://foo/a/b",
    "https://github.com/a/..",
    "https://github.com/a/b/tree/main/../../etc",
    "https://github.com/a/b?next=host",
  ])
    expect(() => parseSource(x)).toThrow();
  const fake = tree(before);
  fake.tree[1].mode = "120000";
  expect(() => folderFiles(fake, "skills/demo")).toThrow();
  fake.tree[1].mode = "100644";
  fake.tree[1].path = "skills/demo/../config";
  expect(() => folderFiles(fake, "skills/demo")).toThrow();
  const { dir, lib } = await fixture();
  await symlink("SKILL.md", join(dir, "link"));
  await expect(lib.apply("demo", after, false, signal)).rejects.toThrow();
});
