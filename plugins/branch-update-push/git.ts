import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { commitCount } from "./copy";

const execute = promisify(execFile);
export const branchPattern =
  /^(?!.*(?:\.\.|@\{|\/\/))(?!.*(?:\.lock)(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}(?<![/.])$/u;
export function branchName(value: string): string {
  if (
    !branchPattern.test(value) ||
    value.split("/").some((part) => part.startsWith("."))
  )
    throw new Error("Invalid branch name: " + value);
  return value;
}
/** Shared branch names, most likely default branch first. */
const sharedBranches = ["main", "master", "develop", "staging", "production"];
const transferCommands = ["fetch", "pull", "merge", "push"];
export function forceReason(
  branch: string,
  ...bases: string[]
): string | null {
  return [...sharedBranches, ...bases].includes(branch)
    ? "Force push is disabled for shared branches"
    : null;
}
export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    4000,
  );
}
let gitExecutable: Promise<string> | undefined;
export function findGit(): Promise<string> {
  gitExecutable ??= locateGit().catch((error: unknown) => {
    gitExecutable = undefined;
    throw error;
  });
  return gitExecutable;
}
async function locateGit(): Promise<string> {
  for (const executable of [
    "git",
    "/opt/homebrew/bin/git",
    "/usr/local/bin/git",
    "/usr/bin/git",
  ]) {
    try {
      await execute(executable, ["--version"], {
        timeout: 5000,
        maxBuffer: 4096,
      });
      return executable;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        continue;
      throw error;
    }
  }
  throw new Error("Git was not found. Install Git or add it to PATH.");
}
function failureText(error: unknown, timeout: number): string {
  if (!(error instanceof Error)) return String(error);
  const failure: Error & {
    killed?: boolean;
    code?: unknown;
    stdout?: string;
    stderr?: string;
  } = error;
  const output = [failure.stderr?.trim(), failure.stdout?.trim()]
    .filter(Boolean)
    .join("\n");
  // execFile reports a timeout as a killed process without an exit code.
  if (failure.killed && !failure.code)
    return `stopped after ${Math.round(timeout / 1000)} seconds. ${output}`.trim();
  return output || failure.message;
}
function redactLog(text: string, secrets: string[]) {
  let redacted = text;
  for (const secret of secrets)
    redacted = redacted.replaceAll(secret, "[origin]");
  return redacted.replace(/(https?:\/\/)[^\s/]+@/gu, "$1[redacted]@");
}
export class Git {
  /** Fetch, merge and push can run slow hooks or move a lot of data. */
  transferTimeout = 600_000;
  constructor(
    readonly executable: string,
    readonly path: string,
    readonly signal?: AbortSignal,
    public log?: (entry: string) => void,
  ) {}
  async run(
    args: string[],
    maxBuffer = 512 * 1024,
    secrets: string[] = [],
  ): Promise<string> {
    const command = args.find((argument) =>
      ["fetch", "pull", "merge", "push", "update-ref", "blame"].includes(
        argument,
      ),
    );
    const timeout =
      command && transferCommands.includes(command)
        ? this.transferTimeout
        : 60_000;
    if (command)
      this.log?.(
        redactLog(
          `$ git -C ${JSON.stringify(this.path)} ${args.join(" ")}`,
          secrets,
        ),
      );
    try {
      const { stdout, stderr } = await execute(
        this.executable,
        ["-C", this.path, ...args],
        {
          encoding: "utf8",
          timeout,
          maxBuffer,
          signal: this.signal,
          env: {
            ...process.env,
            LC_ALL: "C",
            GIT_TERMINAL_PROMPT: "0",
            GIT_MERGE_AUTOEDIT: "no",
          },
        },
      );
      if (command)
        this.log?.(
          redactLog(
            [stdout.trim(), stderr.trim()].filter(Boolean).join("\n") ||
              "Exit code: 0",
            secrets,
          ).slice(0, 4000),
        );
      return stdout;
    } catch (error) {
      const detail = redactLog(failureText(error, timeout), secrets).slice(
        0,
        4000,
      );
      if (command) this.log?.(`Error: ${detail}`);
      throw new Error(`git ${command ?? args[0]}: ${detail}`);
    }
  }
  async branch() {
    const reference = await this.run(["symbolic-ref", "HEAD"]).then(
      (output) => output.trim(),
      (error: unknown) => {
        if (/not a symbolic ref/u.test(errorText(error))) return "";
        throw error;
      },
    );
    if (!reference.startsWith("refs/heads/"))
      throw new Error("HEAD does not point to a local branch. Check out a branch first.");
    return branchName(reference.slice("refs/heads/".length));
  }
  async hasOrigin(): Promise<boolean> {
    return (await this.run(["remote"])).split("\n").includes("origin");
  }
  /** The branch origin/HEAD points to, else the first shared branch on origin. */
  async defaultBranch(): Promise<string> {
    const prefix = "refs/remotes/origin/";
    const references = (
      await this.run([
        "for-each-ref",
        "--format=%(refname) %(symref)",
        `${prefix}HEAD`,
        ...sharedBranches.map((branch) => prefix + branch),
      ])
    )
      .split("\n")
      .map((line) => line.split(" "));
    const head = references.find(([name]) => name === `${prefix}HEAD`)?.[1];
    if (head?.startsWith(prefix)) return branchName(head.slice(prefix.length));
    return (
      sharedBranches.find((branch) =>
        references.some(([name]) => name === prefix + branch),
      ) ?? "main"
    );
  }
  async head() {
    return (await this.run(["rev-parse", "HEAD"])).trim();
  }
  async clean(untracked: "normal" | "no" = "normal") {
    if (
      (
        await this.run([
          "status",
          "--porcelain=v1",
          `--untracked-files=${untracked}`,
        ])
      ).trim()
    )
      throw new Error(
        "The working tree has uncommitted changes. Commit or stash them first.",
      );
    await this.noMerge();
  }
  async mergeHead(): Promise<string | null> {
    const path = resolve(
      this.path,
      (await this.run(["rev-parse", "--git-path", "MERGE_HEAD"])).trim(),
    );
    try {
      return (await readFile(path, "utf8")).trim();
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    }
  }
  async noMerge() {
    if (await this.mergeHead()) throw new Error("A merge is already in progress. Complete or abort it first.");
  }
  async conflict(base: string) {
    const files = (
      await this.run(["diff", "--name-only", "--diff-filter=U", "-z"])
    )
      .split("\0")
      .filter(Boolean);
    const directory = await mkdtemp(join(tmpdir(), "branch-update-push-diff-"));
    try {
      const path = join(directory, "diff");
      // Git writes the patch to disk; only a bounded prefix is retained in memory.
      await this.run([
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--color=never",
        `--output=${path}`,
        "HEAD",
        "--",
      ]);
      const stream = createReadStream(path, {
        encoding: "utf8",
        signal: this.signal,
      });
      let diff = "";
      let total = 0;
      for await (const chunk of stream) {
        const text = String(chunk);
        total += text.length;
        if (diff.length < 32000) diff += text.slice(0, 32000 - diff.length);
      }
      return {
        kind: "conflict" as const,
        branch: await this.branch(),
        base,
        files,
        diff,
        shown: diff.length,
        total,
      };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  async updateProject(branch: string) {
    branchName(branch);
    const records = (
      await this.run(["worktree", "list", "--porcelain", "-z"])
    ).split("\0\0");
    const record = records.find((item) =>
      item.split("\0").includes(`branch refs/heads/${branch}`),
    );
    const worktree = record
      ?.split("\0")
      .find((item) => item.startsWith("worktree "))
      ?.slice(9);
    if (worktree) {
      const target = new Git(this.executable, worktree, this.signal, this.log);
      try {
        // A fast-forward never overwrites untracked files; Git refuses instead.
        await target.clean("no");
        await target.run([
          "-c",
          "fetch.prune=false",
          "pull",
          "--ff-only",
          "--no-rebase",
          "origin",
          branch,
        ]);
        return worktree;
      } catch (error) {
        throw new Error(`Path: ${worktree}. ${errorText(error)}`);
      }
    }
    try {
      await this.run(["fetch", "--no-tags", "origin", `${branch}:${branch}`]);
      return this.path;
    } catch (error) {
      throw new Error(`Path: ${this.path}. ${errorText(error)}`);
    }
  }
  async merge(base: string, onConflict?: () => Promise<void>) {
    branchName(base);
    await this.clean();
    const branch = await this.branch();
    const before = await this.head();
    await this.run([
      "fetch",
      "--no-tags",
      "origin",
      `+refs/heads/${base}:refs/remotes/origin/${base}`,
    ]);
    try {
      await this.run([
        "merge",
        "--ff",
        "--no-squash",
        "--commit",
        "--no-edit",
        `refs/remotes/origin/${base}`,
      ]);
    } catch (error) {
      const files = (
        await this.run(["diff", "--name-only", "--diff-filter=U", "-z"])
      )
        .split("\0")
        .filter(Boolean);
      if (files.length === 0) {
        if (!(await this.mergeHead())) throw error;
        // A hook or signing failure stopped the commit. The tree was clean before.
        await this.abort();
        throw new Error(
          `The merge was stopped and undone. ${errorText(error)}`,
        );
      }
      await onConflict?.();
      return this.conflict(base);
    }
    await this.noMerge();
    await this.run([
      "merge-base",
      "--is-ancestor",
      `refs/remotes/origin/${base}`,
      "HEAD",
    ]);
    const count = await this.count([`${before}..HEAD`]);
    return { kind: "merged" as const, count };
  }
  async abort() {
    await this.run(["merge", "--abort"]);
  }
  async pushDestination() {
    const destinations = (
      await this.run(["remote", "get-url", "--push", "--all", "origin"])
    )
      .trim()
      .split("\n")
      .filter(Boolean);
    if (destinations.length !== 1 || !destinations[0])
      throw new Error("Origin must have exactly one push destination. Check its push URLs.");
    return destinations[0];
  }
  async previewPush(force: boolean, projectBranch: string, base: string) {
    const branch = await this.branch();
    await this.noMerge();
    const destination = await this.pushDestination();
    const references = (
      await this.run(
        [
          "ls-remote",
          "--symref",
          "--",
          destination,
          "HEAD",
          `refs/heads/${branch}`,
        ],
        undefined,
        [destination],
      )
    )
      .trim()
      .split("\n")
      .map((line) => line.split("\t"));
    // The local origin/HEAD can be missing or outdated, so ask origin itself.
    const remoteDefault = references
      .find(([value, name]) => name === "HEAD" && value?.startsWith("ref: "))?.[0]
      ?.replace("ref: refs/heads/", "");
    const reason = forceReason(branch, projectBranch, base, remoteDefault ?? "");
    if (force && reason) throw new Error(reason);
    const remote =
      references.find(([, name]) => name === `refs/heads/${branch}`)?.[0] ?? "";
    if (remote) {
      if (!/^[a-f0-9]{40,64}$/u.test(remote))
        throw new Error("Origin returned an invalid response. Check the remote configuration.");
      await this.run(
        ["fetch", "--no-tags", "--", destination, remote],
        undefined,
        [destination],
      );
    }
    const head = await this.head();
    const count = await this.count(
      remote
        ? [`${remote}..${head}`]
        : [head, ...(await this.knownCommits(destination))],
    );
    const behind = remote ? await this.count([`${head}..${remote}`]) : 0;
    if (behind && !force)
      throw new Error(
        `origin/${branch} has ${commitCount(behind)} that your branch does not. ${reason ? "" : "If you rewrote these commits, use Force push. Otherwise "}${reason ? "Merge" : "merge"} ${branch} from origin into this branch first.`,
      );
    return { branch, head, remote, count, behind, force, destination };
  }
  private async count(revisions: string[]) {
    return Number(
      (await this.run(["rev-list", "--count", ...revisions])).trim(),
    );
  }
  /** Tracking refs describe the push destination only when it is also the fetch URL. */
  private async knownCommits(destination: string) {
    const fetchUrl = (await this.run(["remote", "get-url", "origin"])).trim();
    return fetchUrl === destination ? ["--not", "--remotes=origin"] : [];
  }
  async push(preview: Awaited<ReturnType<Git["previewPush"]>>) {
    if (
      (await this.branch()) !== preview.branch ||
      (await this.head()) !== preview.head
    )
      throw new Error("The branch changed. Open the dialog and confirm the push again.");
    await this.noMerge();
    if ((await this.pushDestination()) !== preview.destination)
      throw new Error("The origin URL changed. Open the dialog and confirm the push again.");
    const upstream = (
      await this.run([
        "for-each-ref",
        "--format=%(upstream)",
        `refs/heads/${preview.branch}`,
      ])
    ).trim();
    const args = ["push", "--no-follow-tags"];
    if (preview.force)
      args.push(
        `--force-with-lease=refs/heads/${preview.branch}:${preview.remote}`,
      );
    if (!upstream) args.push("-u");
    args.push(
      "--",
      preview.destination,
      `${preview.head}:refs/heads/${preview.branch}`,
    );
    await this.run(args, undefined, [preview.destination]);
    try {
      // Git does not move origin/<branch> itself when it pushes to a URL.
      await this.run([
        "update-ref",
        `refs/remotes/origin/${preview.branch}`,
        preview.head,
      ]);
      if (!upstream)
        await this.run([
          "branch",
          `--set-upstream-to=refs/remotes/origin/${preview.branch}`,
          preview.branch,
        ]);
    } catch (error) {
      throw new Error(
        `Push succeeded, but local tracking could not be updated: ${errorText(error)}`,
      );
    }
  }
}
