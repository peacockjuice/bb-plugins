import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

it("passes only the exact compatible candidate to bb, refusing stale and self updates", async () => {
  const installed = { version: "1", label: "1", display: "installed" };
  const candidate = { version: "2", label: "2", display: "next" };
  const applyUpdate = vi.fn(async () => ({
    applied: true,
    outcome: "updated" as const,
    from: installed,
    to: candidate,
  }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "registry",
    sdk: {
      plugins: {
        checkUpdates: async () => [
          { id: "example", outcome: "update-available", installed, candidate },
        ],
        applyUpdate,
      },
    },
  });
  try {
    await plugin(bb);
    await expect(
      harness.behavior.callRpc("plugin", { id: "example", expected: "3" }),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("plugin", { id: "registry", expected: "2" }),
    ).rejects.toThrow();
    expect(applyUpdate).not.toHaveBeenCalled();
    await harness.behavior.callRpc("plugin", { id: "example", expected: "2" });
    expect(applyUpdate).toHaveBeenCalledWith({
      pluginId: "example",
      expectedVersion: "2",
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});
