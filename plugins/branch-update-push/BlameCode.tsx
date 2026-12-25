import { useCallback, useEffect, useMemo, useRef } from "react";
import { CodeView, type CodeViewHandle } from "@pierre/diffs/react";
import {
  hasResolvedThemes,
  registerCustomTheme,
  type CodeViewFileItem,
  type CodeViewOptions,
} from "@pierre/diffs";
import {
  experimental_SourceCode as SourceCode,
  experimental_useCodeTheme,
  type PluginCodeThemeData,
} from "@get-bb/plugin-sdk/app";
import type { LineAuthor } from "./contract";

const registeredThemes = new Set<string>();
function registerTheme(theme: PluginCodeThemeData) {
  const name = `branch-update-push:${theme.name}`;
  if (!registeredThemes.has(name) && !hasResolvedThemes([name])) {
    registerCustomTheme(name, async () => ({
      ...theme,
      name,
      colors: { ...theme.colors },
      tokenColors: theme.tokenColors.map((rule) => ({
        ...rule,
        settings: { ...rule.settings },
        scope:
          typeof rule.scope === "string" || rule.scope === undefined
            ? rule.scope
            : [...rule.scope],
      })),
    }));
  }
  registeredThemes.add(name);
  return name;
}

export function BlameCode({
  result,
  line,
  onLineChange,
}: {
  result: LineAuthor;
  line: number;
  onLineChange: (line: number) => void;
}) {
  const codeTheme = experimental_useCodeTheme();
  const theme = useMemo(
    () => (codeTheme.theme ? registerTheme(codeTheme.theme) : undefined),
    [codeTheme.theme],
  );
  const viewer = useRef<CodeViewHandle<undefined>>(null);
  const items = useMemo<CodeViewFileItem[]>(
    () => [
      {
        id: "source",
        type: "file",
        file: { name: result.path, contents: result.content },
      },
    ],
    [result.path, result.content],
  );
  const selectLine = useCallback(
    (nextLine: number) => {
      if (
        !Number.isInteger(nextLine) ||
        nextLine < 1 ||
        nextLine > result.lineCommits.length
      )
        return;
      onLineChange(nextLine);
    },
    [result.lineCommits.length, onLineChange],
  );
  const options = useMemo<CodeViewOptions<undefined>>(
    () => ({
      theme,
      themeType: codeTheme.mode,
      disableFileHeader: true,
      overflow: "scroll",
      lineHoverHighlight: "both",
      enableLineSelection: true,
      onLineEnter: ({ lineNumber }) => selectLine(lineNumber),
      onLineClick: ({ lineNumber }) => selectLine(lineNumber),
    }),
    [theme, codeTheme.mode, selectLine],
  );
  useEffect(() => {
    viewer.current?.scrollTo({
      type: "line",
      id: "source",
      lineNumber: result.line,
      align: "center",
    });
  }, [result, theme]);
  return (
    <div
      role="region"
      aria-label="Code with line authors"
      tabIndex={0}
      className="rounded border border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        const next = Math.max(
          1,
          Math.min(
            result.lineCommits.length,
            line + (event.key === "ArrowUp" ? -1 : 1),
          ),
        );
        selectLine(next);
        viewer.current?.scrollTo({
          type: "line",
          id: "source",
          lineNumber: next,
          align: "nearest",
        });
      }}
    >
      {theme ? (
        <CodeView
          disableWorkerPool
          ref={viewer}
          items={items}
          options={options}
          selectedLines={{ id: "source", range: { start: line, end: line } }}
          className="h-80"
        />
      ) : (
        <SourceCode
          path={result.path}
          content={result.content}
          highlightedLines={{ start: line, end: line }}
          className="max-h-80 overflow-auto"
        />
      )}
    </div>
  );
}
