import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Git, findGit } from "./git";
export async function repository() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "branch-update-push-test-")));
  const bin = await findGit();
  const admin = new Git(bin, root);
  const origin = join(root, "origin.git");
  await admin.run(["init", "--bare", "--initial-branch=staging", origin]);
  await admin.run(["clone", origin, join(root, "local")]);
  const git = new Git(bin, join(root, "local"));
  await git.run(["config", "user.name", "Test Author"]);
  await git.run(["config", "user.email", "test@example.invalid"]);
  await git.run(["config", "commit.gpgsign", "false"]);
  await commit(git, "file.txt", "initial");
  await git.run(["push", "-u", "origin", "staging"]);
  await admin.run(["clone", origin, join(root, "peer")]);
  const peer = new Git(bin, join(root, "peer"));
  await peer.run(["config", "user.name", "Test Author"]);
  await peer.run(["config", "user.email", "test@example.invalid"]);
  await peer.run(["config", "commit.gpgsign", "false"]);
  return { root, git, peer, origin };
}
export async function commit(git: Git, file: string, content: string) {
  await writeFile(join(git.path, file), content + "\n");
  await git.run(["add", "--", file]);
  await git.run(["commit", "-m", content]);
}
