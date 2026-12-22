// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  configure,
  render,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import {
  createFakePluginHost,
  makeThreadResponse,
  experimental_makePanelController,
} from "@get-bb/plugin-sdk/testing";
import {
  useSdk,
  useBbNavigate,
  type PluginThreadActionRegistration,
  type PluginThreadActionTarget,
  type PluginBrowserBbSdk,
} from "@get-bb/plugin-sdk/app";
import { rm } from "node:fs/promises";
import { repository, commit } from "./test-repository";
import plugin from "./server";
import { statesSchema } from "./contract";
import { HoverHint } from "./HoverHint";
import app, { openSync, SyncOverlay } from "./app";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({
    items,
    options,
    selectedLines,
  }: {
    items: Array<{ file: { contents: string } }>;
    options?: {
      onLineEnter?: (line: { lineNumber: number }) => unknown;
      onLineClick?: (line: { lineNumber: number }) => unknown;
    };
    selectedLines?: { range: { start: number } };
  }) => (
    <pre>
      {items[0]?.file.contents
        .trimEnd()
        .split("\n")
        .map((line, index) => (
          <span
            key={index}
            className="block"
            aria-label={`Line ${index + 1}`}
            data-selected={selectedLines?.range.start === index + 1}
            onPointerEnter={() =>
              options?.onLineEnter?.({ lineNumber: index + 1 })
            }
            onClick={() => options?.onLineClick?.({ lineNumber: index + 1 })}
          >
            {line}
          </span>
        ))}
    </pre>
  ),
}));
configure({ asyncUtilTimeout: 10_000 });
let repo: Awaited<ReturnType<typeof repository>>;
let host: ReturnType<typeof createFakePluginHost>;
let remote = false;
type Subscription = Parameters<PluginBrowserBbSdk["subscribe"]>[0];
const subscriptions = new Set<Subscription>();
type EnvironmentChange = "git-refs-changed" | "work-status-changed";
function environmentChanged(
  id = "env",
  change: EnvironmentChange = "git-refs-changed",
) {
  for (const subscription of subscriptions)
    if (subscription.event === "environment:changed")
      subscription.callback({
        type: "changed",
        entity: "environment",
        id,
        changes: [change],
      });
}
const thread: PluginThreadActionTarget = {
  id: "thread",
  projectId: "project",
  parentThreadId: null,
  parentNotifications: "auto",
  archivedAt: null,
  pinnedAt: null,
  sectionId: null,
  isUnread: false,
  status: "idle",
  environment: { id: "env", path: "/temporary" },
};
beforeEach(async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.clearAllMocks();
  repo = await repository();
  remote = false;
  host = createFakePluginHost({ pluginId: "branch-update-push" });
  host.harness.sdk.stub("threads.get", () =>
    makeThreadResponse({
      id: "thread",
      projectId: "project",
      environmentId: "env",
    }),
  );
  host.harness.sdk.stub("environments.get", () => ({
    id: "env",
    hostId: remote ? "remote" : "local",
    path: repo.git.path,
  }));
  host.harness.sdk.stub("system.config", () => ({ primaryHostId: "local" }));
  host.harness.sdk.stub("plugins.callRpc", () => ({
    branches: ["staging", "feature"],
    remoteBranches: ["origin/staging"],
    branchesTruncated: false,
    remoteBranchesTruncated: false,
  }));
  host.harness.sdk.stub("threads.spawn", () =>
    makeThreadResponse({ id: "resolver" }),
  );
  await plugin(host.bb);
});
afterEach(async () => {
  cleanup();
  openSync(null);
  await host.harness.lifecycle.dispose();
  await rm(repo.root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});
function Action({
  registration,
}: {
  registration: PluginThreadActionRegistration<unknown>;
}) {
  const data = registration.useData?.({ threadIds: ["thread"] });
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const action = registration.item({
    thread,
    data,
    sdk,
    navigate,
    experimental_panel: experimental_makePanelController(),
  });
  return (
    action && (
      <button
        disabled={action.disabled}
        title={action.detail}
        onClick={() => void action.run({ requestRename() {} })}
      >
        {action.label}
      </button>
    )
  );
}
async function mount(
  overrides: Record<string, (input: unknown) => unknown> = {},
) {
  const captured = await loadPluginApp(app);
  function Surface() {
    return (
      <>
        <div aria-label="Thread header">
          {captured.threadActions.map((registration) => (
            <Action key={registration.id} registration={registration} />
          ))}
        </div>
        <SyncOverlay />
      </>
    );
  }
  const handlers = Object.fromEntries(
    [
      "operation_log",
      "line_author",
      "states",
      "branches",
      "project_config",
      "project_update",
      "branch_update",
      "conflict_current",
      "merge_abort",
      "resolve_start",
      "push_prepare",
      "push_confirm",
    ].map((method) => [
      method,
      (input: unknown) => host.harness.behavior.callRpc(method, input),
    ]),
  );
  const slot = renderSlot(
    { component: Surface },
    {},
    {
      rpc: { ...handlers, ...overrides },
      codeTheme: {
        mode: "light",
        name: "test-theme",
        theme: {
          name: "test-theme",
          type: "light",
          fg: "#000000",
          bg: "#ffffff",
          colors: {},
          tokenColors: [],
        },
      },
      sdk: {
        subscribe: (subscription: Subscription) => {
          subscriptions.add(subscription);
          return () => {
            subscriptions.delete(subscription);
          };
        },
      },
    },
  );
  return { captured, slot };
}
async function closeResult() {
  fireEvent.click(await screen.findByText("Close", { selector: "button" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}
async function enabled(name: string) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}
it("exercises the header actions against real temporary git repositories", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  const { captured } = await mount();
  expect(captured.threadActions.map((action) => action.placement)).toEqual([
    "header",
    "header",
    "header",
    "header",
    "header",
  ]);
  fireEvent.click(await enabled("Update staging"));
  const { toast } = await import("sonner");
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining(repo.git.path),
    ),
  );
  expect(
    screen.getByRole("region", { name: "Operation log" }),
  ).toBeTruthy();
  await closeResult();
  await commit(repo.peer, "incoming.txt", "incoming");
  await repo.peer.run(["push"]);
  fireEvent.click(await enabled("Merge staging into this branch"));
  await screen.findByRole("dialog");
  await screen.findByLabelText("Merge base");
  fireEvent.click(await enabled("Merge"));
  await waitFor(
    () => expect(toast.success).toHaveBeenCalledWith("+1 commit"),
    { timeout: 5000 },
  );
  expect(await repo.git.head()).toBe(await repo.peer.head());
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Operation log" }).textContent,
    ).toContain("merge --ff"),
  );
  await closeResult();
  await commit(repo.git, "feature.txt", "feature");
  fireEvent.click(await enabled("Push"));
  await screen.findByText(
    "origin/feature does not exist yet. Create it with 1 commit?",
  );
  expect(
    await repo.git.run(["ls-remote", "--heads", "origin", "feature"]),
  ).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(
    await repo.git.run(["ls-remote", "--heads", "origin", "feature"]),
  ).toBe("");
  fireEvent.click(await enabled("Push"));
  fireEvent.click(await enabled("Send"));
  await closeResult();
  expect(
    await repo.git.run(["ls-remote", "--heads", "origin", "feature"]),
  ).toContain(await repo.git.head());
  await commit(repo.git, "local.txt", "local");
  fireEvent.click(await enabled("Force push"));
  await screen.findByText(/This will replace the history of origin\/feature/u);
  expect(screen.getByText(/No commits on origin will be lost/u)).toBeTruthy();
  const delay = screen.getByRole("button", { name: "Wait 2 seconds…" });
  expect(delay.hasAttribute("disabled")).toBe(true);
  fireEvent.click(delay);
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  const before = Date.now();
  const confirm = await screen.findByRole(
    "button",
    { name: "Confirm force push" },
    { timeout: 4000 },
  );
  expect(Date.now() - before).toBeGreaterThanOrEqual(1800);
  fireEvent.click(confirm);
  await closeResult();
  expect(
    await repo.git.run(["ls-remote", "--heads", "origin", "feature"]),
  ).toContain(await repo.git.head());
}, 30_000);
it("shows conflict files and diff, aborts and starts the resolver only on its button", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  await commit(repo.peer, "file.txt", "theirs");
  await repo.peer.run(["push"]);
  const { slot } = await mount();
  async function conflict() {
    fireEvent.click(await enabled("Merge staging into this branch"));
    await screen.findByLabelText("Merge base");
    fireEvent.click(await enabled("Merge"));
    await screen.findByRole(
      "button",
      { name: "Resolve conflict" },
      { timeout: 5000 },
    );
    expect(screen.getByLabelText("Conflict diff").textContent).toContain(
      "ours",
    );
    expect(screen.getByText("file.txt", { selector: "li" })).toBeTruthy();
    expect(screen.getByText(/shown .* of/u)).toBeTruthy();
  }
  await conflict();
  fireEvent.click(screen.getByRole("button", { name: "Abort merge" }));
  await closeResult();
  await repo.git.clean();
  await conflict();
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Resolve conflict" }));
  await waitFor(() =>
    expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(
      1,
    ),
  );
  expect(slot.inspection.navigateCalls.length).toBe(0);
  fireEvent.click(await screen.findByRole("button", { name: "Open thread" }));
  await waitFor(() => expect(slot.inspection.navigateCalls.length).toBe(1));
}, 30_000);
it("disables force on staging with a visible reason and disables all actions remotely", async () => {
  await mount();
  const force = await screen.findByRole("button", {
    name: "Force push · protected branch",
  });
  expect(force.hasAttribute("disabled")).toBe(true);
  expect(force.title).toContain("disabled");
  cleanup();
  remote = true;
  await mount();
  await waitFor(() => {
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.title).toContain("another machine");
    }
  });
});

