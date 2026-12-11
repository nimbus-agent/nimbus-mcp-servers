import { describe, expect, it } from "bun:test";
import { createAppleCalDavClient, type DavClientLike } from "../src/adapters.ts";

// `knownCalendars()` is the synchronous view calendar-tools uses to name a calendar by its href. It
// reports only what discovery has already found: it never fetches.

function davWith(calendars: { url: string; displayName?: unknown }[]): {
  dav: DavClientLike;
  fetched: () => number;
} {
  let fetched = 0;
  const dav: DavClientLike = {
    login: async () => undefined,
    fetchCalendars: async () => {
      fetched += 1;
      return calendars as never;
    },
    fetchCalendarObjects: async () => [],
    createCalendarObject: async () => undefined,
    deleteCalendarObject: async () => undefined,
  };
  return { dav, fetched: () => fetched };
}

describe("createAppleCalDavClient knownCalendars", () => {
  it("is empty before discovery, and does not trigger it", () => {
    const { dav, fetched } = davWith([
      { url: "https://p01.icloud.test/cal/home/", displayName: "Home" },
    ]);
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => dav);
    expect(client.knownCalendars()).toEqual([]);
    expect(fetched()).toBe(0);
  });

  it("reports the discovered calendars, naming one without a usable display name by its url", async () => {
    const { dav } = davWith([
      { url: "https://p01.icloud.test/cal/home/", displayName: "Home" },
      { url: "https://p01.icloud.test/cal/blank/", displayName: "" },
      { url: "https://p01.icloud.test/cal/numeric/", displayName: 7 },
      { url: "https://p01.icloud.test/cal/none/" },
    ]);
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => dav);
    await client.listCalendars();
    expect(client.knownCalendars()).toEqual([
      { url: "https://p01.icloud.test/cal/home/", displayName: "Home" },
      {
        url: "https://p01.icloud.test/cal/blank/",
        displayName: "https://p01.icloud.test/cal/blank/",
      },
      {
        url: "https://p01.icloud.test/cal/numeric/",
        displayName: "https://p01.icloud.test/cal/numeric/",
      },
      {
        url: "https://p01.icloud.test/cal/none/",
        displayName: "https://p01.icloud.test/cal/none/",
      },
    ]);
  });

  it("forgets a calendar that a later discovery no longer lists", async () => {
    let round = 0;
    const rounds = [
      [{ url: "https://p01.icloud.test/cal/a/", displayName: "A" }],
      [{ url: "https://p01.icloud.test/cal/b/", displayName: "B" }],
    ];
    const { dav } = davWith([]);
    dav.fetchCalendars = async () => {
      const r = rounds[round] ?? [];
      round += 1;
      return r as never;
    };
    const client = createAppleCalDavClient("me@icloud.test", "pw", () => dav);
    await client.listCalendars();
    await client.listCalendars();
    expect(client.knownCalendars()).toEqual([
      { url: "https://p01.icloud.test/cal/b/", displayName: "B" },
    ]);
  });
});
