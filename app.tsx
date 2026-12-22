import {
  useCallback,
  useId,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  definePluginApp,
  useRpc,
  useRealtime,
  useBbNavigate,
  useSdk,
  type PluginThreadActionDataInput,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type {
  rpcContract,
  SyncState,
  Conflict,
  PushPreview,
  OperationLog,
} from "./contract";
import { HoverHint } from "./HoverHint";
import { commitCount } from "./copy";
import { LineAuthorDialog } from "./LineAuthorDialog";
import { Button } from "./components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./components/ui/dialog";

type Target = {
  threadId: string;
  kind: "project" | "update" | "push" | "force" | "blame";
};
let target: Target | null = null;
const listeners = new Set<() => void>();
const selectedBases = new Map<string, string>();
let selectionRevision = 0;
function announce() {
  selectionRevision += 1;
  for (const listener of listeners) listener();
}
export function openSync(next: Target | null) {
  target = next;
  announce();
}
function closeSync(owner: Target) {
  if (target === owner) openSync(null);
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

type SyncRpc = ReturnType<typeof useRpc<typeof rpcContract>>;
const stateRequests = new Map<string, Promise<SyncState[]>>();
function loadStates(rpc: SyncRpc, threadIds: string[]) {
  const key = threadIds.join("|");
  const existing = stateRequests.get(key);
  if (existing) return existing;
  const request = rpc.call("states", { threadIds });
  stateRequests.set(key, request);
  // Header registrations share requests made in the same event turn.
  queueMicrotask(() => stateRequests.delete(key));
  return request;
}

/** bb reports every file edit; only a branch switch among them matters here. */
const editRefreshDelay = 5000;
const pendingRefreshes = new Set<() => void>();
let editTimer: ReturnType<typeof setTimeout> | undefined;
function refreshAfterEdits(refresh: () => void) {
  pendingRefreshes.add(refresh);
  editTimer ??= setTimeout(() => {
    editTimer = undefined;
    const refreshes = [...pendingRefreshes];
    pendingRefreshes.clear();
    // One task for all header actions, so they share one request.
    for (const run of refreshes) run();
  }, editRefreshDelay);
}

function useActionData({ threadIds }: PluginThreadActionDataInput) {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const [states, setStates] = useState<SyncState[]>([]);
  const key = threadIds.join("|");
  const mounted = useRef(false);
  const currentKey = useRef(key);
  const latestRequest = useRef(0);
  const environmentIds = useRef<Array<string | null>>([]);
  currentKey.current = key;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const refresh = useCallback(() => {
    const request = ++latestRequest.current;
    loadStates(rpc, key ? key.split("|") : []).then(
      (result) => {
        if (
          mounted.current &&
          currentKey.current === key &&
          request === latestRequest.current
        ) {
          environmentIds.current = result.map((item) => item.environmentId);
          setStates(result);
        }
      },
      (error) => {
        if (mounted.current && request === latestRequest.current)
          toast.error(message(error));
      },
    );
  }, [rpc, key]);
  useEffect(() => {
    refresh();
    const subscriptions = [
      sdk.subscribe({
        event: "environment:changed",
        callback: (event) => {
          const known = environmentIds.current;
          if (event.id && known.length && !known.includes(event.id)) return;
          if (event.changes.every((change) => change === "work-status-changed"))
            refreshAfterEdits(refresh);
          else refresh();
        },
      }),
      sdk.subscribe({
        event: "thread:changed",
        callback: (event) => {
          if (
            event.changes.includes("environment-changed") &&
            (!event.id || key.split("|").includes(event.id))
          )
            refresh();
        },
      }),
      sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected") refresh();
        },
      }),
    ];
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe();
      pendingRefreshes.delete(refresh);
    };
  }, [sdk, refresh]);
  useRealtime("changed", refresh);
  useSyncExternalStore(subscribe, () => selectionRevision);
  return { states, rpc };
}

function useOperationLog(threadId: string, rpc: SyncRpc) {
  const sdk = useSdk();
  const [operation, setOperation] = useState<OperationLog | null>(null);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const sequence = useRef(0);
  const refresh = useCallback(() => {
    const request = ++sequence.current;
    rpc.call("operation_log", { threadId }).then(
      (result) => {
        if (active.current && request === sequence.current) {
          setOperation(result);
          setError(undefined);
        }
      },
      (cause) => {
        if (active.current && request === sequence.current)
          setError(message(cause));
      },
    );
  }, [rpc, threadId]);
  const revision = useSyncExternalStore(subscribe, () => selectionRevision);
  useEffect(() => {
    active.current = true;
    refresh();
    const unsubscribe = sdk.subscribe({
      event: "realtime:connection",
      callback: (event) => {
        if (event.state === "connected") refresh();
      },
    });
    return () => {
      unsubscribe();
      active.current = false;
      ++sequence.current;
    };
  }, [refresh, revision, sdk]);
  useRealtime("operation-log", refresh);
  return { operation, refresh, error };
}

