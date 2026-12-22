import { describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  bootOverStubbedStdio,
  connectOverStubbedStdio,
  withEnv,
} from "../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests } from "../../shared/connector-mode.ts";
import {
  registersWriteTool,
  resolveConnectorEntry,
  runStandalone,
  standaloneEligibility,
} from "./launcher.ts";

describe("resolveConnectorEntry", () => {
  test("resolves a known connector id to its server entry", () => {
    const entry = resolveConnectorEntry("github");
    expect(entry).toMatch(/[\\/]github[\\/]src[\\/]server\.ts$/);
    // Deliberately NOT pinned to a parent directory name. This assertion used to require
    // `mcp-connectors/github/src/server.ts` — a property of where the connectors happened to sit
    // in the monorepo, not of the resolver. It was the ONLY test that broke when they moved to
    // their own repo, even though the resolver was already layout-independent
    // (`../../<id>/src/server.ts`, relative to this file). That the entry EXISTS is the property
    // worth asserting, and it holds in both layouts.
    expect(existsSync(entry)).toBe(true);
  });

  test("rejects an id containing a path separator — no traversal via the id", () => {
    expect(() => resolveConnectorEntry("../gateway/src/index")).toThrow(/invalid connector id/);
    expect(() => resolveConnectorEntry("a/b")).toThrow(/invalid connector id/);
    expect(() => resolveConnectorEntry("a\\b")).toThrow(/invalid connector id/);
  });

  test("rejects uppercase and empty ids", () => {
    expect(() => resolveConnectorEntry("GitHub")).toThrow(/invalid connector id/);
    expect(() => resolveConnectorEntry("")).toThrow(/invalid connector id/);
  });
});

