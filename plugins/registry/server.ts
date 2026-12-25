import { join } from "node:path";
import { homedir } from "node:os";
import {
  cliCommand,
  defineCli,
  defineRpcContract,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { githubCli, sha, slug, repository } from "./github";
import { inventory, inventorySchema } from "./inventory";
import { Library, reason } from "./skills";

const source = z.string().trim().min(1).max(700);
const githubOptions = {
  gh: {
    type: "boolean",
    description:
      "Read public skill sources through the GitHub CLI on the bb server",
  },
} as const;
const answer = z.object({ message: z.string() });
export const rpcContract = defineRpcContract({
  list: { input: z.null(), output: inventorySchema },
  check: { input: z.null(), output: answer },
  track: { input: z.object({ url: source }).strict(), output: answer },
  detach: {
    input: z.object({ name: slug, repo: repository }).strict(),
    output: answer,
  },
  skill: {
    input: z.object({ name: slug, expected: sha, undo: z.boolean() }).strict(),
    output: answer,
  },
  plugin: {
    input: z
      .object({
        id: z.string().min(1).max(200),
        expected: z.string().min(1).max(300),
      })
      .strict(),
    output: answer,
  },
});

export default function plugin(bb: BbPluginApi) {
  const lib = new Library(join(homedir(), ".agents"), bb.storage.kv);
  const viaGh = new Library(lib.root, bb.storage.kv, githubCli);
  const list = (signal?: AbortSignal) => inventory(bb, lib, signal);
  let busy = false;
  async function change(action: () => Promise<string>) {
    if (busy)
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: "Wait for the previous operation to finish.",
      });
    busy = true;
    try {
      return { message: await action() };
    } catch (e) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: reason(e),
      });
    } finally {
      busy = false;
      bb.realtime.publish("changed", {});
    }
  }
  async function check(signal: AbortSignal, library = lib) {
    const [skills, plugins] = await Promise.allSettled([
      library.check(signal),
      bb.sdk.plugins.checkUpdates({ signal }),
    ]);
    signal.throwIfAborted();
    const errors = [];
    if (plugins.status === "rejected")
      errors.push("Plugins · " + reason(plugins.reason));
    if (skills.status === "rejected")
      errors.push("Skills · " + reason(skills.reason));
    if (errors.length) throw Error(errors.join(" · "));
    await bb.storage.kv.set("last-check", Date.now());
    const report = await list(signal);
    const count = report.entries.filter((e) => e.status === "ready").length;
    const issues = report.entries.filter((e) => e.status === "issue").length;
    return (
      (count ? "Updates available: " + count + "." : "No updates available.") +
      (issues ? " Failed checks: " + issues + "." : "")
    );
  }
  const track = async (url: string, signal: AbortSignal, library = lib) => {
    const matched = await library.link(url, signal);
    return "Skills linked to GitHub: " + matched.length + ".";
  };
  bb.rpc.register(rpcContract, {
    list: (_, ctx) => list(ctx.experimental_signal),
    check: (_, ctx) => change(() => check(ctx.experimental_signal)),
    track: ({ url }, ctx) => change(() => track(url, ctx.experimental_signal)),
    detach: ({ name, repo }) =>
      change(async () => {
        await lib.unlink(name, repo);
        return "Source unlinked. The files are still in place.";
      }),
    skill: ({ name, expected, undo }, ctx) =>
      change(async () => {
        await lib.apply(name, expected, undo, ctx.experimental_signal);
        return (
          name +
          " · " +
          (undo ? "previous version restored." : "skill updated.")
        );
      }),
    plugin: ({ id, expected }, ctx) =>
      change(async () => {
        if (id === bb.pluginId)
          throw Error("Update this plugin from its page in bb.");
        const updates = await bb.sdk.plugins.checkUpdates({
          pluginId: id,
          signal: ctx.experimental_signal,
        });
        const found = updates.find((x) => x.id === id);
        if (
          found?.outcome !== "update-available" ||
          found.candidate?.version !== expected
        )
          throw Error("The version changed. Check for updates again.");
        const result = await bb.sdk.plugins.applyUpdate({
          pluginId: id,
          expectedVersion: expected,
        });
        if (result.outcome === "rolled-back")
          throw Error("bb rolled the update back. " + (result.detail || ""));
        return result.applied
          ? "Plugin updated."
          : "The latest version is already installed.";
      }),
  });
  bb.cli.register(
    defineCli({
      name: "registry",
      summary: "Registry of agent skills and bb plugins",
      commands: {
        list: cliCommand({
          summary:
            "List installed skills and plugins with their version status",
          async run(input, ctx) {
            const data = await list(ctx.signal);
            const items = data.entries
              .slice(0, 2000)
              .map(
                ({
                  kind,
                  name,
                  source,
                  version,
                  commit,
                  status,
                  next,
                  state,
                }) => ({
                  kind,
                  name,
                  source,
                  version: version || commit.slice(0, 8),
                  status,
                  next,
                  state,
                }),
              );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({
                    items,
                    total: data.entries.length,
                    checked: data.checked,
                    warnings: data.warnings,
                  })
                : [
                    ...data.warnings,
                    ...items.map((e) =>
                      [
                        e.kind,
                        e.name,
                        e.source,
                        e.version,
                        e.status,
                        e.next,
                      ].join("\t"),
                    ),
                  ].join("\n"),
            };
          },
          options: { json: { type: "boolean", description: "Print JSON" } },
        }),
        check: cliCommand({
          summary: "Check GitHub and bb for updates; installs nothing",
          options: githubOptions,
          async run(input, ctx) {
            const result = await change(() =>
              check(
                ctx.signal ?? new AbortController().signal,
                input.options.gh ? viaGh : lib,
              ),
            );
            return { exitCode: 0, stdout: result.message };
          },
        }),
        track: cliCommand({
          summary: "Link matching shared skills to a GitHub source",
          options: githubOptions,
          positionals: [
            {
              name: "url",
              required: true,
              description: "https://github.com/owner/repo",
            },
          ],
          async run(input, ctx) {
            const result = await change(() =>
              track(
                source.parse(input.positionals.url),
                ctx.signal ?? new AbortController().signal,
                input.options.gh ? viaGh : lib,
              ),
            );
            return { exitCode: 0, stdout: result.message };
          },
        }),
      },
    }),
  );
}
