import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type FetchStub,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { API_KEY, configured, REST, toolsAt } from "./fixtures.ts";

const SCHEMA = {
  schema: {
    name: "Environment",
    include_in_reports: "true",
    rules: [{ type: "categorize", asset: "AwsAsset", tag_field: ["env"], ref_id: "9" }],
    merges: [],
    constants: [
      { type: "Static Group", list: [{ ref_id: "12", name: "Prod" }] },
      { type: "AwsUser", list: [{ ref_id: "13", name: "jane.doe" }] },
      { type: "Dynamic Group Block", list: [{ ref_id: "9", name: "AWS Assets" }, {}] },
    ],
  },
};

let http: FetchStub | undefined;

function call(tool: string, args: Record<string, unknown>, reply: StubReply): Promise<unknown> {
  http?.restore();
  http = stubFetch(reply);
  return configured(() => toolsAt().callJson(tool, args));
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("cloudhealth_perspective_list", () => {
  const LIST = JSON.stringify({ "181": { name: "Function", active: true }, "650": {} });

  it("lists the active perspectives, counting what it cannot read", async () => {
    expect(await call("cloudhealth_perspective_list", {}, LIST)).toEqual({
      items: [{ id: "181", name: "Function", active: true }],
      skipped: 1,
    });
    expect(http?.only.url).toBe(`${REST}/v1/perspective_schemas?active_only=true`);
    expect(JSON.stringify(http?.only.headers)).toContain(`Bearer ${API_KEY}`);
  });

  it("includes the archived ones when asked", async () => {
    await call("cloudhealth_perspective_list", { includeArchived: true }, LIST);
    expect(http?.only.url).toBe(`${REST}/v1/perspective_schemas?active_only=false`);
  });
});

describe("cloudhealth_perspective_get", () => {
  it("gives the rules and the groups, and no other named asset", async () => {
    const answer = await call(
      "cloudhealth_perspective_get",
      { perspectiveId: "181" },
      JSON.stringify(SCHEMA),
    );
    expect(answer).toEqual({
      id: "181",
      name: "Environment",
      includeInReports: true,
      rules: SCHEMA.schema.rules,
      merges: [],
      groups: [
        { id: "12", name: "Prod", type: "Static Group" },
        { id: "9", name: "AWS Assets", type: "Dynamic Group Block" },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain("jane.doe");
  });

  it("reads the include-in-reports flag in each form, and gives null when it cannot tell", async () => {
    for (const [sent, expected] of [
      [true, true],
      [false, false],
      ["false", false],
      ["yes", null],
      [undefined, null],
    ] as const) {
      const reply = JSON.stringify({ schema: { name: "E", include_in_reports: sent } });
      expect(
        await call("cloudhealth_perspective_get", { perspectiveId: "181" }, reply),
      ).toMatchObject({ includeInReports: expected });
    }
  });

  it("names an unknown one, and refuses an id that is not digits", async () => {
    await expect(
      call("cloudhealth_perspective_get", { perspectiveId: "181" }, { status: 404, body: "{}" }),
    ).rejects.toThrow("no CloudHealth perspective 181");
    await expect(
      call("cloudhealth_perspective_get", { perspectiveId: "../x" }, "{}"),
    ).rejects.toThrow("digits");
    expect(http?.calls).toHaveLength(0);
  });
});