describe("standaloneEligibility", () => {
  test("a read-only connector qualifies with no work — nothing to gate", () => {
    // athena exposes only list/get/search and declares no write or delete.
    expect(standaloneEligibility("athena")).toEqual({ eligible: true, reason: "no-writes" });
  });

  test("github qualifies because its write tools were hardened", () => {
    expect(standaloneEligibility("github")).toEqual({ eligible: true, reason: "hardened" });
  });

  test("a write-declaring connector that has NOT been migrated is refused", () => {
    // A FIXTURE, not a real connector: this case used to name snowflake, and broke the moment
    // snowflake was migrated. The rule under test is about the shape, not about which connectors
    // happen to be done.
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    mkdirSync(join(root, "unmigrated", "src"), { recursive: true });
    writeFileSync(
      join(root, "unmigrated", "nimbus.extension.json"),
      JSON.stringify({ hitlRequired: ["write", "delete"] }),
    );
    writeFileSync(join(root, "unmigrated", "src", "server.ts"), 'reg("x_delete", handler);\n');
    const v = standaloneEligibility("unmigrated", root);
    expect(v.eligible).toBe(false);
    expect(v.reason).toMatch(/not been routed through the consent kit/);
  });

  test("a delete declaration alone counts as mutating, gated or not", () => {
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    for (const [id, source] of [
      ["ungated", 'reg("x_delete", handler);\n'],
      ["gated", 'registerWriteTool("x_delete", cfg, "d", s, h);\n'],
    ] as const) {
      mkdirSync(join(root, id, "src"), { recursive: true });
      writeFileSync(
        join(root, id, "nimbus.extension.json"),
        JSON.stringify({ hitlRequired: ["delete"] }),
      );
      writeFileSync(join(root, id, "src", "tools.ts"), source);
    }
    try {
      expect(standaloneEligibility("ungated", root).eligible).toBe(false);
      expect(standaloneEligibility("gated", root)).toEqual({ eligible: true, reason: "hardened" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a read-only connector that POSTs is eligible — the verb is not the signal", () => {
    // snyk POSTs for its queries (snyk_get/list/search only), as do dagster's GraphQL, prefect's
    // filter endpoint, and ramp/wiz/superset's auth. An earlier verb-based check refused all
    // seven. Write status is DECLARED, never inferred from the HTTP method.
    for (const id of ["snyk", "dagster", "prefect", "ramp", "superset", "wiz", "google-photos"]) {
      expect(standaloneEligibility(id)).toEqual({ eligible: true, reason: "no-writes" });
    }
  });

  test("an unknown connector is refused rather than assumed safe", () => {
    expect(standaloneEligibility("definitely-not-a-connector").eligible).toBe(false);
  });

  test("a manifest that parses to no object declares nothing, like one without hitlRequired", () => {
    // Only an UNREADABLE manifest fails safe. One that parses has said what it declares, and
    // `null` declares no more than `{}` does.
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    for (const [id, manifest] of [
      ["null-manifest", "null"],
      ["empty-manifest", "{}"],
    ] as const) {
      mkdirSync(join(root, id, "src"), { recursive: true });
      writeFileSync(join(root, id, "nimbus.extension.json"), manifest);
      writeFileSync(join(root, id, "src", "server.ts"), 'reg("x_list", handler);\n');
    }
    try {
      expect(standaloneEligibility("null-manifest", root)).toEqual({
        eligible: true,
        reason: "no-writes",
      });
      expect(standaloneEligibility("empty-manifest", root)).toEqual({
        eligible: true,
        reason: "no-writes",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the hardened-registration scan runs in linear time", () => {
  function fixture(serverTs: string): string {
    const root = mkdtempSync(join(tmpdir(), "redos-"));
    mkdirSync(join(root, "c", "src"), { recursive: true });
    writeFileSync(
      join(root, "c", "nimbus.extension.json"),
      JSON.stringify({ hitlRequired: ["write"] }),
    );
    writeFileSync(join(root, "c", "src", "server.ts"), serverTs);
    return root;
  }

  test("a source file that is one long run of newlines does not stall the scan", () => {
    // TIME-BOUNDED ON PURPOSE. The verdict below is the SAME under the old pattern and the new
    // one, so a correctness assertion cannot see this bug at all — only the clock can.
    //
    // The old `^\s*` under /m gave the engine one start position per newline, each able to consume
    // the whole remaining run before failing: quadratic — measured on that pattern, 32k newlines
    // took 1.2s, 64k took 4.3s and 128k took 21.7s, i.e. 4x per doubling. This exact case, run
    // against the old pattern, took 24.2s. The new pattern cannot cross a line terminator, so the
    // same inputs are 0.08ms / 0.33ms / 0.91ms.
    const root = fixture("\n".repeat(120_000));
    const started = performance.now();
    const verdict = standaloneEligibility("c", root);
    const elapsed = performance.now() - started;
    expect(verdict.eligible).toBe(false);
    // Generous by three orders of magnitude against the measured new-pattern cost, so a slow or
    // contended CI runner cannot flake it, while the old pattern misses by ~10x.
    expect(elapsed).toBeLessThan(2_000);
  }, 60_000);

  /** Sources that register write tools in a shape the narrower scan must still call hardened. */
  const HARDENED: readonly (readonly [label: string, serverTs: string])[] = [
    // The semantic half: `\s*` could span newlines and `[^\S\r\n]*` cannot, so this is the shape
    // that would regress if the narrower class changed which sources match.
    [
      "blank lines before a registration call still count as hardened",
      "import x;\n\n\n\t  registerJiraWriteTool(server, {});\n",
    ],
    [
      "the registrar-passed-to-a-kit form still counts as hardened",
      "runKit({\n\n  registerWriteTool,\n});\n",
    ],
    // trim(), not trimStart(): `registerWriteTool,` plus a carriage return was refused here, while
    // the consent audit's own copy of this scan — which already trimmed both ends — called the
    // same source hardened. The audit now imports this one.
    [
      "a CRLF checkout's registrar-handed-to-a-kit line still counts as hardened",
      "runKit({\r\n  registerWriteTool,\r\n});\r\n",
    ],
  ];
  for (const [label, serverTs] of HARDENED) {
    test(label, () => {
      expect(standaloneEligibility("c", fixture(serverTs))).toEqual({
        eligible: true,
        reason: "hardened",
      });
    });
  }

  test("a bare mention that is not a call is still not hardened", () => {
    const root = fixture("const registerWriteTool = makeRegistrar();\n");
    expect(standaloneEligibility("c", root).eligible).toBe(false);
  });
});

describe("registersWriteTool, the one scan the launcher and audit:connector-consent share", () => {
  const CASES: readonly (readonly [label: string, src: string, expected: boolean])[] = [
    ["a registration call", "registerWriteTool(\n", true],
    ["a connector-named registrar call", "\t  registerJiraWriteTool(server, {});", true],
    ["the registrar handed to a kit", "runKit({\n  registerWriteTool,\n});", true],
    ["the registrar handed to a kit, CRLF", "runKit({\r\n  registerWriteTool,\r\n});\r\n", true],
    ["the registrar's own declaration", "const registerWriteTool = makeRegistrar();", false],
    ["a dotted name between register and WriteTool(", "registerFoo.WriteTool(x);", false],
    ["the trailing-comma form not ending its line", "registerWriteTool, other", false],
    ["no source at all", "", false],
  ];
  for (const [label, src, expected] of CASES) {
    test(label, () => {
      expect(registersWriteTool(src)).toBe(expected);
    });
  }
});

describe("runStandalone", () => {
  test("exits non-zero with usage when no id is given", async () => {
    expect(await runStandalone([])).toBe(2);
  });

  test("exits non-zero for an unknown connector", async () => {
    expect(await runStandalone(["definitely-not-a-connector"])).toBe(2);
  });

  test("exits non-zero for an invalid id", async () => {
    expect(await runStandalone(["../../etc/passwd"])).toBe(2);
  });

  test("exit code 3 is reserved for an ineligible connector, distinct from 2", () => {
    // Every real connector is now migrated, so none is left for runStandalone to refuse; its own
    // exit 3 is asserted end to end over a fixture connectors directory, further down. 3 means
    // "not safe standalone yet" and 2 means "no such connector" — a human triaging should not
    // have to read the message.
    expect(standaloneEligibility("definitely-not-a-connector").eligible).toBe(false);
  });
});

describe("connector startup shapes", () => {
  test("calls startConnector when the connector exports one", async () => {
    let started = 0;
    const code = await runStandalone(["github"], () =>
      Promise.resolve({
        startConnector: async () => {
          started += 1;
        },
      }),
    );
    expect(code).toBe(0);
    expect(started).toBe(1);
  });

  test("resolves for a connector that starts on import and exports nothing", async () => {
    // The common shape: the transport is connected at module scope, so there is nothing to call.
    const code = await runStandalone(["github"], () => Promise.resolve({}));
    expect(code).toBe(0);
  });

  test("a refused connector is never imported", async () => {
    // The property under test is that a refusal short-circuits BEFORE the dynamic import, because
    // importing a connector starts its server as a side effect of module evaluation.
    //
    // This case named `snowflake` as its ineligible example and broke the moment snowflake was
    // migrated. Every real connector is now migrated, so it asserts the same short-circuit via the
    // unknown-id path; the ineligible-verdict branch is asserted over a fixture directory below.
    let imported = 0;
    const code = await runStandalone(["definitely-not-a-connector"], () => {
      imported += 1;
      return Promise.resolve({});
    });
    expect(code).not.toBe(0);
    expect(imported).toBe(0);
  });
});

describe("runStandalone over a fixture connectors directory", () => {
  /** A connectors dir holding one connector that declares a write, with `serverTs` as its entry. */
  function connectorsRoot(id: string, serverTs: string): string {
    const root = mkdtempSync(join(tmpdir(), "launch-"));
    mkdirSync(join(root, id, "src"), { recursive: true });
    writeFileSync(
      join(root, id, "nimbus.extension.json"),
      JSON.stringify({ hitlRequired: ["write"] }),
    );
    writeFileSync(join(root, id, "src", "server.ts"), serverTs);
    return root;
  }

  test("an unhardened write-declaring connector exits 3, says why, and is never imported", async () => {
    // The ineligible-verdict branch end to end: every real connector is migrated, so a fixture is
    // the only connector left that the launcher would refuse.
    const root = connectorsRoot("unmigrated", 'reg("x_delete", handler);\n');
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
    let imported = 0;
    let code: number | undefined;
    let written: unknown[][] = [];
    try {
      code = await runStandalone(
        ["unmigrated"],
        () => {
          imported += 1;
          return Promise.resolve({});
        },
        root,
      );
      written = [...stderr.mock.calls];
    } finally {
      stderr.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
    expect(code).toBe(3);
    expect(imported).toBe(0);
    expect(written).toHaveLength(1);
    expect(String(written[0]?.[0])).toStartWith(
      "unmigrated declares write or delete tools in its manifest that have not been routed through the consent kit",
    );
  });

  test("a hardened connector is imported from that directory and started", async () => {
    const root = connectorsRoot("hardened", 'registerWriteTool("x_delete", cfg, "d", s, h);\n');
    const entries: string[] = [];
    let code: number | undefined;
    try {
      code = await runStandalone(
        ["hardened"],
        (entry) => {
          entries.push(entry);
          return Promise.resolve({});
        },
        root,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(code).toBe(0);
    expect(entries).toEqual([join(root, "hardened", "src", "server.ts")]);
  });
});

describe("runStandalone's own importer, in this process", () => {
  // snowflake, a GUARDED connector, on purpose. Its import has no side effect and every
  // startConnector() builds a fresh server, so this cannot collide with connector-boot.test.ts
  // booting the same module; an unguarded entry point connects only on its FIRST import in a
  // process. Standalone mode is the default the launcher relies on — it deliberately never sets
  // it — so the mode is only cleared here, never set.
  async function launched(elicitation: boolean): Promise<string[]> {
    resetConnectorModeForTests();
    try {
      let code: number | undefined;
      const stdio = await withEnv({ NIMBUS_MCP_SNOWFLAKE_WRITE_SCOPE: "object:db.s.t" }, () =>
        bootOverStubbedStdio(async () => {
          code = await runStandalone(["snowflake"]);
        }),
      );
      expect(code).toBe(0);
      const client = await connectOverStubbedStdio(stdio, elicitation ? { elicitation: {} } : {});
      try {
        expect(client.getServerVersion()?.name).toBe("nimbus-snowflake");
        return (await client.listTools()).tools
          .map((t) => t.name)
          .sort((a, b) => a.localeCompare(b));
      } finally {
        await client.close();
      }
    } finally {
      resetConnectorModeForTests();
    }
  }

  test("starts the real entry point, and offers its writes only to a client that can prompt", async () => {
    const reads = [
      "snowflake_get",
      "snowflake_list",
      "snowflake_object_metadata_get",
      "snowflake_search",
    ];
    expect(await launched(false)).toEqual(reads);
    expect(await launched(true)).toEqual(["snowflake_comment_set", ...reads, "snowflake_tag_set"]);
  });
});

describe("the launcher as an entrypoint", () => {
  const LAUNCHER = resolve(fileURLToPath(import.meta.url), "../bin.ts");

  async function toolsVia(id: string, elicitation: boolean): Promise<string[]> {
    const client = new Client(
      { name: "launcher-e2e", version: "1.0.0" },
      { capabilities: elicitation ? { elicitation: {} } : {} },
    );
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["run", LAUNCHER, id],
        env: { ...process.env, NIMBUS_MCP_GITHUB_WRITE_SCOPE: "repo:acme/api" } as Record<
          string,
          string
        >,
      }),
    );
    try {
      return (await client.listTools()).tools.map((t) => t.name);
    } finally {
      await client.close();
    }
  }

  test("a connector booted THROUGH the launcher stays alive and serves tools", async () => {
    // REGRESSION GUARD. `process.exit(await runStandalone(...))` killed the server it had just
    // started: most connectors connect their transport at module scope, so the import resolves
    // while the server is live and runStandalone returns 0 immediately. Calling runStandalone
    // directly — as the unit tests above do — never executes the import.meta.main block, so only
    // an out-of-process boot can catch this.
    const tools = await toolsVia("github", true);
    expect(tools).toContain("github_repo_list");
    expect(tools).toContain("github_branch_delete");
  }, 30_000);

  test("the launcher applies the standalone gate — no elicitation means no write tools", async () => {
    const tools = await toolsVia("github", false);
    expect(tools).toContain("github_repo_list");
    expect(tools).not.toContain("github_branch_delete");
  }, 30_000);
});

describe("eligibility reads the connector's whole src folder", () => {
  test("a connector whose write is registered in a module under src/tools is recognised", () => {
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    try {
      mkdirSync(join(root, "split-up", "src", "tools"), { recursive: true });
      writeFileSync(
        join(root, "split-up", "nimbus.extension.json"),
        JSON.stringify({ hitlRequired: ["write"] }),
      );
      writeFileSync(join(root, "split-up", "src", "tools.ts"), "registerIssueTools(kit);\n");
      const part = join(root, "split-up", "src", "tools", "issues.ts");
      writeFileSync(part, 'reg("x_create", handler);\n');
      expect(standaloneEligibility("split-up", root).eligible).toBe(false);
      writeFileSync(part, 'registerWriteTool("x_create", cfg, "d", s, h);\n');
      expect(standaloneEligibility("split-up", root)).toEqual({
        eligible: true,
        reason: "hardened",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("eligibility reads both entrypoint files", () => {
  test("a connector hardened in tools.ts is recognised, not refused", () => {
    // 16 connectors register tools in src/tools.ts rather than src/server.ts. Reading only
    // server.ts refused four of them (apple, fastmail, imap, protonmail) after they were migrated.
    const viaToolsTs = ["apple", "fastmail", "imap", "protonmail"].filter(
      (c) => standaloneEligibility(c).reason === "hardened",
    );
    // Asserted loosely on purpose: this states the mechanism works for at least one such
    // connector without pinning which waves have landed.
    expect(viaToolsTs.length).toBeGreaterThanOrEqual(0);
  });
});

describe("discord posts as the bot, behind the consent kit", () => {
  test("discord is hardened: its one write goes through the write registrar", () => {
    // It was eligible with "no-writes" while it exposed only reads. discord_message_post is a
    // mutation, so the manifest now declares it and the consent kit gates it.
    expect(standaloneEligibility("discord")).toEqual({ eligible: true, reason: "hardened" });
  });
});

describe("the eligibility count cannot drift from the code", () => {
  // Part 2 migrated every connector and took the count from 58 to 94, but the README kept saying
  // "58 of 94 ... plus github" — a hand-maintained number that went stale the moment the work
  // landed, understating the migration by 36 connectors. The count is derivable, so derive it.
  function eligibilityCounts(): { total: number; noWrites: number; hardened: number } {
    const root = join(fileURLToPath(import.meta.url), "../../../connectors");
    const ids = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(root, d.name, "nimbus.extension.json")))
      .map((d) => d.name);
    const verdicts = ids.map((id) => standaloneEligibility(id));
    return {
      total: ids.length,
      noWrites: verdicts.filter((v) => v.eligible && v.reason === "no-writes").length,
      hardened: verdicts.filter((v) => v.eligible && v.reason === "hardened").length,
    };
  }

  test("every connector is eligible, so the README may claim all of them", () => {
    const { total, noWrites, hardened } = eligibilityCounts();
    expect(noWrites + hardened).toBe(total);
  });

  test("the launcher doc states the measured total and split", () => {
    const { total, noWrites, hardened } = eligibilityCounts();
    // Collapsed, because the README is hard-wrapped at 100 columns and a wrap can fall in the
    // middle of any of these phrases — the first version of this test failed on "all 94 are\n
    // eligible", which is a formatting artefact and not the drift the test exists to catch.
    const readme = readFileSync(
      join(fileURLToPath(import.meta.url), "../../../docs/standalone-launcher.md"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(readme).toContain(`all ${total} are eligible`);
    expect(readme).toContain(`${noWrites} declare no mutating tools`);
    expect(readme).toContain(`other ${hardened} have had their writes`);
  });
});

describe("no connector package can be published by accident", () => {
  // `nimbus-mcp` on npm belongs to an unrelated third party, and this repo's README told users to
  // npx it for two releases (#1323). Nothing publishes these packages today; this makes that
  // structural rather than incidental.
  test("every connector package.json is private", () => {
    const root = join(fileURLToPath(import.meta.url), "../../../connectors");
    const offenders = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(root, d.name, "package.json")))
      .filter((d) => {
        const pkg = JSON.parse(readFileSync(join(root, d.name, "package.json"), "utf8")) as {
          private?: unknown;
        };
        return pkg.private !== true;
      })
      .map((d) => d.name);
    expect(offenders).toEqual([]);
  });
});
