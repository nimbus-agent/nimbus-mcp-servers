/** Running kubectl against the configured kubeconfig and context. */

import { cliArg } from "../../../../shared/cli-json-kit.ts";
import { withPrivateKubeconfig } from "../../../../shared/private-kubeconfig.ts";
import { runCliCode, runCliJsonThrowing } from "../../../../shared/run-cli-json.ts";

/** `kubectl --context <ctx>`: every call names its context, none relies on the kubeconfig's current one. */
export function kubectlBase(context: string): string[] {
  return ["kubectl", "--context", context];
}

export const CONTEXT_MISMATCH = "context does not match the configured context";

/**
 * The context every call of this process works against: `KUBE_CONTEXT` if the owner set it, else
 * what `kubectl config current-context` prints for the call's private kubeconfig (never a
 * hand-parse of the file). Fails closed: a kubectl error, no output, or a value that is not a plain
 * argument is an error, so no call ever falls back to some other context.
 */
async function effectiveContext(kube: { readonly KUBECONFIG: string }): Promise<string> {
  let ctx = process.env["KUBE_CONTEXT"]?.trim();
  if (ctx === undefined || ctx === "") {
    const r = await runCliCode(["kubectl", "config", "current-context"], kube);
    if (r.code !== 0) {
      throw new Error(`could not determine the kubectl context: kubectl exited ${String(r.code)}`);
    }
    ctx = r.stdout.trim();
    if (ctx === "") {
      throw new Error("could not determine the kubectl context: kubectl printed none");
    }
  }
  if (!cliArg.safeParse(ctx).success) {
    throw new Error("the configured kubectl context is not a plain value");
  }
  return ctx;
}

/**
 * Run `body` on a private kubeconfig copy (shared/private-kubeconfig.ts: one tool call, one copy, so
 * a call can neither change the owner's file nor race another) with the effective context. A
 * `given` context that is not that context throws before `body` runs.
 */
export function withKube<T>(
  given: string | undefined,
  body: (kube: { readonly KUBECONFIG: string }, context: string) => Promise<T>,
): Promise<T> {
  return withPrivateKubeconfig({ source: process.env["KUBECONFIG"] ?? "" }, async (kube) => {
    const context = await effectiveContext(kube);
    if (given !== undefined && given !== context) throw new Error(CONTEXT_MISMATCH);
    return body(kube, context);
  });
}

export function kubectlJson(rest: string[], given: string | undefined): Promise<unknown> {
  return withKube(given, (env, context) =>
    runCliJsonThrowing([...kubectlBase(context), ...rest, "-o", "json"], env),
  );
}
