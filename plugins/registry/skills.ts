import {
  lstat,
  readFile,
  readdir,
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile,
  chmod,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  github,
  parseSource,
  revision,
  repository,
  slug,
  blob,
  digest,
  folderFiles,
  safePath,
  maxBytes,
  maxFiles,
  type Entry,
  type Tree,
  type Revision,
} from "./github";

const tracked = z.object({
  repo: repository,
  folder: z.union([safePath, z.literal("")]),
  installed: revision,
  latest: revision.nullable(),
  checked: z.number(),
  error: z.string(),
  backup: z.object({ id: z.string().uuid(), previous: revision }).nullable(),
});
export type Tracked = z.infer<typeof tracked>;
type KV = Pick<BbPluginApi["storage"]["kv"], "get" | "set" | "delete">;
export const reason = (e: unknown) =>
  e instanceof Error ? e.message.slice(0, 300) : "Check failed";
const key = (name: string) => "github:" + slug.parse(name);
const userFolder = async (path: string) => {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw Error("Updates need a regular folder without symbolic links.");
};
export async function fingerprint(root: string) {
  const files: Entry[] = [];
  let size = 0;
  async function visit(dir: string, rel: string) {
    await userFolder(dir);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = rel + entry.name;
      if (!safePath.safeParse(name).success)
        throw Error("The local files need a manual check.");
      if (entry.isDirectory()) {
        await visit(path, name + "/");
        continue;
      }
      const stat = await lstat(path);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        files.length >= maxFiles ||
        (size += stat.size) > maxBytes
      )
        throw Error(
          "The folder has links or special files, or is over the size limit.",
        );
      files.push({
        file: name,
        hash: blob(await readFile(path)),
        executable: Boolean(stat.mode & 0o111),
      });
    }
  }
  await visit(root, "");
  if (!files.some((x) => x.file === "SKILL.md")) throw Error("No SKILL.md.");
  return digest(files);
}
function snapshot(tree: Tree, folder: string): Revision {
  return { commit: tree.sha, digest: digest(folderFiles(tree, folder)) };
}
const conflict =
  "The folder changed. The update stopped to keep your local edits.";
