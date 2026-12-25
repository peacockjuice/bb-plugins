// The plugin with fake time, real processes and a fake Mac.
import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPlugin, thread, type FakeBb } from "./fake-bb";
import { createFakeMac, delay, isAlive, until, type FakeMac } from "./fake-mac";

let mac: FakeMac;
let bb: FakeBb;
const busy = thread({ id: "thr_busy", status: "active" });
const idle = thread({ id: "thr_idle" });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  mac = createFakeMac();
  bb = await loadPlugin(mac);
});

afterEach(async () => {
  await bb.dispose();
  mac.dispose();
  vi.useRealTimers();
});

async function session() {
  const saved = await bb.session();
  if (!saved) throw new Error("no session");
  return saved;
}

/** Start a session in until-idle mode with one working thread. */
async function startWorking() {
  bb.world.threads = [busy, idle];
  await bb.start({ untilIdle: true });
  await bb.signalled(1, bb.runService);
  return session();
}

/** Wait until the watcher of `saved` has done its work. */
const watcherDone = (saved: { watcherPid: number }) => until("the watcher ends", () => !isAlive(saved.watcherPid));

describe("option", () => {
  it("is off by default and follows the setting", async () => {
    expect(await bb.start()).toMatchObject({ untilIdle: false, defaultUntilIdle: false, watch: null });
    const other = await loadPlugin(mac, { untilIdle: true });
    expect(await other.start()).toMatchObject({ untilIdle: true, defaultUntilIdle: true });
    await other.stop();
    await other.dispose();
  });

  it("changes during a timer without touching caffeinate or the end time", async () => {
    await bb.start();
    const before = await session();
    for (const enabled of [true, false]) {
      expect(await bb.setUntilIdle(enabled)).toMatchObject({ active: true, untilIdle: enabled });
      expect(await bb.session()).toMatchObject({ pid: before.pid, until: before.until });
      await until("one watcher is left", () => !isAlive(before.watcherPid));
      expect(isAlive(before.pid)).toBe(true);
      expect(isAlive((await session()).watcherPid)).toBe(true);
    }
    expect(mac.started()).toEqual(["-dimsu -t 28800"]);
  });

  it("cannot change while Caffeinate is off", async () => {
    await expect(bb.setUntilIdle(true)).rejects.toThrow("Caffeinate is off");
  });

  it("works from the CLI", async () => {
    const { exitCode, stdout } = await bb.cli("on", "8h", "--until-idle");
    expect(exitCode).toBe(0);
    expect(stdout).toContain("Turns off when bb threads finish");
    expect(await bb.status()).toMatchObject({ active: true, untilIdle: true, hours: 8 });
  });
});

describe("thread list", () => {
  it("reads every page of the threads that are not archived, hidden ones included", async () => {
    bb.world.threads = [...Array.from({ length: 200 }, (_, i) => thread({ id: `thr_${i}` })), busy];
    await bb.start({ untilIdle: true });
    await bb.signalled(1, bb.runService);
    expect(bb.world.listCalls.map(({ archived, includeHidden, offset }) => [archived, includeHidden, offset])).toEqual([
      [false, true, 0],
      [false, true, 200],
    ]);
    expect((await bb.status()).watch?.working).toBe(1);
  });

  it("counts a queued message that is due soon", async () => {
    bb.world.queue = [{ threadId: idle.id, sendAt: Date.now() + 60_000 }];
    bb.world.threads = [idle];
    await bb.start({ untilIdle: true });
    await bb.signalled(1, bb.runService);
    expect((await bb.status()).watch?.working).toBe(1);
  });
});

