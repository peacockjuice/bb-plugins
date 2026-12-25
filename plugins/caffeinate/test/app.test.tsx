// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CaffeinateStatus } from "../server";

afterEach(cleanup);

const OFF: CaffeinateStatus = {
  active: false,
  until: null,
  hours: null,
  lidClosedRequested: false,
  lidSleepDisabled: false,
  sudoReady: true,
  defaultLidClosed: false,
  untilIdle: false,
  defaultUntilIdle: false,
  watch: null,
  setupCommand: "setup",
  warning: null,
  supported: true,
};
const ON = { ...OFF, active: true, until: Date.now() + 8 * 3_600_000, hours: 8, lidSleepDisabled: true };

async function open(initial: CaffeinateStatus) {
  let status = initial;
  const start = vi.fn((_input: unknown) => (status = { ...status, ...ON }));
  const setUntilIdle = vi.fn(
    ({ enabled }: { enabled: boolean }) =>
      (status = {
        ...status,
        untilIdle: enabled,
        watch: enabled ? { working: 2, idleMinutes: 0, readFailed: false } : null,
      }),
  );
  const app = await loadPluginApp(() => import("../app"));
  const page = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    { rpc: { status: () => status, start, setUntilIdle } as never },
  );
  const box = async (name: string) => (await page.findByRole("checkbox", { name })) as HTMLInputElement;
  return {
    page,
    start,
    setUntilIdle,
    mode: () => box("Turn off when bb threads finish"),
    lid: () => box("Keep awake with the lid closed"),
  };
}

it("starts with the option off, and with it on when that is the default", async () => {
  expect((await (await open(OFF)).mode()).checked).toBe(false);
  cleanup();
  expect((await (await open({ ...OFF, defaultUntilIdle: true })).mode()).checked).toBe(true);
});

it("passes the option to the next start, together with lid protection", async () => {
  const { page, start, setUntilIdle, mode, lid } = await open(OFF);
  fireEvent.click(await mode());
  expect(await lid()).toMatchObject({ checked: true, disabled: true });
  fireEvent.click(await page.findByRole("button", { name: "8 hours" }));
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(start.mock.calls[0]![0]).toEqual({ hours: 8, lidClosed: true, untilIdle: true });
  expect(setUntilIdle).not.toHaveBeenCalled();
});

it("changes a running session without a new start", async () => {
  const { page, start, setUntilIdle, mode } = await open(ON);
  fireEvent.click(await mode());
  await page.findByText(/2 threads are still working/);
  expect(setUntilIdle.mock.calls[0]![0]).toEqual({ enabled: true });
  expect((await mode()).checked).toBe(true);
  fireEvent.click(await mode());
  await vi.waitFor(() => expect(page.queryByText(/still working/)).toBeNull());
  expect((await mode()).checked).toBe(false);
  expect(start).not.toHaveBeenCalled();
});

it("shows the countdown, a list that cannot be read, and the lid warning", async () => {
  const mode = { ...ON, untilIdle: true };
  const countdown = await open({ ...mode, watch: { working: 0, idleMinutes: 1, readFailed: false } });
  await countdown.page.findByText(/no thread is working, about 2 min left/);
  cleanup();
  const failed = await open({
    ...mode,
    lidSleepDisabled: false,
    watch: { working: null, idleMinutes: 0, readFailed: true },
    warning: "closing the lid puts the Mac to sleep right away",
  });
  await failed.page.findByText(/cannot read the thread list/);
  await failed.page.findByText(/closing the lid puts the Mac to sleep right away/);
});
