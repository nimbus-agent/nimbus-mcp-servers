// Listing and reading data models over a real directory.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDataModel, listDataModels } from "../src/profile.ts";

// ---------------------------------------------------------------------------
// Shared temp root (for assertWithinDataDir tests)
// ---------------------------------------------------------------------------

let TMP_ROOT: string;
beforeAll(() => {
  TMP_ROOT = mkdtempSync(join(tmpdir(), "nimbus-dp-br-"));
});
afterAll(() => {
  if (TMP_ROOT) {
    rmSync(TMP_ROOT, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Integration: listDataModels + getDataModel — uncovered extensions, nested dirs,
//   jsonl row-count, ndjson, unreadable dir
// ---------------------------------------------------------------------------

describe("listDataModels / getDataModel — additional branches (real fs)", () => {
  let dir: string;
  let prevDataprofileDir: string | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nimbus-dp-br-int-"));
    prevDataprofileDir = process.env["DATAPROFILE_DIR"];
    process.env["DATAPROFILE_DIR"] = dir;
  });
  afterEach(async () => {
    if (prevDataprofileDir === undefined) {
      delete process.env["DATAPROFILE_DIR"];
    } else {
      process.env["DATAPROFILE_DIR"] = prevDataprofileDir;
    }
    await rm(dir, { recursive: true, force: true });
  });

  test(".ndjson extension is recognized as jsonl format", async () => {
    await writeFile(join(dir, "events.ndjson"), '{"ts":1}\n{"ts":2}\n', "utf8");
    const models = await listDataModels();
    expect(models).toHaveLength(1);
    expect(models[0]?.format).toBe("jsonl");
    expect(models[0]?.relativePath).toBe("events.ndjson");
  });

  test("unknown extension (.txt) is ignored", async () => {
    await writeFile(join(dir, "readme.txt"), "ignore me", "utf8");
    const models = await listDataModels();
    expect(models).toHaveLength(0);
  });

  test("a file with no extension at all is ignored, beside one that is profiled", async () => {
    await writeFile(join(dir, "Makefile"), "a,b\n1,2\n", "utf8");
    await writeFile(join(dir, "data.csv"), "a,b\n1,2\n", "utf8");
    const models = await listDataModels();
    expect(models.map((m) => m.relativePath)).toEqual(["data.csv"]);
    expect(await getDataModel("Makefile")).toBeNull();
  });

  test("nested subdirectory files are discovered", async () => {
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "sub", "nested.csv"), "col\nval\n", "utf8");
    const models = await listDataModels();
    expect(models).toHaveLength(1);
    // relative path uses the OS separator — normalise for assertion
    expect(models[0]?.relativePath.replace(/\\/g, "/")).toBe("sub/nested.csv");
  });

  test("jsonl row-count estimate is correct (rows excluding nothing — no header)", async () => {
    // 3 JSON lines
    await writeFile(join(dir, "lines.jsonl"), '{"x":1}\n{"x":2}\n{"x":3}\n', "utf8");
    const model = await getDataModel("lines.jsonl");
    expect(model?.rowCountEstimate).toBe(3);
    expect(model?.columns).toEqual([{ name: "x", type: "number" }]);
  });

  test("csv row-count excludes header row", async () => {
    await writeFile(join(dir, "data.csv"), "a,b\n1,2\n3,4\n", "utf8");
    const model = await getDataModel("data.csv");
    expect(model?.rowCountEstimate).toBe(2);
    expect(model?.columns.map((c) => c.name)).toEqual(["a", "b"]);
  });

  test("csv with no trailing newline: row count is correct", async () => {
    // 1 header + 1 data row, no trailing newline
    await writeFile(join(dir, "notail.csv"), "a,b\n1,2", "utf8");
    const model = await getDataModel("notail.csv");
    expect(model?.rowCountEstimate).toBe(1);
  });

  test("json file containing an array-of-objects profile", async () => {
    await writeFile(
      join(dir, "arr.json"),
      JSON.stringify([
        { name: "alice", age: 30 },
        { name: "bob", age: 25 },
      ]),
      "utf8",
    );
    const model = await getDataModel("arr.json");
    expect(model?.rowCountEstimate).toBe(2);
    expect(model?.columns.map((c) => c.name)).toEqual(["name", "age"]);
  });

  test("json file containing a plain object has null rowCountEstimate", async () => {
    await writeFile(join(dir, "obj.json"), JSON.stringify({ key: "val", num: 1 }), "utf8");
    const model = await getDataModel("obj.json");
    expect(model?.rowCountEstimate).toBeNull();
    expect(model?.columns.map((c) => c.name)).toEqual(["key", "num"]);
  });

  test("json file containing primitive (invalid shape) returns empty columns", async () => {
    await writeFile(join(dir, "prim.json"), "42", "utf8");
    const model = await getDataModel("prim.json");
    expect(model?.columns).toEqual([]);
    expect(model?.rowCountEstimate).toBeNull();
  });

  test("getDataModel returns null for unknown extension", async () => {
    // no file needed — extension check happens before file access
    const model = await getDataModel("notes.xml");
    expect(model).toBeNull();
  });

  test("a file named .parquet that is not Parquet says so when asked for by name", async () => {
    await writeFile(join(dir, "bad.parquet"), "garbage", "utf8");
    // The real reader, on bytes that are not Parquet.
    await expect(getDataModel("bad.parquet")).rejects.toThrow(
      "bad.parquet could not be profiled: its Parquet footer could not be read",
    );
    expect(await listDataModels()).toEqual([]);
  });

  test("a folder named like a Parquet file is no data file: null, on every platform", async () => {
    // POSIX opens a folder and reports a size for it; without the is-a-file check that would
    // read as "there, footer unreadable".
    await mkdir(join(dir, "folder.parquet"));
    expect(await getDataModel("folder.parquet")).toBeNull();
  });

  test("listDataModels skips parquet when reader returns null", async () => {
    await writeFile(join(dir, "skip.parquet"), "not real parquet", "utf8");
    await writeFile(join(dir, "real.csv"), "a\n1\n", "utf8");
    const models = await listDataModels(async () => null);
    // skip.parquet silently dropped; real.csv still shows up
    expect(models.map((m) => m.relativePath)).toEqual(["real.csv"]);
  });

  test("jsonl file with a single-field first line: columns inferred from first line only", async () => {
    await writeFile(join(dir, "single.jsonl"), '{"only":"val"}\n', "utf8");
    const model = await getDataModel("single.jsonl");
    expect(model?.columns).toEqual([{ name: "only", type: "string" }]);
    expect(model?.rowCountEstimate).toBe(1);
  });

  test("jsonl first line that is not a JSON object returns empty columns", async () => {
    await writeFile(join(dir, "bad.jsonl"), "not-json-at-all\nstill-bad\n", "utf8");
    const model = await getDataModel("bad.jsonl");
    expect(model?.columns).toEqual([]);
    // row count is still derived from newline count
    expect(model?.rowCountEstimate).toBe(2);
  });

  test("jsonl first line that is a JSON array returns empty columns", async () => {
    await writeFile(join(dir, "arr.jsonl"), "[1,2,3]\n[4,5,6]\n", "utf8");
    const model = await getDataModel("arr.jsonl");
    expect(model?.columns).toEqual([]);
    expect(model?.rowCountEstimate).toBe(2);
  });

  test("csv file with a single line (no newline, no data rows) returns 0 rows", async () => {
    // CSV: header only, no trailing newline  → rows = 0
    await writeFile(join(dir, "headonly.csv"), "x,y,z", "utf8");
    const model = await getDataModel("headonly.csv");
    // firstLineAndRows: idx==-1 → firstLine=entire text; nl=0; text doesn't end \n → nl+1=1; CSV subtracts 1 → 0
    expect(model?.rowCountEstimate).toBe(0);
    expect(model?.columns.map((c) => c.name)).toEqual(["x", "y", "z"]);
  });

  test("parquet with bigint row count is converted to number", async () => {
    await writeFile(join(dir, "big.parquet"), "x", "utf8");
    const fakeReader = async () => ({
      schema: [{ name: "col", type: "INT32" }],
      num_rows: 1000n,
    });
    const model = await getDataModel("big.parquet", fakeReader);
    expect(model?.rowCountEstimate).toBe(1000);
    expect(model?.columns).toEqual([{ name: "col", type: "INT32" }]);
  });
});
