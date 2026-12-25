// bb-plugin-caffeinate — keep this Mac awake from a button.
//
// - `caffeinate -dimsu -t <secs>` stops idle sleep, display sleep and disk sleep.
// - With "lid closed" on, `pmset -a disablesleep 1` also stops lid-close sleep.
//   That needs root, so it goes through `sudo -n` and a one-time sudoers entry
//   the user installs (see setupCommand). A detached watcher turns it back off
//   when caffeinate exits, even if bb is down by then.
// - "Turn off when bb threads finish" adds a service that reads the threads once a minute.
//   It only ends caffeinate; the watcher then restores sleep and, with the lid closed, asks for it.
//   The watcher also ends caffeinate itself when the service stays silent for 10 minutes.
// Everything runs detached, so a bb reload or restart does not end the session.
import { spawn, execFile } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { IDLE_MINUTES, countWorkingThreads, describeWatch, nextWatch, type ThreadRow, type Watch } from "./lib/until-idle";

const run = promisify(execFile);
const PMSET = "/usr/bin/pmset";
const SYSTEM_TOOLS = {
  caffeinate: "/usr/bin/caffeinate",
  pmset: PMSET,
  sudo: "/usr/bin/sudo",
  ioreg: "/usr/sbin/ioreg",
  sleep: "/bin/sleep",
};
/** A parameter of the plugin, so that tests can pass a fake Mac. */
export type Tools = typeof SYSTEM_TOOLS;
const MAX_HOURS = 24 * 14;
const CHANGED = "caffeinate-changed";
const THREADS_PER_PAGE = 200;
const READ_TIMEOUT_MS = 30_000;
/** Waits are cut into short slices, so that time the Mac spent asleep can be left out. */
const SLICE_MS = 5_000;
const SLICES_PER_MINUTE = 60_000 / SLICE_MS;
/** The watcher gives up after 10 minutes of its own 5-second waits without a signal from bb. */
const WATCHER_SILENT_WAITS = 120;

/**
 * `lidClosed` means this session turned lid-sleep protection on, so it is ours to turn off.
 * `untilIdle` is missing in sessions saved by 0.1.1.
 */
type Saved = {
  pid: number;
  watcherPid?: number;
  until: number;
  hours: number;
  lidClosed: boolean;
  untilIdle?: boolean;
};

const statusSchema = z.object({
  active: z.boolean(),
  until: z.number().nullable(),
  hours: z.number().nullable(),
  lidClosedRequested: z.boolean(),
  lidSleepDisabled: z.boolean(),
  sudoReady: z.boolean(),
  defaultLidClosed: z.boolean(),
  untilIdle: z.boolean(),
  defaultUntilIdle: z.boolean(),
  /** What the last look at the threads found; null without a session in until-idle mode. */
  watch: z
    .object({ working: z.number().nullable(), idleMinutes: z.number(), readFailed: z.boolean() })
    .nullable(),
  setupCommand: z.string(),
  warning: z.string().nullable(),
  supported: z.boolean(),
});
export type CaffeinateStatus = z.infer<typeof statusSchema>;

export const rpcContract = defineRpcContract({
  status: { input: z.null(), output: statusSchema },
  start: {
    input: z
      .object({
        hours: z.number().int().min(1).max(MAX_HOURS),
        lidClosed: z.boolean().optional(),
        untilIdle: z.boolean().optional(),
      })
      .strict(),
    output: statusSchema,
  },
  setUntilIdle: { input: z.object({ enabled: z.boolean() }).strict(), output: statusSchema },
  stop: { input: z.null(), output: statusSchema },
});

function setupCommand(): string {
  const user = userInfo().username;
  const file = "/etc/sudoers.d/bb-caffeinate";
  const rule = `${user} ALL=(root) NOPASSWD: ${PMSET} -a disablesleep 0, ${PMSET} -a disablesleep 1`;
  // Check the rule before installing it: a broken file in sudoers.d can disable sudo.
  return `f=$(mktemp) && echo '${rule}' > "$f" && /usr/sbin/visudo -cf "$f" && sudo install -m 0440 -o root -g wheel "$f" ${file}; rm -f "$f"`;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Guards against a reused pid: the process must still run the command we started. */
async function runs(pid: number, text: string): Promise<boolean> {
  if (!alive(pid)) return false;
  try {
    const { stdout } = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "args="]);
    return stdout.includes(text);
  } catch {
    return false;
  }
}

