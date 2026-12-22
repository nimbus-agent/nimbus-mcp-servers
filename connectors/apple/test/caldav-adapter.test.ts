// The CalDAV client adapter and its confinement to the calendar server.

import { describe, expect, it, setSystemTime } from "bun:test";
import { createAppleCalDavClient, type DavClientLike, icalTimestamp } from "../src/adapters.ts";

describe("createAppleCalDavClient", () => {
  const ICS =
    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:e1\r\nSUMMARY:Standup\r\nDTSTART:20260102T090000Z\r\nDTEND:20260102T091500Z\r\nEND:VEVENT\r\nEND:VCALENDAR";

  function fakeDav(overrides: Partial<DavClientLike> = {}): {
    dav: DavClientLike;
    calls: Record<string, unknown[]>;
  } {
    const calls: Record<string, unknown[]> = {};
    const record = (op: string, arg: unknown): void => {
      const seen = calls[op] ?? [];
      seen.push(arg);
      calls[op] = seen;
    };
    const dav: DavClientLike = {
      login: async () => {
        record("login", null);
        return undefined;
      },
      fetchCalendars: async () => {
        record("fetchCalendars", null);
        return [
          { url: "https://p01.icloud.test/cal/home/", displayName: "Home" },
          { url: "https://p01.icloud.test/cal/unnamed/", displayName: "" },
        ];
      },
      fetchCalendarObjects: async (p) => {
        record("fetchCalendarObjects", p);
        return [
          { url: "https://p01.icloud.test/cal/home/e1.ics", data: ICS },
          { url: "https://p01.icloud.test/cal/home/skip.ics", data: "" },
          { url: "https://p01.icloud.test/cal/home/nodata.ics" },
        ];
      },
      createCalendarObject: async (p) => {
        record("createCalendarObject", p);
        return undefined;
      },
      deleteCalendarObject: async (p) => {
        record("deleteCalendarObject", p);
        return undefined;
      },
      ...overrides,
    };
    return { dav, calls };
  }

  it("logs in through the bootstrap host before anything else", async () => {
    const fake = fakeDav();
    await createAppleCalDavClient("me@icloud.test", "pw", () => fake.dav).login();
    expect(fake.calls["login"]).toHaveLength(1);
  });

  it("falls back to the url as the display name when the calendar has none", async () => {
    const fake = fakeDav();
    const cals = await createAppleCalDavClient(
      "me@icloud.test",
      "pw",
      () => fake.dav,
    ).listCalendars();
    expect(cals).toEqual([
      { url: "https://p01.icloud.test/cal/home/", displayName: "Home" },
      {
        url: "https://p01.icloud.test/cal/unnamed/",
        displayName: "https://p01.icloud.test/cal/unnamed/",
      },
    ]);
  });

  it("asks the server to expand recurrences, and skips objects with no data", async () => {
    const fake = fakeDav();
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => fake.dav);
    const events = await client.listEvents(
      { url: "https://p01.icloud.test/cal/home/", displayName: "Home" },
      { startUtc: "20260101T000000Z", endUtc: "20260201T000000Z" },
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.href).toBe("https://p01.icloud.test/cal/home/e1.ics");
    expect(events[0]?.event.summary).toBe("Standup");
    const params = fake.calls["fetchCalendarObjects"]?.[0] as { expand?: boolean };
    expect(params.expand).toBe(true);
  });

  it("uses the discovered calendar object once listCalendars has run", async () => {
    const fake = fakeDav();
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => fake.dav);
    const ref = { url: "https://p01.icloud.test/cal/home/", displayName: "Home" };

    // Before discovery: a bare { url }.
    await client.listEvents(ref, { startUtc: "20260101T000000Z", endUtc: "20260201T000000Z" });
    const first = fake.calls["fetchCalendarObjects"]?.[0] as { calendar: unknown } | undefined;
    expect(first?.calendar).toEqual({ url: ref.url });

    // After discovery: the full DAVCalendar, which carries the account binding
    // tsdav needs to authenticate against the resolved host.
    await client.listCalendars();
    await client.listEvents(ref, { startUtc: "20260101T000000Z", endUtc: "20260201T000000Z" });
    const second = fake.calls["fetchCalendarObjects"]?.[1] as { calendar: unknown } | undefined;
    expect(second?.calendar).toEqual({ url: ref.url, displayName: "Home" });
  });

  it("sanitises the uid into the object filename and returns the joined href", async () => {
    const fake = fakeDav();
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => fake.dav);
    const { href } = await client.putEvent(
      { url: "https://p01.icloud.test/cal/home", displayName: "Home" },
      "a/b#c",
      ICS,
    );
    const created = fake.calls["createCalendarObject"]?.[0] as { filename: string };
    expect(created.filename).not.toContain("/");
    expect(href).toBe(`https://p01.icloud.test/cal/home/${created.filename}`);
  });

  it("does not double the slash when the calendar url already ends in one", async () => {
    const fake = fakeDav();
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => fake.dav);
    const { href } = await client.putEvent(
      { url: "https://p01.icloud.test/cal/home/", displayName: "Home" },
      "e1",
      ICS,
    );
    expect(href).not.toContain("home//");
  });

  it("deletes unconditionally by href", async () => {
    const fake = fakeDav();
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => fake.dav);
    await client.deleteEvent("https://p01.icloud.test/cal/home/e1.ics");
    expect(fake.calls["deleteCalendarObject"]?.[0]).toEqual({
      calendarObject: { url: "https://p01.icloud.test/cal/home/e1.ics", etag: "" },
    });
  });
});

