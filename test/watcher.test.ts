// The watcher alone: the plugin starts it and then goes away, as when bb crashes. Real time, short waits.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPlugin, type FakeBb } from "./fake-bb";
import { createFakeMac, delay, isAlive, until, type FakeMac } from "./fake-mac";

let mac: FakeMac;
let bb: FakeBb;
let pid: number;
let watcherPid: number;

beforeEach(async () => {
  mac = createFakeMac(0.002);
  bb = await loadPlugin(mac);
});

afterEach(async () => {
  await bb.dispose();
  mac.dispose();
});

async function startAndLeave(untilIdle: boolean) {
  await bb.start({ untilIdle });
  const saved = await bb.session();
  if (!saved) throw new Error("no session");
  ({ pid, watcherPid } = saved);
  await bb.dispose();
}

const watcherDone = () => until("the watcher ends", () => !isAlive(watcherPid));

describe("silence", () => {
  it("ends the session after 10 minutes without a signal", async () => {
    mac.closeLid();
    await startAndLeave(true);
    await watcherDone();
    expect(isAlive(pid)).toBe(false);
    expect(mac.sleepDisabled()).toBe(false);
    expect(mac.slept()).toEqual(["sleepnow with SleepDisabled 0"]);
    // 120 waits of 5 seconds.
    expect(mac.waits()).toEqual(Array(120).fill("5"));
  });

  it("starts to count again after each signal", async () => {
    await startAndLeave(true);
    for (const waits of [60, 120, 180]) {
      await until(`${waits} waits`, () => mac.waits().length >= waits);
      process.kill(watcherPid, "SIGURG");
    }
    await watcherDone();
    // The last signal came during wait 180, and that wait itself still counts as silence.
    expect(mac.waits().length).toBeGreaterThanOrEqual(299);
  });

  it("does not count the time the Mac slept", async () => {
    await startAndLeave(true);
    await until("some waits", () => mac.waits().length >= 20);
    process.kill(watcherPid, "SIGSTOP");
    await delay(100);
    const before = mac.waits().length;
    // Longer than all 120 waits take together.
    await delay(3_000);
    expect(mac.waits()).toHaveLength(before);
    process.kill(watcherPid, "SIGCONT");
    await until("more waits", () => mac.waits().length >= before + 5);
    expect(isAlive(pid)).toBe(true);
    await watcherDone();
    expect(mac.waits()).toHaveLength(120);
  });

  it("does not matter without the mode", async () => {
    await startAndLeave(false);
    await until("more waits than the limit", () => mac.waits().length > 150);
    expect(isAlive(pid)).toBe(true);
    expect(isAlive(watcherPid)).toBe(true);
  });
});

describe("the end of the timer", () => {
  it.each([
    { lid: "closed", close: () => mac.closeLid(), untilIdle: true, slept: 1 },
    { lid: "open", close: () => mac.openLid(), untilIdle: true, slept: 0 },
    { lid: "closed with an external display", close: () => mac.closeLidWithExternalDisplay(), untilIdle: true, slept: 0 },
    { lid: "closed", close: () => mac.closeLid(), untilIdle: false, slept: 0 },
  ])("with the lid $lid and untilIdle=$untilIdle forces sleep $slept times", async ({ close, untilIdle, slept }) => {
    close();
    await startAndLeave(untilIdle);
    process.kill(pid);
    await watcherDone();
    expect(mac.sleepDisabled()).toBe(false);
    expect(mac.slept()).toHaveLength(slept);
  });

  it("does not force sleep when normal sleep could not be restored", async () => {
    mac.closeLid();
    await startAndLeave(true);
    mac.removeSudoRule();
    process.kill(pid);
    await watcherDone();
    expect(mac.sleepDisabled()).toBe(true);
    expect(mac.slept()).toEqual([]);
  });
});
