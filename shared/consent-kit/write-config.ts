/** What a write tool declares, and the registrar that takes the declaration. */

import type { McpListResult, ZodObjectSchema } from "@nimbus-dev/sdk/connector-kit";

export type WriteToolConfig<T> = {
  /** Action type this tool performs, e.g. "repo.branch.delete". Machine-readable, not prose. */
  readonly mutates: string;
  /** False when the mutation cannot be undone — which is when pre-state capture is mandatory. */
  readonly recoverable: boolean;
  /** Required when `recoverable` is false. Runs BEFORE the mutation; result is audited verbatim. */
  readonly capturePreState?: (args: T) => Promise<Record<string, unknown>>;
  /** The scope target this invocation would touch, checked against the allow-list. */
  readonly scopeTargetOf: (args: T) => { kind: string; value: string };
  /**
   * For a write that touches SEVERAL targets: every one of them, each checked against the
   * allow-list, and the write is refused unless all are in scope (an empty list is refused too).
   * When set, scope is checked against these and not `scopeTargetOf`, which then only names the
   * call in the audit log. A mail send is the case: `to`, `cc` and `bcc` each name recipients,
   * and checking `to` alone let one in-scope recipient carry any number of others.
   */
  readonly scopeTargetsOf?: (args: T) => ReadonlyArray<{ kind: string; value: string }>;
  /**
   * A refusal no consent can lift (an input the tool will reject, a tool that is refused outright),
   * as its message, or `undefined` to proceed. Standalone only, and checked FIRST, before scope,
   * budget and prompt: asking a human to approve a call that is certain to fail trains them to
   * click through. It does NOT replace the handler's own check: in gateway mode the raw handler is
   * registered and this is never called, so the handler must refuse the same input itself.
   */
  readonly refuseBefore?: (args: T) => string | undefined;
  /**
   * What the write would do, shown under the parameters in the approval prompt, for a call whose
   * parameters only name the change. Standalone only, read-only, and run after every refusal no
   * consent can lift. When it throws, nothing is asked and the write is refused.
   */
  readonly summarize?: (args: T) => Promise<Record<string, unknown>>;
  /**
   * The approval is for what `summarize` showed: it runs again right before the write, and the
   * write is refused when the answer differs. For a write that replaces what the prompt lists.
   */
  readonly approvesSummary?: true;
};

/**
 * What a standalone client is told about a write tool. It is never read-only. One that cannot be
 * undone is also marked destructive; for one that can, nothing is claimed either way, since
 * "can be undone" is not the "only adds" that `destructiveHint: false` would promise.
 */
export function writeAnnotations(cfg: { readonly recoverable: boolean }): {
  readonly readOnlyHint: false;
  readonly destructiveHint?: true;
} {
  return cfg.recoverable ? { readOnlyHint: false } : { readOnlyHint: false, destructiveHint: true };
}

/** What a client is told about a prepare tool: it changes no target, but may leave a plan behind. */
export const PREPARE_ANNOTATIONS = { readOnlyHint: false } as const;

export type WriteToolRegistrar = <T>(
  name: string,
  cfg: WriteToolConfig<T>,
  description: string,
  schema: ZodObjectSchema<T>,
  handler: (args: T) => Promise<McpListResult>,
) => void;
