import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { branchPattern } from "./git";
export const branchSchema = z.string().regex(branchPattern);
const threadInput = z.object({ threadId: z.string().min(1) }).strict();
export const conflictSchema = z.object({
  kind: z.literal("conflict"),
  branch: z.string(),
  base: z.string(),
  files: z.array(z.string()),
  diff: z.string(),
  shown: z.number(),
  total: z.number(),
  resolverThreadId: z.string().nullable(),
});
export type Conflict = z.infer<typeof conflictSchema>;
const stateSchema = z.object({
  threadId: z.string(),
  environmentId: z.string().nullable(),
  /** False when the thread has no Git worktree at all, so no button applies. */
  applicable: z.boolean(),
  available: z.boolean(),
  reason: z.string().nullable(),
  branch: z.string(),
  projectBranch: z.string(),
  base: z.string(),
  forceReason: z.string().nullable(),
  /** Why every action except the line author is off, when origin is missing. */
  originReason: z.string().nullable(),
});
export const statesSchema = z.array(stateSchema);
export type SyncState = z.infer<typeof stateSchema>;
export const pushSchema = z.object({
  token: z.string(),
  branch: z.string(),
  count: z.number(),
  behind: z.number(),
  isNew: z.boolean(),
  force: z.boolean(),
  readyAt: z.number(),
});
export type PushPreview = z.infer<typeof pushSchema>;
export const operationLogSchema = z.object({
  title: z.string(),
  status: z.enum(["running", "success", "conflict", "error"]),
  entries: z.array(z.string().max(4000)).max(100),
  result: z.string().max(4000),
  truncated: z.boolean(),
});
export type OperationLog = z.infer<typeof operationLogSchema>;
const lineCreditSchema = z.object({
  author: z.string(),
  email: z.string(),
  date: z.string().nullable(),
  commit: z.string().nullable(),
  summary: z.string(),
  uncommitted: z.boolean(),
});
export const lineAuthorSchema = lineCreditSchema.extend({
  path: z.string(),
  line: z.number().int().positive(),
  content: z.string().max(256 * 1024),
  credits: z.record(z.string(), lineCreditSchema),
  lineCommits: z
    .array(z.string().regex(/^[a-f0-9]{40,64}$/u))
    .min(1)
    .max(20000),
});
export type LineAuthor = z.infer<typeof lineAuthorSchema>;
export const rpcContract = defineRpcContract({
  line_author: {
    input: threadInput.extend({
      path: z.string().trim().min(1).max(4096),
      line: z.number().int().min(1).max(20000),
    }),
    output: lineAuthorSchema,
  },
  operation_log: { input: threadInput, output: operationLogSchema.nullable() },
  states: {
    input: z.object({ threadIds: z.array(z.string()).max(20) }).strict(),
    output: statesSchema,
  },
  branches: {
    input: threadInput.extend({ query: z.string().max(200) }),
    output: z.object({ branches: z.array(z.string()), truncated: z.boolean() }),
  },
  project_config: {
    input: threadInput.extend({ branch: branchSchema }),
    output: z.object({ ok: z.boolean() }),
  },
  project_update: {
    input: threadInput,
    output: z.object({ path: z.string() }),
  },
  branch_update: {
    input: threadInput.extend({ base: branchSchema }),
    output: z.discriminatedUnion("kind", [
      conflictSchema,
      z.object({ kind: z.literal("merged"), count: z.number() }),
    ]),
  },
  conflict_current: { input: threadInput, output: conflictSchema.nullable() },
  merge_abort: { input: threadInput, output: z.object({ ok: z.boolean() }) },
  resolve_start: {
    input: threadInput,
    output: z.object({ threadId: z.string() }),
  },
  push_prepare: {
    input: threadInput.extend({ force: z.boolean() }),
    output: pushSchema,
  },
  push_confirm: {
    input: threadInput.extend({ token: z.string() }),
    output: z.object({ ok: z.boolean() }),
  },
});
