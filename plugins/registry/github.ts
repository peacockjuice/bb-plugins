import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const repoPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
export const repository = z
  .string()
  .regex(repoPattern)
  .refine((value) => !/\/\.{1,2}$/.test(value));
export const slug = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/);
const segment = /^(?!\.{1,2}$|\.git$)[a-z0-9_.@+-]{1,150}$/i;
export const safePath = z
  .string()
  .max(500)
  .refine((name) => name.split("/").every((x) => segment.test(x)));
export const sha = z.string().regex(/^[0-9a-f]{40}$/);
export const maxBytes = 12 * 1024 * 1024;
export const maxFiles = 200;
export type Entry = { file: string; hash: string; executable: boolean };
const checksum = z.string().regex(/^[a-f0-9]{64}$/);
export const revision = z.object({
  commit: sha,
  digest: checksum,
  localDigest: checksum.optional(),
});
export type Revision = z.infer<typeof revision>;

export function parseSource(input: string) {
  const m =
    /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)(?:\/tree\/([^/?#]+)\/([^?#]+?))?\/?$/.exec(
      input.trim(),
    );
  if (!m)
    throw Error(
      "Paste a link to a public GitHub repository or to a skill folder.",
    );
  const repo = repository.safeParse(m[1].replace(/\.git$/, ""));
  if (
    !repo.success ||
    (m[3] && !safePath.safeParse(m[3]).success) ||
    (m[2] && !segment.test(m[2]))
  )
    throw Error("Invalid GitHub address.");
  return { repo: repo.data, ref: m[2] || "HEAD", folder: m[3] || "" };
}
export function digest(files: Entry[]) {
  const list = files
    .map((x) => [x.file, x.hash, x.executable])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(list)).digest("hex");
}
export function blob(data: Buffer) {
  return createHash("sha1")
    .update("blob " + data.length + "\0")
    .update(data)
    .digest("hex");
}
const gitTree = z.object({
  sha,
  truncated: z.boolean(),
  tree: z.array(
    z.object({
      path: z.string(),
      mode: z.string(),
      type: z.string(),
      sha: z.string(),
      size: z.number().optional(),
    }),
  ),
});
export type Tree = z.infer<typeof gitTree>;

export function folderFiles(tree: Tree, folder: string) {
  const prefix = folder ? safePath.parse(folder) + "/" : "";
  const files: Entry[] = [];
  let size = 0;
  const seen = new Set<string>();
  for (const item of tree.tree) {
    if (!item.path.startsWith(prefix) || item.type === "tree") continue;
    const name = item.path.slice(prefix.length);
    if (
      !safePath.safeParse(name).success ||
      !["100644", "100755"].includes(item.mode) ||
      item.type !== "blob" ||
      seen.has(name.toLowerCase())
    )
      throw Error("The repository has unsupported paths or links.");
    seen.add(name.toLowerCase());
    size += item.size ?? maxBytes + 1;
    if (size > maxBytes || files.length >= maxFiles)
      throw Error("The skill is over the limit of 12 MB or 200 files.");
    files.push({
      file: name,
      hash: sha.parse(item.sha),
      executable: item.mode === "100755",
    });
  }
  if (!files.some((x) => x.file === "SKILL.md"))
    throw Error("The source has no SKILL.md.");
  return files;
}

async function download(url: string, signal: AbortSignal, limit: number) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
    headers: { "User-Agent": "bb-plugin-registry" },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error(
      response.status === 403 || response.status === 429
        ? "GitHub is rate-limiting requests. Try again later."
        : "GitHub returned HTTP " + response.status + ".",
    );
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error("The GitHub response is too large.");
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const execute = promisify(execFile);
async function readWithGh(path: string, signal: AbortSignal, limit: number) {
  const home = homedir();
  try {
    const { stdout } = await execute(
      "gh",
      ["api", "--hostname", "github.com", "--method", "GET", path],
      {
        cwd: home,
        signal,
        timeout: 18000,
        maxBuffer: limit,
        encoding: "buffer",
        env: {
          ...process.env,
          PATH: [
            process.env.PATH,
            join(home, ".local/bin"),
            "/opt/homebrew/bin",
            "/usr/local/bin",
          ]
            .filter(Boolean)
            .join(delimiter),
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          GH_DEBUG: "",
        },
      },
    );
    return stdout;
  } catch {
    signal.throwIfAborted();
    throw Error(
      "GitHub CLI could not read the data. Check the address and gh auth status on the bb server.",
    );
  }
}

// Resolve a commit once. Every subsequent read, including file downloads, stays on it.
export async function getTree(
  repo: string,
  ref: string,
  signal: AbortSignal,
  useGh = false,
): Promise<Tree> {
  const api = "repos/" + repository.parse(repo);
  if (!segment.test(ref)) throw Error("Invalid branch.");
  const read = (path: string, limit: number) =>
    useGh
      ? readWithGh(api + path, signal, limit)
      : download("https://api.github.com/" + api + path, signal, limit);
  if (useGh) {
    const metadata = JSON.parse((await read("", 512 * 1024)).toString());
    if (metadata?.visibility !== "public")
      throw Error("The registry supports only public repositories.");
  }
  const commit = sha.safeParse(ref).success
    ? ref
    : z
        .object({ sha })
        .parse(
          JSON.parse(
            (await read("/commits/" + ref, 6 * 1024 * 1024)).toString(),
          ),
        ).sha;
  const json = await read(
    "/git/trees/" + commit + "?recursive=1",
    10 * 1024 * 1024,
  );
  const tree = gitTree.parse(JSON.parse(json.toString()));
  if (tree.truncated) throw Error("GitHub returned an incomplete file list.");
  return { ...tree, sha: commit };
}
export async function getFile(
  repo: string,
  commit: string,
  path: string,
  signal: AbortSignal,
) {
  return download(
    "https://raw.githubusercontent.com/" +
      repository.parse(repo) +
      "/" +
      sha.parse(commit) +
      "/" +
      safePath.parse(path),
    signal,
    maxBytes,
  );
}
export const github = { tree: getTree, file: getFile };
export const githubCli: typeof github = {
  tree: (repo, ref, signal) => getTree(repo, ref, signal, true),
  file: getFile,
};
