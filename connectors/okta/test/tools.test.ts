import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerOktaTools } from "../src/tools.ts";

const ORG = "https://acme.okta.example";
const TOKEN = "fake-okta-token-value";
const USER = "00u118oQYT4TBGuay0g4";
const USER_URL = `${ORG}/api/v1/users/${USER}`;
const LOGIN = "sam@example.test";
const CHANGE = { userId: USER, login: LOGIN };
const ENV = { OKTA_ORG_URL: ORG, OKTA_API_TOKEN: TOKEN };

let http: FetchStub | undefined;
let tools: CapturedTools;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

const user = (status: string, over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    id: USER,
    status,
    lastLogin: "2026-12-20T08:00:00.000Z",
    profile: { login: "sam@example.test", mobilePhone: "+15550100", firstName: "Sam" },
    credentials: { provider: { type: "OKTA" } },
    ...over,
  });

/** An org whose one user moves to `to` when the lifecycle POST answers 200. */
function org(from: string, to: string): FetchStub {
  let status = from;
  return serve((req) => {
    if (req.method === "POST") {
      status = to;
      return { status: 200, body: "" };
    }
    return user(status);
  });
}

const sent = (stub: FetchStub) => stub.calls.map((c) => `${c.method} ${c.url}`);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerOktaTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("okta_user_get", () => {
  it("returns four fields and no other part of the profile", async () => {
    const stub = serve(user("ACTIVE"));
    await withEnv(ENV, async () => {
      expect(await tools.callJson("okta_user_get", { userId: USER })).toEqual({
        id: USER,
        login: "sam@example.test",
        status: "ACTIVE",
        lastLogin: "2026-12-20T08:00:00.000Z",
      });
    });
    expect(sent(stub)).toEqual([`GET ${USER_URL}`]);
    expect(stub.calls[0]?.headers["authorization"]).toBe(`SSWS ${TOKEN}`);
  });

  it("gives null for a field Okta left out, and refuses a reply about someone else", async () => {
    await withEnv(ENV, async () => {
      serve(JSON.stringify({ id: USER, lastLogin: null }));
      expect(await tools.callJson("okta_user_get", { userId: USER })).toEqual({
        id: USER,
        login: null,
        status: null,
        lastLogin: null,
      });
      for (const body of [user("ACTIVE", { id: "00u10wvS3zms2JVaO0g4" }), "[]", "<html>"]) {
        serve(body);
        await expect(tools.call("okta_user_get", { userId: USER })).rejects.toThrow(
          "the reply is not about this user",
        );
      }
    });
  });

  it("takes only an Okta user id: no login, no `me`, no path", async () => {
    const stub = serve(user("ACTIVE"));
    await withEnv(ENV, async () => {
      for (const name of ["okta_user_get", "okta_user_suspend", "okta_user_unsuspend"]) {
        for (const userId of [
          "me",
          "sam@example.test",
          "sam",
          "..",
          `${USER}/x`,
          `${USER}?a`,
          "",
        ]) {
          await expect(tools.call(name, { userId, login: LOGIN })).rejects.toThrow(
            /an Okta user id/,
          );
        }
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("quotes Okta's code and summary and nothing else of a refusal", async () => {
    serve({
      status: 403,
      body: JSON.stringify({
        errorCode: "E0000006",
        errorSummary: "You do not have permission",
        errorId: "secret-looking-id",
      }),
    });
    await withEnv(ENV, async () => {
      await expect(tools.call("okta_user_get", { userId: USER })).rejects.toThrow(
        /^Okta 403: E0000006 You do not have permission$/,
      );
    });
  });
});

describe("OKTA_ORG_URL", () => {
  it("accepts an org's origin, a custom domain included, with or without a final slash", async () => {
    for (const url of ["https://login.example.com", "https://acme.oktapreview.com/"]) {
      const stub = serve(user("ACTIVE"));
      await withEnv({ ...ENV, OKTA_ORG_URL: url }, async () => {
        await tools.call("okta_user_get", { userId: USER });
      });
      expect(stub.calls[0]?.url).toBe(`${new URL(url).origin}/api/v1/users/${USER}`);
    }
  });

  it("refuses anything that is not one, sends nothing and does not quote it", async () => {
    const stub = serve(user("ACTIVE"));
    for (const url of [
      "acme.okta.com",
      "http://acme.okta.com",
      "https://admin:hunter2@acme.okta.com",
      "https://acme.okta.com:8443",
      "https://acme.okta.com/api/v1",
      "https://acme.okta.com?x=1",
      "https://acme.okta.com#x",
      "https://localhost",
      "https://localhost.",
      "https://a.localhost",
      "https://intranet",
      "https://127.0.0.1",
      "https://0x7f.1",
      "https://2130706433",
      "https://10.0.0.5",
      "https://169.254.169.254",
      "https://[::1]",
      "https://[fd00::1]",
    ]) {
      await withEnv({ ...ENV, OKTA_ORG_URL: url }, async () => {
        const err = await tools.call("okta_user_suspend", CHANGE).then(
          () => undefined,
          (e: unknown) => e as Error,
        );
        expect(err?.message, url).toMatch(/^OKTA_ORG_URL must/);
        expect(err?.message).not.toContain("hunter2");
      });
    }
    expect(stub.calls).toEqual([]);
  });

  it("names the missing variable", async () => {
    const stub = serve(user("ACTIVE"));
    await withEnv({ ...ENV, OKTA_ORG_URL: undefined }, async () => {
      await expect(tools.call("okta_user_suspend", CHANGE)).rejects.toThrow(
        "OKTA_ORG_URL is not set",
      );
    });
    await withEnv({ ...ENV, OKTA_API_TOKEN: undefined }, async () => {
      await expect(tools.call("okta_user_suspend", CHANGE)).rejects.toThrow(
        "OKTA_API_TOKEN is not set",
      );
    });
    expect(stub.calls).toEqual([]);
  });
});

for (const [tool, verb, from, to] of [
  ["okta_user_suspend", "suspend", "ACTIVE", "SUSPENDED"],
  ["okta_user_unsuspend", "unsuspend", "SUSPENDED", "ACTIVE"],
] as const) {
  describe(tool, () => {
    it(`reads the user, POSTs .../${verb} with no body, then reads it back`, async () => {
      const stub = org(from, to);
      await withEnv(ENV, async () => {
        expect(await tools.callJson(tool, CHANGE)).toMatchObject({
          ok: true,
          userId: USER,
          login: "sam@example.test",
          previousStatus: from,
          status: to,
          confirmed: true,
        });
      });
      expect(sent(stub)).toEqual([
        `GET ${USER_URL}`,
        `POST ${USER_URL}/lifecycle/${verb}`,
        `GET ${USER_URL}`,
      ]);
      expect(stub.calls[1]?.body).toBeUndefined();
      expect(stub.calls[1]?.redirect).toBe("manual");
    });

    it(`refuses every status but ${from} before the write`, async () => {
      for (const status of [to, "STAGED", "LOCKED_OUT", "PASSWORD_EXPIRED", "DEPROVISIONED"]) {
        const stub = serve(user(status));
        await withEnv(ENV, async () => {
          await expect(tools.call(tool, CHANGE)).rejects.toThrow(
            `only from ${from}, and this one is ${status}; nothing was changed`,
          );
        });
        expect(sent(stub)).toEqual([`GET ${USER_URL}`]);
      }
    });

    it("refuses a login that is not the account's, exactly, and one that is missing", async () => {
      await withEnv(ENV, async () => {
        for (const login of ["dana@example.test", "Sam@example.test", "sam@example.test "]) {
          const stub = serve(user(from));
          await expect(tools.call(tool, { userId: USER, login })).rejects.toThrow(
            "an account with another login; nothing was changed",
          );
          expect(sent(stub)).toEqual([`GET ${USER_URL}`]);
        }
        serve(user(from, { profile: {} }));
        await expect(tools.call(tool, CHANGE)).rejects.toThrow("another login");
        const stub = serve(user(from));
        await expect(tools.call(tool, { userId: USER })).rejects.toThrow();
        expect(stub.calls).toEqual([]);
      });
    });

    it("says a 4xx was not applied, and that anything else may have been", async () => {
      const answers: ReadonlyArray<readonly [number, RegExp]> = [
        [400, /^Okta 400; the \w+ was not applied$/],
        [403, /was not applied$/],
        [429, /was not applied$/],
        [500, /^Okta 500; the \w+ may have been applied/],
        [307, /may have been applied, read the user before retrying$/],
      ];
      for (const [status, message] of answers) {
        const stub = serve((req) =>
          req.method === "POST"
            ? { status, body: "", headers: { Location: "https://evil.test/" } }
            : user(from),
        );
        await withEnv(ENV, async () => {
          await expect(tools.call(tool, CHANGE)).rejects.toThrow(message);
        });
        expect(stub.calls).toHaveLength(2);
      }
    });

    it("reports an applied change as unconfirmed when the read-back fails or disagrees", async () => {
      let posted = false;
      serve((req) => {
        if (req.method === "POST") {
          posted = true;
          return { status: 200, body: "" };
        }
        return posted ? { status: 503, body: "" } : user(from);
      });
      await withEnv(ENV, async () => {
        expect(await tools.callJson(tool, CHANGE)).toMatchObject({
          ok: true,
          status: null,
          confirmed: false,
          confirmError: "Okta 503",
        });
        posted = false;
        serve((req) => {
          if (req.method === "POST") {
            posted = true;
            return { status: 200, body: "" };
          }
          return posted ? user(to, { profile: { login: "renamed@example.test" } }) : user(from);
        });
        expect(await tools.callJson(tool, CHANGE)).toMatchObject({ status: to, confirmed: false });
        org(from, from);
        expect(await tools.callJson(tool, CHANGE)).toMatchObject({
          ok: true,
          status: from,
          confirmed: false,
        });
      });
    });

    it("standalone: runs approved and in scope, with the user recorded before the write", async () => {
      resetConnectorModeForTests();
      setConnectorMode("standalone");
      const stub = org(from, to);
      await withEnv(ENV, async () => {
        const run = await approvedStandaloneWrite(
          registerOktaTools,
          { NIMBUS_MCP_OKTA_WRITE_SCOPE: `user:${USER}` },
          tool,
          CHANGE,
        );
        expect(run.answer).toMatchObject({ ok: true, confirmed: true });
        const executed = run.audit.find((e) => e.outcome === "executed");
        expect(executed?.detail["preState"]).toMatchObject({ id: USER, status: from });
      });
      expect(stub.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    });
  });
}

it("standalone: offers only the read to a client that cannot ask a person", async () => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
  await withEnv({ NIMBUS_MCP_OKTA_WRITE_SCOPE: `user:${USER}` }, () => {
    const blind = captureStandaloneTools(registerOktaTools, { elicitation: false }).tools;
    expect(blind.names()).toEqual(["okta_user_get"]);
  });
});