describe("pause", () => {
  it("turns off 3 to 5 minutes after the last work", async () => {
    const { pid } = await startWorking();
    await bb.minutes(6);
    bb.world.threads = [idle];
    await bb.minutes(3);
    expect(isAlive(pid)).toBe(true);
    expect(await bb.status()).toMatchObject({ active: true, watch: { working: 0, idleMinutes: 2 } });
    await bb.minutes(1);
    await until("caffeinate ends", () => !isAlive(pid));
  });

  it("starts over after any work", async () => {
    const { pid } = await startWorking();
    bb.world.threads = [idle];
    await bb.minutes(3);
    bb.world.threads = [busy];
    await bb.minutes(1);
    bb.world.threads = [idle];
    await bb.minutes(3);
    expect(isAlive(pid)).toBe(true);
    await bb.minutes(1);
    await until("caffeinate ends", () => !isAlive(pid));
  });

  it("leaves out the time the Mac slept", async () => {
    const { pid } = await startWorking();
    bb.world.threads = [idle];
    await bb.minutes(1);
    const reads = bb.world.listCalls.length;
    // The Mac wakes up for a moment again and again: enough short waits for 4 minutes, each with 5 minutes of sleep.
    for (let i = 0; i < 48; i++) {
      vi.setSystemTime(Date.now() + 5 * 60_000);
      await vi.advanceTimersByTimeAsync(5_000);
    }
    await delay(50);
    expect(bb.world.listCalls).toHaveLength(reads);
    expect(isAlive(pid)).toBe(true);
    await bb.minutes(2);
    expect((await bb.status()).watch).toMatchObject({ working: 0, idleMinutes: 2 });
  });

  it("starts over when the option is turned on again", async () => {
    const { pid } = await startWorking();
    bb.world.threads = [idle];
    await bb.minutes(3);
    await bb.setUntilIdle(false);
    await bb.signalled(2, () => bb.setUntilIdle(true));
    await bb.minutes(2);
    expect(isAlive(pid)).toBe(true);
    expect((await bb.status()).watch).toMatchObject({ idleMinutes: 2 });
  });

  it("does not turn off when the option is turned off while the last read is on its way", async () => {
    const { pid } = await startWorking();
    bb.world.threads = [idle];
    await bb.minutes(3);
    const release = bb.holdList();
    const reads = bb.world.listCalls.length;
    await bb.quietMinutes(1);
    expect(bb.world.listCalls).toHaveLength(reads + 1);
    expect(await bb.setUntilIdle(false)).toMatchObject({ active: true, untilIdle: false });
    release();
    await delay(100);
    expect(isAlive(pid)).toBe(true);
  });

  it("does not make Off wait for a slow thread list", async () => {
    await startWorking();
    const release = bb.holdList();
    await bb.quietMinutes(1);
    expect(await bb.stop()).toMatchObject({ active: false });
    release();
    await delay(50);
    expect(await bb.session()).toBeNull();
  });

  it("does not turn off after a single failed read", async () => {
    const { pid } = await startWorking();
    bb.world.broken = true;
    await bb.minutes(1);
    expect((await bb.status()).watch).toMatchObject({ readFailed: true });
    bb.world.broken = false;
    await bb.minutes(1);
    expect((await bb.status()).watch).toEqual({ working: 1, idleMinutes: 0, readFailed: false });
    expect(isAlive(pid)).toBe(true);
  });
});

