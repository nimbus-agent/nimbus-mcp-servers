import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  caught,
  type FetchStub,
  type StubReply,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { azureRead, azureWrite } from "../src/client.ts";
import { azureSettings, requireListed } from "../src/settings.ts";
import { ENV, ORG, refusal, SENT_TOKEN, SIGN_IN, serve, TOKEN } from "./fake-azure-devops.ts";

let http: FetchStub | undefined;

afterEach(() => {
  http?.restore();
  http = undefined;
});

const PATH = "/_apis/wit/workitems/6?api-version=7.1";
const CHANGE = {
  method: "PATCH",
  path: PATH,
  contentType: "application/json-patch+json",
  body: [{ op: "test", path: "/rev", value: 8 }],
} as const;

const read = (env: Record<string, string | undefined> = {}) =>
  withEnv({ ...ENV, ...env }, async () => azureRead(azureSettings(), PATH));
const write = () => withEnv(ENV, async () => azureWrite(azureSettings(), CHANGE));

const messageOf = async (run: Promise<unknown>): Promise<string> =>
  ((await caught(run)) as Error).message;

const UNCHANGED = "; nothing was changed";
const MAYBE = "; the change may have been applied, look at it in Azure DevOps before calling again";

describe("a request", () => {
  it("goes to the fixed host with the token as Basic, and asks for no redirect to be followed", async () => {
    http = serve('{"id":6}');
    expect(await read()).toEqual({ id: 6 });
    expect(http.only.url).toBe(`${ORG}${PATH}`);
    expect(http.only.method).toBe("GET");
    expect(http.only.headers["authorization"]).toBe(`Basic ${SENT_TOKEN}`);
    expect(http.only.redirect).toBe("manual");
  });

  it("sends a change once, with its content type and body", async () => {
    http = serve('{"id":6}');
    expect(await write()).toEqual({ id: 6 });
    expect(http.only.method).toBe("PATCH");
    expect(http.only.headers["content-type"]).toBe("application/json-patch+json");
    expect(JSON.parse(http.only.body ?? "")).toEqual([{ op: "test", path: "/rev", value: 8 }]);
  });

  it("uses the organization and token there are at the time of the call", async () => {
    http = serve("{}");
    await read();
    await read({ AZURE_DEVOPS_ORG: "other", AZURE_DEVOPS_TOKEN: "another-token" });
    expect(http.calls[1]?.url).toStartWith("https://dev.azure.com/other/");
    const sent = Buffer.from(":another-token").toString("base64");
    expect(http.calls[1]?.headers["authorization"]).toBe(`Basic ${sent}`);
  });
});

describe("settings that cannot be used send nothing", () => {
  const cases: ReadonlyArray<readonly [string, Record<string, string | undefined>, RegExp]> = [
    ["no organization", { AZURE_DEVOPS_ORG: undefined }, /AZURE_DEVOPS_ORG/],
    ["an organization with a path", { AZURE_DEVOPS_ORG: "a/b" }, /AZURE_DEVOPS_ORG/],
    ["an organization with a host", { AZURE_DEVOPS_ORG: "x@evil.example" }, /AZURE_DEVOPS_ORG/],
    ["no token", { AZURE_DEVOPS_TOKEN: undefined }, /AZURE_DEVOPS_TOKEN/],
    ["an empty token", { AZURE_DEVOPS_TOKEN: "" }, /AZURE_DEVOPS_TOKEN/],
    ["a token with a line break", { AZURE_DEVOPS_TOKEN: "abc\n" }, /AZURE_DEVOPS_TOKEN/],
    ["a list that is no JSON", { AZURE_DEVOPS_PROJECTS: "Payments" }, /AZURE_DEVOPS_PROJECTS/],
    ["an empty setting", { AZURE_DEVOPS_PROJECTS: "" }, /AZURE_DEVOPS_PROJECTS/],
    ["an empty list", { AZURE_DEVOPS_PROJECTS: "[]" }, /AZURE_DEVOPS_PROJECTS/],
    ["a blank name", { AZURE_DEVOPS_PROJECTS: '["  "]' }, /AZURE_DEVOPS_PROJECTS/],
    ["a list of numbers", { AZURE_DEVOPS_PROJECTS: "[1]" }, /AZURE_DEVOPS_PROJECTS/],
  ];
  for (const [name, env, message] of cases) {
    it(name, async () => {
      http = serve("{}");
      expect(await messageOf(read(env))).toMatch(message);
      expect(http.calls).toEqual([]);
    });
  }

  it("a listed project is found whatever its case, another is refused by name", async () => {
    await withEnv({ ...ENV, AZURE_DEVOPS_PROJECTS: '["web SHOP"]' }, async () => {
      expect(() => requireListed(azureSettings(), "Web Shop")).not.toThrow();
      expect(() => requireListed(azureSettings(), "Payroll")).toThrow(
        'project "Payroll" is not in AZURE_DEVOPS_PROJECTS',
      );
    });
    await withEnv(ENV, async () => {
      expect(() => requireListed(azureSettings(), "Payroll")).not.toThrow();
    });
  });
});

