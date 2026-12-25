import { describe, expect, it } from "vitest";
import {
  countWorkingThreads,
  describeWatch,
  nextWatch,
  type QueueRow,
  type ThreadRow,
  type Watch,
} from "../lib/until-idle";
import { thread } from "./fake-bb";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const count = (threads: ThreadRow[], queue: QueueRow[] = []) => countWorkingThreads(threads, queue, NOW);

describe("work", () => {
  it.each(["starting", "active", "stopping"] as const)("%s is work, unless the thread waits for the user", (status) => {
    expect(count([thread({ status })])).toBe(1);
    expect(count([thread({ status, hasPendingInteraction: true })])).toBe(0);
  });

  it.each(["idle", "error", "pending"] as const)("%s is not work", (status) => {
    expect(count([thread({ status })])).toBe(0);
  });

  it.each(["activeBackgroundAgentCount", "activeBackgroundCommandCount", "activeWorkflowCount"] as const)(
    "%s is work, also when the thread is idle or waits for the user",
    (counter) => {
      expect(count([thread({ status: "idle" }, { [counter]: 1 })])).toBe(1);
      expect(count([thread({ status: "active", hasPendingInteraction: true }, { [counter]: 1 })])).toBe(1);
    },
  );

  it("plan mode alone is not work", () => {
    expect(count([thread({}, { activePlanModeCount: 1 })])).toBe(0);
  });

  it.each([
    [0, 1],
    [10 * MINUTE, 1],
    [-10 * MINUTE, 1],
    [10 * MINUTE + 1, 0],
    [-10 * MINUTE - 1, 0],
  ])("a queued message due in %i ms counts as %i", (offset, expected) => {
    expect(count([thread({ id: "a" })], [{ threadId: "a", sendAt: NOW + offset }])).toBe(expected);
  });

  it("a queued message without a time is not work", () => {
    expect(count([thread({ id: "a" })], [{ threadId: "a", sendAt: null }])).toBe(0);
  });

  it("ignores the queue of threads outside the list, such as archived ones", () => {
    expect(count([thread({ id: "a" })], [{ threadId: "archived", sendAt: NOW }])).toBe(0);
  });

  it("counts a thread once", () => {
    const busy = thread({ id: "a", status: "active" }, { activeWorkflowCount: 2 });
    expect(count([busy, thread({ id: "b" })], [{ threadId: "a", sendAt: NOW }, { threadId: "a", sendAt: NOW }])).toBe(1);
  });
});

describe("pause", () => {
  const start: Watch = { working: null, idleMinutes: 0, readFailed: false };
  const minutes = (looks: (number | null)[]) => looks.reduce(nextWatch, start).idleMinutes;

  it("starts at the first look without work and grows by a minute with each next one", () => {
    expect(minutes([2, 0])).toBe(0);
    expect(minutes([2, 0, 0, 0])).toBe(2);
    expect(minutes([2, 0, 0, 0, 0])).toBe(3);
  });

  it("starts over after any work", () => {
    expect(minutes([0, 0, 0, 1])).toBe(0);
    expect(minutes([0, 0, 0, 1, 0, 0])).toBe(1);
  });

  it("starts over after a failed read, because work may have run unseen", () => {
    expect(minutes([0, 0, 0, null])).toBe(0);
    expect(minutes([0, 0, 0, null, 0, 0])).toBe(1);
  });
});

it("describes each state", () => {
  const text = (working: number | null, idleMinutes = 0, readFailed = false) =>
    describeWatch({ working, idleMinutes, readFailed });
  expect(text(null)).toContain("checking the threads");
  expect(text(1)).toContain("1 thread is still working");
  expect(text(2)).toContain("2 threads are still working");
  expect(text(0, 1)).toContain("about 2 min left");
  expect(text(null, 0, true)).toContain("cannot read the thread list");
});