describe("icalTimestamp", () => {
  it("emits RFC 5545 basic format, not ISO-8601", () => {
    expect(icalTimestamp(new Date("2026-01-02T03:04:05.678Z"))).toBe("20260102T030405Z");
  });

  it("stamps the current time when given no date", () => {
    setSystemTime(new Date("2026-03-04T05:06:07.890Z"));
    try {
      expect(icalTimestamp()).toBe("20260304T050607Z");
    } finally {
      setSystemTime();
    }
  });
});

describe("createAppleCalDavClient href confinement (getEvent and deleteEvent)", () => {
  const HOME = "https://p01.icloud.test/cal/home/";
  const ICS = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:e1",
    "SUMMARY:Standup",
    "DTSTART:20260102T090000Z",
    "DTEND:20260102T091500Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  function setup(): {
    client: ReturnType<typeof createAppleCalDavClient>;
    calls: string[];
    fetched: unknown[];
  } {
    const calls: string[] = [];
    const fetched: unknown[] = [];
    const dav: DavClientLike = {
      login: async () => undefined,
      fetchCalendars: async () => {
        calls.push("fetchCalendars");
        return [{ url: HOME, displayName: "Home" }];
      },
      fetchCalendarObjects: async (p) => {
        calls.push("fetchCalendarObjects");
        fetched.push(p);
        return [{ url: `${HOME}e1.ics`, etag: '"etag-1"', data: ICS }];
      },
      createCalendarObject: async () => undefined,
      deleteCalendarObject: async () => {
        calls.push("deleteCalendarObject");
        return undefined;
      },
    };
    return { client: createAppleCalDavClient("me@icloud.test", "pw", () => dav), calls, fetched };
  }

  const OUTSIDE = [
    "https://evil.example/cal/home/e1.ics",
    "https://p01.icloud.test/cal/home-evil/e1.ics",
    "https://p01.icloud.test/cal/home/../other/e1.ics",
    "https://p01.icloud.test/cal/home/%2e%2e/other/e1.ics",
    "https://p01.icloud.test:8443/cal/home/e1.ics",
    "http://p01.icloud.test/cal/home/e1.ics",
    "https://p01.icloud.test@evil.example/cal/home/e1.ics",
    "https://me:pw@p01.icloud.test/cal/home/e1.ics",
    "/cal/home/e1.ics",
    HOME,
    "",
  ];

  it("getEvent discovers the calendars when none is cached, then fetches only that object, with its etag", async () => {
    const { client, calls, fetched } = setup();
    const got = await client.getEvent(`${HOME}e1.ics`);
    expect(calls).toEqual(["fetchCalendars", "fetchCalendarObjects"]);
    expect(got.etag).toBe('"etag-1"');
    expect(got.calendar).toBe("Home");
    expect(got.event.summary).toBe("Standup");
    expect(fetched[0]).toEqual({
      calendar: { url: HOME, displayName: "Home" },
      objectUrls: [`${HOME}e1.ics`],
    });
  });

  for (const href of OUTSIDE) {
    it(`getEvent refuses ${JSON.stringify(href)} before any object request`, async () => {
      const { client, calls } = setup();
      await expect(client.getEvent(href)).rejects.toThrow("href is not in one of your calendars");
      expect(calls).not.toContain("fetchCalendarObjects");
    });

    it(`deleteEvent refuses ${JSON.stringify(href)} before any delete request`, async () => {
      const { client, calls } = setup();
      await expect(client.deleteEvent(href)).rejects.toThrow(
        "href is not in one of your calendars",
      );
      expect(calls).not.toContain("deleteCalendarObject");
    });
  }

  it("getEvent reports an object that comes back with no event as not found", async () => {
    const dav: DavClientLike = {
      login: async () => undefined,
      fetchCalendars: async () => [{ url: HOME, displayName: "Home" }],
      fetchCalendarObjects: async () => [{ url: `${HOME}x.ics`, data: "" }],
      createCalendarObject: async () => undefined,
      deleteCalendarObject: async () => undefined,
    };
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => dav);
    await expect(client.getEvent(`${HOME}x.ics`)).rejects.toThrow("event not found");
  });
});