export class Library {
  constructor(
    readonly root: string,
    private kv: KV,
    private remote = github,
  ) {}
  path(name: string) {
    return join(this.root, "skills", slug.parse(name));
  }
  async local(name: string) {
    await userFolder(this.root);
    await userFolder(join(this.root, "skills"));
    return fingerprint(this.path(name));
  }
  async names() {
    try {
      const entries = await readdir(join(this.root, "skills"), {
        withFileTypes: true,
      });
      return entries
        .filter((f) => f.isDirectory() && slug.safeParse(f.name).success)
        .map((f) => f.name);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }
  async get(name: string) {
    const raw = await this.kv.get(key(name));
    return raw === undefined ? null : tracked.parse(raw);
  }
  async link(input: string, signal: AbortSignal) {
    const { repo, ref, folder } = parseSource(input);
    const tree = await this.remote.tree(repo, ref, signal);
    const dirs = tree.tree
      .filter((x) => x.path === "SKILL.md" || x.path.endsWith("/SKILL.md"))
      .map((x) => x.path.split("/").slice(0, -1).join("/"))
      .filter((x) => !folder || x === folder);
    const matched: string[] = [];
    for (const name of await this.names()) {
      const choices = dirs.filter(
        (dir) => !dir || dir.split("/").at(-1) === name,
      );
      if (!choices.length) continue;
      const old = await this.get(name);
      if (old && old.repo !== repo) continue;
      const local = await this.local(name).catch(() => null);
      for (const dir of choices) {
        if (old && old.folder !== dir) continue;
        let installed: Revision;
        try {
          installed = snapshot(tree, dir);
        } catch {
          continue;
        }
        if (!local) continue;
        if (local !== installed.digest) {
          // ZIP-based skill installers discard executable bits. Keep both fingerprints
          // so that later chmod changes are still detected and restore is lossless.
          const plain = folderFiles(tree, dir).map((file) => ({
            ...file,
            executable: false,
          }));
          if (digest(plain) !== local) continue;
          installed.localDigest = local;
        }
        signal.throwIfAborted();
        await this.kv.set(
          key(name),
          tracked.parse({
            repo,
            folder: dir,
            installed,
            latest: ref === "HEAD" ? installed : null,
            checked: ref === "HEAD" ? Date.now() : 0,
            error: "",
            backup: old?.backup ?? null,
          }),
        );
        matched.push(name);
        break;
      }
    }
    if (!matched.length)
      throw Error(
        "No matches. Check the address and the files in ~/.agents/skills. For an older version, use /tree/<commit>/<folder>.",
      );
    return matched;
  }
  async unlink(name: string, repo: string) {
    const item = await this.get(name);
    if (!item || item.repo !== repo) throw Error("The source changed.");
    await this.kv.delete(key(name));
  }
  async check(signal: AbortSignal) {
    const groups = new Map<string, [string, Tracked][]>();
    for (const name of await this.names()) {
      const item = await this.get(name);
      if (!item) continue;
      if (!groups.has(item.repo)) groups.set(item.repo, []);
      groups.get(item.repo)!.push([name, item]);
    }
    let failures = 0;
    for (const [repo, items] of groups) {
      signal.throwIfAborted();
      const result = await this.remote
        .tree(repo, "HEAD", signal)
        .catch((e) => new Error(reason(e)));
      for (const [name, item] of items) {
        signal.throwIfAborted();
        let latest: Revision | null = null,
          error = "";
        try {
          if (result instanceof Error) throw result;
          latest = snapshot(result, item.folder);
        } catch (e) {
          error = reason(e);
          failures++;
        }
        await this.kv.set(key(name), {
          ...item,
          latest,
          error,
          checked: Date.now(),
        });
      }
    }
    return failures;
  }
  async apply(
    name: string,
    expected: string,
    undo: boolean,
    signal: AbortSignal,
  ) {
    const item = await this.get(name);
    if (!item) throw Error("No source is linked.");
    const target = undo ? item.backup?.previous : item.latest;
    if (
      !target ||
      target.commit !== expected ||
      target.digest === item.installed.digest
    )
      throw Error("The version changed. Check for updates again.");
    if (
      (await this.local(name)) !==
      (item.installed.localDigest ?? item.installed.digest)
    )
      throw Error(conflict);
    const vault = join(this.root, "registry-backups");
    await mkdir(vault, { recursive: true, mode: 0o700 });
    await userFolder(vault);
    const id = randomUUID();
    const backup = join(vault, id);
    const dest = this.path(name);
    const stage = undo
      ? join(vault, item.backup!.id)
      : await mkdtemp(join(vault, "download-"));
    try {
      if (!undo) {
        const tree = await this.remote.tree(item.repo, target.commit, signal);
        const files = folderFiles(tree, item.folder);
        if (digest(files) !== target.digest)
          throw Error("The files of this version changed.");
        for (const file of files) {
          const raw = await this.remote.file(
            item.repo,
            target.commit,
            [item.folder, file.file].filter(Boolean).join("/"),
            signal,
          );
          if (blob(raw) !== file.hash)
            throw Error("The file does not match GitHub: " + file.file);
          if (
            file.file === "SKILL.md" &&
            !raw
              .toString("utf8")
              .split(/\r?\n---\s*\r?\n/, 1)[0]
              .split(/\r?\n/)
              .some(
                (line) => line.replace(/['"]/g, "").trim() === "name: " + name,
              )
          )
            throw Error("The name in SKILL.md changed. Check it by hand.");
          const path = join(stage, file.file);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, raw, { flag: "wx" });
          await chmod(path, file.executable ? 0o755 : 0o644);
        }
      }
      if ((await fingerprint(stage)) !== (target.localDigest ?? target.digest))
        throw Error("The downloaded copy failed verification.");
      if (
        (await this.local(name)) !==
        (item.installed.localDigest ?? item.installed.digest)
      )
        throw Error(conflict);
      signal.throwIfAborted();
      // Commit only after staging. A failed move or metadata write restores both directories.
      await rename(dest, backup);
      try {
        if (
          (await fingerprint(backup)) !==
          (item.installed.localDigest ?? item.installed.digest)
        )
          throw Error(conflict);
        await rename(stage, dest);
        try {
          await this.kv.set(key(name), {
            ...item,
            installed: target,
            backup: { id, previous: item.installed },
          });
        } catch (e) {
          await rename(dest, stage);
          throw e;
        }
      } catch (e) {
        await rename(backup, dest);
        throw e;
      }
    } finally {
      if (!undo) await rm(stage, { recursive: true, force: true });
    }
  }
}
