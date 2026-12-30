import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  caught,
  type FetchStub,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAzureDevopsTools } from "../src/tools.ts";
import { azure, ENV, ORG, serve, ticket } from "./fake-azure-devops.ts";

let tools: CapturedTools;
let http: FetchStub | undefined;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerAzureDevopsTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

const call = (
  name: string,
  args: Record<string, unknown>,
  env: Record<string, string | undefined> = {},
): Promise<unknown> => withEnv({ ...ENV, ...env }, () => tools.callJson(name, args));

const get = (env?: Record<string, string | undefined>) =>
  call("azure_devops_ticket_get", { ticketId: 6 }, env);
const types = (project: string, env?: Record<string, string | undefined>) =>
  call("azure_devops_ticket_type_list", { project }, env);

const refusalOf = async (run: Promise<unknown>) => ((await caught(run)) as Error).message;

const FULL = {
  id: 6,
  revision: 8,
  project: "Web Shop",
  type: "Task",
  title: "Fix the checkout",
  state: "New",
  assigned_to: { name: "Ada", address: "ada@example.com" },
  description: {
    field: "description",
    text: "<p>It hangs</p>",
    format: "html",
    length: 15,
    truncated: false,
  },
  page: `${ORG}/Web%20Shop/_workitems/edit/6`,
  changed_at: "2026-12-30T10:00:00Z",
  comment_count: 2,
};

describe("azure_devops_ticket_get", () => {
  it("gives the ticket with its revision and the page a person opens", async () => {
    http = serve(azure());
    expect(await get()).toEqual(FULL);
    expect(http.calls.map((c) => c.url)).toEqual([
      `${ORG}/_apis/wit/workitems/6?api-version=7.1`,
      `${ORG}/Web%20Shop/_apis/wit/workitemtypes/Task?api-version=7.1`,
    ]);
  });

  it("says nobody and nothing where nobody is assigned and nothing is described", async () => {
    const bare = ticket({
      "System.AssignedTo": undefined,
      "System.Description": undefined,
      "System.CommentCount": undefined,
    });
    http = serve(azure(undefined, bare));
    expect(await get()).toEqual({
      ...FULL,
      assigned_to: null,
      description: null,
      comment_count: 0,
    });
    expect(http.calls).toHaveLength(1);
  });

  it("cuts a long description and says how long it is", async () => {
    const long = ticket(
      { "System.Description": "x".repeat(20_000) },
      { multilineFieldsFormat: { "System.Description": "markdown" } },
    );
    http = serve(azure(undefined, long));
    expect(await get()).toMatchObject({
      description: {
        text: "x".repeat(16_384),
        format: "markdown",
        length: 20_000,
        truncated: true,
      },
    });
  });

  it("gives a bug's repro steps, which is where its form keeps the text", async () => {
    const bug = ticket(
      { "System.WorkItemType": "Bug", "Microsoft.VSTS.TCM.ReproSteps": "1. open it" },
      { multilineFieldsFormat: { "Microsoft.VSTS.TCM.ReproSteps": "markdown" } },
    );
    http = serve(azure(undefined, bug));
    expect(await get()).toMatchObject({
      type: "Bug",
      description: { field: "repro_steps", text: "1. open it", format: "markdown" },
    });
  });

  it("gives no description of a bug without repro steps, though a hidden one is stored", async () => {
    http = serve(azure(undefined, ticket({ "System.WorkItemType": "Bug" })));
    expect(await get()).toMatchObject({ type: "Bug", description: null });
  });

  it("gives a ticket of a type that is no longer in use", async () => {
    http = serve(azure(undefined, ticket({ "System.WorkItemType": "Old" })));
    expect(await get()).toMatchObject({ type: "Old", description: { field: "description" } });
  });

  it("takes a description without a format for HTML, as older tickets are", async () => {
    http = serve(azure(undefined, ticket({}, { multilineFieldsFormat: undefined })));
    expect(await get()).toMatchObject({ description: { format: "html" } });
  });

  it("gives nothing of a ticket in a project that is not listed", async () => {
    http = serve(azure());
    const message = await refusalOf(get({ AZURE_DEVOPS_PROJECTS: '["Payments"]' }));
    expect(message).toBe("ticket 6 is in a project that is not in AZURE_DEVOPS_PROJECTS");
    expect(await get({ AZURE_DEVOPS_PROJECTS: '["WEB shop"]' })).toEqual(FULL);
  });

  it("refuses an answer that is no ticket", async () => {
    for (const reply of [
      "{}",
      ticket({}, { id: 7 }),
      ticket({}, { rev: "8" }),
      ticket({ "System.TeamProject": undefined }),
    ]) {
      const stub = serve(reply);
      const message = await refusalOf(get());
      stub.restore();
      expect(message).toBe("Azure DevOps: the answer does not show ticket 6");
    }
  });

  it("takes only a whole number as a ticket", async () => {
    http = serve(ticket());
    for (const ticketId of [0, -1, 1.5, 2_147_483_648, "6/../7"]) {
      expect(await caught(call("azure_devops_ticket_get", { ticketId }))).toBeInstanceOf(Error);
    }
    expect(http.calls).toEqual([]);
  });
});

describe("azure_devops_ticket_type_list", () => {
  it("lists the types in use with their states", async () => {
    http = serve(azure());
    expect(await types("Web Shop")).toEqual({
      project: "Web Shop",
      types: [
        {
          name: "Task",
          states: [
            { name: "New", category: "Proposed" },
            { name: "Active", category: "InProgress" },
            { name: "Closed", category: "Completed" },
          ],
        },
        { name: "Bug", states: [{ name: "New", category: "Proposed" }] },
      ],
    });
    expect(http.only.url).toBe(`${ORG}/Web%20Shop/_apis/wit/workitemtypes?api-version=7.1`);
  });

  it("writes any name into the address as one part of it", async () => {
    http = serve(azure());
    await types("50% off");
    await types("חנות");
    expect(http.calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/contoso/50%25%20off/_apis/wit/workitemtypes",
      `/contoso/${encodeURIComponent("חנות")}/_apis/wit/workitemtypes`,
    ]);
  });

  it("asks nothing about a project that is not listed, or is no project's name", async () => {
    http = serve(azure());
    expect(await refusalOf(types("Payroll", { AZURE_DEVOPS_PROJECTS: '["Payments"]' }))).toBe(
      'project "Payroll" is not in AZURE_DEVOPS_PROJECTS',
    );
    for (const project of [
      "",
      "  ",
      "..",
      "a/b",
      "a\\b",
      "a,b",
      "a\nb",
      "a\ud800",
      "x".repeat(65),
    ]) {
      expect(await caught(types(project))).toBeInstanceOf(Error);
    }
    expect(http.calls).toEqual([]);
  });

  it("refuses an answer without a list", async () => {
    http = serve("{}");
    expect(await refusalOf(types("Web Shop"))).toBe(
      'Azure DevOps: the answer does not list the types of "Web Shop"',
    );
  });
});
