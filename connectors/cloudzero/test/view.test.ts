import { describe, expect, it } from "bun:test";
import { cloudzeroView } from "../src/view.ts";
import { SECRETS, VIEW } from "./fixtures.ts";

describe("cloudzeroView", () => {
  it("keeps the allow-listed fields and counts the recipients", () => {
    expect(cloudzeroView(VIEW)).toEqual({
      id: "v_1",
      name: "Production",
      principalDimension: "Service",
      filter: { accounts: ["123456789012"] },
      visibility: "shared",
      lastUpdated: "1766400000",
      notifications: { weekly: true, monthly: false },
      alertRecipients: { emailCount: 2, slackChannelCount: 1, includeAllOrganizers: true },
    });
  });

  it("never carries a recipient or a user id", () => {
    const text = JSON.stringify(cloudzeroView(VIEW));
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it("reads missing recipients and notifications as none and unknown", () => {
    const { connections: _c, notifications: _n, ...bare } = VIEW;
    expect(cloudzeroView({ ...bare, connections: {} })).toMatchObject({
      notifications: null,
      alertRecipients: { emailCount: 0, slackChannelCount: 0, includeAllOrganizers: false },
    });
  });

  it("keeps only string filter values", () => {
    expect(
      cloudzeroView({ ...VIEW, filter: { a: ["x", 3, null], b: "not a list" } })?.filter,
    ).toEqual({ a: ["x"] });
  });

  it("is null without an id or a name", () => {
    expect(cloudzeroView({ ...VIEW, id: undefined })).toBeNull();
    expect(cloudzeroView({ ...VIEW, name: "" })).toBeNull();
    expect(cloudzeroView("nope")).toBeNull();
  });
});
