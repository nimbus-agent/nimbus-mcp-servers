import { describe, expect, it } from "bun:test";
import { shapeIncident, shapeOccurrence } from "../src/shape.ts";
import { plantedIncident, plantedOccurrence } from "./fixtures.ts";

const INCIDENT_KEYS = [
  "id",
  "date",
  "status",
  "severity",
  "validity",
  "secret_revoked",
  "occurrences_count",
  "regression",
  "incident_name",
  "risk_score",
  "triggered_at",
  "resolved_at",
  "ignored_at",
  "ignore_reason",
  "assignee_email",
  "gitguardian_url",
  "tags",
  "detector",
];
const DETECTOR_KEYS = ["name", "display_name", "nature", "family"];
const OCCURRENCE_KEYS = [
  "id",
  "incident_id",
  "kind",
  "sha",
  "date",
  "filepath",
  "presence",
  "change_type",
  "url",
  "author_name",
  "source",
];
const SOURCE_KEYS = ["id", "type", "full_name", "url"];

function sorted(o: object): string[] {
  return Object.keys(o).sort((a, b) => a.localeCompare(b));
}

function asObj(v: unknown): Record<string, unknown> {
  return v as Record<string, unknown>;
}

describe("shapeIncident", () => {
  it("emits exactly the allow-listed keys, and nothing planted", () => {
    const shaped = shapeIncident(plantedIncident());
    expect(sorted(shaped)).toEqual([...INCIDENT_KEYS].sort((a, b) => a.localeCompare(b)));
    expect(sorted(asObj(shaped["detector"]))).toEqual(
      [...DETECTOR_KEYS].sort((a, b) => a.localeCompare(b)),
    );
    expect(JSON.stringify(shaped)).not.toContain("PLANT-");
  });

  it("names each dropped field absent", () => {
    const shaped = shapeIncident(plantedIncident());
    for (const dropped of [
      "secret_hash",
      "hmsl_hash",
      "secret_id",
      "matches",
      "share_url",
      "feedback_list",
      "secret_presence",
      "author_info",
      "custom_tags",
      "destination_tickets",
      "occurrences",
      "public_exposure",
      "secret_value",
    ]) {
      expect(dropped in shaped).toBe(false);
    }
  });

  it("keeps the real values of the kept fields", () => {
    const shaped = shapeIncident(plantedIncident());
    expect(shaped["id"]).toBe(4242);
    expect(shaped["status"]).toBe("TRIGGERED");
    expect(shaped["secret_revoked"]).toBe(false);
    expect(shaped["risk_score"]).toBe(80);
    expect(shaped["tags"]).toEqual(["FROM_HISTORICAL_SCAN"]);
    expect(shaped["detector"]).toEqual({
      name: "slack_bot_token",
      display_name: "Slack Bot Token",
      nature: "specific",
      family: "api",
    });
  });

  it("turns a wrong-typed scalar into null", () => {
    const shaped = shapeIncident(
      plantedIncident({
        id: "4242",
        status: 5,
        secret_revoked: "no",
        risk_score: Number.NaN,
        regression: null,
      }),
    );
    expect(shaped["id"]).toBeNull();
    expect(shaped["status"]).toBeNull();
    expect(shaped["secret_revoked"]).toBeNull();
    expect(shaped["risk_score"]).toBeNull();
    expect(shaped["regression"]).toBeNull();
  });

  it("turns a non-array tags into [] and caps 60 tags at 50", () => {
    expect(shapeIncident(plantedIncident({ tags: "PLANT-TAGS" }))["tags"]).toEqual([]);
    const many = Array.from({ length: 60 }, (_, i) => `t${String(i)}`);
    const tags = shapeIncident(plantedIncident({ tags: many }))["tags"] as string[];
    expect(tags).toHaveLength(50);
    expect(tags[49]).toBe("t49");
  });

  it("accepts only integers as numbers", () => {
    const shaped = shapeIncident(
      plantedIncident({ id: 4242.5, risk_score: Infinity, occurrences_count: 3 }),
    );
    expect(shaped["id"]).toBeNull();
    expect(shaped["risk_score"]).toBeNull();
    expect(shaped["occurrences_count"]).toBe(3);
  });

  it("caps over-long strings", () => {
    const shaped = shapeIncident(
      plantedIncident({
        incident_name: "n".repeat(500),
        assignee_email: "e".repeat(500),
        gitguardian_url: `https://x/${"u".repeat(2000)}`,
        tags: ["g".repeat(500)],
      }),
    );
    expect((shaped["incident_name"] as string).length).toBe(200);
    expect((shaped["assignee_email"] as string).length).toBe(256);
    expect((shaped["gitguardian_url"] as string).length).toBe(1024);
    expect(((shaped["tags"] as string[])[0] as string).length).toBe(256);
  });

  it("turns a non-object detector into null, and caps its strings", () => {
    expect(shapeIncident(plantedIncident({ detector: "PLANT-D" }))["detector"]).toBeNull();
    expect(shapeIncident(plantedIncident({ detector: [1] }))["detector"]).toBeNull();
    expect(shapeIncident(plantedIncident({ detector: null }))["detector"]).toBeNull();
    const d = asObj(
      shapeIncident(plantedIncident({ detector: { name: "n".repeat(900), family: 3 } }))[
        "detector"
      ],
    );
    expect((d["name"] as string).length).toBe(256);
    expect(d["family"]).toBeNull();
    expect(d["display_name"]).toBeNull();
  });

  it("shapes a missing or non-object input to all-null fields", () => {
    const shaped = shapeIncident(null);
    expect(sorted(shaped)).toEqual([...INCIDENT_KEYS].sort((a, b) => a.localeCompare(b)));
    expect(shaped["id"]).toBeNull();
    expect(shaped["tags"]).toEqual([]);
    expect(shaped["detector"]).toBeNull();
  });
});

describe("shapeOccurrence", () => {
  it("emits exactly the allow-listed keys, and nothing planted", () => {
    const shaped = shapeOccurrence(plantedOccurrence());
    expect(sorted(shaped)).toEqual([...OCCURRENCE_KEYS].sort((a, b) => a.localeCompare(b)));
    expect(sorted(asObj(shaped["source"]))).toEqual(
      [...SOURCE_KEYS].sort((a, b) => a.localeCompare(b)),
    );
    expect(JSON.stringify(shaped)).not.toContain("PLANT-");
    for (const dropped of ["matches", "author_info", "secret_value", "tags", "incident_name"]) {
      expect(dropped in shaped).toBe(false);
    }
  });

  it("keeps the real values", () => {
    const shaped = shapeOccurrence(plantedOccurrence());
    expect(shaped["filepath"]).toBe("config.py");
    expect(shaped["sha"]).toBe("abc123");
    expect(shaped["source"]).toEqual({
      id: 55,
      type: "github",
      full_name: "acme/api",
      url: "https://github.com/acme/api",
    });
  });

  it("types, caps and nulls like the incident", () => {
    const shaped = shapeOccurrence(
      plantedOccurrence({
        id: "x",
        filepath: "p".repeat(2000),
        url: "u".repeat(2000),
        author_name: "a".repeat(300),
        source: "PLANT-S",
      }),
    );
    expect(shaped["id"]).toBeNull();
    expect((shaped["filepath"] as string).length).toBe(1024);
    expect((shaped["url"] as string).length).toBe(1024);
    expect((shaped["author_name"] as string).length).toBe(256);
    expect(shaped["source"]).toBeNull();
    expect(shapeOccurrence(undefined)["source"]).toBeNull();
  });
});