describe("turning off", () => {
  it("restores normal sleep, forgets the session and does not start again", async () => {
    const saved = await startWorking();
    expect(mac.sleepDisabled()).toBe(true);
    bb.world.threads = [];
    await bb.minutes(4);
    await watcherDone(saved);
    expect(isAlive(saved.pid)).toBe(false);
    expect(mac.sleepDisabled()).toBe(false);
    expect(await bb.status()).toMatchObject({ active: false, untilIdle: false, watch: null });
    expect(await bb.session()).toBeNull();

    const reads = bb.world.listCalls.length;
    bb.world.threads = [busy];
    await bb.quietMinutes(3);
    expect(mac.started()).toHaveLength(1);
    expect(bb.world.listCalls).toHaveLength(reads);
  });

  it("deletes the record by itself once the watcher is done", async () => {
    const saved = await startWorking();
    bb.world.threads = [];
    await bb.minutes(4);
    await watcherDone(saved);
    await bb.quietMinutes(1);
    expect(await bb.session()).toBeNull();
  });

  it("puts the Mac to sleep once when the lid is closed", async () => {
    mac.closeLid();
    const saved = await startWorking();
    bb.world.threads = [];
    await bb.minutes(4);
    await watcherDone(saved);
    expect(mac.slept()).toEqual(["sleepnow with SleepDisabled 0"]);
  });

  it("leaves the Mac awake when the lid is open", async () => {
    const saved = await startWorking();
    bb.world.threads = [];
    await bb.minutes(4);
    await watcherDone(saved);
    expect(mac.slept()).toEqual([]);
  });

  it("does not force sleep after a manual Off", async () => {
    mac.closeLid();
    const saved = await startWorking();
    expect(await bb.stop()).toMatchObject({ active: false, lidSleepDisabled: false });
    await watcherDone(saved);
    await until("caffeinate ends", () => !isAlive(saved.pid));
    expect(await bb.session()).toBeNull();
    expect(mac.slept()).toEqual([]);
  });

  it("ends caffeinate at the end time even if its own timer is late", async () => {
    mac.closeLid();
    const saved = await startWorking();
    vi.setSystemTime(saved.until + 1);
    expect(await bb.status()).toMatchObject({ active: false });
    await watcherDone(saved);
    expect(isAlive(saved.pid)).toBe(false);
    // At once, and not because the watcher heard nothing for 120 waits.
    expect(mac.waits().length).toBeLessThan(60);
    expect(mac.slept()).toHaveLength(1);
  });

  it("does not let the watcher of an ended session disturb the next one", async () => {
    mac.setWait(1);
    mac.closeLid();
    await bb.start({ untilIdle: true });
    const first = await session();
    process.kill(first.pid);
    await until("Off", async () => !(await bb.status()).active);
    expect(isAlive(first.watcherPid)).toBe(true);
    await bb.start({ untilIdle: true });
    await delay(1_500);
    expect(isAlive(first.watcherPid)).toBe(false);
    expect(mac.sleepDisabled()).toBe(true);
    expect(mac.slept()).toEqual([]);
  });

  it("does not force sleep twice when the timer ends while the threads are being read", async () => {
    mac.closeLid();
    const saved = await startWorking();
    const release = bb.holdList();
    await bb.quietMinutes(1);
    process.kill(saved.pid);
    await watcherDone(saved);
    await bb.signalled(1, release);
    await delay(200);
    expect(await bb.session()).toBeNull();
    expect(mac.slept()).toHaveLength(1);
  });

  it("replaces a watcher that died", async () => {
    const saved = await startWorking();
    process.kill(saved.watcherPid);
    await watcherDone(saved);
    await bb.minutes(1);
    const next = await session();
    expect(next.watcherPid).not.toBe(saved.watcherPid);
    expect(isAlive(next.watcherPid)).toBe(true);
  });
});

describe("signal to the watcher", () => {
  it("holds the session while the threads can be read, and stops when they cannot", async () => {
    // 120 waits of the watcher take about 2 seconds here, and a minute of the service much less.
    mac.setWait(0.002);
    const saved = await startWorking();
    while (mac.waits().length < 250) await bb.minutes(1);
    expect(isAlive(saved.pid)).toBe(true);
    bb.world.broken = true;
    await until("caffeinate ends", async () => {
      await bb.quietMinutes(1);
      return !isAlive(saved.pid);
    });
    await watcherDone(saved);
    expect(mac.sleepDisabled()).toBe(false);
    expect(await bb.status()).toMatchObject({ active: false });
  });
});

describe("restart", () => {
  it("keeps the session and the mode, and goes on looking at the threads", async () => {
    const saved = await startWorking();
    await bb.reload();
    expect(await bb.status()).toMatchObject({ active: true, untilIdle: true, until: saved.until });
    expect(await bb.session()).toMatchObject({ pid: saved.pid, watcherPid: saved.watcherPid });
    await bb.signalled(1, bb.runService);
    expect((await bb.status()).watch).toMatchObject({ working: 1 });
    bb.world.threads = [];
    await bb.minutes(4);
    await until("caffeinate ends", () => !isAlive(saved.pid));
  });
});

