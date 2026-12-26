/**
 * The limit on one standalone tool result (`shared/result-size-limit.ts`), at the wire.
 *
 * Found by a standalone test: against a server that answered every request with one 20 MB list,
 * fifteen read tools returned it whole, a result of 136 million characters.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inputRequired } from "@nimbus-dev/sdk/mcp-server";

import {
  ACCEPT,
  ARGS,
  ask as askConsent,
  kit,
  modernClient,
  useStandaloneKit,
} from "../scripts/consent-kit-wire-fixtures.ts";
import { createLayerServer, type LayerServer } from "./layer-server.ts";
import {
  DEFAULT_MAX_RESULT_BYTES,
  limitFor,
  MAX_RESULT_BYTES_ENV,
  OWN_BOUND_RESULT_BYTES,
  oversizeMessage,
  parseMaxResultBytes,
  resultBytes,
} from "./result-size-limit.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const MODERN = "2026-07-28";

type Reply = { result?: Record<string, unknown>; error?: { code: number; message: string } };

async function call(server: LayerServer, name: string): Promise<Reply> {
  const sent: Reply[] = [];
  const connection = server.layer.connect((m) => sent.push(m as unknown as Reply));
  await connection.receive({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name,
      arguments: {},
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN,
        "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
      },
    },
  });
  return sent[0] ?? {};
}

const textOf = (reply: Reply): string =>
  ((reply.result?.["content"] as Array<{ text?: string }> | undefined) ?? [])
    .map((c) => c.text ?? "")
    .join("");

const textResult = (text: string) => ({ content: [{ type: "text" as const, text }] });

const LIMIT = 2048;

afterEach(() => {
  delete process.env[MAX_RESULT_BYTES_ENV];
});

describe("the variable", () => {
  test("unset is 4 MiB, the gateway's own bound on one tool result", () => {
    expect(parseMaxResultBytes(undefined)).toBeUndefined();
    expect(limitFor("acme_list", undefined)).toBe(4 * 1024 * 1024);
    expect(DEFAULT_MAX_RESULT_BYTES).toBe(4_194_304);
  });

  test("plain digits from 1024 up are taken, with the whitespace around them ignored", () => {
    expect(parseMaxResultBytes("1024")).toBe(1024);
    expect(parseMaxResultBytes("  8388608\n")).toBe(8_388_608);
    expect(parseMaxResultBytes(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("anything else stops the connector, in words that name the variable and the value", () => {
    for (const raw of [
      "",
      "  ",
      "0",
      "1023",
      "-1",
      "+4096",
      "4096.0",
      "1e6",
      "0x1000",
      "Infinity",
      "4 MiB",
      "9007199254740992",
    ]) {
      expect(() => parseMaxResultBytes(raw)).toThrow(
        `NIMBUS_MCP_MAX_RESULT_BYTES=${JSON.stringify(raw)}: expected a whole number of bytes ` +
          "from 1024 to 9007199254740991; leave it unset for the default, 4194304",
      );
    }
  });

  test("is read when the server is built, so a bad value fails the start and not the first call", () => {
    process.env[MAX_RESULT_BYTES_ENV] = "lots";
    expect(() => createLayerServer({ name: "t", version: "0" })).toThrow(
      'NIMBUS_MCP_MAX_RESULT_BYTES="lots"',
    );
  });
});

describe("what a result weighs", () => {
  test("the UTF-8 bytes of every text block, plus structuredContent as serialised", () => {
    expect(resultBytes(textResult("abc"))).toBe(3);
    // Two UTF-16 code units, four bytes: the unit is the one the gateway and the connectors use.
    expect(resultBytes(textResult("\u{1F600}"))).toBe(4);
    expect(
      resultBytes({
        content: [
          { type: "text", text: "ab" },
          { type: "text", text: "cd" },
        ],
      }),
    ).toBe(4);
    expect(resultBytes({ content: [], structuredContent: { a: 1 } })).toBe(7);
  });

  test("a block with no text, and a result with no content array, weigh nothing", () => {
    expect(
      resultBytes({
        content: [{ type: "image", data: "xxxx" }, { type: "x", text: "y" }, null, 7],
      }),
    ).toBe(0);
    expect(resultBytes({})).toBe(0);
    expect(resultBytes({ content: "not an array" })).toBe(0);
  });
});

describe("a tool result on the standalone server", () => {
  const server = (): LayerServer =>
    createLayerServer({ name: "t", version: "0" }, { maxResultBytes: LIMIT });

  test("at the limit it is returned as it is", async () => {
    const s = server();
    s.tool("acme_list", "List.", {}, () => textResult("x".repeat(LIMIT)));
    const reply = await call(s, "acme_list");
    expect(reply.result?.["isError"]).toBeUndefined();
    expect(textOf(reply)).toHaveLength(LIMIT);
  });

  test("one byte over, the caller gets the reason and what to do, and none of the result", async () => {
    const s = server();
    s.tool("acme_list", "List.", {}, () => textResult("x".repeat(LIMIT + 1)));
    const reply = await call(s, "acme_list");
    expect(reply.result?.["isError"]).toBe(true);
    expect(textOf(reply)).toBe(
      "acme_list ran, but its result is 2,049 bytes, over the limit of 2,048 for one result, so " +
        "it was not returned. Ask for less: a smaller limit or page, a filter, or a narrower " +
        "path. NIMBUS_MCP_MAX_RESULT_BYTES changes the limit.",
    );
  });

  test("the sizes in the message are grouped by thousands", () => {
    expect(oversizeMessage("acme_get", 136_173_201, 4_194_304)).toContain(
      "is 136,173,201 bytes, over the limit of 4,194,304 for one result",
    );
  });

  test("a hidden character is weighed as it is sent: shown, not as it came", async () => {
    const s = server();
    s.tool("acme_list", "List.", {}, () => textResult("\u202E".repeat(600)));
    expect(textOf(await call(s, "acme_list"))).toStartWith("acme_list ran, but its result is ");
  });

  test("structuredContent counts, and so does a result the tool marked as an error", async () => {
    const s = server();
    s.registerTool("acme_struct", {}, () => ({
      content: [{ type: "text", text: "ok" }],
      structuredContent: { rows: "y".repeat(LIMIT) },
    }));
    s.registerTool("acme_failed", {}, () => ({
      ...textResult("z".repeat(LIMIT + 1)),
      isError: true,
    }));
    expect(textOf(await call(s, "acme_struct"))).toStartWith("acme_struct ran, but its result is ");
    const failed = await call(s, "acme_failed");
    expect(failed.result?.["isError"]).toBe(true);
    // Not "ran": the consent kit refuses a write before it runs with such a result.
    expect(textOf(failed)).toBe(
      "acme_failed answered with an error of 2,049 bytes, over the limit of 2,048 for one result, " +
        "so its text was not returned. If the tool writes, check whether it did before you try " +
        "again. NIMBUS_MCP_MAX_RESULT_BYTES changes the limit.",
    );
  });

  test("a request for input is not a result, and is passed on", async () => {
    const s = server();
    s.registerTool("acme_ask", {}, () =>
      inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: "m".repeat(LIMIT * 2),
            requestedSchema: { type: "object", properties: {} },
          }),
        },
      }),
    );
    const reply = await call(s, "acme_ask");
    expect(reply.result?.["resultType"]).toBe("input_required");
  });

  test("with no setting the limit is 4 MiB: a 3 MiB sync page passes, a 20 MB list does not", async () => {
    const s = createLayerServer({ name: "t", version: "0" });
    // The Readwise extension runs on this server and budgets a sync page at 3 MiB.
    s.tool("__nimbus_sync", "Sync.", {}, () => textResult("p".repeat(3 * 1024 * 1024)));
    s.tool("acme_list", "List.", {}, () => textResult("q".repeat(20_000_000)));
    expect((await call(s, "__nimbus_sync")).result?.["isError"]).toBeUndefined();
    expect(textOf(await call(s, "acme_list"))).toBe(
      "acme_list ran, but its result is 20,000,000 bytes, over the limit of 4,194,304 for one " +
        "result, so it was not returned. Ask for less: a smaller limit or page, a filter, or a " +
        "narrower path. NIMBUS_MCP_MAX_RESULT_BYTES changes the limit.",
    );
  });
});

describe("a tool with a larger bound of its own", () => {
  test("has its allowance with no setting, and a limit the user set in either direction", () => {
    expect(limitFor("acme_list", 4096)).toBe(4096);
    expect(limitFor("gdrive_file_download", undefined)).toBe(33 * 1024 * 1024);
    expect(limitFor("gdrive_file_download", 4096)).toBe(4096);
    expect(limitFor("gdrive_file_download", 64 * 1024 * 1024)).toBe(64 * 1024 * 1024);
    // An own member only: a tool cannot borrow a limit from the table's prototype.
    expect(limitFor("constructor", undefined)).toBe(DEFAULT_MAX_RESULT_BYTES);
    expect(limitFor("toString", undefined)).toBe(DEFAULT_MAX_RESULT_BYTES);
  });

  test("returns a result between the default and its allowance, unless the user set a limit", async () => {
    const download = async (set: string | undefined) => {
      if (set !== undefined) process.env[MAX_RESULT_BYTES_ENV] = set;
      const s = createLayerServer({ name: "t", version: "0" });
      const body = "b".repeat(DEFAULT_MAX_RESULT_BYTES + 1);
      s.tool("onedrive_item_download", "Download.", {}, () => textResult(body));
      return (await call(s, "onedrive_item_download")).result?.["isError"];
    };
    expect(await download(undefined)).toBeUndefined();
    expect(await download("65536")).toBe(true);
  });

  test("every allowance names a tool its connector registers, and covers that tool's own maximum", () => {
    const source = (path: string): string => readFileSync(join(ROOT, path), "utf8");
    const drive = source("connectors/google-drive/src/tools/reading.ts");
    const onedrive = source("connectors/onedrive/src/tools/reading.ts");
    const terraform = source("connectors/iac/src/tools/terraform-tools.ts");
    const run = source("connectors/iac/src/tools/terraform-run.ts");
    expect(Object.keys(OWN_BOUND_RESULT_BYTES).sort()).toEqual([
      "gdrive_file_download",
      "iac_terraform_show_json",
      "onedrive_item_download",
    ]);
    const MIB = 1024 * 1024;
    // Each source still states the maximum the allowance was sized for. base64 is 4/3 of the bytes,
    // and a text file is a JSON string: at worst every character is escaped to two.
    expect(drive).toContain('"gdrive_file_download"');
    expect(drive).toContain(".max(16 * 1024 * 1024)");
    expect(OWN_BOUND_RESULT_BYTES["gdrive_file_download"]).toBeGreaterThan(2 * 16 * MIB);
    expect(onedrive).toContain('"onedrive_item_download"');
    expect(onedrive).toContain(".max(8 * 1024 * 1024)");
    expect(OWN_BOUND_RESULT_BYTES["onedrive_item_download"]).toBeGreaterThan((8 * MIB * 4) / 3);
    // A plan is carried as a JSON string: at worst every character is escaped to two.
    expect(terraform).toContain('"iac_terraform_show_json"');
    expect(run).toContain("export const PLAN_JSON_MAX_BYTES = 4 * 1024 * 1024;");
    expect(OWN_BOUND_RESULT_BYTES["iac_terraform_show_json"]).toBeGreaterThan(2 * 4 * MIB);
  });
});

describe("a write whose result is over the limit", () => {
  useStandaloneKit();

  test("ran and is recorded as executed, and the caller is told it ran", async () => {
    process.env[MAX_RESULT_BYTES_ENV] = "1024";
    let ran = 0;
    const k = await kit({
      handler: () => {
        ran += 1;
        return Promise.resolve(textResult("w".repeat(5000)));
      },
    });
    const client = modernClient(k.server);
    const { state } = await askConsent(client);
    const done = await client.call(ARGS, {
      inputResponses: { confirm: ACCEPT },
      requestState: state,
    });
    expect(ran).toBe(1);
    expect(await k.audit()).toEqual(["requested", "accepted", "executed"]);
    expect(done.result?.["isError"]).toBe(true);
    const said = ((done.result?.["content"] as Array<{ text?: string }> | undefined) ?? [])
      .map((c) => c.text ?? "")
      .join("");
    expect(said).toStartWith("github_branch_delete ran, but its result is ");
    expect(said).toContain("so it was not returned");
  });
});
