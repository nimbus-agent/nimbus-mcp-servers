import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asArray,
  awsCliArg,
  azCliArg,
  cliArg,
  createCliJsonRunner,
  DEFAULT_STDERR_SNIPPET,
  fieldMatches,
  gcloudEnv,
  gcloudProjectArgs,
  type SpawnFn,
  stringField,
} from "./cli-json-kit.ts";

/** A spawn that records what it was asked to run and answers with a canned result. */
function recordingSpawn(reply: { code?: number; stdout?: string; stderr?: string } = {}): {
  spawn: SpawnFn;
  calls: { command: readonly string[]; env: Record<string, string | undefined> }[];
} {
  const calls: { command: readonly string[]; env: Record<string, string | undefined> }[] = [];
  return {
    calls,
    spawn: (command, env) => {
      calls.push({ command, env });
      return Promise.resolve({
        code: reply.code ?? 0,
        stdout: reply.stdout ?? "",
        stderr: reply.stderr ?? "",
      });
    },
  };
}

describe("cliArg", () => {
  it("accepts an ordinary name", () => {
    expect(cliArg.safeParse("my-log-group").success).toBe(true);
  });

  it("rejects an empty value", () => {
    expect(cliArg.safeParse("").success).toBe(false);
  });

  it("rejects a value that would be read as a flag", () => {
    // The whole point: `--profile` reaching argv as a "name" changes which
    // account the CLI talks to.
    expect(cliArg.safeParse("--profile").success).toBe(false);
    expect(cliArg.safeParse("-x").success).toBe(false);
  });

  it("rejects control characters", () => {
    expect(cliArg.safeParse("na\u0000me").success).toBe(false);
    expect(cliArg.safeParse("na\nme").success).toBe(false);
  });
});

/** The single message a schema refuses `value` with, or `undefined` when it accepts it. */
function refusalOf(
  schema: {
    safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } };
  },
  value: unknown,
): string | undefined {
  const parsed = schema.safeParse(value);
  return parsed.success ? undefined : parsed.error?.issues.map((i) => i.message).join(" | ");
}

describe("the argument schemas say which rule a value broke", () => {
  it("cliArg names the rule rather than listing all of them", () => {
    expect(refusalOf(cliArg, "--profile")).toBe(
      'must not start with "-" (argv flag smuggling is not allowed)',
    );
    expect(refusalOf(cliArg, "a".repeat(1025))).toBe("exceeds 1024 characters");
  });

  it("awsCliArg refuses what the aws CLI would load from a file or a URL", () => {
    expect(refusalOf(awsCliArg, "my-cluster")).toBeUndefined();
    expect(refusalOf(awsCliArg, "file:///etc/hosts")).toBe(
      'must not start with "file://" (the aws CLI would read the value from that location)',
    );
    expect(refusalOf(awsCliArg, "fileb://key")).toContain('"fileb://"');
    expect(refusalOf(awsCliArg, "Body@=file://t.yaml")).toContain('"@="');
    expect(refusalOf(awsCliArg, "-x")).toContain('must not start with "-"');
  });

  it("azCliArg refuses what az would replace by a file", () => {
    expect(refusalOf(azCliArg, "rg-1")).toBeUndefined();
    expect(refusalOf(azCliArg, "@~/.azure/msal_token_cache.json")).toBe(
      'must not start with "@" (az would read the value from a file)',
    );
    expect(refusalOf(azCliArg, "x=@/etc/hosts")).toContain('"=@"');
  });

  it("each refuses an empty value as too small", () => {
    for (const schema of [cliArg, awsCliArg, azCliArg]) {
      expect(refusalOf(schema, "")).toContain("Too small");
    }
  });
});

describe("createCliJsonRunner", () => {
  const config = {
    argv: (args: readonly string[]) => ["aws", "athena", ...args, "--output", "json"],
    label: "aws athena",
    emptyResult: {},
  };

  it("builds the full argv from the connector's arguments", async () => {
    const fake = recordingSpawn({ stdout: "{}" });
    await createCliJsonRunner(config, fake.spawn)(["list-data-catalogs", "--max-items", "200"]);
    expect(fake.calls[0]?.command).toEqual([
      "aws",
      "athena",
      "list-data-catalogs",
      "--max-items",
      "200",
      "--output",
      "json",
    ]);
  });

  it("parses the CLI's JSON output", async () => {
    const fake = recordingSpawn({
      stdout: '{"DataCatalogsSummary":[{"CatalogName":"awsdatacatalog"}]}',
    });
    expect(await createCliJsonRunner(config, fake.spawn)(["list-data-catalogs"])).toEqual({
      DataCatalogsSummary: [{ CatalogName: "awsdatacatalog" }],
    });
  });

  it("returns the configured empty result for empty stdout", async () => {
    const fake = recordingSpawn({ stdout: "   \n" });
    expect(await createCliJsonRunner(config, fake.spawn)(["x"])).toEqual({});

    const gcloud = recordingSpawn({ stdout: "" });
    // gcloud omits an empty ARRAY where aws omits an empty object.
    expect(await createCliJsonRunner({ ...config, emptyResult: [] }, gcloud.spawn)(["x"])).toEqual(
      [],
    );
  });

  it("names the failing subcommand and quotes stderr on a non-zero exit", async () => {
    const fake = recordingSpawn({ code: 255, stderr: "  An error occurred: AccessDenied  " });
    await expect(createCliJsonRunner(config, fake.spawn)(["list-databases"])).rejects.toThrow(
      "aws athena list-databases failed: An error occurred: AccessDenied",
    );
  });

  it("caps the stderr snippet", async () => {
    const fake = recordingSpawn({ code: 1, stderr: "e".repeat(1000) });
    await expect(createCliJsonRunner(config, fake.spawn)(["x"])).rejects.toThrow(
      new Error(`aws athena x failed: ${"e".repeat(DEFAULT_STDERR_SNIPPET)}`),
    );
  });

  it("tolerates an empty argument list in the error message", async () => {
    const fake = recordingSpawn({ code: 1, stderr: "boom" });
    await expect(createCliJsonRunner(config, fake.spawn)([])).rejects.toThrow(
      "aws athena  failed: boom",
    );
  });

  it("passes the configured environment to the spawn", async () => {
    const fake = recordingSpawn({ stdout: "{}" });
    await createCliJsonRunner(
      { ...config, env: () => ({ GOOGLE_APPLICATION_CREDENTIALS: "/key.json" }) },
      fake.spawn,
    )(["x"]);
    expect(fake.calls[0]?.env).toEqual({ GOOGLE_APPLICATION_CREDENTIALS: "/key.json" });
  });

  it("defaults to no extra environment — the CLI reads its own", async () => {
    const fake = recordingSpawn({ stdout: "{}" });
    await createCliJsonRunner(config, fake.spawn)(["x"]);
    expect(fake.calls[0]?.env).toEqual({});
  });

  it("surfaces malformed JSON rather than returning a partial value", async () => {
    const fake = recordingSpawn({ stdout: "not json" });
    await expect(createCliJsonRunner(config, fake.spawn)(["x"])).rejects.toThrow();
  });
});

