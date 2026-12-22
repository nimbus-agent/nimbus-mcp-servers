// Finding expectation results on disk without leaving the results folder.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { assertWithinResultsDir, listAllExpectations, resultsDir } from "../src/gx-parse.ts";

describe("assertWithinResultsDir", () => {
  const root = resolve(sep, "gx", "results");

  it("allows the dir itself", () => {
    expect(() => assertWithinResultsDir(root, root)).not.toThrow();
  });

  it("allows a descendant", () => {
    expect(() =>
      assertWithinResultsDir(join(root, "nested", "deep", "b.json"), root),
    ).not.toThrow();
  });

  it("rejects a ..-escaping path", () => {
    expect(() => assertWithinResultsDir(resolve(root, "..", "etc", "passwd"), root)).toThrow();
  });

  it("rejects an absolute path outside the dir", () => {
    expect(() => assertWithinResultsDir(resolve(sep, "etc", "passwd"), root)).toThrow();
  });
});

describe("resultsDir", () => {
  let prevEnv: string | undefined;

  beforeEach(() => {
    prevEnv = process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];
  });

  afterEach(() => {
    if (prevEnv === undefined) {
      delete process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];
    } else {
      process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = prevEnv;
    }
  });

  it("resolves the GREAT_EXPECTATIONS_RESULTS_DIR env var", () => {
    const targetDir = join(tmpdir(), "some-dir");
    process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = targetDir;
    expect(resultsDir()).toBe(resolve(targetDir));
  });

  it("throws when GREAT_EXPECTATIONS_RESULTS_DIR is unset", () => {
    delete process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];
    expect(() => resultsDir()).toThrow("GREAT_EXPECTATIONS_RESULTS_DIR is not set");
  });

  it("throws when GREAT_EXPECTATIONS_RESULTS_DIR is empty", () => {
    process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = "   ";
    expect(() => resultsDir()).toThrow("GREAT_EXPECTATIONS_RESULTS_DIR is not set");
  });
});

