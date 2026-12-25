import * as Tooltip from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";
import { usePortalScopeProps } from "./lib/portal-scope";

export function HoverHint({ content, children }: {
  content: string;
  children: ReactNode;
}) {
  const scope = usePortalScopeProps();
  return (
    <>
      {children}{" "}
      <Tooltip.Provider delayDuration={300}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              aria-label="Help"
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border text-xs font-normal text-muted-foreground hover:text-foreground"
              onFocus={(event) => event.preventDefault()}
            >
              ?
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content {...scope} sideOffset={6} className="z-50 max-w-xs rounded border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
              {content}
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </>
  );
}