const isCaffeinate = (tools: Tools, pid: number) => runs(pid, `${tools.caffeinate} -dimsu`);
const isWatcher = async ({ pid, watcherPid }: Saved) =>
  watcherPid !== undefined && (await runs(watcherPid, `kill -0 ${pid} `));

function kill(pid: number, signal: NodeJS.Signals = "SIGTERM") {
  try {
    process.kill(pid, signal);
  } catch {
    /* already gone */
  }
}

/**
 * The detached shell that gives normal sleep back once caffeinate is gone.
 *
 * In until-idle mode it also puts the Mac to sleep if the lid is closed by then, because macOS acts on the lid only
 * at the moment it closes. An external display makes AppleClamshellCausesSleep "No". SIGURG from the plugin means that
 * bb still reads the threads; its default action is to do nothing, so it cannot hurt a shell that is still starting.
 * Silence is counted in waits, not in clock time: the clock runs on while the Mac sleeps.
 */
function watcherScript(tools: Tools, pid: number, lid: boolean, untilIdle: boolean): string {
  const restore = `${tools.sudo} -n ${tools.pmset} -a disablesleep 0`;
  if (!untilIdle) return `while kill -0 ${pid} 2>/dev/null; do ${tools.sleep} 5; done; ${restore}`;
  return `silent=0
trap 'silent=0' URG
while kill -0 ${pid} 2>/dev/null; do
  if [ $silent -ge ${WATCHER_SILENT_WAITS} ]; then
    case $(/bin/ps -ww -p ${pid} -o args=) in *"${tools.caffeinate} -dimsu"*) kill ${pid};; esac
    break
  fi
  ${tools.sleep} 5
  silent=$((silent + 1))
done
${lid ? restore : ""}
${tools.pmset} -g | /usr/bin/grep -Eq 'SleepDisabled[[:space:]]+1' && exit
lid=$(${tools.ioreg} -r -k AppleClamshellState -d 1)
case $lid in *'"AppleClamshellState" = Yes'*) ;; *) exit;; esac
case $lid in *'"AppleClamshellCausesSleep" = Yes'*) ${tools.pmset} sleepnow;; esac`;
}

function spawnWatcher(tools: Tools, pid: number, lid: boolean, untilIdle: boolean): number | undefined {
  const watcher = spawn("/bin/sh", ["-c", watcherScript(tools, pid, lid, untilIdle)], {
    detached: true,
    stdio: "ignore",
  });
  watcher.unref();
  return watcher.pid;
}

async function sudoPmset(tools: Tools, value: 0 | 1): Promise<boolean> {
  try {
    await run(tools.sudo, ["-n", tools.pmset, "-a", "disablesleep", String(value)]);
    return true;
  } catch {
    return false;
  }
}

async function lidSleepDisabled(tools: Tools): Promise<boolean> {
  try {
    const { stdout } = await run(tools.pmset, ["-g"]);
    return /SleepDisabled\s+1/.test(stdout);
  } catch {
    return false;
  }
}

/**
 * `sudo -n -l` can report success while the real call still asks for a password, so probe with a no-op write of 0.
 * Never probe by writing 1: that could race with a session ending and leave sleep disabled for good.
 */
async function sudoReady(tools: Tools): Promise<boolean> {
  if (!(await lidSleepDisabled(tools))) return sudoPmset(tools, 0);
  try {
    await run(tools.sudo, ["-n", "-l", tools.pmset, "-a", "disablesleep", "1"]);
    return true;
  } catch {
    return false;
  }
}

function fmtDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return [d ? `${d}d` : "", h ? `${h}h` : "", !d && m ? `${m}m` : ""].filter(Boolean).join(" ") || "0m";
}

