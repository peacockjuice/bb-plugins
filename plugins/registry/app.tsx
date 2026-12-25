import "./app.css";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  definePluginApp,
  useRealtime,
  useRpc,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { Row, Inventory } from "./inventory";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Icon } from "./components/ui/icon";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogHeader,
  DialogFooter,
} from "./components/ui/dialog";

const registryIcon = "registry/index";
const statuses = {
  ready: "Update available",
  current: "Up to date",
  unchecked: "Not checked",
  managed: "Bundled",
  local: "Local",
  modified: "Edited locally",
  issue: "Check failed",
};
const states: Record<string, string> = {
  running: "Running",
  disabled: "Disabled",
  "needs-configuration": "Needs setup",
  degraded: "Degraded",
  error: "Error",
  incompatible: "Incompatible",
  missing: "Missing",
  starting: "Starting",
};
const tabs = [
  ["all", "All"],
  ["skill", "Skills"],
  ["plugin", "Plugins"],
  ["ready", "Updates"],
] as const;
type Tab = (typeof tabs)[number][0];
type Decision = { row: Row; action: "update" | "undo" | "detach" };
const attention = (e: Row) =>
  e.status === "modified" ||
  e.status === "issue" ||
  !!(e.state && !["running", "disabled", "starting"].includes(e.state));
const rank = (e: Row) =>
  e.status === "ready"
    ? 0
    : attention(e)
      ? 1
      : e.kind === "plugin" && e.url
        ? 2
        : e.shared
          ? 3
          : e.kind === "plugin"
            ? 4
            : 5;