it("reports a failed push even after its dialog was dismissed", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  let rejectPush: (error: Error) => void = () => {
    throw new Error("Not started");
  };
  const pending = new Promise((_, reject) => {
    rejectPush = reject;
  });
  const { toast } = await import("sonner");
  const { slot } = await mount({ push_confirm: () => pending });
  fireEvent.click(await enabled("Push"));
  fireEvent.click(await enabled("Send"));
  await waitFor(() =>
    expect(
      slot.inspection.rpcCalls.some((call) => call.method === "push_confirm"),
    ).toBe(true),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => {
    rejectPush(new Error("Push failed after dismissal"));
  });
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("Push failed after dismissal"),
  );
});
it("ignores out-of-order refreshes and releases subscriptions", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  let delayed = false;
  const responses: Array<() => void> = [];
  await mount({
    states: async (input) => {
      const snapshot = await host.harness.behavior.callRpc("states", input);
      if (!delayed) return snapshot;
      return new Promise((resolve) => {
        responses.push(() => resolve(snapshot));
      });
    },
  });
  await enabled("Force push");
  delayed = true;
  act(() => environmentChanged());
  await waitFor(() => expect(responses).toHaveLength(1));
  await repo.git.run(["switch", "staging"]);
  act(() => environmentChanged());
  await waitFor(() => expect(responses).toHaveLength(2));
  await act(async () => {
    for (const respond of responses.slice(1)) respond();
  });
  expect(
    (
      await screen.findByRole("button", { name: "Force push · protected branch" })
    ).hasAttribute("disabled"),
  ).toBe(true);
  await act(async () => {
    for (const respond of responses.slice(0, 1)) respond();
  });
  expect(
    screen
      .getByRole("button", { name: "Force push · protected branch" })
      .hasAttribute("disabled"),
  ).toBe(true);
  cleanup();
  expect(subscriptions.size).toBe(0);
});

