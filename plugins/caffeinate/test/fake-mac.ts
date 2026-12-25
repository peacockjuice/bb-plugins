// A Mac made of files: fake caffeinate, pmset, sudo, ioreg and sleep. Tests never touch the real power settings.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import type { Tools } from "../server";

/** macOS checks a new executable for about 0.2 s when it first runs, so a test file makes the tools only once. */
let installed: { dir: string; tools: Tools } | undefined;
function install() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "caffeinate-test-")));
  const script = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n[ $# = 0 ] && exit\ncd ${dir}/state\n${body}\n`, { mode: 0o755 });
    execFileSync(path);
    return path;
  };
  mkdirSync(join(dir, "state"));
  const tools: Tools = {
    caffeinate: script("caffeinate", `echo "$*" >> started\ntrap 'kill $!; exit' TERM\n/bin/sleep 300 & wait`),
    pmset: script(
      "pmset",
      `case "$*" in
  -g) printf 'System-wide power settings:\\n SleepDisabled\\t\\t%s\\n' "$(cat disabled)";;
  "-a disablesleep "*) echo "$3" > disabled.$$ && mv disabled.$$ disabled;;
  sleepnow) echo "sleepnow with SleepDisabled $(cat disabled)" >> slept;;
esac`,
    ),
    sudo: script("sudo", `[ -e no-sudo ] && exit 1\nshift\n[ "$1" = -l ] && exit 0\nexec "$@"`),
    ioreg: script("ioreg", "cat lid"),
    sleep: script("sleep", `echo "$*" >> waits\nexec /bin/sleep "$(cat wait-seconds)"`),
  };
  return { dir, tools };
}
afterAll(() => {
  if (installed) rmSync(installed.dir, { recursive: true, force: true });
});

export type FakeMac = ReturnType<typeof createFakeMac>;

/** `waitSeconds` is how long the watcher really waits each time it asks for 5 seconds. */
export function createFakeMac(waitSeconds = 0.05) {
  const { dir, tools } = (installed ??= install());
  const file = (name: string) => join(dir, "state", name);
  const write = (name: string, text: string) => writeFileSync(file(name), text);
  const lines = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8").split("\n").slice(0, -1) : []);
  const setLid = (state: "Yes" | "No", causesSleep: "Yes" | "No") =>
    write(
      "lid",
      `+-o IOPMrootDomain\n    {\n      "AppleClamshellCausesSleep" = ${causesSleep}\n      "AppleClamshellState" = ${state}\n    }\n`,
    );
  const setSleepDisabled = (value: 0 | 1) => write("disabled", `${value}\n`);
  const setWait = (seconds: number) => write("wait-seconds", String(seconds));
  setLid("No", "Yes");
  setSleepDisabled(0);
  setWait(waitSeconds);

  return {
    tools,
    setSleepDisabled,
    setWait,
    openLid: () => setLid("No", "Yes"),
    closeLid: () => setLid("Yes", "Yes"),
    closeLidWithExternalDisplay: () => setLid("Yes", "No"),
    removeSudoRule: () => write("no-sudo", ""),
    addSudoRule: () => rmSync(file("no-sudo"), { force: true }),
    sleepDisabled: () => lines("disabled")[0] === "1",
    /** Arguments of every caffeinate that was started. */
    started: () => lines("started"),
    /** One line for each `pmset sleepnow`. */
    slept: () => lines("slept"),
    /** Arguments of every wait of the watchers. */
    waits: () => lines("waits"),
    /** End every process that this Mac started: only their command lines contain its unique directory. */
    dispose() {
      try {
        execFileSync("/usr/bin/pkill", ["-f", dir]);
      } catch {
        /* nothing left to end */
      }
      for (const name of readdirSync(join(dir, "state"))) rmSync(file(name), { force: true });
    },
  };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const realSetTimeout = globalThis.setTimeout;
/** Real time, also while a test uses fake timers. */
export const delay = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));

export async function until(what: string, check: () => boolean | Promise<boolean>) {
  for (const from = performance.now(); performance.now() - from < 10_000; await delay(10)) {
    if (await check()) return;
  }
  throw new Error(`timed out: ${what}`);
}
