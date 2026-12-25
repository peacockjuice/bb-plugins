import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { HoverHint } from "./HoverHint";
import { BlameCode } from "./BlameCode";
import type { rpcContract, LineAuthor, OperationLog } from "./contract";
import { Button } from "./components/ui/button";
import {
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./components/ui/dialog";

function parseLocation(value: string) {
  const match = /^(.*):([0-9]+)$/u.exec(value.trim());
  const path = match?.[1]?.trim();
  const line = Number(match?.[2]);
  if (!path || !Number.isSafeInteger(line) || line < 1 || line > 20000)
    return null;
  return { path, line };
}

export function LineAuthorDialog({
  threadId,
  onClose,
}: {
  threadId: string;
  onClose: () => void;
}) {
  const locationId = useId();
  const rpc = useRpc<typeof rpcContract>();
  const [location, setLocation] = useState("");
  const parsedLocation = parseLocation(location);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<LineAuthor>();
  const [selectedLine, setSelectedLine] = useState(1);
  const selectedCommit = result?.lineCommits[selectedLine - 1];
  const selectedCredit =
    result && selectedCommit ? result.credits[selectedCommit] : undefined;
  const [log, setLog] = useState<OperationLog | null>(null);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (!parsedLocation) {
      setError(
        "Enter a file and line, such as src/Button.tsx:42. Use a line number from 1 to 20,000.",
      );
      return;
    }
    setPending(true);
    setError(undefined);
    setResult(undefined);
    setLog(null);
    try {
      const author = await rpc.call("line_author", {
        threadId,
        ...parsedLocation,
      });
      if (active.current) {
        setResult(author);
        setSelectedLine(author.line);
      }
    } catch (cause) {
      if (active.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (active.current) {
        setPending(false);
        rpc.call("operation_log", { threadId }).then(
          (value) => {
            if (active.current) setLog(value);
          },
          (cause) => {
            if (active.current)
              setError(`Could not read the log: ${String(cause)}`);
          },
        );
      }
    }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle><HoverHint content="Find who last changed a line using local Git history, without AI.">Find line author</HoverHint></DialogTitle>
        <DialogDescription className="sr-only">
          Find who last changed a line. Uses local Git history, without AI.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <div className="block text-sm">
<HoverHint content="Enter path/to/file.ts:42, relative to this worktree. Use a line number from 1 to 20,000; the file must be in Git history."><label htmlFor={locationId}>File and line</label></HoverHint>

          <input id={locationId} aria-label="File and line"
            required
            autoFocus
            disabled={pending}
            className="mt-1 w-full rounded border border-input bg-background px-3 py-2 font-mono"
            placeholder="src/components/Button.tsx:42"
            value={location}
            onChange={(event) => {
              setLocation(event.target.value);
              setResult(undefined);
              setError(undefined);
            }}
          />
        </div>
        {error && (
          <p
            role="alert"
            className="whitespace-pre-wrap text-sm text-destructive"
          >
            {error}
          </p>
        )}
        {result && selectedCredit && (
          <section aria-label="Line author" className="space-y-3">
            <div
              className="rounded border border-border p-3 text-sm space-y-1 h-48 overflow-auto"
              aria-live="polite"
            >
              <p className="font-medium">{selectedCredit.author}</p>
              {selectedCredit.email && (
                <p className="text-muted-foreground">{selectedCredit.email}</p>
              )}
              {selectedCredit.date && (
                <p>
                  <time dateTime={selectedCredit.date}>
                    {new Date(selectedCredit.date).toLocaleString("en-US")}
                  </time>
                </p>
              )}
              {selectedCredit.commit && (
                <p className="break-all font-mono text-xs">
                  {selectedCredit.commit}
                </p>
              )}
              <p>{selectedCredit.summary}</p>
              <p className="font-mono text-xs text-muted-foreground">
                {result.path}:{selectedLine}
              </p>
            </div>
            <h3 className="text-sm font-medium"><HoverHint content="Hover or click a line to see its author above. With the code focused, use the arrow keys to select adjacent lines.">Source code</HoverHint></h3>
            <BlameCode
              result={result}
              line={selectedLine}
              onLineChange={setSelectedLine}
            />
          </section>
        )}
        {log && (
          <details className="rounded border border-border p-3 text-xs">
            <summary><HoverHint content="Git commands, their output, and the result of this search.">Operation log</HoverHint></summary>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">
              {log.entries.join("\n\n")}

              {log.result}
            </pre>
          </details>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button type="submit" disabled={pending || !parsedLocation}>
            {pending ? "Finding author…" : "Find author"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