describe("listAllExpectations — filesystem walk", () => {
  const PII = "secret-pii@example.com";
  let dir: string;
  const prevEnv = process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gx-results-"));
    process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = dir;
  });

  afterEach(async () => {
    if (prevEnv === undefined) {
      delete process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];
    } else {
      process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = prevEnv;
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("flattens rows from multiple GX artefacts and strips PII", async () => {
    const docA = {
      meta: { expectation_suite_name: "suiteA", batch_id: "batchA" },
      statistics: { success_percent: 100 },
      results: [
        {
          success: true,
          expectation_config: { expectation_type: "expect_a", kwargs: { column: "col1" } },
          result: { observed_value: 10, element_count: 10 },
        },
        {
          success: false,
          expectation_config: { expectation_type: "expect_b", kwargs: { column: "col2" } },
          result: {
            observed_value: 2,
            unexpected_count: 1,
            unexpected_list: [PII],
            partial_unexpected_list: [PII],
          },
        },
      ],
    };
    const docB = {
      meta: { expectation_suite_name: "suiteB", batch_id: "batchB" },
      results: [
        {
          success: true,
          expectation_config: { expectation_type: "expect_c", kwargs: {} },
          result: { observed_value: "TEXT" },
        },
      ],
    };
    await writeFile(join(dir, "a.json"), JSON.stringify(docA), "utf8");
    // nested artefact picked up by the recursive directory walk
    const sub = join(dir, "nested");
    await mkdir(sub, { recursive: true });
    await writeFile(join(sub, "b.json"), JSON.stringify(docB), "utf8");

    const rows = await listAllExpectations();
    expect(rows).toHaveLength(3);

    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain(PII);

    const suites = rows.map((r) => r.suiteName).sort((a, b) => a.localeCompare(b));
    expect(suites).toEqual(["suiteA", "suiteA", "suiteB"]);
  });

  it("skips a malformed JSON artefact", async () => {
    await writeFile(
      join(dir, "good.json"),
      JSON.stringify({
        meta: { expectation_suite_name: "ok" },
        results: [
          { success: true, expectation_config: { expectation_type: "t", kwargs: {} }, result: {} },
        ],
      }),
      "utf8",
    );
    await writeFile(join(dir, "broken.json"), "{ not valid json", "utf8");

    const rows = await listAllExpectations();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.suiteName).toBe("ok");
  });

  it("skips an oversized artefact (> 4 MiB)", async () => {
    // A > 4 MiB file is skipped by readArtefact's byte-length guard.
    const huge = `{"padding":"${"x".repeat(5 * 1024 * 1024)}"}`;
    await writeFile(join(dir, "huge.json"), huge, "utf8");
    await writeFile(
      join(dir, "small.json"),
      JSON.stringify({
        meta: { expectation_suite_name: "small" },
        results: [
          { success: true, expectation_config: { expectation_type: "t", kwargs: {} }, result: {} },
        ],
      }),
      "utf8",
    );

    const rows = await listAllExpectations();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.suiteName).toBe("small");
  });

  it("ignores non-json files", async () => {
    await writeFile(join(dir, "notes.txt"), "not an artefact", "utf8");
    const rows = await listAllExpectations();
    expect(rows).toEqual([]);
  });

  it("stops recursing at MAX_WALK_DEPTH (12)", async () => {
    // Create nested directories up to depth 13
    let currentDir = dir;
    for (let i = 1; i <= 13; i++) {
      currentDir = join(currentDir, `level${i}`);
      await mkdir(currentDir, { recursive: true });
    }

    const doc = {
      meta: { expectation_suite_name: "nested" },
      results: [
        { success: true, expectation_config: { expectation_type: "t", kwargs: {} }, result: {} },
      ],
    };

    // Level 12 (at MAX_WALK_DEPTH) should be found
    let level12 = dir;
    for (let i = 1; i <= 12; i++) {
      level12 = join(level12, `level${i}`);
    }
    await writeFile(join(level12, "depth12.json"), JSON.stringify(doc), "utf8");

    // Level 13 (beyond MAX_WALK_DEPTH) should NOT be found
    const level13 = join(level12, "level13");
    await writeFile(join(level13, "depth13.json"), JSON.stringify(doc), "utf8");

    const rows = await listAllExpectations();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sourceFile).toContain("depth12.json");
  });

  it("stops collecting files at MAX_FILES (1000)", async () => {
    const doc = {
      meta: { expectation_suite_name: "many" },
      results: [
        { success: true, expectation_config: { expectation_type: "t", kwargs: {} }, result: {} },
      ],
    };
    const content = JSON.stringify(doc);

    // Create 1001 files sequentially to avoid EMFILE (too many open files) on some systems
    for (let i = 0; i < 1001; i++) {
      await writeFile(join(dir, `file${i}.json`), content, "utf8");
    }

    const rows = await listAllExpectations();
    expect(rows).toHaveLength(1000); // 1000 expectations, as one file is skipped
    // Writing 1001 files takes longer than the runner's default limit on a busy machine.
  }, 60_000);

  it("skips files larger than MAX_FILE_BYTES", async () => {
    // 4 MiB + 1 byte
    const oversizedContent = "x".repeat(4 * 1024 * 1024 + 1);
    await writeFile(join(dir, "oversized.json"), oversizedContent, "utf8");

    // Normal file
    const doc = {
      meta: { expectation_suite_name: "normal" },
      results: [
        { success: true, expectation_config: { expectation_type: "t", kwargs: {} }, result: {} },
      ],
    };
    await writeFile(join(dir, "normal.json"), JSON.stringify(doc), "utf8");

    const rows = await listAllExpectations();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.suiteName).toBe("normal");
  });

  // `skipIf`, not an early `return`: a bare return reports the test as PASSED on
  // Windows, so a run there claims coverage it never had. Skipped is the truth.
  // chmod 000 does not block directory reading for administrators/owners on Windows.
  it.skipIf(process.platform === "win32")(
    "gracefully handles unreadable directories during walk",
    async () => {
      const sub = join(dir, "unreadable");
      await mkdir(sub, { recursive: true });

      // Write a dummy JSON expectation file inside the sub-directory first
      const doc = {
        meta: { expectation_suite_name: "unreadable-dummy" },
        results: [
          { success: true, expectation_config: { expectation_type: "t", kwargs: {} }, result: {} },
        ],
      };
      await writeFile(join(sub, "dummy.json"), JSON.stringify(doc), "utf8");

      // This will cause readdir to fail on this directory
      await import("node:fs/promises").then((fs) => fs.chmod(sub, 0o000));

      try {
        const rows = await listAllExpectations();
        expect(rows).toEqual([]);
      } finally {
        // Restore permissions so cleanup works
        await import("node:fs/promises").then((fs) => fs.chmod(sub, 0o755));
      }
    },
  );

  it("throws when GREAT_EXPECTATIONS_RESULTS_DIR is unset", async () => {
    delete process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];
    await expect(listAllExpectations()).rejects.toThrow(/GREAT_EXPECTATIONS_RESULTS_DIR/);
  });
});

describe("resultsDir", () => {
  const originalEnv = process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];
    } else {
      process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = originalEnv;
    }
  });

  it("returns the resolved path when GREAT_EXPECTATIONS_RESULTS_DIR is set", () => {
    const targetDir = join(tmpdir(), "gx-results");
    process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = targetDir;
    expect(resultsDir()).toBe(resolve(targetDir));
  });

  it("throws an error when GREAT_EXPECTATIONS_RESULTS_DIR is not set", () => {
    delete process.env["GREAT_EXPECTATIONS_RESULTS_DIR"];
    expect(() => resultsDir()).toThrow("GREAT_EXPECTATIONS_RESULTS_DIR is not set");
  });

  it("throws an error when GREAT_EXPECTATIONS_RESULTS_DIR is an empty string", () => {
    process.env["GREAT_EXPECTATIONS_RESULTS_DIR"] = "   ";
    expect(() => resultsDir()).toThrow("GREAT_EXPECTATIONS_RESULTS_DIR is not set");
  });
});