const date = (value: number) =>
  value
    ? new Date(value).toLocaleString("en-US", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Not checked yet";
function Status({ row: r }: { row: Row }) {
  const label =
    attention(r) && r.state && r.status !== "issue"
      ? states[r.state] || r.state
      : r.status === "managed"
        ? states[r.state] || "Bundled"
        : statuses[r.status];
  return (
    <span
      className="reg-tag"
      data-tone={
        attention(r)
          ? "alert"
          : r.status === "ready"
            ? "new"
            : r.state === "disabled"
              ? "off"
              : r.status === "current" || r.state === "running"
                ? "ok"
                : ""
      }
    >
      <i />
      {label}
    </span>
  );
}
function Details({
  row: r,
  decide,
  busy,
}: {
  row: Row;
  decide: (d: Decision) => void;
  busy: boolean;
}) {
  const navigate = useBbNavigate();
  const update = r.status === "ready";
  const [copied, setCopied] = useState("");
  return (
    <div
      className="reg-detail"
      role="region"
      aria-label={"Details of " + r.name}
    >
      {r.description && (
        <p className="text-sm leading-relaxed">{r.description}</p>
      )}
      <dl>
        {r.providers.length > 0 && (
          <>
            <dt>Works with</dt>
            <dd>{r.providers.join(" · ")}</dd>
          </>
        )}
        {r.owner && (
          <>
            <dt>Plugin</dt>
            <dd>
              {r.owner}
              {r.state ? " · " + (states[r.state] || r.state) : ""}
            </dd>
          </>
        )}
        {r.location && (
          <>
            <dt>{r.kind === "skill" ? "File" : "Source"}</dt>
            <dd>
              <code>{r.location}</code>{" "}
              <button
                aria-label="Copy path"
                className="reg-copy"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(r.location);
                    setCopied("Copied");
                  } catch {
                    setCopied("Copy it by hand");
                  }
                }}
              >
                <Icon name="Copy" className="size-3.5" />
                {copied}
              </button>
            </dd>
          </>
        )}
        {(r.version || r.commit) && (
          <>
            <dt>Installed</dt>
            <dd className="font-mono">
              {[r.version, r.commit.slice(0, 12)].filter(Boolean).join(" · ")}
              {update && " → " + r.next}
            </dd>
          </>
        )}
        {r.checked > 0 && r.status !== "managed" && (
          <>
            <dt>Checked</dt>
            <dd>{date(r.checked)}</dd>
          </>
        )}
      </dl>
      {r.info && (
        <p
          className={
            attention(r) ? "text-destructive" : "text-muted-foreground"
          }
        >
          {r.info}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {update && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => decide({ row: r, action: "update" })}
          >
            <Icon name="Download" />
            Update to {r.next}
          </Button>
        )}
        {r.owner && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate.experimental_toPluginManagement(r.owner)}
          >
            Manage in bb <Icon name="ArrowUpRight" />
          </Button>
        )}
        {r.url && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate.openUrl(r.url)}
          >
            <Icon name="Github" />
            GitHub
          </Button>
        )}
        {r.commit && update && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              navigate.openUrl(
                "https://github.com/" +
                  r.source +
                  "/compare/" +
                  r.commit +
                  "..." +
                  r.target,
              )
            }
          >
            Changes <Icon name="ExternalLink" />
          </Button>
        )}
        {r.previous && r.status !== "modified" && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => decide({ row: r, action: "undo" })}
          >
            <Icon name="RotateCcw" />
            Restore {r.previous.slice(0, 8)}
          </Button>
        )}
        {r.commit && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => decide({ row: r, action: "detach" })}
          >
            Unlink source
          </Button>
        )}
      </div>
    </div>
  );
}
function Registry() {
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<Inventory | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [query, search] = useState("");
  const [source, filter] = useState("");
  const [scope, select] = useState("");
  const [expanded, expand] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterId = useId();
  const page = useRef<HTMLElement>(null);
  const [pending, setPending] = useState<"check" | "edit" | null>(null);
  const busy = pending !== null;
  const [error, fail] = useState("");
  const [message, notify] = useState("");
  const [modal, open] = useState<Decision | "link" | null>(null);
  const [url, setUrl] = useState("");
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const id = ++seq.current;
    try {
      const result = await rpc.call("list");
      if (id === seq.current) setData(result);
    } catch (e) {
      if (id === seq.current) fail(e instanceof Error ? e.message : String(e));
    }
  }, [rpc]);
  useEffect(() => {
    void reload();
    window.addEventListener("focus", reload);
    return () => {
      seq.current++;
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  useRealtime("changed", reload);
  async function run(action: () => Promise<{ message: string }>) {
    setPending(modal ? "edit" : "check");
    fail("");
    notify("");
    try {
      const result = await action();
      open(null);
      notify(result.message);
      setUrl("");
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      await reload();
      setPending(null);
    }
  }
  function confirm() {
    if (!modal) return;
    if (modal === "link") return run(() => rpc.call("track", { url }));
    const { row, action } = modal;
    if (action === "detach")
      return run(() =>
        rpc.call("detach", { repo: row.source, name: row.name }),
      );
    if (row.kind === "plugin")
      return run(() =>
        rpc.call("plugin", { id: row.owner, expected: row.target }),
      );
    return run(() =>
      rpc.call("skill", {
        name: row.name,
        undo: action === "undo",
        expected: action === "undo" ? row.previous : row.target,
      }),
    );
  }
  const entries = data?.entries || [];
  const sources = [...new Set(entries.map((r) => r.source))].sort();
  const inTab = (r: Row, t: Tab) =>
    t === "all" || r.kind === t || (t === "ready" && r.status === "ready");
  const needle = query.trim().toLowerCase();
  const filterCount = Number(!!source) + Number(!!scope);
  const matches = entries.filter(
    (r) =>
      (!source || r.source === source) &&
      (!scope ||
        (scope === "shared" && r.shared) ||
        (scope === "watch" && !!r.url) ||
        (scope === "attention" && attention(r)) ||
        (scope === "disabled" && r.state === "disabled") ||
        (scope === "running" && r.state === "running") ||
        r.status === scope) &&
      (!needle ||
        (needle.length >= 4 && r.commit.startsWith(needle)) ||
        [r.name, r.description, r.owner, r.source, r.version, ...r.providers]
          .join(" ")
          .toLowerCase()
          .includes(needle)),
  );
  const filtered = matches
    .filter((r) => inTab(r, tab))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const compared = entries.filter(
    (r) => r.status === "current" || r.status === "ready",
  ).length;
  const coverage = data?.checked
    ? `Compared ${compared} of ${entries.length} · ${date(data.checked)}`
    : "No update check yet";
  const emptyUpdates =
    tab === "ready" && !needle && !filterCount && !filtered.length;
  useEffect(() => {
    if (page.current) page.current.scrollTop = 0;
    expand("");
  }, [query, source, scope, tab]);
  function clearFilters() {
    filter("");
    select("");
  }
  function clearSearch() {
    clearFilters();
    search("");
  }
  function show(d: Decision | "link") {
    fail("");
    notify("");
    open(d);
  }
  const plan = modal && modal !== "link" ? modal : null;
  return (
    <section ref={page} className="reg-page">
      <div className="reg-container">
        <header className="reg-bar">
          <div className="reg-line">
            <nav className="reg-tabs" aria-label="Categories">
              {tabs.map(([t, title]) => {
                const count = matches.filter((r) => inTab(r, t)).length;
                return (
                  <button
                    key={t}
                    aria-pressed={tab === t}
                    onClick={() => setTab(t)}
                  >
                    {title}
                    <span
                      className={
                        t === "ready" && count
                          ? "reg-count reg-count-new"
                          : "reg-count"
                      }
                    >
                      {data ? count : "…"}
                    </span>
                  </button>
                );
              })}
            </nav>
            <button
              className="reg-link"
              disabled={busy}
              aria-label="Link a GitHub source"
              title="Link a GitHub source"
              onClick={() => show("link")}
            >
              <Icon name="Plus" className="size-4" />
              <span>
                GitHub<span> source</span>
              </span>
            </button>
          </div>
          <div className="reg-tools">
            <div className="reg-search">
              <Icon name="Search" className="size-4" />
              <Input
                aria-label="Search"
                placeholder="Search"
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    e.stopPropagation();
                    search("");
                  }
                }}
              />
              {query && (
                <button aria-label="Clear search" onClick={() => search("")}>
                  <Icon name="X" className="size-4" />
                </button>
              )}
            </div>
            <Button
              size="sm"
              variant="outline"
              aria-controls={filterId}
              aria-expanded={filtersOpen}
              aria-label={filterCount ? "Filters · " + filterCount : "Filters"}
              className="reg-filter-toggle"
              onClick={() => setFiltersOpen((value) => !value)}
            >
              <Icon name="Filter" />
              <span className="reg-button-text">Filters</span>
              {filterCount > 0 && (
                <span className="reg-filter-count">{filterCount}</span>
              )}
            </Button>
            <Button
              size="sm"
              disabled={busy}
              aria-label="Check for updates"
              onClick={() => run(() => rpc.call("check"))}
            >
              <Icon name="RotateCcw" />
              {pending === "check" ? (
                "Checking…"
              ) : (
                <span>
                  Check<span className="reg-button-text"> for updates</span>
                </span>
              )}
            </Button>
          </div>
          <div id={filterId} hidden={!filtersOpen} className="reg-filters">
            <select
              aria-label="Source"
              value={source}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="">All sources</option>
              {sources.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <select
              aria-label="Status"
              value={scope}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">All statuses</option>
              <option value="shared">Shared skills</option>
              <option value="watch">From GitHub</option>
              <option value="attention">Needs attention</option>
              <option value="running">Running</option>
              <option value="disabled">Disabled</option>
              <option value="local">Local</option>
              <option value="current">Up to date</option>
              <option value="managed">Bundled</option>
            </select>
            {filterCount > 0 && (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                Reset
              </Button>
            )}
          </div>
        </header>
        {!modal && error && (
          <p role="alert" className="reg-note text-destructive">
            {error}{" "}
            <button
              onClick={() => {
                fail("");
                void reload();
              }}
              className="underline"
            >
              Reload the list
            </button>
          </p>
        )}
        {message && (
          <div role="status" className="reg-note reg-result">
            <span>{message}</span>
            <button aria-label="Dismiss message" onClick={() => notify("")}>
              <Icon name="X" className="size-4" />
            </button>
          </div>
        )}
        {tab === "ready" && !emptyUpdates && data && (
          <p className="reg-coverage">{coverage}</p>
        )}
        {data?.warnings.map((note, i) => (
          <p key={i} className="reg-note text-destructive">
            {note}
          </p>
        ))}
        <div className="reg-list">
          {filtered.map((r) => {
            const visible = expanded === r.id;
            return (
              <div key={r.id} className="reg-entry">
                <button
                  aria-expanded={visible}
                  className="reg-row"
                  onClick={() => expand(visible ? "" : r.id)}
                >
                  <span
                    className="reg-mark"
                    aria-label={r.kind === "skill" ? "Skill" : "Plugin"}
                  >
                    <Icon
                      className="size-4"
                      name={
                        r.kind === "skill"
                          ? "FileText"
                          : r.owner === "registry"
                            ? registryIcon
                            : "Puzzle"
                      }
                    />
                  </span>
                  <span className="reg-name">
                    <strong
                      className="truncate text-sm font-medium"
                      title={r.name}
                    >
                      {r.name}
                    </strong>
                    {r.version && (
                      <span className="reg-version">{r.version}</span>
                    )}
                  </span>
                  <span className="reg-source truncate" title={r.source}>
                    {r.source}
                  </span>
                  <Status row={r} />
                  <Icon
                    name={visible ? "ChevronDown" : "ChevronRight"}
                    className="size-4 text-muted-foreground"
                  />
                </button>
                {visible && <Details row={r} busy={busy} decide={show} />}
              </div>
            );
          })}
          {!filtered.length && (
            <div className="reg-empty">
              {!data ? (
                error ? (
                  "The list is unavailable"
                ) : (
                  "Loading the registry…"
                )
              ) : emptyUpdates ? (
                <>
                  <Icon
                    name={data.checked && compared ? "CircleCheck" : "Clock"}
                    className="size-6"
                  />
                  {data.checked
                    ? compared
                      ? "No updates found"
                      : "No versions to compare"
                    : "Run an update check"}
                  {data.checked > 0 && <p className="text-xs">{coverage}</p>}
                  {entries.some(attention) && (
                    <button
                      className="underline"
                      onClick={() => {
                        setTab("all");
                        clearSearch();
                        setFiltersOpen(true);
                        select("attention");
                      }}
                    >
                      Needs attention
                    </button>
                  )}
                </>
              ) : needle || filterCount ? (
                <>
                  No matches
                  <Button size="sm" variant="outline" onClick={clearSearch}>
                    Reset filters
                  </Button>
                </>
              ) : (
                "Nothing in this category yet"
              )}
            </div>
          )}
        </div>
      </div>
      <Dialog
        open={!!modal}
        onOpenChange={(value) => {
          if (!value && !busy) {
            open(null);
            fail("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {plan
                ? plan.action === "detach"
                  ? "Unlink the source?"
                  : plan.action === "undo"
                    ? "Restore the skill?"
                    : "Install the update?"
                : "Link GitHub"}
            </DialogTitle>
            <DialogDescription>
              {plan
                ? plan.action === "detach"
                  ? "The skill files stay on disk. Update checks and restore stop working for this skill."
                  : plan.row.kind === "plugin"
                    ? "bb downloads and runs the new plugin version with its full permissions."
                    : "This changes the shared copy that every agent uses. The current version is kept as a backup."
                : "Paste the address of a public repository or of one skill folder. The registry links the matching skills in ~/.agents/skills and checks the default branch from then on. It installs no new skills."}
            </DialogDescription>
          </DialogHeader>
          {plan ? (
            <div className="rounded-lg border border-border p-3 text-sm break-words">
              <strong>{plan.row.name}</strong>
              <p className="text-muted-foreground">{plan.row.source}</p>
              {plan.action !== "detach" && (
                <code>
                  {plan.row.commit.slice(0, 8) || plan.row.version} →{" "}
                  {plan.action === "undo"
                    ? plan.row.previous.slice(0, 8)
                    : plan.row.next}
                </code>
              )}
            </div>
          ) : (
            <Input
              value={url}
              placeholder="https://github.com/owner/repo"
              aria-label="GitHub address"
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && url.trim() && !busy) void confirm();
              }}
            />
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                open(null);
                fail("");
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={busy || (!plan && !url.trim())}
              onClick={() => void confirm()}
            >
              {busy
                ? "Please wait…"
                : !plan
                  ? "Link"
                  : plan.action === "detach"
                    ? "Unlink"
                    : plan.action === "undo"
                      ? "Restore"
                      : "Install"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "library",
    path: "library",
    title: "Registry",
    icon: registryIcon,
    component: Registry,
  });
});