describe("createAppleCalDavClient confinement with a calendar url that has no trailing slash", () => {
  it("owns its own objects but not a sibling that shares its prefix", async () => {
    const deleted: string[] = [];
    const dav: DavClientLike = {
      login: async () => undefined,
      fetchCalendars: async () => [
        { url: "https://p01.icloud.test/cal/home", displayName: "Home" },
      ],
      fetchCalendarObjects: async () => [],
      createCalendarObject: async () => undefined,
      deleteCalendarObject: async (p) => {
        deleted.push(p.calendarObject.url);
        return undefined;
      },
    };
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => dav);
    await client.deleteEvent("https://p01.icloud.test/cal/home/e1.ics");
    await expect(
      client.deleteEvent("https://p01.icloud.test/cal/home-evil/e1.ics"),
    ).rejects.toThrow("href is not in one of your calendars");
    expect(deleted).toEqual(["https://p01.icloud.test/cal/home/e1.ics"]);
  });
});

describe("createAppleCalDavClient with a calendar whose url cannot be parsed", () => {
  it("skips it and still confines hrefs to the calendars that have one", async () => {
    const home = "https://p01.icloud.test/cal/home/";
    let asked = 0;
    const dav: DavClientLike = {
      login: async () => undefined,
      fetchCalendars: async () =>
        [
          { url: "not a url", displayName: "Broken" },
          { url: home, displayName: "Home" },
        ] as never,
      fetchCalendarObjects: async () => {
        asked += 1;
        return [];
      },
      createCalendarObject: async () => undefined,
      deleteCalendarObject: async () => undefined,
    };
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => dav);
    await expect(client.getEvent(`${home}e1.ics`)).rejects.toThrow("event not found");
    expect(asked).toBe(1);
    await expect(client.getEvent("https://p01.icloud.test/cal/other/e1.ics")).rejects.toThrow(
      "href is not in one of your calendars",
    );
    expect(asked).toBe(1);
  });
});