function OperationJournal({
  operation,
  error,
}: {
  operation: OperationLog | null;
  error?: string;
}) {
  return (
    <section
      aria-label="Operation log"
      aria-busy={operation?.status === "running"}
      className="rounded border border-border p-3 space-y-2"
    >
      <h3 className="text-sm font-medium"><HoverHint content="The latest operation: directory, Git commands, output, and result. Reloading the plugin clears this log.">Operation log</HoverHint></h3>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          Could not read the log: {error}
        </p>
      )}
      {operation ? (
        <>
          <p className="text-xs text-muted-foreground">
            {operation.title} ·{" "}
            {operation.status === "running"
              ? "Running…"
              : operation.status === "error"
                ? "Error"
                : operation.status === "conflict"
                  ? "Conflict"
                  : "Completed"}
          </p>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">
            {operation.entries.join("\n\n")}
          </pre>
          {operation.truncated && (
            <p className="text-xs text-muted-foreground">
              The log is limited to 24,000 characters. The full result is shown.
            </p>
          )}
          {operation.result && (
            <p
              role="status"
              className={`text-sm whitespace-pre-wrap ${operation.status === "error" ? "text-destructive" : "text-foreground"}`}
            >
              {operation.result}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          No operations have run yet
        </p>
      )}
    </section>
  );
}

export function SyncOverlay() {
  const current = useSyncExternalStore(subscribe, () => target);
  return (
    <Dialog
      open={current !== null}
      onOpenChange={(open) => {
        if (!open) openSync(null);
      }}
    >
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        {current?.kind === "blame" ? (
          <LineAuthorDialog
            key={current.threadId}
            threadId={current.threadId}
            onClose={() => closeSync(current)}
          />
        ) : (
          current && (
            <SyncDialog
              key={`${current.threadId}:${current.kind}`}
              target={current}
            />
          )
        )}
      </DialogContent>
    </Dialog>
  );
}

function upToDate(preview: PushPreview) {
  return !preview.isNew && !preview.count && !preview.behind;
}
function pushSummary(preview: PushPreview) {
  const destination = `origin/${preview.branch}`;
  if (upToDate(preview)) return `${destination} already has all your commits.`;
  if (preview.isNew)
    return `${destination} does not exist yet. Create it ${preview.count ? `with ${commitCount(preview.count)}` : "without new commits"}?`;
  if (preview.force)
    return `This will replace the history of ${destination}. ${preview.behind ? commitCount(preview.behind) : "No commits"} on origin will be lost. Continue?`;
  return `Send ${commitCount(preview.count)} to ${destination}?`;
}

