import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkedPath,
  checkPublish,
  decodeSeed,
  derivePublicKey,
  isInside,
  loadIndex,
  planPublish,
  stageManifest,
} from "./publish-registry.ts";
import {
  ID,
  indexWith,
  OTHER_SEED_B64,
  PUB_B64,
  PUBLISHER,
  READWISE,
  RFC8032_SEED_HEX,
  ROOT,
  SEED_B64,
} from "./publish-registry-fixtures.ts";

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "publish-registry-test-"));
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("derivePublicKey", () => {
  test("matches RFC 8032 test vector 1", () => {
    expect(derivePublicKey(SEED_B64)).toBe(PUB_B64);
  });

  test("a different seed gives a different key", () => {
    expect(derivePublicKey(OTHER_SEED_B64)).not.toBe(PUB_B64);
  });
});

describe("decodeSeed", () => {
  test("accepts one line of base64 with a trailing newline", () => {
    expect(decodeSeed(`${SEED_B64}\n`).toString("hex")).toBe(RFC8032_SEED_HEX);
  });

  test("refuses anything that is not exactly 32 bytes of base64, without quoting it", () => {
    const secretish = "not-a-key-but-pretend-it-is-secret";
    let message = "";
    try {
      decodeSeed(secretish);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("32-byte");
    expect(message).not.toContain(secretish);
    expect(() => decodeSeed(Buffer.alloc(31).toString("base64"))).toThrow();
    expect(() => decodeSeed("")).toThrow();
  });
});

describe("loadIndex", () => {
  test("a missing index.json fails with the bootstrap instruction, and does not create one", () => {
    expect(() => loadIndex(scratch)).toThrow(/nimbus registry maintain init/);
    expect(existsSync(join(scratch, "index.json"))).toBe(false);
  });

  test("reads an index that exists", () => {
    const index = indexWith({ [ID]: { publisher: PUBLISHER, versions: { "0.1.0": {} } } });
    writeFileSync(join(scratch, "index.json"), JSON.stringify(index));
    expect(loadIndex(scratch).extensions[ID]?.versions).toEqual({ "0.1.0": {} });
  });

  test("refuses an index without an extensions map", () => {
    writeFileSync(join(scratch, "index.json"), JSON.stringify({ format: 1 }));
    expect(() => loadIndex(scratch)).toThrow(/extensions/);
  });
});

describe("planPublish", () => {
  test("a version already in the index is a no-op", () => {
    const index = indexWith({ [ID]: { publisher: PUBLISHER, versions: { "0.2.0": {} } } });
    expect(planPublish(index, ID, "0.2.0", PUBLISHER)).toEqual({
      action: "skip",
      reason: expect.stringContaining("already published"),
    });
  });

  test("a new version of a known extension proceeds", () => {
    const index = indexWith({ [ID]: { publisher: PUBLISHER, versions: { "0.1.0": {} } } });
    expect(planPublish(index, ID, "0.2.0", PUBLISHER).action).toBe("publish");
  });

  test("the first version of an extension proceeds", () => {
    expect(planPublish(indexWith({}), ID, "0.2.0", PUBLISHER).action).toBe("publish");
  });

  test("a publisher key that differs from the index refuses, saying why", () => {
    const index = indexWith({
      [ID]: { publisher: { id: "nimbus", key: derivePublicKey(OTHER_SEED_B64) }, versions: {} },
    });
    const plan = planPublish(index, ID, "0.2.0", PUBLISHER);
    expect(plan.action).toBe("refuse");
    expect(plan.action === "refuse" ? plan.reason : "").toMatch(/publisher key/);
  });

  test("a publisher id that differs from the index refuses", () => {
    const index = indexWith({ [ID]: { publisher: { id: "someone", key: PUB_B64 }, versions: {} } });
    expect(planPublish(index, ID, "0.2.0", PUBLISHER).action).toBe("refuse");
  });
});

describe("stageManifest", () => {
  const repoManifest = { id: ID, version: "0.2.0", entrypoint: "dist/server.js" };

  test("adds the publisher and the `entry` shim equal to `entrypoint`", () => {
    const staged = stageManifest(repoManifest, PUBLISHER);
    expect(staged["publisher"]).toEqual(PUBLISHER);
    expect(staged["entry"]).toBe("dist/server.js");
    expect(staged["entrypoint"]).toBe("dist/server.js");
  });

  test("does not mutate the manifest it was given", () => {
    const before = structuredClone(repoManifest);
    stageManifest(repoManifest, PUBLISHER);
    expect(repoManifest).toEqual(before);
  });

  test("refuses a manifest with no entrypoint, or an `entry` that disagrees with it", () => {
    expect(() => stageManifest({ id: ID, version: "0.2.0" }, PUBLISHER)).toThrow(/entrypoint/);
    expect(() => stageManifest({ ...repoManifest, entry: "dist/index.js" }, PUBLISHER)).toThrow(
      /entry/,
    );
  });
});

/** A connector directory shaped like connectors/readwise, in the scratch dir. */
function fakeConnector(version = "0.2.0"): string {
  const dir = join(scratch, "connector");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "nimbus.extension.json"),
    `${JSON.stringify({ id: ID, version, entrypoint: "dist/server.js", description: "é ✓" }, null, 2)}\n`,
  );
  writeFileSync(join(dir, "README.md"), "# Readwise\n");
  return dir;
}

