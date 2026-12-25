// bb-plugin-caffeinate — frontend: one page with the duration buttons.
import { useCallback, useEffect, useState } from "react";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { CaffeinateStatus, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { describeWatch } from "@/lib/until-idle";

const PRESETS = [
  { label: "8 hours", hours: 8 },
  { label: "3 days", hours: 72 },
  { label: "7 days", hours: 168 },
] as const;

function fmtLeft(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return [d ? `${d}d` : "", h ? `${h}h` : "", m ? `${m}m` : ""].filter(Boolean).join(" ") || "<1m";
}

function useCaffeinate() {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<CaffeinateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const apply = useCallback((next: CaffeinateStatus) => {
    setStatus(next);
    setError(null);
  }, []);
  const fail = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
  }, []);
  const refetch = useCallback(() => {
    rpc.call("status").then(apply, fail);
  }, [rpc, apply, fail]);
  useEffect(refetch, [refetch]);
  useRealtime("caffeinate-changed", refetch);
  // Re-render each 30s for the countdown and re-check that the process is still alive.
  useEffect(() => {
    const id = setInterval(() => {
      tick((n) => n + 1);
      refetch();
    }, 30_000);
    return () => clearInterval(id);
  }, [refetch]);
  const act = useCallback(
    async (call: () => Promise<CaffeinateStatus>) => {
      setBusy(true);
      try {
        apply(await call());
      } catch (cause) {
        fail(cause);
      } finally {
        setBusy(false);
      }
    },
    [apply, fail],
  );
  return { rpc, status, error, busy, act };
}

function CaffeinatePage() {
  const { rpc, status, error, busy, act } = useCaffeinate();
  const [lid, setLid] = useState<boolean | null>(null);
  const [untilIdleChoice, setUntilIdleChoice] = useState<boolean | null>(null);
  // While a timer runs, the box shows and changes that session; otherwise it is the choice for the next start.
  const untilIdle = status?.active ? status.untilIdle : (untilIdleChoice ?? status?.defaultUntilIdle ?? false);
  const lidClosed = untilIdle || (lid ?? status?.defaultLidClosed ?? true);
  const [copied, setCopied] = useState(false);

  if (status === null) {
    return <div className="p-6 text-sm text-muted-foreground">{error ?? "Loading…"}</div>;
  }
  if (!status.supported) {
    return <div className="p-6 text-sm text-muted-foreground">Caffeinate only works on macOS.</div>;
  }

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-xl px-4 pb-6 pt-4 md:px-5">
        <div
          className="flex items-center gap-3 rounded-lg border border-border bg-card p-4"
          role="status"
        >
          <Icon name="Coffee" className={status.active ? "size-5 text-foreground" : "size-5 text-muted-foreground"} />
          <div className="min-w-0 flex-1 text-sm">
            {status.active && status.until !== null ? (
              <>
                <div className="font-medium">Awake for {fmtLeft(status.until - Date.now())} more</div>
                <div className="text-muted-foreground">
                  until {new Date(status.until).toLocaleString()} ·{" "}
                  {status.lidSleepDisabled ? "lid closed is fine" : "closing the lid will sleep the Mac"}
                </div>
                {status.watch ? <div className="text-muted-foreground">{describeWatch(status.watch)}</div> : null}
              </>
            ) : (
              <div className="font-medium text-muted-foreground">Off — the Mac sleeps normally</div>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {PRESETS.map((preset) => (
            <Button
              key={preset.hours}
              variant={status.active && status.hours === preset.hours ? "default" : "outline"}
              disabled={busy}
              onClick={() => void act(() => rpc.call("start", { hours: preset.hours, lidClosed, untilIdle }))}
            >
              {preset.label}
            </Button>
          ))}
          <Button variant="outline" disabled={busy || !status.active} onClick={() => void act(() => rpc.call("stop"))}>
            Off
          </Button>
        </div>

        <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={lidClosed}
            disabled={untilIdle}
            onChange={(event) => setLid(event.target.checked)}
          />
          Keep awake with the lid closed
        </label>
        <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={untilIdle}
            disabled={busy}
            onChange={(event) => {
              const enabled = event.target.checked;
              setUntilIdleChoice(enabled);
              if (status.active) void act(() => rpc.call("setUntilIdle", { enabled }));
            }}
          />
          Turn off when bb threads finish
        </label>

        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {status.warning ? <p className="mt-3 text-sm text-muted-foreground">{status.warning}</p> : null}

        {!status.sudoReady ? (
          <div className="mt-4 rounded-lg border border-dashed border-border p-4 text-sm">
            <div className="font-medium">One-time setup for lid-closed mode</div>
            <p className="mt-1 text-muted-foreground">
              Closing the lid sleeps a Mac unless <code>pmset disablesleep</code> is on, and that needs root.
              Run this once in Terminal so bb can switch it on and off without a password:
            </p>
            <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-2 text-xs">{status.setupCommand}</pre>
            <Button
              className="mt-2"
              size="sm"
              variant="outline"
              onClick={() => {
                void navigator.clipboard.writeText(status.setupCommand).then(() => setCopied(true));
              }}
            >
              {copied ? "Copied" : "Copy command"}
            </Button>
          </div>
        ) : null}

        <p className="mt-4 text-xs text-muted-foreground">
          Keep the charger plugged in and the Mac ventilated: a closed lid on a battery in a bag can overheat.
          Lid protection turns off when you stop the timer or it ends. A bb restart does not stop it.
        </p>
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "caffeinate",
    title: "Caffeinate",
    icon: "Coffee",
    path: "caffeinate",
    component: CaffeinatePage,
  });
});
