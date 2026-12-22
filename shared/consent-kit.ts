/**
 * consent-kit — the one way a connector registers a tool that changes something, or that prepares
 * such a change. The pieces are in `consent-kit/`; the steps of a standalone write, in order, are
 * in `consent-kit/consent-steps.ts`.
 */

export { CONSENT_TTL_MS, MAX_PENDING_CONSENTS } from "./consent-kit/open-prompts.ts";
export {
  createPrepareToolRegistrar,
  type PrepareToolConfig,
  type PrepareToolRegistrar,
} from "./consent-kit/prepare-registrar.ts";
export { clientCanPrompt } from "./consent-kit/question.ts";
export {
  CONSENT_SERVER_CAPABILITIES,
  type ConsentServer,
  type GatewayConsentServer,
  type ToolHandle,
} from "./consent-kit/server.ts";
export type { WriteToolConfig, WriteToolRegistrar } from "./consent-kit/write-config.ts";
export { createWriteToolRegistrar } from "./consent-kit/write-registrar.ts";
