// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { Row } from "./inventory";
const item: Row = {
  kind: "skill",
  name: "demo",
  id: "s:demo",
  shared: true,
  source: "owner/demo",
  url: "https://github.com/owner/demo",
  commit: "a".repeat(40),
  target: "b".repeat(40),
  next: "bbbbbbbb",
  description: "A test",
  location: "~/.agents/skills/demo",
  version: "1",
  status: "ready",
  info: "",
  state: "",
  previous: "",
  owner: "",
  checked: 12345,
  providers: ["Codex"],
};
it("filters, opens details, requires confirmation and passes the reviewed revision", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const skill = vi.fn(() => ({ message: "Done" }));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      rpc: {
        list: () => ({
          entries: [
            item,
            {
              ...item,
              id: "p:bar",
              kind: "plugin",
              name: "Second",
              source: "vendor",
              status: "current",
              shared: false,
            },
          ],
          checked: 12345,
          warnings: [],
        }),
        skill,
      },
    },
  );
  try {
    await slot.findByText("Second");
    fireEvent.change(slot.getByLabelText("Search"), {
      target: { value: "aa" },
    });
    expect(slot.queryByText("demo")).toBeNull();
    fireEvent.change(slot.getByLabelText("Search"), {
      target: { value: "aaaa" },
    });
    expect(slot.getByText("demo")).toBeTruthy();
    fireEvent.change(slot.getByLabelText("Search"), {
      target: { value: "demo" },
    });
    expect(slot.queryByText("Second")).toBeNull();
    fireEvent.click(slot.getByText("Updates"));
    expect(slot.queryByText("Second")).toBeNull();
    fireEvent.click(slot.getByText("demo"));
    fireEvent.click(slot.getByText("Update to bbbbbbbb"));
    expect(skill).not.toHaveBeenCalled();
    fireEvent.click(await slot.findByText("Install"));
    await waitFor(() => expect(skill).toHaveBeenCalledOnce());
    expect((skill.mock.calls[0] as unknown[])[0]).toEqual({
      name: "demo",
      expected: item.target,
      undo: false,
    });
  } finally {
    slot.lifecycle.unmount();
  }
});

it("preserves search and filters across tabs and exposes active filters when collapsed", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      rpc: {
        list: () => ({
          entries: [
            item,
            {
              ...item,
              id: "p:extra",
              name: "Extra",
              kind: "plugin",
              source: "vendor",
              shared: false,
              status: "current",
              providers: [],
            },
          ],
          checked: 12345,
          warnings: [],
        }),
      },
    },
  );
  try {
    await slot.findByText("Extra");
    expect(slot.queryByRole("combobox")).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Filters" }));
    expect(slot.queryByText("Reset")).toBeNull();
    fireEvent.change(slot.getByRole("combobox", { name: "Status" }), {
      target: { value: "shared" },
    });
    expect(slot.queryByText("Extra")).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Filters · 1" }));
    expect(slot.queryByRole("combobox")).toBeNull();
    fireEvent.change(slot.getByLabelText("Search"), {
      target: { value: "Codex" },
    });
    fireEvent.click(slot.getByText("Plugins"));
    expect(slot.getByText("No matches")).toBeTruthy();
    fireEvent.click(slot.getByText("Skills"));
    expect(slot.getByDisplayValue("Codex")).toBeTruthy();
    expect(slot.getByText("demo")).toBeTruthy();
    fireEvent.keyDown(slot.getByLabelText("Search"), { key: "Escape" });
    expect(slot.queryByDisplayValue("Codex")).toBeNull();
    fireEvent.click(slot.getByText("All"));
    expect(slot.queryByText("Extra")).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Filters · 1" }));
    fireEvent.click(slot.getByText("Reset"));
    expect(slot.getByText("Extra")).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("distinguishes successful comparisons from the full inventory on the Updates tab", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      rpc: {
        list: () => ({
          entries: [
            { ...item, status: "current" },
            {
              ...item,
              id: "p:local",
              name: "Side panel",
              kind: "plugin",
              status: "local",
              shared: false,
              checked: 0,
            },
          ],
          checked: 12345,
          warnings: [],
        }),
      },
    },
  );
  try {
    await slot.findByText("Side panel");
    fireEvent.click(slot.getByText("Updates"));
    expect(slot.getByText(/Compared 1 of 2/)).toBeTruthy();
    expect(slot.getByText("No updates found")).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
});
