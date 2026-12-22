// bb-plugin-caffeinate — keep this Mac awake from a button.
//
// - `caffeinate -dimsu -t <secs>` stops idle sleep, display sleep and disk sleep.
// - With "lid closed" on, `pmset -a disablesleep 1` also stops lid-close sleep.
//   That needs root, so it goes through `sudo -n` and a one-time sudoers entry
//   the user installs (see setupCommand). A detached watcher turns it back off
//   when caffeinate exits, even if bb is down by then.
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

const run = promisify(execFile);
const PMSET = "/usr/bin/pmset";
const MAX_HOURS = 24 * 14;
const CHANGED = "caffeinate-changed";

/** `lidClosed` means this session turned lid-sleep protection on, so it is ours to turn off. */
type Saved = { pid: number; watcherPid?: number; until: number; hours: number; lidClosed: boolean };

const statusSchema = z.object({
  active: z.boolean(),
  until: z.number().nullable(),
  hours: z.number().nullable(),
  lidClosedRequested: z.boolean(),
  lidSleepDisabled: z.boolean(),
  sudoReady: z.boolean(),
  defaultLidClosed: z.boolean(),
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
      })
      .strict(),
    output: statusSchema,
  },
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

const isCaffeinate = (pid: number) => runs(pid, "/usr/bin/caffeinate -dimsu");

function kill(pid: number) {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    /* already gone */
  }
}

async function sudoPmset(value: 0 | 1): Promise<boolean> {
  try {
    await run("/usr/bin/sudo", ["-n", PMSET, "-a", "disablesleep", String(value)]);
    return true;
  } catch {
    return false;
  }
}

async function lidSleepDisabled(): Promise<boolean> {
  try {
    const { stdout } = await run(PMSET, ["-g"]);
    return /SleepDisabled\s+1/.test(stdout);
  } catch {
    return false;
  }
}

/**
 * `sudo -n -l` can report success while the real call still asks for a password, so probe with a no-op write of 0.
 * Never probe by writing 1: that could race with a session ending and leave sleep disabled for good.
 */
async function sudoReady(): Promise<boolean> {
  if (!(await lidSleepDisabled())) return sudoPmset(0);
  try {
    await run("/usr/bin/sudo", ["-n", "-l", PMSET, "-a", "disablesleep", "1"]);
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

export default async function plugin(bb: BbPluginApi) {
  const supported = process.platform === "darwin";
  const settings = bb.settings.define({
    lidClosed: {
      type: "boolean",
      label: "Keep awake with the lid closed by default",
      default: true,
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

  /** Stop the watcher first, or it would turn lid-sleep protection off under the next session. */
  async function stopProcesses(saved: Saved | null) {
    if (!saved) return;
    if (saved.watcherPid && (await runs(saved.watcherPid, `kill -0 ${saved.pid} `))) kill(saved.watcherPid);
    if (await isCaffeinate(saved.pid)) kill(saved.pid);
  }

  /** Make the saved state match reality; turn lid-sleep protection off when nothing holds it. */
  async function reconcile(): Promise<Saved | null> {
    const saved = await read();
    if (saved && Date.now() < saved.until && (await isCaffeinate(saved.pid))) return saved;
    // Leave a value we did not set alone: another tool may rely on it. If the revert fails, keep the record and retry.
    if (saved && (!saved.lidClosed || (await sudoPmset(0)))) await write(null);
    return null;
  }

  async function status(warning: string | null = null): Promise<CaffeinateStatus> {
    const saved = await reconcile();
    const { lidClosed: defaultLidClosed } = await settings.get();
    return {
      active: saved !== null,
      until: saved?.until ?? null,
      hours: saved?.hours ?? null,
      lidClosedRequested: saved?.lidClosed ?? false,
      lidSleepDisabled: supported ? await lidSleepDisabled() : false,
      sudoReady: supported ? await sudoReady() : false,
      defaultLidClosed,
      setupCommand: setupCommand(),
      warning,
      supported,
    };
  }

  async function stop(): Promise<CaffeinateStatus> {
    const saved = await read();
    await stopProcesses(saved);
    if (saved && (!saved.lidClosed || (await sudoPmset(0)))) await write(null);
    bb.realtime.publish(CHANGED, {});
    return status();
  }

  async function start(hours: number, lidClosedOption?: boolean): Promise<CaffeinateStatus> {
    if (!supported) {
      throw new PluginCliError("caffeinate only works on macOS", { code: "unsupported" });
    }
    const previous = await read();
    await stopProcesses(previous);
    const owned = previous?.lidClosed ?? false;
    const { lidClosed: dflt } = await settings.get();
    const wantLid = lidClosedOption ?? dflt;
    const seconds = hours * 3600;

    let warning: string | null = null;
    let lid = false;
    if (!wantLid) {
      if (owned) await sudoPmset(0);
    } else if (owned || !(await lidSleepDisabled())) {
      lid = await sudoPmset(1);
      if (!lid) {
        warning =
          "Lid-closed mode needs a one-time sudo setup, so only idle sleep is blocked. Closing the lid will still put the Mac to sleep.";
      }
    }

    const child = spawn("/usr/bin/caffeinate", ["-dimsu", "-t", String(seconds)], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    if (!child.pid) {
      if (lid) await sudoPmset(0);
      throw new PluginCliError("could not start caffeinate", { code: "spawn_failed" });
    }

    let watcherPid: number | undefined;
    if (lid) {
      // Detached watcher: turn lid-sleep protection off once caffeinate is gone.
      const watcher = spawn(
        "/bin/sh",
        [
          "-c",
          `while kill -0 ${child.pid} 2>/dev/null; do sleep 5; done; /usr/bin/sudo -n ${PMSET} -a disablesleep 0`,
        ],
        { detached: true, stdio: "ignore" },
      );
      watcher.unref();
      watcherPid = watcher.pid;
    }

    await write({ pid: child.pid, watcherPid, until: Date.now() + seconds * 1000, hours, lidClosed: lid });
    bb.log.info(`started for ${hours}h, lidClosed=${lid}`);
    bb.realtime.publish(CHANGED, {});
    return status(warning);
  }

  bb.rpc.register(rpcContract, {
    status: () => locked(() => status()),
    start: ({ hours, lidClosed }) => locked(() => start(hours, lidClosed)),
    stop: () => locked(stop),
  });

  const DURATIONS: Record<string, number> = { "8h": 8, "3d": 72, "7d": 168 };
  function describe(s: CaffeinateStatus): string {
    if (!s.active || s.until === null) return "Caffeinate is off.";
    const lid = s.lidSleepDisabled ? "lid closed OK" : "lid closed will sleep";
    return `Awake for ${fmtDuration(s.until - Date.now())} more (until ${new Date(s.until).toLocaleString()}), ${lid}.${s.warning ? `\n${s.warning}` : ""}`;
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
          },
          async run(input) {
            const hours =
              input.options.hours ?? DURATIONS[input.positionals.duration ?? "8h"];
            if (!hours) {
              throw new PluginCliError("use 8h, 3d, 7d or --hours <n>", { code: "bad_duration" });
            }
            const s = await locked(() => start(Math.round(hours), input.options["no-lid"] ? false : undefined));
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
