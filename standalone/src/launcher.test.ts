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
import { connectorDirs } from "../../scripts/check-connector-consent.ts";
import {
  bootOverStubbedStdio,
  connectOverStubbedStdio,
  withEnv,
} from "../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests } from "../../shared/connector-mode.ts";
import {
  listConnectorIds,
  packageVersion,
  resolveConnectorEntry,
  runStandalone,
  standaloneEligibility,
} from "./launcher.ts";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..", "..");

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

describe("--list and --help", () => {
  /** Run the launcher and return its exit code with what it wrote to stdout. */
  async function stdoutOf(argv: readonly string[]): Promise<{ code: number; out: string }> {
    const stdout = spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const code = await runStandalone(argv, () => {
        throw new Error("a flag must never start a connector");
      });
      return { code, out: stdout.mock.calls.map((c) => String(c[0])).join("") };
    } finally {
      stdout.mockRestore();
    }
  }

  test("--list prints every connector the package ships, and nothing else", async () => {
    const { code, out } = await stdoutOf(["--list"]);
    expect(code).toBe(0);
    // The consent audit's own discovery, whose count connector-gates.test.ts pins.
    expect(out.trimEnd().split("\n")).toEqual(
      [...connectorDirs(REPO_ROOT)].sort((a, b) => a.localeCompare(b)),
    );
  });

  test("a directory without an entry point is not listed", () => {
    const root = mkdtempSync(join(tmpdir(), "list-"));
    try {
      mkdirSync(join(root, "real", "src"), { recursive: true });
      writeFileSync(join(root, "real", "src", "server.ts"), "");
      mkdirSync(join(root, "empty"));
      expect(listConnectorIds(root)).toEqual(["real"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("--help and -h print the usage and succeed", async () => {
    for (const flag of ["--help", "-h"]) {
      const { code, out } = await stdoutOf([flag]);
      expect(code).toBe(0);
      expect(out).toContain("usage: nimbus-connector <connector-id>");
      expect(out).toContain("--list");
    }
  });

  test("a request for help after a connector id prints the usage and starts nothing", async () => {
    for (const argv of [
      ["github", "--help"],
      ["github", "-h"],
      ["--list", "--help"],
    ]) {
      const { code, out } = await stdoutOf(argv);
      expect({ argv, code }).toEqual({ argv, code: 0 });
      expect(out).toContain("usage: nimbus-connector <connector-id>");
    }
  });

  test("--version prints the version of the package, the one in its package.json", async () => {
    const { code, out } = await stdoutOf(["--version"]);
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
    };
    expect(code).toBe(0);
    expect(out).toBe(`${manifest.version}\n`);
    expect(packageVersion()).toMatch(/^\d+\.\d+\.\d+/);
    expect(out).not.toContain("unknown");
  });
});

describe("arguments after the connector id", () => {
  /** Run the launcher with a connector that starts at once, and return what it wrote to stderr. */
  async function stderrOf(argv: readonly string[]): Promise<{ code: number; err: string }> {
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const code = await runStandalone(argv, () => Promise.resolve({}));
      return { code, err: stderr.mock.calls.map((c) => String(c[0])).join("") };
    } finally {
      stderr.mockRestore();
    }
  }

  test("are named on stderr as ignored, and the connector still starts", async () => {
    const { code, err } = await stderrOf(["github", "--stdio", "extra arg"]);
    expect(code).toBe(0);
    expect(err).toBe(
      'nimbus-connector: ignoring "--stdio" "extra arg"; a connector takes no arguments\n',
    );
  });

  test("nothing is written when there are none", async () => {
    expect(await stderrOf(["github"])).toEqual({ code: 0, err: "" });
  });
});

describe("a connector that fails while starting", () => {
  /** Run the launcher with an importer that fails, and return its code and stderr. */
  async function failedStart(
    importer: Parameters<typeof runStandalone>[1],
  ): Promise<{ code: number; err: string }> {
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const code = await runStandalone(["github"], importer);
      return { code, err: stderr.mock.calls.map((c) => String(c[0])).join("") };
    } finally {
      stderr.mockRestore();
    }
  }

  test("a refusal the connector worded is one line naming the connector, and exit code 1", async () => {
    const out = await failedStart(() => Promise.reject(new Error("IMAP_HOST is not set")));
    expect(out).toEqual({
      code: 1,
      err: "nimbus-connector github: failed to start: IMAP_HOST is not set\n",
    });
  });

  test("a failure inside startConnector is reported the same way", async () => {
    const out = await failedStart(() =>
      Promise.resolve({ startConnector: () => Promise.reject(new Error("no vault configured")) }),
    );
    expect(out).toEqual({
      code: 1,
      err: "nimbus-connector github: failed to start: no vault configured\n",
    });
  });

  test("a fault nobody worded keeps its stack, after the line that says why", async () => {
    const out = await failedStart(() => Promise.reject(new TypeError("x is not a function")));
    const [first, ...rest] = out.err.split("\n");
    expect(out.code).toBe(1);
    expect(first).toBe("nimbus-connector github: failed to start: x is not a function");
    expect(rest.join("\n")).toContain("launcher.test.ts");
  });

  test("something thrown that is not an Error is still one line", async () => {
    const notAnError: unknown = "plain text";
    const out = await failedStart(() => Promise.reject(notAnError));
    expect(out).toEqual({ code: 1, err: "nimbus-connector github: failed to start: plain text\n" });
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
