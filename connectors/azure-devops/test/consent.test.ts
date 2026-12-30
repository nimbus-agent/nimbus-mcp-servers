/** What a person is asked, without the gateway, and what the record keeps. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  APPROVE,
  approvedStandaloneWrite,
  captureStandaloneTools,
  type FetchStub,
  type StandaloneCapture,
  type StubReply,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { asObj } from "../../../shared/json-reply.ts";
import { registerAzureDevopsTools } from "../src/tools.ts";
import { azure, changes, ENV, serve, ticket } from "./fake-azure-devops.ts";

const SCOPE = { NIMBUS_MCP_AZURE_DEVOPS_WRITE_SCOPE: "ticket:6,project:Web Shop" };

let http: FetchStub | undefined;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

/** A refusal is an answer of the consent kit (`{ ok: false, error }`), or an error. */
const toldOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    return JSON.stringify(await run);
  } catch (err) {
    return String(err);
  }
};

interface Asked {
  readonly prompts: readonly string[];
  readonly error: string;
}

/** One call whose question, if there is one, is refused. */
async function ask(
  tool: string,
  args: Record<string, unknown>,
  env: Record<string, string> = {},
): Promise<Asked> {
  let capture: StandaloneCapture | undefined;
  let error = "";
  await withEnv({ ...ENV, ...SCOPE, ...env }, async () => {
    capture = captureStandaloneTools(registerAzureDevopsTools, {
      elicitation: true,
      answer: { action: "decline" },
    });
    error = await toldOf(capture.tools.callJson(tool, args));
  });
  return { prompts: capture?.prompts ?? [], error };
}

const SHOWN = {
  ticket: 6,
  project: "Web Shop",
  type: "Task",
  title: "Fix the checkout",
};

/** The part of the question that says what the write would do. */
function effect({ prompts }: Asked): unknown {
  expect(prompts).toHaveLength(1);
  const text = prompts[0] ?? "";
  const from = text.indexOf("What it would do:\n");
  return JSON.parse(text.slice(from + 18, text.lastIndexOf("\n\nApprove?")));
}

describe("the question", () => {
  it("for a title shows the old and the new", async () => {
    http = serve(azure());
    const asked = await ask("azure_devops_ticket_update", {
      ticketId: 6,
      revision: 8,
      title: "Better title",
    });
    expect(effect(asked)).toEqual({
      ...SHOWN,
      changes: { title: { now: "Fix the checkout", new: "Better title" } },
    });
    expect(changes(http)).toEqual([]);
  });

  it("for a description shows the old one's beginning, its length and both formats", async () => {
    http = serve(azure(undefined, ticket({ "System.Description": "y".repeat(20_000) })));
    const asked = await ask("azure_devops_ticket_update", {
      ticketId: 6,
      revision: 8,
      description: "**new text**",
    });
    expect(asked.prompts[0]).toContain('"description": "**new text**"');
    expect(effect(asked)).toEqual({
      ...SHOWN,
      changes: {
        description: {
          field: "description",
          now: `${"y".repeat(2000)}...[truncated]`,
          length_now: 20_000,
          format_now: "html",
          format_new: "markdown",
          note: "all of the present text is replaced, also what azure_devops_ticket_get cuts off after 16384 characters",
        },
      },
    });
  });

  it("for a bug shows the repro steps, empty though a description is there", async () => {
    http = serve(azure(undefined, ticket({ "System.WorkItemType": "Bug" })));
    const asked = await ask("azure_devops_ticket_update", {
      ticketId: 6,
      revision: 8,
      description: "x",
    });
    expect(effect(asked)).toMatchObject({
      changes: { description: { field: "repro_steps", now: "(none)", length_now: 0 } },
    });
  });

  it("for a description where there is none says so", async () => {
    http = serve(azure(undefined, ticket({ "System.Description": undefined })));
    const asked = await ask("azure_devops_ticket_update", {
      ticketId: 6,
      revision: 8,
      description: "x",
      format: "html",
    });
    expect(effect(asked)).toMatchObject({
      changes: { description: { now: "(none)", length_now: 0, format_new: "html" } },
    });
  });

  it("for a state and an assignee shows the old and the new", async () => {
    http = serve(azure());
    const at = { ticketId: 6, revision: 8 };
    const state = await ask("azure_devops_ticket_state_set", { ...at, state: "Closed" });
    expect(effect(state)).toEqual({
      ...SHOWN,
      changes: { state: { now: "New", new: "Closed" } },
    });
    const nobody = await ask("azure_devops_ticket_assign", { ...at, assignee: "" });
    expect(effect(nobody)).toEqual({
      ...SHOWN,
      changes: { assigned_to: { now: "Ada (ada@example.com)", new: "(nobody)" } },
    });
  });

  it("for a comment names the ticket, for a new one only its arguments", async () => {
    http = serve(azure());
    const comment = await ask("azure_devops_ticket_comment_add", { ticketId: 6, body: "Hi" });
    expect(effect(comment)).toEqual(SHOWN);
    const create = await ask("azure_devops_ticket_create", {
      project: "Web Shop",
      type: "Task",
      title: "Pay button",
    });
    expect(create.prompts[0]).toContain('"title": "Pay button"');
    expect(create.prompts[0]).not.toContain("What it would do");
    expect(http.calls).toHaveLength(1);
  });

  it("is not put for a change that cannot be made", async () => {
    http = serve(azure());
    const at = { ticketId: 6, revision: 8 };
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>, RegExp]> = [
      ["azure_devops_ticket_update", { ...at, revision: 7, title: "x" }, /at revision 8, not 7/],
      ["azure_devops_ticket_update", at, /give a title/],
      ["azure_devops_ticket_state_set", { ...at, state: "closed" }, /has no state .{1,2}closed/],
      ["azure_devops_ticket_assign", { ...at, revision: 9, assignee: "" }, /not 9/],
    ];
    for (const [tool, args, message] of cases) {
      const { prompts, error } = await ask(tool, args);
      expect(error).toMatch(message);
      expect(prompts).toEqual([]);
    }
  });

  it("is not put for a new ticket with settings that refuse it", async () => {
    http = serve(azure());
    const args = { project: "Web Shop", type: "Task", title: "x" };
    for (const env of [
      { AZURE_DEVOPS_PROJECTS: '["Payments"]' },
      { AZURE_DEVOPS_PROJECTS: "Web Shop" },
      { AZURE_DEVOPS_ORG: "no/org" },
      { AZURE_DEVOPS_TOKEN: "" },
    ]) {
      const { prompts, error } = await ask("azure_devops_ticket_create", args, env);
      expect(error).toContain("AZURE_DEVOPS_");
      expect(prompts).toEqual([]);
    }
    expect(http.calls).toEqual([]);
  });
});

