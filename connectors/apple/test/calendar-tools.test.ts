import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { captureStandaloneTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import type { CalDavClient, CalendarRef } from "../src/caldav-core.ts";
import { registerAppleCalendarTools } from "../src/calendar-tools.ts";
import { makeFakeCalDavClient, parseResult, stubServer, WORK_CAL } from "./calendar-fixtures.ts";

// These cases exercise the TOOL SURFACE, not the consent gate, and pass a minimal fake server.
// Gateway mode is the shape they were written against: the connector registers everything and
// executor.ts (I2) is the gate there. Reset on BOTH sides — bun test runs many files in ONE
// process, so an unreset lock would change every file that runs after this one.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});
afterEach(() => {
  resetConnectorModeForTests();
});

// ---------------------------------------------------------------------------
// apple_calendar_event_delete
// ---------------------------------------------------------------------------

describe("apple_calendar_event_delete", () => {
  it("calls deleteEvent with the provided href and returns { deleted: true }", async () => {
    const { client, deleteCalls } = makeFakeCalDavClient();
    const { server, tools } = stubServer();

    registerAppleCalendarTools(server as never, {
      calendar: client,
      now: () => "20260601T000000Z",
    });

    const result = parseResult(
      await tools.apple_calendar_event_delete({
        href: "/calendars/work/event1.ics",
      }),
    ) as { deleted: boolean };

    expect(result.deleted).toBe(true);
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]).toBe("/calendars/work/event1.ics");
  });

  it("propagates errors from deleteEvent", async () => {
    const { client } = makeFakeCalDavClient({
      deleteEvent: async () => {
        throw new Error("404 Not Found");
      },
    });
    const { server, tools } = stubServer();

    registerAppleCalendarTools(server as never, {
      calendar: client,
      now: () => "20260601T000000Z",
    });

    await expect(
      tools.apple_calendar_event_delete({ href: "/calendars/work/gone.ics" }),
    ).rejects.toThrow("404 Not Found");
  });
});

describe("apple calendar write tools in STANDALONE mode", () => {
  // The consent config — scopeTargetOf and capturePreState — only executes on the guarded path,
  // which gateway mode skips entirely. Without a standalone case those arrows are never called and
  // the file sits below the branch floor, so this covers the behaviour AND the branches together.
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    process.env["NIMBUS_MCP_APPLE_WRITE_SCOPE"] = "calendar:work,calendar:default,calendar:Work";
  });
  afterEach(() => {
    resetConnectorModeForTests();
    delete process.env["NIMBUS_MCP_APPLE_WRITE_SCOPE"];
  });

  const WORK_EVENT = "https://caldav.icloud.com/calendars/work/e1.ics";
  let deleted: string[] = [];
  beforeEach(() => {
    deleted = [];
  });
  const client: CalDavClient = {
    listCalendars: async (): Promise<CalendarRef[]> => [],
    knownCalendars: () => [WORK_CAL],
    listEvents: async () => [],
    putEvent: async () => undefined,
    deleteEvent: async (href: string) => {
      deleted.push(href);
    },
  } as unknown as CalDavClient;

  /** The calendar tools on the real standalone server, for a client that answers every prompt. */
  function standaloneCapture(accept: boolean) {
    return captureStandaloneTools(
      (server: never) =>
        registerAppleCalendarTools(server, { calendar: client, now: () => "20260601T000000Z" }),
      {
        elicitation: true,
        ...(accept ? {} : { answer: { action: "decline", content: { confirm: false } } }),
      },
    );
  }
  const standalone = (accept: boolean) => standaloneCapture(accept).tools;

  it("an approved create runs, exercising scopeTargetOf with an explicit calendar", async () => {
    // It reaches the CONNECTOR's own error, not a gate refusal — which is the point: scope
    // matched, consent was granted, and the handler ran. The stub exposes no calendars.
    await expect(
      standalone(true).call("apple_calendar_event_create", {
        calendar: "work",
        summary: "s",
        start: "20260601T000000Z",
        end: "20260601T010000Z",
      }),
    ).rejects.toThrow(/Calendar "work" not found/);
  });

  it('an omitted calendar scopes to "default" — the nullish arm', async () => {
    // Scoped to "default" via the nullish arm, so it passes the allow-list and reaches the
    // connector's own error rather than being refused as out of scope.
    await expect(
      standalone(true).call("apple_calendar_event_create", {
        summary: "s",
        start: "20260601T000000Z",
        end: "20260601T010000Z",
      }),
    ).rejects.toThrow(/No calendar available/);
  });

  it("a DECLINED delete mutates nothing, and capturePreState never runs", async () => {
    const res = await standalone(false).call("apple_calendar_event_delete", { href: WORK_EVENT });
    expect(JSON.stringify(res)).toMatch(/not approved/i);
    expect(deleted).toEqual([]);
  });

  it("a delete is scoped by the NAME of the calendar the event is in, as create is", async () => {
    const { tools, prompts } = standaloneCapture(true);
    expect(await tools.callJson("apple_calendar_event_delete", { href: WORK_EVENT })).toEqual({
      deleted: true,
    });
    expect(deleted).toEqual([WORK_EVENT]);
    expect(prompts).toHaveLength(1);
  });

  it("a calendar:<href> term no longer allows a delete", async () => {
    process.env["NIMBUS_MCP_APPLE_WRITE_SCOPE"] = `calendar:${WORK_EVENT}`;
    const { tools, prompts } = standaloneCapture(true);
    expect(await tools.callJson("apple_calendar_event_delete", { href: WORK_EVENT })).toEqual({
      ok: false,
      error: "out of scope: calendar:Work is not in NIMBUS_MCP_APPLE_WRITE_SCOPE",
    });
    expect(deleted).toEqual([]);
    expect(prompts).toEqual([]);
  });

  it("an href under none of the user's calendars is refused before any prompt", async () => {
    const { tools, prompts } = standaloneCapture(true);
    for (const href of [
      "https://caldav.icloud.com/calendars/work-evil/e1.ics",
      "https://evil.example/calendars/work/e1.ics",
      "/e/1.ics",
    ]) {
      expect(await tools.callJson("apple_calendar_event_delete", { href })).toMatchObject({
        ok: false,
        error: expect.stringContaining("href is not in one of your calendars"),
      });
    }
    expect(deleted).toEqual([]);
    expect(prompts).toEqual([]);
  });
});
