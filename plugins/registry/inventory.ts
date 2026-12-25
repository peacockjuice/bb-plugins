import { realpath, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { slug } from "./github";
import { Library, reason } from "./skills";

export const rowSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["skill", "plugin"]),
  description: z.string(),
  source: z.string(),
  url: z.string(),
  location: z.string(),
  owner: z.string(),
  version: z.string(),
  commit: z.string(),
  providers: z.array(z.string()),
  status: z.enum([
    "current",
    "ready",
    "modified",
    "managed",
    "unchecked",
    "issue",
    "local",
  ]),
  state: z.string(),
  info: z.string(),
  next: z.string(),
  target: z.string(),
  previous: z.string(),
  checked: z.number(),
  shared: z.boolean(),
});
export type Row = z.infer<typeof rowSchema>;
export const inventorySchema = z.object({
  entries: z.array(rowSchema),
  checked: z.number(),
  warnings: z.array(z.string()),
});
export type Inventory = z.infer<typeof inventorySchema>;
type Plugins = Awaited<
  ReturnType<BbPluginApi["sdk"]["plugins"]["list"]>
>["plugins"];
type Skill = Awaited<
  ReturnType<BbPluginApi["sdk"]["skills"]["list"]>
>["skills"][number];
const clean = (text: string) =>
  text
    .replace(/(https?:\/\/)[^\s/]*@/gi, "$1")
    .replace(/\?\S+/g, "")
    .slice(0, 350);
const defaults = {
  url: "",
  commit: "",
  info: "",
  next: "",
  target: "",
  previous: "",
  checked: 0,
  shared: false,
};
function pluginRow(p: Plugins[number]): Row {
  const u = p.updateState;
  const builtIn = p.source.startsWith("builtin:");
  const local = p.source.startsWith("path:") || p.source.startsWith("/");
  const match = /github\.com[/:]([\w.-]+\/[\w.-]+)/i.exec(p.source);
  const repo = match?.[1].replace(/\.git$/, "") ?? "";
  const source = builtIn
    ? "bb"
    : local
      ? "Local plugin"
      : repo || p.offeredBy?.sourceName || clean(p.source);
  const status: Row["status"] = builtIn
    ? "managed"
    : local
      ? "local"
      : u.outcome === "update-available" && u.availableVersion
        ? "ready"
        : u.outcome === "current"
          ? "current"
          : u.outcome === "pinned"
            ? "managed"
            : u.outcome === "incompatible" || u.outcome === "unavailable"
              ? "issue"
              : "unchecked";
  const info = [
    p.statusDetail,
    u.detail,
    u.blockedReasons?.join(" · "),
    builtIn
      ? "Updates together with bb."
      : local
        ? "Installed from a local folder."
        : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    ...defaults,
    id: "p:" + p.id,
    kind: "plugin",
    name: p.name || p.id,
    description: p.description || "",
    owner: p.id,
    version: p.version ?? "",
    source,
    url: repo ? "https://github.com/" + repo : "",
    location: local ? p.rootDir : clean(p.source),
    providers: [],
    status,
    state: p.status,
    info: clean(info),
    next: u.availableLabel || u.availableVersion || "",
    target: u.availableVersion ?? "",
    checked: u.lastCheckAt ?? 0,
  };
}
const providerName = (name: string) =>
  ({
    "claude-code": "Claude Code",
    codex: "Codex",
    pi: "Pi",
    "acp-grok": "Grok",
  })[name] || name;