describe("lid", () => {
  it("is protected in this mode, whatever the default", async () => {
    const other = await loadPlugin(mac, { lidClosed: false });
    expect(await other.start({ untilIdle: true })).toMatchObject({ lidClosedRequested: true, lidSleepDisabled: true });
    await other.stop();
    await other.dispose();
  });

  it("gets protected when the mode is turned on during a timer, and stays so when it is turned off", async () => {
    expect(await bb.start({ lidClosed: false })).toMatchObject({ lidSleepDisabled: false });
    expect(await bb.setUntilIdle(true)).toMatchObject({ lidClosedRequested: true, lidSleepDisabled: true });
    expect(await bb.setUntilIdle(false)).toMatchObject({ lidClosedRequested: true, lidSleepDisabled: true });
    const { pid, watcherPid } = await session();
    process.kill(pid);
    await until("the watcher ends", () => !isAlive(watcherPid));
    expect(mac.sleepDisabled()).toBe(false);
  });

  it("refuses --until-idle with --no-lid", async () => {
    const { exitCode, stderr } = await bb.cli("on", "8h", "--until-idle", "--no-lid");
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("cannot be combined with --no-lid");
    expect(mac.started()).toEqual([]);
  });

  it("lets an explicit --no-lid win over the default mode", async () => {
    const other = await loadPlugin(mac, { untilIdle: true });
    await other.cli("on", "8h", "--no-lid");
    expect(await other.status()).toMatchObject({ active: true, untilIdle: false, lidSleepDisabled: false });
    await other.stop();
    await other.dispose();
  });

  it("warns that closing it sleeps the Mac when sudo is not set up", async () => {
    mac.removeSudoRule();
    await bb.start({ untilIdle: true });
    const warning = "closing the lid puts the Mac to sleep right away";
    expect((await bb.status()).warning).toContain(warning);
    expect((await bb.cli("status")).stdout).toContain(warning);
    mac.addSudoRule();
    expect(await bb.setUntilIdle(true)).toMatchObject({ warning: null, lidSleepDisabled: true });
  });

  it("leaves a SleepDisabled that another tool set alone and does not force sleep under it", async () => {
    mac.setSleepDisabled(1);
    mac.closeLid();
    const saved = await startWorking();
    bb.world.threads = [];
    await bb.minutes(4);
    await watcherDone(saved);
    expect(mac.sleepDisabled()).toBe(true);
    expect(mac.slept()).toEqual([]);
  });
});

describe("status command", () => {
  it("shows the mode, the working threads, the countdown and a list that cannot be read", async () => {
    const text = async () => (await bb.cli("status")).stdout;
    await startWorking();
    expect(await text()).toContain("Turns off when bb threads finish: 1 thread is still working.");
    bb.world.threads = [idle];
    await bb.minutes(2);
    expect(await text()).toContain("no thread is working, about 2 min left");
    bb.world.broken = true;
    await bb.minutes(1);
    expect(await text()).toContain("cannot read the thread list");
  });
});

describe("without the mode", () => {
  it("never reads the threads and never forces sleep", async () => {
    mac.closeLid();
    await bb.start();
    const saved = await session();
    bb.runService();
    await bb.quietMinutes(5);
    expect(bb.world.listCalls).toEqual([]);
    expect(isAlive(saved.pid)).toBe(true);
    expect(mac.sleepDisabled()).toBe(true);
    process.kill(saved.pid);
    await watcherDone(saved);
    expect(mac.sleepDisabled()).toBe(false);
    expect(mac.slept()).toEqual([]);
  });

  it("reads a session that 0.1.1 saved, and can turn the mode on in it", async () => {
    const options = { detached: true, stdio: "ignore" } as const;
    mac.setSleepDisabled(1);
    const caffeinate = spawn(mac.tools.caffeinate, ["-dimsu", "-t", "28800"], options);
    const pid = caffeinate.pid!;
    // The watcher exactly as 0.1.1 wrote it, apart from the tool paths.
    const watcher = spawn(
      "/bin/sh",
      ["-c", `while kill -0 ${pid} 2>/dev/null; do sleep 5; done; ${mac.tools.sudo} -n ${mac.tools.pmset} -a disablesleep 0`],
      options,
    );
    const old = { pid, watcherPid: watcher.pid!, until: Date.now() + 3_600_000, hours: 8, lidClosed: true };
    await bb.setSession(old);
    expect(await bb.status()).toMatchObject({ active: true, untilIdle: false, watch: null, until: old.until });
    expect(await bb.setUntilIdle(true)).toMatchObject({ active: true, untilIdle: true });
    await until("the old watcher ends", () => !isAlive(old.watcherPid));
    expect(isAlive(pid)).toBe(true);
    expect(mac.sleepDisabled()).toBe(true);
  });

  it("asks for the same sudoers rule as 0.1.1", async () => {
    const rule = `${userInfo().username} ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1`;
    expect((await bb.status()).setupCommand).toBe(
      `f=$(mktemp) && echo '${rule}' > "$f" && /usr/sbin/visudo -cf "$f" && sudo install -m 0440 -o root -g wheel "$f" /etc/sudoers.d/bb-caffeinate; rm -f "$f"`,
    );
  });
});