describe("checkPublish (the keyless --check mode)", () => {
  test("a version not in the index means publish", () => {
    writeFileSync(join(scratch, "index.json"), JSON.stringify(indexWith({})));
    expect(checkPublish(scratch, fakeConnector())).toEqual({
      publish: true,
      id: ID,
      version: "0.2.0",
      reason: expect.stringContaining("will be published"),
    });
  });

  test("a version already in the index means no publish", () => {
    writeFileSync(
      join(scratch, "index.json"),
      JSON.stringify(indexWith({ [ID]: { publisher: PUBLISHER, versions: { "0.2.0": {} } } })),
    );
    expect(checkPublish(scratch, fakeConnector()).publish).toBe(false);
  });

  test("a missing index.json fails with the bootstrap instruction", () => {
    expect(() => checkPublish(scratch, fakeConnector())).toThrow(/nimbus registry maintain init/);
  });

  test("the CLI mode writes publish=… to GITHUB_OUTPUT and needs no key", async () => {
    const registry = join(scratch, "registry");
    mkdirSync(registry);
    writeFileSync(join(registry, "index.json"), JSON.stringify(indexWith({})));
    const out = join(scratch, "github-output");
    writeFileSync(out, "");
    const proc = Bun.spawn(["bun", join(ROOT, "scripts", "publish-registry.ts"), "--check"], {
      cwd: scratch,
      env: { ...process.env, GITHUB_OUTPUT: out },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(
      `publish=true\nid=${READWISE.id}\nversion=${READWISE.version}\n`,
    );
  });

  test("the CLI mode fails, naming the bootstrap, when index.json is missing", async () => {
    mkdirSync(join(scratch, "registry"));
    const proc = Bun.spawn(["bun", join(ROOT, "scripts", "publish-registry.ts"), "--check"], {
      cwd: scratch,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stderr).text()).toContain("nimbus registry maintain init");
  });
});

describe("checkedPath", () => {
  test("resolves a relative path inside its base to the real absolute path", () => {
    mkdirSync(join(scratch, "a", "b"), { recursive: true });
    const real = realpathSync(join(scratch, "a", "b"));
    expect(checkedPath("a/b", { cwd: scratch, kind: "directory", what: "x", base: scratch })).toBe(
      real,
    );
  });

  test("refuses a traversal out of the base", () => {
    mkdirSync(join(scratch, "inner"));
    writeFileSync(join(scratch, "outside.txt"), "x");
    expect(() =>
      checkedPath("../outside.txt", {
        cwd: join(scratch, "inner"),
        kind: "file",
        what: "--prebuilt",
        base: join(scratch, "inner"),
      }),
    ).toThrow(/outside/);
  });

  test("refuses the base itself, a missing path, the wrong kind and an empty path", () => {
    writeFileSync(join(scratch, "f"), "x");
    const opts = { cwd: scratch, base: scratch, what: "--registry" };
    expect(() => checkedPath(".", { ...opts, kind: "directory" })).toThrow(/outside/);
    expect(() => checkedPath("nope", { ...opts, kind: "directory" })).toThrow(/does not exist/);
    expect(() => checkedPath("f", { ...opts, kind: "directory" })).toThrow(/not a directory/);
    expect(() => checkedPath("", { ...opts, kind: "file" })).toThrow(/empty/);
  });

  test("refuses a symlink", () => {
    writeFileSync(join(scratch, "target"), "x");
    try {
      symlinkSync(join(scratch, "target"), join(scratch, "link"));
    } catch {
      return; // Creating symlinks needs a privilege on Windows; the POSIX legs cover this.
    }
    expect(() =>
      checkedPath("link", { cwd: scratch, kind: "file", what: "--x", base: scratch }),
    ).toThrow(/symlink/);
  });

  test("isInside is strict and is not fooled by a shared prefix", () => {
    expect(isInside(join(scratch, "reg"), join(scratch, "reg", "k"))).toBe(true);
    expect(isInside(join(scratch, "reg"), join(scratch, "reg"))).toBe(false);
    expect(isInside(join(scratch, "reg"), join(scratch, "registry", "k"))).toBe(false);
  });
});

describe("publish-registry.ts imports", () => {
  test("only node: builtins, so no package code runs beside the root key", () => {
    // Every module the script reaches, followed through its relative imports: each one may import
    // node builtins and its own modules under scripts/publish-registry/, and nothing else.
    const scripts = join(fileURLToPath(import.meta.url), "..");
    const entry = join(scripts, "publish-registry.ts");
    const modules = join(scripts, "publish-registry") + sep;
    const reached = new Set<string>([entry]);
    const external: string[] = [];
    for (const file of reached) {
      const src = readFileSync(file, "utf8");
      const specs = [
        ...src.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gms),
        ...src.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
        ...src.matchAll(/\b(?:import|require)\(\s*["']([^"']+)["']\s*\)/g),
      ].map((m) => m[1] ?? "");
      for (const spec of specs) {
        if (spec.startsWith("node:")) continue;
        const target = spec.startsWith(".") ? resolve(dirname(file), spec) : "";
        if (target.startsWith(modules)) reached.add(target);
        else external.push(spec);
      }
    }
    // The modules were found, so the walk looked past the entry point.
    expect(reached.size).toBeGreaterThan(1);
    expect(external).toEqual([]);
  });
});
