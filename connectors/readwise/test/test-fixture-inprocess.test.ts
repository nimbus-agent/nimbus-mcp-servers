import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyManifestSignature } from "@nimbus-dev/sdk"; // NOSONAR S1874
import {
  argValue,
  assertSafeOutDir,
  buildTestFixture,
  networkEntry,
  parseBaseUrl,
  TEST_PUBLISHER_ID,
} from "../scripts/build-test-fixture.ts";

// `test-fixture.test.ts` runs the script as a child process, which is the real entry point but
// is invisible to coverage. These call the same exports in-process, so a regression in the
// helpers is caught (and measured) here as well.

const CONNECTOR_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("parseBaseUrl", () => {
  it("returns the parsed origin for an http(s) origin", () => {
    expect(parseBaseUrl("http://127.0.0.1:4010").origin).toBe("http://127.0.0.1:4010");
    expect(parseBaseUrl("https://example.test").hostname).toBe("example.test");
  });

  it("names the input when it is not a URL", () => {
    expect(() => parseBaseUrl("not a url")).toThrow("--base-url is not a URL: not a url");
  });

  it("refuses a non-http scheme", () => {
    expect(() => parseBaseUrl("ftp://host")).toThrow("--base-url must be http or https");
  });

  it("refuses a username, and a password on its own", () => {
    for (const raw of ["http://user:pw@host", "http://:pw@host"]) {
      expect(() => parseBaseUrl(raw)).toThrow("--base-url must not carry credentials");
    }
  });

  it("refuses a path, a query, a fragment and an empty query marker", () => {
    for (const raw of ["http://host/p", "http://host/?q=1", "http://host/#f", "http://host/?"]) {
      expect(() => parseBaseUrl(raw)).toThrow("--base-url must be an origin only");
    }
  });
});

describe("networkEntry", () => {
  it("is a bare host for port 443, explicit host:port otherwise", () => {
    expect(networkEntry(new URL("https://example.test"))).toBe("example.test");
    expect(networkEntry(new URL("https://example.test:443"))).toBe("example.test");
    expect(networkEntry(new URL("http://127.0.0.1:4010"))).toBe("127.0.0.1:4010");
  });

  it("makes the implicit port of a plain http origin explicit (80, not 443)", () => {
    expect(networkEntry(new URL("http://example.test"))).toBe("example.test:80");
  });
});

describe("argValue", () => {
  it("returns the value after the flag", () => {
    expect(argValue(["--out", "dir", "--base-url", "http://h"], "--base-url")).toBe("http://h");
  });

  it("names the missing flag in the usage text when absent, valueless or followed by a flag", () => {
    for (const args of [[], ["--out"], ["--out", "--base-url", "x"]]) {
      expect(() => argValue(args, "--out")).toThrow(
        /usage: build-test-fixture\.ts .*\(missing --out\)/,
      );
    }
  });
});

describe("assertSafeOutDir", () => {
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "readwise-outdir-"));
  });
  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it("accepts a separate temp directory, existing or not yet created", () => {
    expect(() => assertSafeOutDir(work)).not.toThrow();
    expect(() => assertSafeOutDir(join(work, "not", "yet", "created"))).not.toThrow();
  });

  it("refuses the connector directory, a path inside it and its parent", () => {
    for (const bad of [CONNECTOR_DIR, join(CONNECTOR_DIR, "dist"), dirname(CONNECTOR_DIR)]) {
      expect(() => assertSafeOutDir(bad)).toThrow(
        /--out must not be the Readwise connector directory/,
      );
    }
  });

  it("follows a symlink that points into the connector", () => {
    const link = join(work, "link");
    mkdirSync(join(work, "real"));
    try {
      symlinkSync(CONNECTOR_DIR, link, "junction");
    } catch {
      // Creating a link can need privileges on some hosts; the literal-path cases above still hold.
      return;
    }
    expect(() => assertSafeOutDir(join(link, "dist"))).toThrow(/--out must not be/);
  });
});

describe("buildTestFixture (in-process)", () => {
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "readwise-fixture-inproc-"));
  });
  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it("writes a bundle aimed at the base URL and a manifest signed by the written key", async () => {
    const out = join(work, "pkg");
    await buildTestFixture("http://127.0.0.1:4010", out);

    const bundle = readFileSync(join(out, "dist", "server.js"), "utf8");
    expect(bundle).toContain("http://127.0.0.1:4010");
    expect(bundle).not.toContain("https://readwise.io");

    const manifest = JSON.parse(readFileSync(join(out, "nimbus.extension.json"), "utf8")) as {
      permissions: { network: string[] };
      publisher: { id: string; key: string };
    };
    expect(manifest.permissions).toEqual({ network: ["127.0.0.1:4010"] });
    expect(manifest.publisher.id).toBe(TEST_PUBLISHER_ID);

    const pub = readFileSync(join(out, "test-publisher.pub"), "utf8");
    expect(pub).toBe(`${manifest.publisher.key}\n`);
    await verifyManifestSignature(
      manifest,
      new Uint8Array(Buffer.from(manifest.publisher.key, "base64")),
    ); // NOSONAR S1874
  }, 60_000);

  it("rejects a bad base URL before writing anything", async () => {
    const out = join(work, "never");
    await expect(buildTestFixture("ftp://x", out)).rejects.toThrow(
      "--base-url must be http or https",
    );
    expect(() => readFileSync(join(out, "nimbus.extension.json"))).toThrow();
  });
});
