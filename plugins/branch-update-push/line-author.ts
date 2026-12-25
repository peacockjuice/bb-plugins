import { constants } from "node:fs";
import {
  lstat,
  mkdtemp,
  open,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { Git } from "./git";
import type { LineAuthor } from "./contract";

const maximumFileBytes = 256 * 1024;

export async function findLineAuthor(
  git: Git,
  path: string,
  line: number,
): Promise<LineAuthor> {
  if (
    !path ||
    isAbsolute(path) ||
    path.split(/[\\/]/u).some((part) => part === ".." || part === ".git")
  )
    throw new Error(
      "Use a worktree-relative file path without .. or .git",
    );
  if (!Number.isInteger(line) || line < 1 || line > 20000)
    throw new Error("Use a line number from 1 to 20,000");
  const root = await realpath(git.path);
  const requested = resolve(root, path);
  const entry = await lstat(requested).catch((error: unknown) => {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    )
      throw new Error(
        `${path} was not found in this worktree. Enter its path from the worktree root.`,
      );
    throw error;
  });
  if (!entry.isFile())
    throw new Error(
      "Choose a regular file, not a directory or symbolic link",
    );
  const filePath = await realpath(requested);
  const relativePath = relative(root, filePath);
  if (
    relativePath === ".." ||
    relativePath.startsWith("../") ||
    isAbsolute(relativePath)
  )
    throw new Error("The file is outside the worktree. Choose a file inside it.");
  const handle = await open(
    filePath,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  const buffer = Buffer.alloc(maximumFileBytes + 1);
  let bytes = 0;
  try {
    if (!(await handle.stat()).isFile())
      throw new Error("Choose a regular file");
    while (bytes < buffer.length) {
      const result = await handle.read(
        buffer,
        bytes,
        buffer.length - bytes,
        null,
      );
      if (!result.bytesRead) break;
      bytes += result.bytesRead;
    }
  } finally {
    await handle.close();
  }
  if (bytes > maximumFileBytes)
    throw new Error("The file exceeds 256 KiB. Choose a smaller file.");
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      buffer.subarray(0, bytes),
    );
  } catch {
    throw new Error("Choose a UTF-8 text file");
  }
  if (content.includes("\0"))
    throw new Error("This is a binary file. Choose a text file.");
  const lines = content.split("\n");
  if (content.endsWith("\n")) lines.pop();
  const totalLines = content === "" ? 0 : lines.length;
  if (totalLines > 20000) throw new Error("The file exceeds 20,000 lines. Choose a smaller file.");
  if (line > totalLines)
    throw new Error(
      `The file has ${totalLines} ${totalLines === 1 ? "line" : "lines"}. Enter a line number within this range.`,
    );
  const directory = await mkdtemp(join(tmpdir(), "branch-update-push-blame-"));
  try {
    const snapshot = join(directory, "source");
    await writeFile(snapshot, content, { mode: 0o600 });
    const output = await git.run(
      [
        "-c",
        "color.ui=false",
        "--literal-pathspecs",
        "blame",
        "--porcelain",
        "--contents",
        snapshot,
        "--",
        relativePath,
      ],
      4 * 1024 * 1024,
    );
    const metadata = new Map<string, Map<string, string>>();
    const credits: LineAuthor["credits"] = {};
    const lineCommits = Array.from({ length: totalLines }, () => "");
    let currentCommit = "";
    for (const record of output.split("\n")) {
      const header = /^([a-f0-9]{40,64}) [0-9]+ ([0-9]+)(?: [0-9]+)?$/u.exec(
        record,
      );
      if (header) {
        const commit = header[1];
        const finalLine = Number(header[2]);
        if (!commit || finalLine < 1 || finalLine > totalLines)
          throw new Error("Git returned an unexpected line number");
        currentCommit = commit;
        lineCommits[finalLine - 1] = commit;
        if (!metadata.has(commit)) metadata.set(commit, new Map());
        continue;
      }
      if (record.startsWith("\t")) continue;
      const fields = metadata.get(currentCommit);
      const separator = record.indexOf(" ");
      if (fields && separator > 0)
        fields.set(record.slice(0, separator), record.slice(separator + 1));
    }
    for (const [commit, fields] of metadata) {
      const uncommitted = /^0+$/u.test(commit);
      const author = fields.get("author");
      const authorTime = fields.get("author-time") ?? "";
      const timestamp = Number(authorTime);
      if (
        !author ||
        !/^-?[0-9]+$/u.test(authorTime) ||
        !Number.isFinite(timestamp)
      )
        throw new Error("Git did not return a valid author or date");
      credits[commit] = {
        author: uncommitted ? "Uncommitted changes" : author,
        email: uncommitted
          ? ""
          : (fields.get("author-mail") ?? "").replace(/^<|>$/gu, ""),
        date: uncommitted ? null : new Date(timestamp * 1000).toISOString(),
        commit: uncommitted ? null : commit,
        summary: uncommitted
          ? "This line has local, uncommitted changes"
          : (fields.get("summary") ?? ""),
        uncommitted,
      };
    }
    if (lineCommits.some((commit) => !credits[commit]))
      throw new Error("Git did not return authors for every line");
    const selectedCommit = lineCommits[line - 1];
    const selected = selectedCommit ? credits[selectedCommit] : undefined;
    if (!selected)
      throw new Error("Could not identify the selected line author");
    return {
      ...selected,
      path: relativePath,
      line,
      content,
      credits,
      lineCommits,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
