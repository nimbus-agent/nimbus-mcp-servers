/** What a client must declare to be asked, the question put to a person, and what counts as yes. */

import { inputRequired, type McpJsonObject } from "@nimbus-dev/sdk/mcp-server";

import { showHiddenChars } from "../control-chars.ts";

/**
 * Whether the client behind a request declared that it can show a form to a person. An EMPTY
 * `elicitation` object is how the revisions before 2025-11-25 declared form support.
 */
export function clientCanPrompt(clientCapabilities: McpJsonObject): boolean {
  const elicitation = clientCapabilities["elicitation"];
  if (typeof elicitation !== "object" || elicitation === null || Array.isArray(elicitation)) {
    return false;
  }
  return "form" in elicitation || Object.keys(elicitation).length === 0;
}

/**
 * The question put to the human, through the client.
 *
 * It carries the VERBATIM operation and resolved parameters, never a digest — a digest is a rubber
 * stamp with extra steps, and the human is the entire trust boundary here. `summary` is what the
 * tool adds when its parameters only name the change (a plan file and its hash).
 */
export function consentQuestion(
  mutates: string,
  params: unknown,
  summary?: Record<string, unknown>,
) {
  const effect =
    summary === undefined ? "" : `\n\nWhat it would do:\n${JSON.stringify(summary, null, 2)}`;
  return inputRequired.elicit({
    message: showHiddenChars(
      `Nimbus is about to perform ${mutates} with:\n` +
        `${JSON.stringify(params, null, 2)}${effect}\n\nApprove?`,
    ),
    requestedSchema: {
      type: "object",
      properties: {
        confirm: { type: "boolean", title: "Approve this action", description: mutates },
      },
      required: ["confirm"],
    },
  });
}

/**
 * Whether an answer is consent. `action: "accept"` alone is not — the form's own answer must also
 * be true, so a client that auto-accepts without answering the question does not clear the gate.
 */
export function isConsent(answer: unknown): boolean {
  if (typeof answer !== "object" || answer === null) return false;
  const a = answer as { action?: unknown; content?: unknown };
  if (a.action !== "accept" || typeof a.content !== "object" || a.content === null) return false;
  return (a.content as Record<string, unknown>)["confirm"] === true;
}
