/**
 * connector-tool-harness — the small amount of scaffolding a connector's
 * `tools.ts` test needs, in one place.
 *
 * Every connector registers its tools through a `register<Name>Tools(reg)`
 * function, and every test of one has to do the same three things: capture what
 * that function registered, answer `fetch` without a network, and set an
 * environment variable for the length of one assertion. Written per connector
 * that is ~40 lines of identical `beforeEach` in each of ~90 test files — the
 * exact duplication this repo already pays for elsewhere.
 *
 * It lives in `scripts/` rather than `shared/` on purpose: `scripts/` is repo
 * tooling and is NOT in package.json's `files`, so a harness here cannot be
 * published to consumers, while anything under `shared/` would be.
 */

export {
  type ApprovedWrite,
  approvedStandaloneWrite,
  auditDetail,
} from "./connector-tool-harness/approved-write.ts";
export { captureTools } from "./connector-tool-harness/capture-gateway.ts";
export {
  captureStandaloneTools,
  connectUpstreamClient,
  type StandaloneCapture,
} from "./connector-tool-harness/capture-standalone.ts";
export {
  APPROVE,
  byToolName,
  type CapturedTool,
  CapturedTools,
  type ConnectorRegistrar,
  type ConsentAnswer,
  refusalSaying,
} from "./connector-tool-harness/captured-tools.ts";
export { withEnv } from "./connector-tool-harness/env.ts";
export { caught, errorOf } from "./connector-tool-harness/failures.ts";
export {
  consentFakeServer,
  handlerFor,
  recordingServer,
  type ToolHandler,
} from "./connector-tool-harness/fake-server.ts";
export {
  type FetchStub,
  type RecordedRequest,
  requestLog,
  type StubReply,
  stubFetch,
} from "./connector-tool-harness/fetch-stub.ts";
export { inMode } from "./connector-tool-harness/mode.ts";
export {
  jsonResponse,
  type QueuedCall,
  queuedFetch,
} from "./connector-tool-harness/queued-fetch.ts";
export {
  parseResult,
  payloadOf,
  payloadOrEmpty,
  replyText,
} from "./connector-tool-harness/replies.ts";
export {
  type RecordedSpawn,
  type ScriptedReply,
  type SpawnStub,
  stubSpawn,
  stubSpawnScript,
} from "./connector-tool-harness/spawn-stub.ts";
export {
  bootOverStubbedStdio,
  connectOverStubbedStdio,
  type StubbedStdio,
} from "./connector-tool-harness/stdio-stub.ts";
