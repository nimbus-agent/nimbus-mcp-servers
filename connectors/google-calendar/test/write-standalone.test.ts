// Which tokens list the writes, and the writes outside the gateway.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureStandaloneTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGoogleCalendarTools } from "../src/tools.ts";
import {
  API,
  END,
  END_AFTER,
  FULL_SCOPE,
  gatewayTools,
  log,
  NO_UPDATE,
  RECURRING_ZONE,
  SAME_KIND,
  START,
  TIMED,
  TOGETHER,
  TOKEN,
} from "./write-fixtures.ts";

const READONLY_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

const READS = ["gcal_calendar_list", "gcal_event_get", "gcal_event_list"];
const WRITES = ["gcal_event_create", "gcal_event_delete", "gcal_event_update"];

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("google calendar writes are listed only for a token that can write", () => {
  beforeEach(() => {
    setConnectorMode("gateway");
  });

  it("hides every write when GOOGLE_OAUTH_SCOPES is unset or read-only", async () => {
    expect((await gatewayTools(undefined)).names()).toEqual(READS);
    expect((await gatewayTools(READONLY_SCOPE)).names()).toEqual(READS);
  });

  it("lists the three writes beside the reads for the calendar scope", async () => {
    expect((await gatewayTools(`${READONLY_SCOPE} ${FULL_SCOPE}`)).names()).toEqual(
      [...READS, ...WRITES].sort((a, b) => a.localeCompare(b)),
    );
  });
});

describe("google calendar writes (standalone mode)", () => {
  let auditDir: string;
  let auditLog: string;

  beforeEach(() => {
    setConnectorMode("standalone");
    auditDir = mkdtempSync(join(tmpdir(), "nimbus-gcal-audit-"));
    auditLog = join(auditDir, "audit.jsonl");
  });

  afterEach(() => {
    rmSync(auditDir, { recursive: true, force: true });
  });

  async function standalone(): Promise<ReturnType<typeof captureStandaloneTools>> {
    let cap: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv(
      {
        GOOGLE_OAUTH_SCOPES: FULL_SCOPE,
        NIMBUS_MCP_GOOGLE_CALENDAR_WRITE_SCOPE: "calendar:primary",
        NIMBUS_MCP_AUDIT_LOG: auditLog,
        NIMBUS_MCP_WRITE_BUDGET: undefined,
      },
      () => {
        cap = captureStandaloneTools(registerGoogleCalendarTools, { elicitation: true });
      },
    );
    if (cap === undefined) throw new Error("registration did not run");
    return cap;
  }

  function audited(outcome: string): Record<string, unknown> | undefined {
    return readFileSync(auditLog, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          (JSON.parse(l) as { entry: { outcome: string; detail: Record<string, unknown> } }).entry,
      )
      .find((e) => e.outcome === outcome)?.detail;
  }

  /** Call `name` and expect `{ ok: false, error }` with no prompt and no request. */
  async function refusedBeforePrompt(
    name: string,
    args: Record<string, unknown>,
    error: string,
  ): Promise<void> {
    const cap = await standalone();
    const stub = serve("{}");
    await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
      expect(await cap.tools.callJson(name, args)).toEqual({ ok: false, error });
    });
    expect(cap.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  }

  it("refuses an update with nothing to change before the prompt", async () => {
    await refusedBeforePrompt("gcal_event_update", { eventId: "e1" }, NO_UPDATE);
  });

  it("refuses an update moving only one end before the prompt", async () => {
    await refusedBeforePrompt("gcal_event_update", { eventId: "e1", start: START }, TOGETHER);
  });

  it("refuses an inverted or mixed range, and a zoneless recurrence, before the prompt", async () => {
    await refusedBeforePrompt("gcal_event_create", { ...TIMED, end: START }, END_AFTER);
    await refusedBeforePrompt(
      "gcal_event_create",
      { summary: "x", start: { date: "2026-12-01" }, end: END },
      SAME_KIND,
    );
    await refusedBeforePrompt(
      "gcal_event_create",
      {
        summary: "Standup",
        start: { dateTime: "2026-12-01T09:00:00Z" },
        end: { dateTime: "2026-12-01T09:15:00Z" },
        recurrence: ["RRULE:FREQ=DAILY"],
      },
      RECURRING_ZONE,
    );
  });

  it("asks a human about google_calendar.event.create, and sends the event once approved", async () => {
    const cap = await standalone();
    const stub = serve('{"id":"evt1"}');
    await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
      expect(await cap.tools.callJson("gcal_event_create", TIMED)).toEqual({ id: "evt1" });
    });
    expect(cap.prompts.map((p) => p.split("\n")[0])).toEqual([
      "Nimbus is about to perform google_calendar.event.create with:",
    ]);
    expect(log(stub)).toEqual([`POST ${API}/calendars/primary/events?sendUpdates=none`]);
  });

  it("update captures the event BEFORE the PATCH", async () => {
    const cap = await standalone();
    const event = JSON.stringify({
      id: "e1",
      status: "confirmed",
      summary: "Old",
      start: START,
      end: END,
      attendees: [{ email: "ada@example.com", responseStatus: "accepted" }],
      htmlLink: "https://calendar.google.com/x",
    });
    const stub = serve((req) => (req.method === "GET" ? event : '{"id":"e1"}'));
    await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
      await cap.tools.call("gcal_event_update", { eventId: "e1", summary: "New" });
    });
    expect(log(stub)).toEqual([
      `GET ${API}/calendars/primary/events/e1`,
      `PATCH ${API}/calendars/primary/events/e1?sendUpdates=none`,
    ]);
    expect(audited("executed")?.["preState"]).toEqual({
      id: "e1",
      status: "confirmed",
      summary: "Old",
      start: START,
      end: END,
      attendees: [{ email: "ada@example.com", responseStatus: "accepted" }],
    });
  });

  it("delete captures the event BEFORE the DELETE", async () => {
    const cap = await standalone();
    const event = JSON.stringify({
      id: "e1",
      summary: "Gone soon",
      start: START,
      end: END,
      recurrence: ["RRULE:FREQ=DAILY"],
    });
    const stub = serve((req) => (req.method === "GET" ? event : { status: 204, body: "" }));
    await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
      expect(await cap.tools.callJson("gcal_event_delete", { eventId: "e1" })).toEqual({
        deleted: true,
        calendarId: "primary",
        eventId: "e1",
      });
    });
    expect(log(stub)).toEqual([
      `GET ${API}/calendars/primary/events/e1`,
      `DELETE ${API}/calendars/primary/events/e1?sendUpdates=none`,
    ]);
    expect(audited("executed")?.["preState"]).toEqual({
      id: "e1",
      summary: "Gone soon",
      start: START,
      end: END,
      recurrence: ["RRULE:FREQ=DAILY"],
    });
  });

  it("records an unreadable event as unresolved rather than failing the capture", async () => {
    const cap = await standalone();
    serve((req) =>
      req.method === "GET" ? { status: 404, body: "nope" } : { status: 410, body: "" },
    );
    await withEnv({ GOOGLE_OAUTH_ACCESS_TOKEN: TOKEN }, async () => {
      await cap.tools.call("gcal_event_delete", { eventId: "e1" });
    });
    expect(audited("executed")?.["preState"]).toEqual({ resolved: false, status: 404 });
  });
});