export default async function plugin(bb: BbPluginApi, tools: Tools = SYSTEM_TOOLS) {
  const supported = process.platform === "darwin";
  const settings = bb.settings.define({
    lidClosed: {
      type: "boolean",
      label: "Keep awake with the lid closed by default",
      default: true,
    },
    untilIdle: {
      type: "boolean",
      label: "Turn off when bb threads finish by default",
      default: false,
    },
  });

  const read = async () => (await bb.storage.kv.get<Saved>("session")) ?? null;
  const write = (value: Saved | null) =>
    value ? bb.storage.kv.set("session", value) : bb.storage.kv.delete("session");

  /** One operation at a time: a status check must not clean up a session that is being replaced. */
  let queue: Promise<unknown> = Promise.resolve();
  function locked<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(fn);
    queue = result.catch(() => undefined);
    return result;
  }

  /** Replaced by a new object on every session change, so that a look at the threads can tell it is out of date. */
  let watch: Watch;
  let lookNow = false;
  let wake = () => {};
  function resetWatch() {
    watch = { working: null, idleMinutes: 0, readFailed: false };
    lookNow = true;
    wake();
  }
  resetWatch();

  /** Stop the watcher first, or it would turn lid-sleep protection off under the next session. */
  async function stopProcesses(saved: Saved | null) {
    if (!saved) return;
    if (saved.watcherPid && (await isWatcher(saved))) kill(saved.watcherPid);
    if (await isCaffeinate(tools, saved.pid)) kill(saved.pid);
  }

  /** Make the saved state match reality; turn lid-sleep protection off when nothing holds it. */
  async function reconcile(): Promise<Saved | null> {
    const saved = await read();
    if (!saved) return null;
    if (await isCaffeinate(tools, saved.pid)) {
      if (Date.now() < saved.until) return saved;
      // caffeinate's own timer stands still while the Mac sleeps, so it can run past the end.
      kill(saved.pid);
    }
    // Leave a value we did not set alone: another tool may rely on it. If the revert fails, keep the record and retry.
    const restored = !saved.lidClosed || (await sudoPmset(tools, 0));
    // Keep the record while the watcher finishes, so that a new session can still stop it.
    if (restored && !(await isWatcher(saved))) await write(null);
    return null;
  }

  async function status(warning: string | null = null): Promise<CaffeinateStatus> {
    const saved = await reconcile();
    const { lidClosed: defaultLidClosed, untilIdle: defaultUntilIdle } = await settings.get();
    const untilIdle = saved?.untilIdle ?? false;
    const lidDisabled = supported ? await lidSleepDisabled(tools) : false;
    return {
      active: saved !== null,
      until: saved?.until ?? null,
      hours: saved?.hours ?? null,
      lidClosedRequested: saved?.lidClosed ?? false,
      lidSleepDisabled: lidDisabled,
      sudoReady: supported ? await sudoReady(tools) : false,
      defaultLidClosed,
      untilIdle,
      defaultUntilIdle,
      watch: untilIdle ? watch : null,
      setupCommand: setupCommand(),
      warning:
        untilIdle && !lidDisabled
          ? "Lid-closed mode needs a one-time sudo setup. Without it, closing the lid puts the Mac to sleep right away, even while bb threads work."
          : warning,
      supported,
    };
  }

  async function stop(): Promise<CaffeinateStatus> {
    const saved = await read();
    await stopProcesses(saved);
    if (saved && (!saved.lidClosed || (await sudoPmset(tools, 0)))) await write(null);
    resetWatch();
    bb.realtime.publish(CHANGED, {});
    return status();
  }

  async function start(
    hours: number,
    lidClosedOption?: boolean,
    untilIdleOption?: boolean,
  ): Promise<CaffeinateStatus> {
    if (!supported) {
      throw new PluginCliError("caffeinate only works on macOS", { code: "unsupported" });
    }
    if (untilIdleOption && lidClosedOption === false) {
      throw new PluginCliError(
        "--until-idle keeps the Mac awake with the lid closed until bb threads finish, so it cannot be combined with --no-lid",
        { code: "conflicting_options" },
      );
    }
    const previous = await read();
    await stopProcesses(previous);
    const owned = previous?.lidClosed ?? false;
    const defaults = await settings.get();
    // An explicit --no-lid wins over the default mode.
    const untilIdle = untilIdleOption ?? (defaults.untilIdle && lidClosedOption !== false);
    const wantLid = untilIdle || (lidClosedOption ?? defaults.lidClosed);
    const seconds = hours * 3600;

    let warning: string | null = null;
    let lid = false;
    if (!wantLid) {
      if (owned) await sudoPmset(tools, 0);
    } else if (owned || !(await lidSleepDisabled(tools))) {
      lid = await sudoPmset(tools, 1);
      if (!lid) {
        warning =
          "Lid-closed mode needs a one-time sudo setup, so only idle sleep is blocked. Closing the lid will still put the Mac to sleep.";
      }
    }

    const child = spawn(tools.caffeinate, ["-dimsu", "-t", String(seconds)], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    if (!child.pid) {
      if (lid) await sudoPmset(tools, 0);
      throw new PluginCliError("could not start caffeinate", { code: "spawn_failed" });
    }

    const watcherPid = lid || untilIdle ? spawnWatcher(tools, child.pid, lid, untilIdle) : undefined;
    await write({ pid: child.pid, watcherPid, until: Date.now() + seconds * 1000, hours, lidClosed: lid, untilIdle });
    resetWatch();
    bb.log.info(`started for ${hours}h, lidClosed=${lid}, untilIdle=${untilIdle}`);
    bb.realtime.publish(CHANGED, {});
    return status(warning);
  }

  /** Change the mode of the running session; caffeinate and the end time stay as they are. */
  async function setUntilIdle(enabled: boolean): Promise<CaffeinateStatus> {
    const saved = await reconcile();
    if (!saved) throw new PluginCliError("Caffeinate is off", { code: "not_running" });
    let { lidClosed } = saved;
    if (enabled && !lidClosed && !(await lidSleepDisabled(tools))) lidClosed = await sudoPmset(tools, 1);
    // Start the new watcher before the old one stops, so that sleep is never left disabled without a watcher.
    const watcherPid = lidClosed || enabled ? spawnWatcher(tools, saved.pid, lidClosed, enabled) : undefined;
    await write({ ...saved, watcherPid, lidClosed, untilIdle: enabled });
    if (saved.watcherPid && (await isWatcher(saved))) kill(saved.watcherPid);
    resetWatch();
    bb.realtime.publish(CHANGED, {});
    return status();
  }

  async function readWorkingThreads(signal: AbortSignal): Promise<number> {
    // The queue comes first: a message sent between the two reads then shows up as a working thread.
    const queued = await bb.sdk.threads.queue.list({ signal });
    const threads: ThreadRow[] = [];
    for (;;) {
      const page = await bb.sdk.threads.list({
        archived: false,
        includeHidden: true,
        limit: THREADS_PER_PAGE,
        offset: threads.length,
        signal,
      });
      threads.push(...page);
      if (page.length < THREADS_PER_PAGE) return countWorkingThreads(threads, queued, Date.now());
    }
  }

  /** One look at the threads. Returns true when it turned Caffeinate off. */
  async function look(signal: AbortSignal): Promise<boolean> {
    const before = watch;
    if (!(await read())?.untilIdle) return false;
    let working: number | null = null;
    try {
      working = await readWorkingThreads(AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]));
    } catch (cause) {
      if (signal.aborted) return false;
      if (!before.readFailed) bb.log.warn(`could not read the thread list: ${String(cause)}`);
    }

    // The list is read outside the lock, so that Off never waits for it. The session can change or end meanwhile.
    return locked(async () => {
      if (signal.aborted || watch !== before) return false;
      const saved = await reconcile();
      if (saved) watch = nextWatch(before, working);
      if (saved && working !== null) {
        if (saved.watcherPid && (await isWatcher(saved))) {
          kill(saved.watcherPid, "SIGURG");
        } else {
          await write({ ...saved, watcherPid: spawnWatcher(tools, saved.pid, saved.lidClosed, true) });
        }
      }
      const done = saved !== null && watch.idleMinutes >= IDLE_MINUTES;
      if (done) {
        bb.log.info("bb threads finished, turning off");
        if (await isCaffeinate(tools, saved.pid)) kill(saved.pid);
      }
      bb.realtime.publish(CHANGED, {});
      return done;
    });
  }

  /** Wait while the Mac is awake: a slice that took much longer than planned means that the Mac slept in it. */
  async function waitAwake(slices: number, signal: AbortSignal) {
    for (let done = 0; done < slices && !lookNow && !signal.aborted; ) {
      const from = Date.now();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SLICE_MS);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      if (Date.now() - from < 2 * SLICE_MS) done++;
    }
  }

  bb.background.service("until-idle", {
    async start(signal) {
      signal.addEventListener("abort", () => wake());
      while (!signal.aborted) {
        lookNow = false;
        const turnedOff = await look(signal);
        // After turning off, come back soon to delete the record once the watcher is done.
        await waitAwake(turnedOff ? 2 : SLICES_PER_MINUTE, signal);
      }
    },
  });

  bb.rpc.register(rpcContract, {
    status: () => locked(() => status()),
    start: ({ hours, lidClosed, untilIdle }) => locked(() => start(hours, lidClosed, untilIdle)),
    setUntilIdle: ({ enabled }) => locked(() => setUntilIdle(enabled)),
    stop: () => locked(stop),
  });

  const DURATIONS: Record<string, number> = { "8h": 8, "3d": 72, "7d": 168 };
  function describe(s: CaffeinateStatus): string {
    if (!s.active || s.until === null) return "Caffeinate is off.";
    const lid = s.lidSleepDisabled ? "lid closed OK" : "lid closed will sleep";
    return `Awake for ${fmtDuration(s.until - Date.now())} more (until ${new Date(s.until).toLocaleString()}), ${lid}.${s.watch ? `\n${describeWatch(s.watch)}` : ""}${s.warning ? `\n${s.warning}` : ""}`;
  }

  bb.cli.register(
    defineCli({
      name: "caffeinate",
      summary: "Keep this Mac awake",
      commands: {
        on: cliCommand({
          summary: "Start for 8h, 3d or 7d (or any number of hours with --hours)",
          positionals: [{ name: "duration", description: "8h, 3d or 7d", required: false }],
          options: {
            hours: { type: "integer", min: 1, max: MAX_HOURS, description: "Custom length in hours" },
            "no-lid": { type: "boolean", description: "Do not block lid-close sleep" },
            "until-idle": { type: "boolean", description: "Turn off when bb threads finish; the time is the upper limit" },
          },
          async run(input) {
            const hours =
              input.options.hours ?? DURATIONS[input.positionals.duration ?? "8h"];
            if (!hours) {
              throw new PluginCliError("use 8h, 3d, 7d or --hours <n>", { code: "bad_duration" });
            }
            const s = await locked(() =>
              start(
                Math.round(hours),
                input.options["no-lid"] ? false : undefined,
                input.options["until-idle"] ? true : undefined,
              ),
            );
            return { exitCode: 0, stdout: describe(s) };
          },
        }),
        off: cliCommand({
          summary: "Stop and restore normal sleep",
          async run() {
            return { exitCode: 0, stdout: describe(await locked(stop)) };
          },
        }),
        status: cliCommand({
          summary: "Show whether the Mac is being kept awake",
          async run() {
            const s = await locked(() => status());
            return { exitCode: 0, stdout: `${describe(s)}\nPassword-less sudo for lid mode: ${s.sudoReady ? "ready" : "not set up"}` };
          },
        }),
        setup: cliCommand({
          summary: "Print the one-time command that enables lid-closed mode",
          async run() {
            return { exitCode: 0, stdout: `Run this once in Terminal:\n${setupCommand()}` };
          },
        }),
      },
    }),
  );

  // Heal state on load: a session that ended while bb was down must not leave sleep disabled.
  void locked(reconcile).then(() => bb.realtime.publish(CHANGED, {}));
}
