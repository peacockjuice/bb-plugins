// Rules of the "turn off when bb threads finish" mode. No timers, processes or Node imports here:
// the server and the page both use this file.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Threads = BbPluginApi["sdk"]["threads"];
export type ThreadRow = Pick<
  Awaited<ReturnType<Threads["list"]>>[number],
  "id" | "status" | "hasPendingInteraction" | "activity"
>;
export type QueueRow = Pick<Awaited<ReturnType<Threads["queue"]["list"]>>[number], "threadId" | "sendAt">;

/** Caffeinate turns off after this many minutes in a row without work. */
export const IDLE_MINUTES = 3;
const QUEUE_WINDOW_MS = 10 * 60_000;

/** A thread that waits for the user does no work of its own, but its background tasks still do. */
function isWorking({ status, hasPendingInteraction, activity }: ThreadRow): boolean {
  const running = status === "starting" || status === "active" || status === "stopping";
  return (
    (running && !hasPendingInteraction) ||
    activity.activeBackgroundAgentCount + activity.activeBackgroundCommandCount + activity.activeWorkflowCount > 0
  );
}

/** How many of `threads` need the Mac awake now. A queued message counts only when it is due within 10 minutes. */
export function countWorkingThreads(threads: readonly ThreadRow[], queue: readonly QueueRow[], now: number): number {
  const due = new Set(
    queue
      .filter((row) => row.sendAt !== null && Math.abs(row.sendAt - now) <= QUEUE_WINDOW_MS)
      .map((row) => row.threadId),
  );
  return threads.filter((thread) => isWorking(thread) || due.has(thread.id)).length;
}

/** `working` is null until the thread list is read; `idleMinutes` is how much of the pause has passed. */
export type Watch = { working: number | null; idleMinutes: number; readFailed: boolean };

/**
 * The next state after a look at the threads, one awake minute after the previous look.
 * `working` is null when the list could not be read. The pause then starts over, because work may have run unseen.
 */
export function nextWatch(previous: Watch, working: number | null): Watch {
  const idleMinutes = working === 0 && previous.working === 0 ? previous.idleMinutes + 1 : 0;
  return { working, idleMinutes, readFailed: working === null };
}

export function describeWatch({ working, idleMinutes, readFailed }: Watch): string {
  const mode = "Turns off when bb threads finish";
  if (readFailed) return `${mode}: cannot read the thread list. If this lasts 10 minutes, Caffeinate turns off.`;
  if (working === null) return `${mode}: checking the threads…`;
  if (working > 0) return `${mode}: ${working} ${working === 1 ? "thread is" : "threads are"} still working.`;
  return `${mode}: no thread is working, about ${IDLE_MINUTES - idleMinutes} min left.`;
}