it("opens the line-author form and renders author details and the selected code", async () => {
  await mount();
  fireEvent.click(await enabled("Find line author"));
  await screen.findByLabelText("File and line");
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.change(await screen.findByLabelText("File and line"), {
    target: { value: "file.txt:1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find author" }));
  const result = await screen.findByRole("region", { name: "Line author" });
  expect(result.textContent).toContain("Test Author");
  expect(result.textContent).toContain("file.txt:1");
  expect(result.textContent).toContain("initial");
  expect(host.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
});

it("accepts colons in the path and refuses invalid file:line inputs", async () => {
  await commit(repo.git, "file:with:colons.ts", "const value = 1;");
  const { slot } = await mount();
  fireEvent.click(await enabled("Find line author"));
  const input = await screen.findByLabelText("File and line");
  for (const value of [
    "file.txt",
    "file.txt:0",
    "file.txt:-1",
    "file.txt:1.5",
    "file.txt:20001",
    ":1",
  ]) {
    fireEvent.change(input, { target: { value } });
    expect(
      screen
        .getByRole("button", { name: "Find author" })
        .hasAttribute("disabled"),
    ).toBe(true);
  }
  expect(
    slot.inspection.rpcCalls.some((call) => call.method === "line_author"),
  ).toBe(false);
  fireEvent.change(input, { target: { value: "file:with:colons.ts:1" } });
  fireEvent.click(await enabled("Find author"));
  const result = await screen.findByRole("region", { name: "Line author" });
  expect(result.textContent).toContain("file:with:colons.ts:1");
});

it("updates authors immediately on hover and keyboard without another RPC", async () => {
  await commit(
    repo.git,
    "authors.ts",
    "const first = 1;\nconst second = 2;\nconst third = 3;",
  );
  await repo.git.run(["config", "user.name", "Second Author"]);
  await repo.git.run(["config", "user.email", "second@example.invalid"]);
  await commit(
    repo.git,
    "authors.ts",
    "const first = 1;\nconst second = 4;\nconst third = 3;",
  );
  const { slot } = await mount();
  fireEvent.click(await enabled("Find line author"));
  fireEvent.change(await screen.findByLabelText("File and line"), {
    target: { value: "authors.ts:1" },
  });
  fireEvent.click(await enabled("Find author"));
  const result = await screen.findByRole("region", { name: "Line author" });
  expect(result.textContent).toContain("Test Author");
  fireEvent.pointerEnter(screen.getByLabelText("Line 2"));
  expect(result.textContent).toContain("Second Author");
  expect(result.textContent).toContain("authors.ts:2");
  expect(screen.getByLabelText("Line 2").getAttribute("data-selected")).toBe(
    "true",
  );
  fireEvent.pointerEnter(screen.getByLabelText("Line 3"));
  expect(result.textContent).toContain("Test Author");
  fireEvent.keyDown(
    screen.getByRole("region", { name: "Code with line authors" }),
    { key: "ArrowUp" },
  );
  expect(result.textContent).toContain("Second Author");
  expect(
    slot.inspection.rpcCalls.filter((call) => call.method === "line_author"),
  ).toHaveLength(1);
});

it("opens help only on its question-mark button hover, never on focus or click", async () => {
  render(<HoverHint content="Choose a worktree-relative path."><input aria-label="Location" /></HoverHint>);
  const input = screen.getByRole("textbox", { name: "Location" });
  const help = screen.getByRole("button", { name: "Help" });
  expect(help.textContent).toBe("?");
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.focus(input);
  fireEvent.pointerMove(input, { pointerType: "mouse" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.focus(help);
  fireEvent.click(help);
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.pointerMove(help, { pointerType: "mouse" });
  expect((await screen.findByRole("tooltip")).textContent).toBe("Choose a worktree-relative path.");
  fireEvent.keyDown(help, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
});

async function buttons() {
  const { captured } = await mount();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  return captured;
}
it("shows no buttons in a thread without a Git repository", async () => {
  await rm(repo.git.path + "/.git", { recursive: true });
  await buttons();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
});
it("names the update button after the default branch of origin", async () => {
  await repo.git.run(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  await repo.git.run([
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/main",
  ]);
  await mount();
  expect(await screen.findByRole("button", { name: "Update main" })).toBeTruthy();
  expect(screen.queryByText(/staging/u)).toBeNull();
});
it("gives every header action its own icon and marks force push as destructive", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  const { captured } = await mount();
  expect(new Set(captured.threadActions.map((action) => action.icon)).size).toBe(5);
  const [snapshot] = statesSchema.parse(
    await host.harness.behavior.callRpc("states", { threadIds: ["thread"] }),
  );
  const variants = captured.threadActions.map(
    (action) =>
      action.item({ thread, data: { states: [snapshot] } } as never)?.variant,
  );
  expect(variants.filter((variant) => variant === "destructive")).toHaveLength(1);
});
it("does not offer a push when origin already has every commit", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await repo.git.run(["push", "-u", "origin", "feature"]);
  await mount();
  fireEvent.click(await enabled("Push"));
  await screen.findByText("origin/feature already has all your commits.");
  expect(
    screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
  ).toBe(true);
});
it("states how many commits a force push deletes from origin", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await repo.git.run(["push", "-u", "origin", "feature"]);
  await repo.peer.run(["fetch", "origin"]);
  await repo.peer.run(["switch", "--track", "origin/feature"]);
  await commit(repo.peer, "remote.txt", "one");
  await repo.peer.run(["push"]);
  await mount();
  fireEvent.click(await enabled("Force push"));
  await screen.findByText(/1 commit on origin will be lost/u);
});
it("offers the running resolver thread instead of starting a second one", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "file.txt", "ours");
  await commit(repo.peer, "file.txt", "theirs");
  await repo.peer.run(["push"]);
  await host.harness.behavior.callRpc("branch_update", {
    threadId: "thread",
    base: "staging",
  });
  await host.harness.behavior.callRpc("resolve_start", { threadId: "thread" });
  const { slot } = await mount();
  fireEvent.click(await enabled("Merge staging into this branch"));
  const open = await screen.findByRole("button", { name: "Open thread" });
  expect(screen.queryByRole("button", { name: "Resolve conflict" })).toBeNull();
  expect(screen.getByRole("button", { name: "Abort merge" })).toBeTruthy();
  fireEvent.click(open);
  await waitFor(() => expect(slot.inspection.navigateCalls.length).toBe(1));
});
it("ignores other threads and new messages in its own thread", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  const { slot } = await mount();
  await enabled("Push");
  const calls = () =>
    slot.inspection.rpcCalls.filter((call) => call.method === "states").length;
  function threadChanged(
    id: string,
    change: "environment-changed" | "events-appended",
  ) {
    for (const subscription of subscriptions)
      if (subscription.event === "thread:changed")
        subscription.callback({
          type: "changed",
          entity: "thread",
          id,
          changes: [change],
        });
  }
  const before = calls();
  act(() => threadChanged("another-thread", "environment-changed"));
  act(() => threadChanged("thread", "events-appended"));
  expect(calls()).toBe(before);
  act(() => threadChanged("thread", "environment-changed"));
  expect(calls()).toBe(before + 1);
});
it("does not claim to replace history when the branch is not on origin", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await commit(repo.git, "local.txt", "local");
  await mount();
  fireEvent.click(await enabled("Force push"));
  await screen.findByText(
    "origin/feature does not exist yet. Create it with 1 commit?",
  );
});
it("keeps force push available after its own branch was chosen as the base", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  await repo.git.run(["push", "-u", "origin", "feature"]);
  await mount();
  fireEvent.click(await enabled("Merge staging into this branch"));
  await screen.findAllByRole("option", { name: "feature" });
  fireEvent.change(await screen.findByLabelText("Merge base"), {
    target: { value: "feature" },
  });
  fireEvent.click(await enabled("Cancel"));
  await enabled("Force push");
});
it("keeps only the line author enabled without origin", async () => {
  await repo.git.run(["remote", "remove", "origin"]);
  await mount();
  await enabled("Find line author");
  const push = screen.getByRole("button", { name: "Push" });
  expect(push.hasAttribute("disabled")).toBe(true);
  expect(push.title).toContain("no remote named origin");
});
it("ignores changes in worktrees that are not on screen", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  const { slot } = await mount();
  await enabled("Push");
  const calls = () =>
    slot.inspection.rpcCalls.filter((call) => call.method === "states").length;
  const before = calls();
  act(() => environmentChanged("another-environment"));
  expect(calls()).toBe(before);
  act(() => environmentChanged());
  expect(calls()).toBeGreaterThan(before);
});
it("asks for the state once, not per edit, while files keep changing", async () => {
  await repo.git.run(["switch", "-c", "feature"]);
  const { slot } = await mount();
  await enabled("Push");
  const calls = () =>
    slot.inspection.rpcCalls.filter((call) => call.method === "states").length;
  const before = calls();
  for (let edit = 0; edit < 10; edit += 1) {
    act(() => environmentChanged("env", "work-status-changed"));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(calls()).toBe(before);
  await waitFor(() => expect(calls()).toBe(before + 1));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(calls()).toBe(before + 1);
});
