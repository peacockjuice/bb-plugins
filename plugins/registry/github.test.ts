import { afterEach, expect, it, vi } from "vitest";
import { getTree } from "./github";

const execute = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: Object.assign(vi.fn(), {
    [Symbol.for("nodejs.util.promisify.custom")]: execute,
  }),
}));
const reply = (value: unknown) =>
  execute.mockResolvedValueOnce({ stdout: Buffer.from(JSON.stringify(value)) });
const signal = new AbortController().signal;
const repo = "owner/pack";
const sha = "b".repeat(40);
const tree = { sha: "a".repeat(40), tree: [], truncated: false };
afterEach(() => {
  execute.mockReset();
  vi.unstubAllGlobals();
});

it("keeps the default public API request anonymous", async () => {
  const fetch = vi.fn(async () => Response.json(tree));
  vi.stubGlobal("fetch", fetch);
  await expect(getTree(repo, sha, signal)).resolves.toMatchObject({ sha });
  expect(execute).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/owner/pack/git/trees/" + sha + "?recursive=1",
    expect.objectContaining({
      headers: { "User-Agent": "bb-plugin-registry" },
    }),
  );
});
it("uses only gh GET requests and pins the tree to the resolved commit", async () => {
  reply({ visibility: "public" });
  reply({ sha });
  reply(tree);
  await expect(getTree(repo, "v1", signal, true)).resolves.toEqual({
    ...tree,
    sha,
  });
  expect(execute.mock.calls.map(([file, argv]) => [file, ...argv])).toEqual(
    ["", "/commits/v1", "/git/trees/" + sha + "?recursive=1"].map((suffix) => [
      "gh",
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      "repos/" + repo + suffix,
    ]),
  );
});
it("refuses invalid input before invoking gh and refuses private trees", async () => {
  await expect(getTree(repo, "../private", signal, true)).rejects.toThrow();
  await expect(getTree("owner/..", sha, signal, true)).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
  reply({ visibility: "private" });
  await expect(getTree(repo, sha, signal, true)).rejects.toThrow(
    "public repositories",
  );
  expect(execute).toHaveBeenCalledTimes(1);
});
it("does not expose gh stderr on failure", async () => {
  execute.mockRejectedValueOnce(new Error("sensitive error"));
  await expect(getTree(repo, sha, signal, true)).rejects.toThrow(
    /^GitHub CLI .*gh auth status on the bb server\.$/,
  );
});