const SIGN_IN_TEXT = "Azure DevOps did not accept the token: sign in again";
const html = { "Content-Type": "text/html; charset=utf-8" };

/** What came back, what a caller is told, and whether a change is then known not to have run. */
const FAILURES: ReadonlyArray<readonly [string, StubReply, string, boolean]> = [
  ["401", { status: 401, body: refusal("no") }, SIGN_IN_TEXT, true],
  ["the sign-in page", { status: 302, headers: { Location: SIGN_IN } }, SIGN_IN_TEXT, true],
  [
    "the sign-in page on the same host",
    { status: 302, headers: { Location: "/_signin?x=1" } },
    SIGN_IN_TEXT,
    true,
  ],
  [
    "the sign-in of Microsoft",
    { status: 302, headers: { Location: "https://login.microsoftonline.com/common/oauth2" } },
    SIGN_IN_TEXT,
    true,
  ],
  ["203 with a page", { status: 203, headers: html, body: "<html>" }, SIGN_IN_TEXT, true],
  [
    "203 with data",
    { status: 203, headers: { "Content-Type": "application/json" }, body: "{}" },
    "Azure DevOps 203: an answer from somewhere in between",
    false,
  ],
  [
    "a redirect on the same host",
    { status: 302, headers: { Location: "/contoso/elsewhere" } },
    "Azure DevOps answered with a redirect (302); refused",
    false,
  ],
  [
    "a redirect to another host",
    { status: 307, headers: { Location: "https://evil.example/_signin" } },
    "Azure DevOps answered with a redirect (307); refused",
    false,
  ],
  [
    "a redirect without an address",
    { status: 302 },
    "Azure DevOps answered with a redirect (302); refused",
    false,
  ],
  [
    "403",
    { status: 403, body: refusal("TF237111: no permission") },
    "Azure DevOps 403: the token may lack Work Items (Read & write), or a rule forbids it: TF237111: no permission",
    true,
  ],
  [
    "404",
    { status: 404, body: refusal("TF401232: Work item 6 does not exist") },
    "Azure DevOps 404: TF401232: Work item 6 does not exist",
    true,
  ],
  [
    "412",
    { status: 412, body: refusal("VS403351: Test Operation for path /rev failed") },
    "Azure DevOps 412: the ticket has changed meanwhile; read it again",
    true,
  ],
  [
    "429",
    { status: 429, headers: { "Retry-After": "30" }, body: "slow" },
    "Azure DevOps 429: too many requests; try again in 30 s",
    true,
  ],
  [
    "429 without a time",
    { status: 429, headers: { "Retry-After": "soon" }, body: "slow" },
    "Azure DevOps 429: too many requests",
    true,
  ],
  ["408", { status: 408, body: "" }, "Azure DevOps 408: no reason given", false],
  ["500", { status: 500, body: refusal("TF50") }, "Azure DevOps 500: TF50", false],
  ["200 that is no JSON", "<html>", "Azure DevOps: the answer is not a JSON object", false],
  ["200 with a list", "[]", "Azure DevOps: the answer is not a JSON object", false],
];