async function skillRow(
  s: Skill,
  lib: Library,
  plugins: Map<string, Row>,
): Promise<Row> {
  const file = await realpath(s.filePath).catch(() => s.filePath);
  const name = basename(dirname(file));
  const shared =
    slug.safeParse(name).success && file === join(lib.path(name), "SKILL.md");
  const plugin = s.pluginId ? plugins.get(s.pluginId) : undefined;
  const claude = file.includes("/.claude/skills/");
  const codex = file.includes("/.codex/");
  const source = plugin
    ? plugin.name
    : s.pluginId
      ? "Codex · " + s.pluginId
      : shared
        ? "Shared folder"
        : claude
          ? "Claude Code"
          : codex
            ? "Codex"
            : s.registrySkillId || "bb";
  const row: Row = {
    ...defaults,
    id: "s:" + s.id,
    kind: "skill",
    name: shared ? name : s.name,
    shared,
    description: (s.description ?? "").slice(0, 900),
    source,
    location: file,
    version: "",
    owner: plugin?.owner ?? "",
    providers: shared
      ? ["Codex", "Qwen Code"]
      : claude
        ? ["Claude Code"]
        : s.providers.length
          ? s.providers.map(providerName)
          : ["bb"],
    status: shared ? "local" : "managed",
    state: plugin?.state ?? "",
    info: plugin ? "Comes with the plugin " + plugin.name + "." : "",
  };
  if (!shared) return row;
  const link = join(dirname(lib.root), ".claude", "skills", name, "SKILL.md");
  if ((await realpath(link).catch(() => "")) === file)
    row.providers.splice(1, 0, "Claude Code");
  row.version =
    (await readFile(file, "utf8").catch(() => ""))
      .slice(0, 3000)
      .split(/\n---/)[0]
      .match(/^\s*version:\s*["']?([\w.-]+)/m)?.[1] || "";
  const t = await lib.get(name);
  if (!t) {
    row.info = "Can be linked to GitHub if its files match.";
    return row;
  }
  row.source = t.repo;
  row.commit = t.installed.commit;
  row.url =
    "https://github.com/" +
    t.repo +
    "/tree/" +
    row.commit +
    (t.folder ? "/" + t.folder : "");
  row.checked = t.checked;
  row.previous = t.backup?.previous.commit || "";
  row.status = t.error
    ? "issue"
    : !t.latest
      ? "unchecked"
      : t.latest.digest === t.installed.digest
        ? "current"
        : "ready";
  row.info = t.error;
  if (row.status === "ready" && t.latest) {
    row.target = t.latest.commit;
    row.next = row.target.slice(0, 8);
  }
  try {
    if (
      (await lib.local(name)) !==
      (t.installed.localDigest ?? t.installed.digest)
    ) {
      row.status = "modified";
      row.info = "Edited locally. Update and restore are blocked.";
    }
  } catch (e) {
    row.status = "modified";
    row.info = reason(e);
  }
  return row;
}
export async function inventory(
  bb: BbPluginApi,
  lib: Library,
  signal?: AbortSignal,
): Promise<Inventory> {
  const warnings: string[] = [];
  const all = await bb.sdk.plugins.list({ signal });
  const plugins = new Map(all.plugins.map((p) => [p.id, pluginRow(p)]));
  const skills = new Map<string, Row>();
  let records: Skill[] = [];
  try {
    const projects = await bb.sdk.projects.list({
      includePersonal: true,
      signal,
    });
    const project = projects.find((x) => x.kind === "personal") ?? projects[0];
    if (!project) throw Error("bb has no projects.");
    records = (
      await bb.sdk.skills.list({
        projectId: project.id,
        environmentId: null,
        signal,
      })
    ).skills;
  } catch (e) {
    warnings.push("Could not read the bb skills. " + reason(e));
  }
  const names = await lib.names();
  for (const name of names) {
    const filePath = join(lib.path(name), "SKILL.md");
    if (records.some((s) => s.filePath === filePath)) continue;
    const text = await readFile(filePath, "utf8").catch(() => "");
    if (text)
      records.push({
        name,
        id: "shared-" + name,
        description: text.match(/^description:\s*(.*)/m)?.[1] || "",
        filePath,
        scope: "shared-user",
        pluginId: null,
        providers: [],
        manageable: false,
        registrySkillId: null,
      });
  }
  for (const s of records) {
    if (/\/(\.trash|\.staging|\.replaced-[^/]+)\//.test(s.filePath)) continue;
    try {
      const entry = await skillRow(s, lib, plugins);
      if (!skills.has(entry.location)) skills.set(entry.location, entry);
    } catch (e) {
      warnings.push(s.name + " · " + reason(e));
    }
  }
  const entries = [...skills.values(), ...plugins.values()];
  return {
    entries,
    checked: (await bb.storage.kv.get<number>("last-check")) ?? 0,
    warnings,
  };
}