describe("stringField", () => {
  it("returns the string value, or empty for anything else", () => {
    expect(stringField({ name: "x" }, "name")).toBe("x");
    expect(stringField({ name: 7 }, "name")).toBe("");
    expect(stringField({}, "name")).toBe("");
  });
});

describe("asArray", () => {
  it("returns the array under the key", () => {
    expect(asArray({ items: [1, 2] }, "items")).toEqual([1, 2]);
  });

  it("returns [] for a missing key, a non-array value, or a non-record", () => {
    expect(asArray({}, "items")).toEqual([]);
    expect(asArray({ items: "x" }, "items")).toEqual([]);
    expect(asArray(null, "items")).toEqual([]);
    expect(asArray([1, 2], "items")).toEqual([]);
  });
});

describe("fieldMatches", () => {
  it("matches case-insensitively on a substring", () => {
    expect(fieldMatches({ Name: "MyLogGroup" }, "Name", "loggroup")).toBe(true);
    expect(fieldMatches({ Name: "MyLogGroup" }, "Name", "absent")).toBe(false);
  });

  it("is false for a non-record or a non-string field", () => {
    expect(fieldMatches(null, "Name", "x")).toBe(false);
    expect(fieldMatches({ Name: 7 }, "Name", "7")).toBe(false);
  });
});

describe("gcloud environment", () => {
  // Every test file shares one process, so the variables are restored exactly as found.
  const names = [
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "NIMBUS_GCLOUD_ENV_CARRIED",
    "NIMBUS_GCLOUD_ENV_PROBE",
  ] as const;
  const saved = new Map<string, string | undefined>();
  beforeEach(() => {
    for (const name of names) {
      saved.set(name, process.env[name]);
      delete process.env[name];
    }
  });
  afterEach(() => {
    for (const name of names) {
      const value = saved.get(name);
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  it("gcloudProjectArgs passes the configured project, trimmed", () => {
    process.env["GOOGLE_CLOUD_PROJECT"] = "  my-project  ";
    expect(gcloudProjectArgs()).toEqual(["--project", "my-project"]);
  });

  it("gcloudProjectArgs adds nothing when the project is unset or blank", () => {
    expect(gcloudProjectArgs()).toEqual([]);
    process.env["GOOGLE_CLOUD_PROJECT"] = "   ";
    expect(gcloudProjectArgs()).toEqual([]);
  });

  it("gcloudEnv carries the process environment and trims the credentials path", () => {
    // A variable this test sets, not PATH: Windows spells that `Path`, and a copy of process.env
    // keeps the stored spelling while process.env itself reads case-insensitively.
    process.env["NIMBUS_GCLOUD_ENV_CARRIED"] = "yes";
    process.env["GOOGLE_APPLICATION_CREDENTIALS"] = "  /keys/sa.json \n";
    const env = gcloudEnv();
    expect(env["GOOGLE_APPLICATION_CREDENTIALS"]).toBe("/keys/sa.json");
    expect(env["NIMBUS_GCLOUD_ENV_CARRIED"]).toBe("yes");
  });

  it("gcloudEnv leaves an unset or blank credentials path as the process has it", () => {
    expect("GOOGLE_APPLICATION_CREDENTIALS" in gcloudEnv()).toBe(false);
    process.env["GOOGLE_APPLICATION_CREDENTIALS"] = "  ";
    expect(gcloudEnv()["GOOGLE_APPLICATION_CREDENTIALS"]).toBe("  ");
  });

  it("gcloudEnv returns a copy, never the live process.env", () => {
    const env = gcloudEnv();
    env["NIMBUS_GCLOUD_ENV_PROBE"] = "x";
    expect(process.env["NIMBUS_GCLOUD_ENV_PROBE"]).toBeUndefined();
  });
});
