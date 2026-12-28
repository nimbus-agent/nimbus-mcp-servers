/**
 * The contract every extracted connector tool surface must satisfy.
 *
 * These are properties, not examples: they are asserted against every connector
 * that exposes a `register<Name>Tools(reg)` entry, discovered from the tree
 * rather than listed, so a connector added tomorrow is covered the day it lands
 * and cannot quietly opt out.
 *
 * The two that matter most are security properties that no per-connector test
 * was checking:
 *
 *   - a tool whose credential is missing must REFUSE BEFORE it sends anything.
 *     A connector that fetches first and authenticates second leaks the request
 *     (and the fact of it) to the upstream API on every misconfigured install.
 *   - every request a tool makes must be https and must carry a credential.
 *     A tool that drops the auth header on one code path is an anonymous
 *     request against a private API, which fails in a confusing way at best.
 *
 * Neither is expressible as a per-connector example without writing it ~250
 * times, which is exactly why they were not being checked.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import {
  CREDENTIAL_VALUE,
  clearEnv,
  missingEnvVars,
  satisfyEnv,
  searchable,
} from "./connector-tool-contract/credentials.ts";
import { CLI_BACKED, CLI_HTTPS, KEYLESS, NOT_HTTP } from "./connector-tool-contract/exceptions.ts";
import {
  argsFor,
  capture,
  ROOT,
  surfaces,
  withRegistrationEnv,
} from "./connector-tool-contract/surfaces.ts";
import { byToolName, stubFetch, stubSpawn, withEnv } from "./connector-tool-harness.ts";
import { connectorVariables } from "./test-environment.ts";
import type { ParsableSchema } from "./tool-arg-fixture.ts";

const NAMED_VARIABLES = connectorVariables(ROOT);

/** The body a failing upstream answers with, so an error can be traced to it. */
const UPSTREAM_BODY = "upstream is down";

