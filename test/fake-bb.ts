// The plugin loaded into the SDK's fake bb, with a thread list and a queue that the test can change.
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { vi } from "vitest";
import type { QueueRow, ThreadRow } from "../lib/until-idle";
import plugin, { type CaffeinateStatus } from "../server";
import { delay, until, type FakeMac } from "./fake-mac";

export function thread(fields: Partial<ThreadRow> = {}, activity: Partial<ThreadRow["activity"]> = {}): ThreadRow {
  return {
    id: "thr_test",
    status: "idle",
    hasPendingInteraction: false,
    ...fields,
    activity: {
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 0,
      activeWorkflowCount: 0,
      ...activity,
    },
  };
}

type ListArgs = { archived?: boolean; includeHidden?: boolean; limit: number; offset: number };
type Session = { pid: number; watcherPid: number; until: number; lidClosed: boolean };

export async function loadPlugin(mac: FakeMac, settings: Record<string, boolean> = {}) {
  const world = {
    threads: [thread()],
    queue: [] as QueueRow[],
    /** Makes the thread list fail. */
    broken: false,
    listCalls: [] as ListArgs[],
  };
  let held = Promise.resolve();
  const list = async (args: ListArgs) => {
    world.listCalls.push(args);
    await held;
    if (world.broken) throw new Error("the list is broken");
    return world.threads.slice(args.offset, args.offset + args.limit);
  };
  let current = createFakePluginHost({
    pluginId: "caffeinate",
    settings,
    sdk: { threads: { list, queue: { list: async () => world.queue } } } as never,
  });
  await plugin(current.bb, mac.tools);

  const rpc = (method: string, input: unknown = null) =>
    current.harness.behavior.callRpc(method, input) as Promise<CaffeinateStatus>;

  /** Run `action` and wait for `count` signals to the page. Each look at the threads ends with one. */
  async function signalled(count: number, action: () => unknown) {
    const { realtimeSignals } = current.harness.inspection;
    const target = realtimeSignals.length + count;
    await action();
    await until(`signal ${target}`, () => realtimeSignals.length >= target);
    await delay(20);
  }
  const awakeMinute = async () => {
    for (let slice = 0; slice < 12; slice++) await vi.advanceTimersByTimeAsync(5_000);
  };

  // The factory starts by checking the saved session.
  await signalled(0, () => until("load", () => current.harness.inspection.realtimeSignals.length > 0));

  return {
    world,
    signalled,
    /** The thread list does not answer until the returned function is called. */
    holdList() {
      let release = () => {};
      held = new Promise((resolve) => (release = resolve));
      return release;
    },
    status: () => rpc("status"),
    start: (input: { lidClosed?: boolean; untilIdle?: boolean } = {}) => rpc("start", { hours: 8, ...input }),
    stop: () => rpc("stop"),
    setUntilIdle: (enabled: boolean) => rpc("setUntilIdle", { enabled }),
    cli: (...argv: string[]) => current.harness.behavior.runCli(argv),
    session: async () => (await current.bb.storage.kv.get<Session>("session")) ?? null,
    setSession: (session: object) => current.bb.storage.kv.set("session", session),
    runService: () => void current.harness.behavior.runService("until-idle"),
    /** Awake minutes with a look at the threads at the end of each; needs fake timers. */
    async minutes(count: number) {
      for (let i = 0; i < count; i++) await signalled(1, awakeMinute);
    },
    /** Awake minutes in which the service has nothing to look at; needs fake timers. */
    async quietMinutes(count: number) {
      for (let i = 0; i < count; i++) {
        await awakeMinute();
        await delay(50);
      }
    },
    async reload() {
      current = await current.harness.lifecycle.reload((next) => plugin(next, mac.tools));
    },
    dispose: () => current.harness.lifecycle.dispose(),
  };
}

export type FakeBb = Awaited<ReturnType<typeof loadPlugin>>;