describe("a failure", () => {
  for (const [name, reply, text, sure] of FAILURES) {
    it(`${name}: the text of a read`, async () => {
      http = serve(reply);
      expect(await messageOf(read())).toBe(text);
      expect(http.calls).toHaveLength(1);
    });
    it(`${name}: a change ${sure ? "did not run" : "may have run"}`, async () => {
      http = serve(reply);
      expect(await messageOf(write())).toBe(`${text}${sure ? UNCHANGED : MAYBE}`);
      expect(http.calls).toHaveLength(1);
    });
  }

  it("no answer: a change may have run, and is not sent again", async () => {
    http = serve(() => {
      throw new Error("socket closed");
    });
    expect(await messageOf(read())).toBe("Azure DevOps: no answer (socket closed)");
    expect(await messageOf(write())).toBe(`Azure DevOps: no answer (socket closed)${MAYBE}`);
    expect(http.calls).toHaveLength(2);
  });

  it("an answer over 16 MiB is given up", async () => {
    http = serve(JSON.stringify({ id: 6, text: "x".repeat(16 * 1024 * 1024) }));
    const text = "Azure DevOps: the answer is over 16 MiB";
    expect(await messageOf(read())).toBe(text);
    expect(await messageOf(write())).toBe(`${text}${MAYBE}`);
  });

  it("cuts a long reason, and takes the token out before it does", async () => {
    const reason = `${"y".repeat(590)}${TOKEN} ${SENT_TOKEN} ${SENT_TOKEN.replace(/=+$/, "")}`;
    http = serve({ status: 400, body: refusal(reason) });
    const text = await messageOf(read());
    expect(text).toBe(`Azure DevOps 400: ${"y".repeat(590)}[redacted]...[truncated]`);
  });

  it("a refusal stays one when its text is too long to be read", async () => {
    const body = "x".repeat(16 * 1024 * 1024 + 1);
    for (const [status, text] of [
      [401, SIGN_IN_TEXT],
      [412, "Azure DevOps 412: the ticket has changed meanwhile; read it again"],
      [404, "Azure DevOps 404: no reason given"],
    ] as const) {
      const stub = serve({ status, body });
      const message = await messageOf(write());
      stub.restore();
      expect(message).toBe(text + UNCHANGED);
    }
  });

  it("takes the token out of a good answer too, written plainly or with escapes", async () => {
    const escaped = Array.from(
      TOKEN,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ).join("");
    http = serve(`{"id":6,"fields":{"title":"a ${TOKEN}","tags":["b ${escaped}"]}}`);
    expect(await read()).toEqual({
      id: 6,
      fields: { title: "a [redacted]", tags: ["b [redacted]"] },
    });
  });

  it("takes out a token that comes back in an escaped form, also where the text is cut", async () => {
    const escaped = Array.from(
      SENT_TOKEN,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    http = serve({ status: 400, body: `{"message":"${"y".repeat(580)}${escaped.join("")}"}` });
    expect(await messageOf(read())).toBe(`Azure DevOps 400: ${"y".repeat(580)}[redacted]`);
  });

  it("the time limit also ends an answer that has begun and never ends", async () => {
    const limit = new AbortController();
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => limit.signal);
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'));
          init.signal?.addEventListener("abort", () => controller.error(new Error("too late")));
          setTimeout(() => limit.abort(), 5);
        },
      });
      return new Response(body);
    }) as unknown as typeof fetch;
    try {
      expect(await messageOf(write())).toBe(
        `Azure DevOps: the answer was cut off (too late)${MAYBE}`,
      );
      expect(timeout).toHaveBeenCalledWith(15_000);
    } finally {
      globalThis.fetch = original;
      timeout.mockRestore();
    }
  });

  it("never shows the token, whatever it comes back in", async () => {
    const echo = `${TOKEN} ${SENT_TOKEN} ${SENT_TOKEN.replace(/=+$/, "")}`;
    const replies: StubReply[] = [
      { status: 400, body: echo },
      { status: 403, body: refusal(echo) },
      { status: 500, body: echo },
    ];
    for (const reply of replies) {
      const stub = serve(reply);
      const text = await messageOf(write());
      stub.restore();
      expect(text).toContain("[redacted]");
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(SENT_TOKEN.replace(/=+$/, ""));
    }
    http = serve(() => {
      throw new Error(`could not send ${echo}`);
    });
    expect(await messageOf(read())).not.toContain(TOKEN);
  });
});