describe("connector tool surfaces", () => {
  // Gateway mode is the shape these assertions are about: the connector registers
  // its whole surface and the gateway executor is the consent gate, so the write
  // tools are present to assert on. Reset on both sides — bun runs every test
  // file in ONE process, and the mode is process-global.
  beforeAll(() => {
    resetConnectorModeForTests();
    setConnectorMode("gateway");
  });
  afterAll(() => {
    resetConnectorModeForTests();
  });

  it("discovers the extracted connectors", () => {
    // A guard against the trap this repo has already been bitten by: a green
    // run that examined nothing. If discovery breaks, this fails rather than
    // reporting a vacuous pass for every property below.
    expect(surfaces.length).toBeGreaterThan(40);
  });

  for (const surface of surfaces) {
    describe(surface.id, () => {
      it("registers at least one tool, each named `<connector>_<verb>`", () => {
        const names = capture(surface).names();
        expect(names.length).toBeGreaterThan(0);
        for (const name of names) {
          expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
        }
      });

      const declared = surface.declaredNames;
      if (declared !== undefined) {
        it("registers exactly the tools its *_TOOL_NAMES export declares", () => {
          expect(capture(surface).names()).toEqual([...declared].sort(byToolName));
        });
      }

      it("gives every tool a description distinct from its name", () => {
        // Deliberately not a length floor. The first attempt required 30
        // characters and then 15, and each threshold failed on descriptions
        // that are genuinely fine — datadog's "List monitors.",
        // bigeye's "Acknowledge a Bigeye issue." A test that fails on correct
        // code to enforce an unwritten style rule is worse than no test. What
        // is actually a defect is an EMPTY description, or one that just echoes
        // the tool name and so tells a model nothing it does not already have.
        const tools = capture(surface);
        for (const name of tools.names()) {
          const description = tools.get(name).description.trim();
          expect({ name, ok: description !== "" && description !== name }).toEqual({
            name,
            ok: true,
          });
        }
      });

      it("can be called with arguments its own schema accepts", () => {
        // This is what makes every assertion below non-vacuous: they all drive
        // the tools through `argsFor`, so if it could not produce valid
        // arguments the calls would fail on validation and never reach the
        // behaviour under test.
        const tools = capture(surface);
        for (const name of tools.names()) {
          const schema = tools.get(name).schema as ParsableSchema;
          const args = argsFor(surface, tools, name) ?? {};
          expect({ name, accepted: args !== undefined && schema.safeParse(args).success }).toEqual({
            name,
            accepted: true,
          });
        }
      });

      const cliBinaries = CLI_BACKED.get(surface.id);
      const skip =
        NOT_HTTP.get(surface.id) ??
        (cliBinaries === undefined ? undefined : `CLI-backed (${cliBinaries.join(", ")})`);
      const describeHttp = skip === undefined ? describe : describe.skip;

      if (cliBinaries !== undefined) {
        describe("cli contract", () => {
          it(`invokes only ${cliBinaries.join(" / ")}`, async () => {
            const tools = capture(surface);
            const https = CLI_HTTPS.get(surface.id);
            for (const name of https?.tools ?? []) {
              expect({ name, registered: tools.names().includes(name) }).toEqual({
                name,
                registered: true,
              });
            }
            for (const name of tools.names()) {
              const args = argsFor(surface, tools, name) ?? {};
              const assigned = new Set<string>();
              const spawn = stubSpawn({ stdout: https?.stdout ?? "{}" });
              const http = stubFetch({ body: "{}" });
              try {
                await withEnv(https?.env ?? {}, () =>
                  satisfyEnv(() => tools.call(name, args), assigned),
                );
                if (https?.tools.includes(name) === true) {
                  expect({ name, requested: http.calls.length > 0 }).toEqual({
                    name,
                    requested: true,
                  });
                }
                for (const call of spawn.calls) {
                  expect({
                    name,
                    binary: call.command[0],
                    allowed: cliBinaries.includes(call.command[0] ?? ""),
                  }).toEqual({ name, binary: call.command[0], allowed: true });
                }
                // A CLI-backed connector may also speak HTTP: bigquery mints a
                // token with `gcloud auth print-access-token` and then calls the
                // BigQuery REST API with it. That second path still has to be
                // https — it carries the minted token.
                for (const call of http.calls) {
                  expect({ name, scheme: call.url.slice(0, 8) }).toEqual({
                    name,
                    scheme: "https://",
                  });
                }
              } finally {
                http.restore();
                spawn.restore();
                clearEnv(assigned);
              }
            }
          });

          it("reports a failing CLI rather than returning a success envelope", async () => {
            const tools = capture(surface);
            for (const name of tools.names()) {
              const args = argsFor(surface, tools, name) ?? {};
              const assigned = new Set<string>();
              const ok = stubSpawn({ stdout: "{}" });
              // A CLI-backed connector may also speak HTTP (bigquery mints a token with gcloud and
              // then calls the REST API). With the CLI stubbed to succeed, that second call went to
              // the real network: on a runner with no egress it hung until the test timed out, and
              // the timeout left the spawn stub installed for every test after it.
              const http = stubFetch({ body: "{}" });
              try {
                await satisfyEnv(() => tools.call(name, args), assigned);
                ok.restore();
                const failing = stubSpawn({ exitCode: 2, stderr: UPSTREAM_BODY });
                try {
                  const outcome = await tools.call(name, args).then(
                    (r) => JSON.stringify(r),
                    (e: unknown) => (e as Error).message,
                  );
                  if (failing.calls.length > 0) {
                    expect({ name, mentionsFailure: outcome.includes(UPSTREAM_BODY) }).toEqual({
                      name,
                      mentionsFailure: true,
                    });
                  }
                } finally {
                  failing.restore();
                }
              } finally {
                http.restore();
                ok.restore();
                clearEnv(assigned);
              }
            }
          });
        });
      }

      describeHttp(`http contract${skip === undefined ? "" : ` (skipped: ${skip})`}`, () => {
        it("demands a credential from the environment", async () => {
          const tools = capture(surface);
          const assigned = new Set<string>();
          const stub = stubFetch({ body: "{}" });
          try {
            for (const name of tools.names()) {
              const args = argsFor(surface, tools, name) ?? {};
              await satisfyEnv(() => tools.call(name, args), assigned);
            }
            const credentials = [...assigned].filter((v) => process.env[v] === CREDENTIAL_VALUE);
            // Every variable a tool asks for has to be one the test preload removes, or a developer
            // who has it set would answer for the connector.
            expect([...assigned].filter((v) => !NAMED_VARIABLES.has(v))).toEqual([]);
            const keyless = KEYLESS.get(surface.id);
            expect({
              connector: surface.id,
              demandsCredential: credentials.length > 0 || keyless !== undefined,
            }).toEqual({ connector: surface.id, demandsCredential: true });
          } finally {
            stub.restore();
            clearEnv(assigned);
          }
        });

        it("refuses before sending anything when a credential is missing", async () => {
          const tools = capture(surface);
          const assigned = new Set<string>();
          for (const name of tools.names()) {
            const args = argsFor(surface, tools, name) ?? {};
            const stub = stubFetch({ body: "{}" });
            try {
              // Discover this tool's variables, then clear them and re-run: the
              // tool must refuse by name, and must not have touched the network.
              await satisfyEnv(() => tools.call(name, args), assigned);
              clearEnv(assigned);
              const before = stub.calls.length;
              const err = await tools.call(name, args).then(
                () => undefined,
                (e: unknown) => e as Error,
              );
              if (assigned.size > 0) {
                expect({
                  name,
                  namesTheMissingVariable: missingEnvVars(err?.message ?? "").length > 0,
                }).toEqual({ name, namesTheMissingVariable: true });
                expect({ name, requests: stub.calls.length - before }).toEqual({
                  name,
                  requests: 0,
                });
              }
            } finally {
              stub.restore();
              clearEnv(assigned);
              assigned.clear();
            }
          }
        });

        it("sends every request over https", async () => {
          const tools = capture(surface);
          for (const name of tools.names()) {
            const args = argsFor(surface, tools, name) ?? {};
            const assigned = new Set<string>();
            const stub = stubFetch({ body: "{}" });
            try {
              await satisfyEnv(() => tools.call(name, args), assigned);
              for (const call of stub.calls) {
                expect({ name, scheme: call.url.slice(0, 8) }).toEqual({
                  name,
                  scheme: "https://",
                });
              }
            } finally {
              stub.restore();
              clearEnv(assigned);
            }
          }
        });

        it("carries the credential it demanded into the request it makes", async () => {
          const tools = capture(surface);
          for (const name of tools.names()) {
            const args = argsFor(surface, tools, name) ?? {};
            const assigned = new Set<string>();
            const stub = stubFetch({ body: "{}" });
            try {
              await satisfyEnv(() => tools.call(name, args), assigned);
              const credentials = [...assigned].filter((v) => process.env[v] === CREDENTIAL_VALUE);
              // Every variable a tool asks for has to be one the test preload removes, or a developer
              // who has it set would answer for the connector.
              expect([...assigned].filter((v) => !NAMED_VARIABLES.has(v))).toEqual([]);
              // A connector with no credential variable at all is keyless by
              // design (self-hosted Prefect Server is the one in the tree);
              // there is nothing to carry, so there is nothing to assert.
              if (credentials.length === 0 || stub.calls.length === 0) {
                continue;
              }
              const carried = stub.calls.some((call) =>
                searchable(call).some((part) => part.includes(CREDENTIAL_VALUE)),
              );
              expect({ name, demanded: credentials, carried }).toEqual({
                name,
                demanded: credentials,
                carried: true,
              });
            } finally {
              stub.restore();
              clearEnv(assigned);
            }
          }
        });

        it("fails loudly, quoting the upstream, when the API rejects the call", async () => {
          const tools = capture(surface);
          for (const name of tools.names()) {
            const args = argsFor(surface, tools, name) ?? {};
            const assigned = new Set<string>();
            const ok = stubFetch({ body: "{}" });
            try {
              // Learn the variables against a 200 first, so the failure below is
              // the API refusing rather than the connector refusing.
              await satisfyEnv(() => tools.call(name, args), assigned);
              ok.restore();
              const failing = stubFetch({ status: 503, body: UPSTREAM_BODY });
              try {
                const err = await tools.call(name, args).then(
                  () => undefined,
                  (e: unknown) => e as Error,
                );
                if (failing.calls.length > 0) {
                  // Deliberately not "the message contains 503". Slack and Teams
                  // answer 200 with `{ ok: false, error: … }` — an HTTP status is
                  // not where their failures live — so they quote the upstream
                  // body instead. Both are correct; what would be a defect is a
                  // tool that swallows the failure and returns a success
                  // envelope, or that rejects with nothing the caller can act on.
                  expect({
                    name,
                    rejected: err !== undefined,
                    quotesUpstream:
                      err?.message.includes("503") === true ||
                      err?.message.includes(UPSTREAM_BODY) === true,
                  }).toEqual({ name, rejected: true, quotesUpstream: true });
                }
              } finally {
                failing.restore();
              }
            } finally {
              ok.restore();
              clearEnv(assigned);
            }
          }
        });
      });
    });
  }
});

describe("the environment a connector registers under", () => {
  it("gives back the value a variable already had, also when registering throws", async () => {
    await withEnv({ GOOGLE_OAUTH_SCOPES: "the-developers-own" }, async () => {
      const seen = withRegistrationEnv("gmail", () => process.env["GOOGLE_OAUTH_SCOPES"]);
      expect(seen).toBe("https://www.googleapis.com/auth/gmail.modify");
      expect(process.env["GOOGLE_OAUTH_SCOPES"]).toBe("the-developers-own");
      expect(() =>
        withRegistrationEnv("gmail", () => {
          throw new Error("registration failed");
        }),
      ).toThrow("registration failed");
      expect(process.env["GOOGLE_OAUTH_SCOPES"]).toBe("the-developers-own");
    });
  });
});