describe("an approved write", () => {
  const approved = (tool: string, args: Record<string, unknown>) =>
    withEnv(ENV, () => approvedStandaloneWrite(registerAzureDevopsTools, SCOPE, tool, args));

  it("records the whole old description with its format, however long", async () => {
    const old = "y".repeat(20_000);
    http = serve(azure(() => ticket({}, { rev: 9 }), ticket({ "System.Description": old })));
    const { answer, audit, chain } = await approved("azure_devops_ticket_update", {
      ticketId: 6,
      revision: 8,
      title: "Fix the checkout",
      description: "new",
    });
    expect(answer).toMatchObject({ ok: true, revision: 9 });
    expect(chain).toMatchObject({ ok: true });
    expect(audit.find((e) => e.outcome === "executed")?.detail).toMatchObject({
      target: { kind: "ticket", value: "6" },
      preState: {
        ...SHOWN,
        revision: 8,
        before: {
          title: "Fix the checkout",
          description: old,
          description_field: "description",
          description_format: "html",
        },
      },
    });
  });

  it("records the old state and the old assignee", async () => {
    http = serve(azure(() => ticket({}, { rev: 9 })));
    const at = { ticketId: 6, revision: 8 };
    const state = await approved("azure_devops_ticket_state_set", { ...at, state: "Active" });
    const assign = await approved("azure_devops_ticket_assign", { ...at, assignee: "" });
    const before = [state, assign].map(({ audit }) => {
      const detail = audit.find((e) => e.outcome === "executed")?.detail;
      return asObj(asObj(detail)["preState"])["before"];
    });
    expect(before).toEqual([
      { state: "New" },
      { assigned_to: { name: "Ada", address: "ada@example.com" } },
    ]);
  });

  it("does not comment on a ticket renamed or moved while the question was open", async () => {
    for (const later of [{ "System.Title": "Other" }, { "System.TeamProject": "Payroll" }]) {
      let reads = 0;
      const stub = serve((request): StubReply | undefined => {
        if (request.method !== "GET") return '{"id":77}';
        reads += 1;
        return reads === 1 ? ticket() : ticket(later);
      });
      http = stub;
      await withEnv({ ...ENV, ...SCOPE }, async () => {
        const { tools } = captureStandaloneTools(registerAzureDevopsTools, {
          elicitation: true,
          answer: APPROVE,
        });
        const run = tools.callJson("azure_devops_ticket_comment_add", { ticketId: 6, body: "Hi" });
        expect(await toldOf(run)).toContain("what the prompt showed changed");
      });
      expect(changes(stub)).toEqual([]);
      stub.restore();
    }
  });
});
