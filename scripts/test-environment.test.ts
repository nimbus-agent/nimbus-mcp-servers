import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectorVariables, HARNESS_ENV, scrubConnectorEnv } from "./test-environment.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("connectorVariables", () => {
  it("finds names written as strings or read off process.env, and skips test files", () => {
    const root = mkdtempSync(join(tmpdir(), "env-names-"));
    try {
      mkdirSync(join(root, "shared"));
      mkdirSync(join(root, "connectors", "acme", "src", "deep"), { recursive: true });
      writeFileSync(join(root, "shared", "kit.ts"), 'requireEnv("KIT_TOKEN");\n');
      writeFileSync(join(root, "shared", "kit.test.ts"), 'const a = "ONLY_A_TEST";\n');
      writeFileSync(
        join(root, "connectors", "acme", "src", "deep", "tools.ts"),
        'process.env.KUBECONFIG; process.env["ACME_KEY"]; const k = `ACME_URL`;\n',
      );
      expect([...connectorVariables(root)].sort((a, b) => a.localeCompare(b))).toEqual([
        "ACME_KEY",
        "ACME_URL",
        "KIT_TOKEN",
        "KUBECONFIG",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves out what the operating system sets, though a connector reads it", () => {
    const root = mkdtempSync(join(tmpdir(), "env-names-"));
    try {
      mkdirSync(join(root, "shared"));
      mkdirSync(join(root, "connectors"));
      writeFileSync(join(root, "shared", "kit.ts"), 'process.env.HOME; process.env["PATH"];\n');
      expect([...connectorVariables(root)]).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("covers the credentials of the connectors in this tree", () => {
    const names = connectorVariables(ROOT);
    for (const name of ["JIRA_API_TOKEN", "LOOKER_CLIENT_SECRET", "VANTAGE_API_TOKEN"]) {
      expect(names.has(name)).toBe(true);
    }
  });
});

describe("scrubConnectorEnv", () => {
  it("removes named and NIMBUS_ variables, whatever their case, and keeps the rest", () => {
    const env: Record<string, string | undefined> = {
      Jira_Api_Token: "real",
      NIMBUS_MCP_AUDIT_LOG: "/var/audit",
      PATH: "/bin",
    };
    scrubConnectorEnv(env, new Set(["JIRA_API_TOKEN"]));
    expect(env).toEqual({ PATH: "/bin" });
  });

  it("removes nothing under the sandbox harness", () => {
    const env = { [HARNESS_ENV]: "1", JIRA_API_TOKEN: "real", NIMBUS_X: "y" };
    scrubConnectorEnv(env, new Set(["JIRA_API_TOKEN"]));
    expect(env).toEqual({ [HARNESS_ENV]: "1", JIRA_API_TOKEN: "real", NIMBUS_X: "y" });
  });
});

describe("a test process", () => {
  it("has a temp directory of its own", () => {
    expect(basename(tmpdir())).toStartWith("nimbus-test-");
  });
});