function SyncDialog({ target }: { target: Target }) {
  const fieldId = useId();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const journal = useOperationLog(target.threadId, rpc);
  const [completion, setCompletion] = useState<string>();
  const [resolverThreadId, setResolverThreadId] = useState<string>();
  const [state, setState] = useState<SyncState>();
  const [base, setBase] = useState("");
  const [projectBranch, setProjectBranch] = useState("");
  const [query, setQuery] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [conflict, setConflict] = useState<Conflict>();
  const [preview, setPreview] = useState<PushPreview>();
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const input = { threadId: target.threadId };
  useEffect(() => {
    let active = true;
    loadStates(rpc, [target.threadId]).then(
      ([next]) => {
        if (!active) return;
        if (!next?.available) {
          setError(next?.reason ?? "Worktree unavailable");
          return;
        }
        setState(next);
        setBase(selectedBases.get(target.threadId) ?? next.base);
        setProjectBranch(next.projectBranch);
        if (target.kind === "update")
          rpc.call("conflict_current", { threadId: target.threadId }).then(
            (conflict) => {
              if (active && conflict) setConflict(conflict);
            },
            (cause) => {
              if (active) setError(message(cause));
            },
          );
      },
      (cause) => {
        if (active) setError(message(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [rpc, target.threadId, target.kind]);
  useEffect(() => {
    if (!state || target.kind !== "update") return;
    let active = true;
    const timer = setTimeout(() => {
      rpc.call("branches", { threadId: target.threadId, query }).then(
        (result) => {
          if (active) {
            setBranches(result.branches);
            setTruncated(result.truncated);
          }
        },
        (cause) => {
          if (active) setError(message(cause));
        },
      );
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [rpc, state, target.threadId, target.kind, query]);
  useEffect(() => {
    if (!state || (target.kind !== "push" && target.kind !== "force")) return;
    let active = true;
    rpc
      .call("push_prepare", {
        threadId: target.threadId,
        force: target.kind === "force",
      })
      .then(
        (result) => {
          if (active) {
            setPreview(result);
            journal.refresh();
          }
        },
        (cause) => {
          if (active) setError(message(cause));
        },
      );
    return () => {
      active = false;
    };
  }, [rpc, state, target.threadId, target.kind]);
  useEffect(() => {
    if (!preview) return;
    // Wait a full two seconds after rendering, even when client/server clocks differ.
    const timer = setTimeout(() => setReady(true), preview.force ? 2000 : 0);
    return () => clearTimeout(timer);
  }, [preview]);
  function openThread(threadId: string | null) {
    if (!threadId) return;
    closeSync(target);
    navigate.toThread(threadId);
  }
  async function perform(action: () => Promise<void>) {
    setPending(true);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      toast.error(message(cause));
      setError(message(cause));
    } finally {
      journal.refresh();
      setPending(false);
    }
  }
  const title = conflict
    ? "Merge conflict"
    : target.kind === "project"
      ? `Update ${state?.projectBranch ?? "project branch"}`
      : target.kind === "update"
        ? "Merge into this branch"
        : target.kind === "force"
          ? "Force push"
          : "Push";
  return (
    <>
      <DialogHeader>
        <DialogTitle
          className={target.kind === "force" ? "text-destructive" : undefined}
        ><HoverHint content={conflict ? "Inspect the conflict below. Abort the merge or start an agent to resolve, stage, and commit it without pushing." : target.kind === "project" ? "Fast-forward the local copy of this branch to origin. The log shows which checkout was used." : target.kind === "update" ? "Fetch the selected base and merge it into this worktree. Commit or stash local changes first." : "Review the destination and confirm to send commits to origin."}>
          {title}
        </HoverHint></DialogTitle>
        <DialogDescription>
          {conflict
            ? `${conflict.branch} ← origin/${conflict.base}`
            : state
              ? `Branch: ${state.branch}`
              : "Checking worktree…"}
        </DialogDescription>
      </DialogHeader>
      <OperationJournal operation={journal.operation} error={journal.error} />
      {error && (
        <p
          role="alert"
          className="text-sm text-destructive whitespace-pre-wrap"
        >
          {error}
        </p>
      )}
      {completion || target.kind === "project" ? (
        <>
          {completion && (
            <p role="status" className="text-sm">
              {completion}
            </p>
          )}
          <DialogFooter>
            {resolverThreadId && (
              <Button onClick={() => openThread(resolverThreadId)}>
                Open thread
              </Button>
            )}
            <Button variant="outline" onClick={() => closeSync(target)}>
              Close
            </Button>
          </DialogFooter>
        </>
      ) : conflict ? (
        <>
          <ul className="max-h-32 overflow-auto font-mono text-xs list-disc pl-5">
            {conflict.files.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
          <pre
            aria-label="Conflict diff"
            className="max-h-72 overflow-auto rounded border border-border bg-muted p-3 text-xs"
          >
            {conflict.diff.split("\n").map((line, index) => (
              <span
                key={index}
                className={`block ${line.startsWith("+") || line.startsWith(" +") ? "text-success" : line.startsWith("-") || line.startsWith(" -") ? "text-destructive" : "text-foreground"}`}
              >
                {line || " "}
              </span>
            ))}
          </pre>
          <p className="text-xs text-muted-foreground">
            shown {conflict.shown} of {conflict.total} characters
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() =>
                void perform(async () => {
                  await rpc.call("merge_abort", input);
                  toast.success("Merge aborted");
                  setCompletion("Merge aborted");
                })
              }
            >
              Abort merge
            </Button>
            {conflict.resolverThreadId ? (
              <Button onClick={() => openThread(conflict.resolverThreadId)}>
                Open thread
              </Button>
            ) : (
              <Button
                disabled={pending}
                onClick={() =>
                  void perform(async () => {
                    const result = await rpc.call("resolve_start", input);
                    setResolverThreadId(result.threadId);
                    setCompletion(`Created thread ${result.threadId}`);
                  })
                }
              >
                Resolve conflict
              </Button>
            )}
          </DialogFooter>
        </>
      ) : target.kind === "update" ? (
        <>
          <div className="text-sm">
<HoverHint content="Filter the branches supplied by the bb Git plugin."><label htmlFor={`${fieldId}-search`}>Search branches</label></HoverHint>

            <input id={`${fieldId}-search`} aria-label="Search branches"
              className="mt-1 w-full rounded border border-input bg-background px-3 py-2"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="text-sm">
<HoverHint content="Fetch this branch from origin and merge it into the current branch. The working tree must be clean."><label htmlFor={`${fieldId}-base`}>Merge base</label></HoverHint>

            <select id={`${fieldId}-base`} aria-label="Merge base"
              className="mt-1 w-full rounded border border-input bg-background px-3 py-2"
              value={base}
              onChange={(event) => {
                setBase(event.target.value);
                selectedBases.set(target.threadId, event.target.value);
                announce();
              }}
            >
              {[...new Set([base, ...branches])]
                .filter(Boolean)
                .map((branch) => (
                  <option key={branch}>{branch}</option>
                ))}
            </select>
          </div>
          {truncated && (
            <p className="text-xs text-muted-foreground">
              The list is truncated. Refine your search.
            </p>
          )}
          <details className="rounded border border-border p-3 text-sm">
            <summary><HoverHint content="Choose which branch the project update action updates.">Project settings</HoverHint></summary>
            <div className="mt-3 block">
<HoverHint content="The header update action uses this branch for this project. Until you choose one, it is the default branch of origin."><label htmlFor={`${fieldId}-project`}>Project update branch</label></HoverHint>

              <select id={`${fieldId}-project`} aria-label="Project update branch"
                className="mt-1 w-full rounded border border-input bg-background px-3 py-2"
                value={projectBranch}
                onChange={(event) => setProjectBranch(event.target.value)}
              >
                {[...new Set([projectBranch, ...branches])]
                  .filter(Boolean)
                  .map((branch) => (
                    <option key={branch}>{branch}</option>
                  ))}
              </select>
            </div>
            <Button
              className="mt-2"
              variant="outline"
              disabled={pending || !state || !projectBranch}
              onClick={() =>
                void perform(async () => {
                  await rpc.call("project_config", {
                    ...input,
                    branch: projectBranch,
                  });
                  toast.success("Project branch saved");
                })
              }
            >
              Save for project
            </Button>
          </details>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => closeSync(target)}
            >
              Cancel
            </Button>
            <Button
              disabled={pending || !state || !base}
              onClick={() =>
                void perform(async () => {
                  const result = await rpc.call("branch_update", {
                    ...input,
                    base,
                  });
                  if (result.kind === "conflict") setConflict(result);
                  else {
                    toast.success(`+${commitCount(result.count)}`);
                    setCompletion(`+${commitCount(result.count)}`);
                  }
                })
              }
            >
              Merge
            </Button>
          </DialogFooter>
        </>
      ) : (
        <>
          {preview && (
            <p
              className={
                preview.force
                  ? "rounded border border-destructive bg-destructive/10 p-4 text-sm text-destructive"
                  : "text-sm"
              }
            >
              {pushSummary(preview)}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => closeSync(target)}
            >
              Cancel
            </Button>
            <Button
              variant={target.kind === "force" ? "destructive" : "default"}
              disabled={!preview || !ready || pending || upToDate(preview)}
              onClick={() =>
                void perform(async () => {
                  if (!preview) return;
                  await rpc.call("push_confirm", {
                    ...input,
                    token: preview.token,
                  });
                  toast.success("Commits pushed");
                  setCompletion("Commits pushed");
                })
              }
            >
              {target.kind === "force"
                ? ready
                  ? "Confirm force push"
                  : "Wait 2 seconds…"
                : "Send"}
            </Button>
          </DialogFooter>
        </>
      )}
    </>
  );
}

export default definePluginApp((app) => {
  for (const [id, title, icon] of [
    ["project", "Update base branch", "ArrowDown"],
    ["update", "Merge into this branch", "GitMerge"],
    ["push", "Push", "ArrowUp"],
    ["force", "Force push", "AlertTriangle"],
    ["blame", "Find line author", "UserRound"],
  ] as const) {
    app.slots.experimental_threadAction({
      id,
      title,
      icon,
      group: "branch-update-push",
      placement: "header",
      useData: useActionData,
      item: ({ thread, data }) => {
        const state = data.states.find((item) => item.threadId === thread.id);
        if (!state?.applicable) return null;
        const base = selectedBases.get(thread.id) ?? state.base;
        const forceBlocked = id === "force" ? state.forceReason : null;
        const reason =
          state.reason ??
          (id === "blame" ? null : state.originReason) ??
          forceBlocked;
        return {
          label:
            id === "project" && state.projectBranch
              ? `Update ${state.projectBranch}`
              : id === "update" && base
                ? `Merge ${base} into this branch`
                : forceBlocked
                ? `${title} · protected branch`
                : title,
          icon,
          variant: id === "force" ? "destructive" : "default",
          disabled: !state.available || Boolean(reason),
          detail: reason ?? undefined,
          run: async () => {
            if (id !== "project") {
              openSync({ threadId: thread.id, kind: id });
              return;
            }
            openSync({ threadId: thread.id, kind: "project" });
            try {
              const result = await data.rpc.call("project_update", {
                threadId: thread.id,
              });
              toast.success(`Branch updated: ${result.path}`);
            } catch (error) {
              toast.error(message(error));
            } finally {
              announce();
            }
          },
        };
      },
    });
  }
  app.slots.experimental_appOverlay({
    id: "branch-update-push-dialog",
    component: SyncOverlay,
  });
});
