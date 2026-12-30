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
import {
  ADA,
  azure,
  bodyOf,
  changes,
  ENV,
  ORG,
  refusal,
  serve,
  ticket,
} from "./fake-azure-devops.ts";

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

const refusalOf = async (run: Promise<unknown>) => ((await caught(run)) as Error).message;

const create = (args: Record<string, unknown>, env?: Record<string, string>) =>
  call("azure_devops_ticket_create", { project: "Web Shop", type: "Task", ...args }, env);
const comment = (args: Record<string, unknown>, env?: Record<string, string>) =>
  call("azure_devops_ticket_comment_add", { ticketId: 6, ...args }, env);
const update = (args: Record<string, unknown>, env?: Record<string, string>) =>
  call("azure_devops_ticket_update", { ticketId: 6, revision: 8, ...args }, env);
const setState = (args: Record<string, unknown>, env?: Record<string, string>) =>
  call("azure_devops_ticket_state_set", { ticketId: 6, revision: 8, ...args }, env);
const assign = (args: Record<string, unknown>, env?: Record<string, string>) =>
  call("azure_devops_ticket_assign", { ticketId: 6, revision: 8, ...args }, env);

const PAGE = `${ORG}/Web%20Shop/_workitems/edit/6`;
const TEST_REV = { op: "test", path: "/rev", value: 8 };
const MAYBE = "; the change may have been applied, look at it in Azure DevOps before calling again";

/** The ticket after a change: revision 9 with these fields. */
const after = (fields: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  azure(() => ticket(fields, { rev: 9, ...over }));

describe("azure_devops_ticket_create", () => {
  const made = (fields: Record<string, unknown> = {}) =>
    azure(() => ticket({ "System.Title": "Pay button", ...fields }, { id: 9, rev: 1 }));

  it("makes a ticket with a title and nothing else", async () => {
    http = serve(made());
    expect(await create({ title: "Pay button" })).toEqual({
      ok: true,
      ticket_id: 9,
      revision: 1,
      project: "Web Shop",
      page: `${ORG}/Web%20Shop/_workitems/edit/9`,
      confirmed: true,
      title: "Pay button",
      type: "Task",
    });
    expect(http.only.method).toBe("POST");
    expect(http.only.url).toBe(`${ORG}/Web%20Shop/_apis/wit/workitems/$Task?api-version=7.1`);
    expect(http.only.headers["content-type"]).toBe("application/json-patch+json");
    expect(bodyOf(http.only)).toEqual([
      { op: "add", path: "/fields/System.Title", value: "Pay button" },
    ]);
  });

  it("writes a description as Markdown, or as HTML when told", async () => {
    http = serve(made());
    await create({ title: "Pay button", description: "**now**" });
    await create({ title: "Pay button", description: "<b>now</b>", format: "html" });
    expect(changes(http).map((c) => (bodyOf(c) as unknown[]).slice(1))).toEqual([
      [
        { op: "add", path: "/fields/System.Description", value: "**now**" },
        { op: "add", path: "/multilineFieldsFormat/System.Description", value: "Markdown" },
      ],
      [
        { op: "add", path: "/fields/System.Description", value: "<b>now</b>" },
        { op: "add", path: "/multilineFieldsFormat/System.Description", value: "Html" },
      ],
    ]);
  });

  it("writes a bug's description into its repro steps", async () => {
    http = serve(made({ "System.WorkItemType": "Bug" }));
    await create({ type: "Bug", title: "Pay button", description: "1. open it" });
    expect((bodyOf(changes(http)[0]) as unknown[]).slice(1)).toEqual([
      { op: "add", path: "/fields/Microsoft.VSTS.TCM.ReproSteps", value: "1. open it" },
      {
        op: "add",
        path: "/multilineFieldsFormat/Microsoft.VSTS.TCM.ReproSteps",
        value: "Markdown",
      },
    ]);
  });

  it("does not make a ticket of a type the project does not have", async () => {
    http = serve(made());
    expect(await refusalOf(create({ type: "Nope", title: "x", description: "y" }))).toBe(
      "Azure DevOps 404: VS402323: Work item type Nope does not exist; nothing was changed",
    );
    expect(changes(http)).toEqual([]);
  });

  it("writes the type's name into the address as one part of it", async () => {
    http = serve(made());
    await create({ title: "Pay button", type: "User Story?x=1" });
    expect(new URL(http.only.url).pathname).toBe(
      "/contoso/Web%20Shop/_apis/wit/workitems/$User%20Story%3Fx%3D1",
    );
  });

  it("sends nothing for a project that is not listed or arguments it cannot use", async () => {
    http = serve(made());
    expect(await refusalOf(create({ title: "x" }, { AZURE_DEVOPS_PROJECTS: '["Pay"]' }))).toBe(
      'project "Web Shop" is not in AZURE_DEVOPS_PROJECTS; nothing was changed',
    );
    expect(await refusalOf(create({ title: "x", format: "html" }))).toBe(
      "format is only for a description, and none is given; nothing was changed",
    );
    const bad = [
      { title: "" },
      { title: "   " },
      { title: "a\nb" },
      { title: "a\u001bb" },
      { title: "a\ud800" },
      { title: "x", type: "a\ud800" },
      { title: "x", description: "a\ud800" },
      { title: "x".repeat(256) },
      { title: "x", type: "a/b" },
      { title: "x", type: ".." },
      { title: "x", description: "a\u0000b" },
      { title: "x", description: "x".repeat(32_001) },
      { title: "x", format: "text" },
    ];
    for (const args of bad) expect(await caught(create(args))).toBeInstanceOf(Error);
    expect(http.calls).toEqual([]);
  });

  it("fails as unsure when the answer shows no ticket", async () => {
    http = serve(azure(() => "{}"));
    expect(await refusalOf(create({ title: "x" }))).toBe(
      `Azure DevOps: the answer does not show the ticket${MAYBE}`,
    );
    expect(changes(http)).toHaveLength(1);
  });
});

describe("azure_devops_ticket_comment_add", () => {
  const commented = azure(() => '{"id":77,"workItemId":6,"version":1,"format":"markdown"}');

  it("comments in Markdown, or in HTML when told, on the ticket's own project", async () => {
    http = serve(commented);
    expect(await comment({ body: "Looks **good**\nto me" })).toEqual({
      ok: true,
      ticket_id: 6,
      comment_id: 77,
      format: "markdown",
      page: PAGE,
    });
    await comment({ body: "<b>x</b>", format: "html" });
    const sent = changes(http);
    const address = `${ORG}/Web%20Shop/_apis/wit/workItems/6/comments`;
    expect(sent.map((c) => c.url)).toEqual([
      `${address}?format=markdown&api-version=7.1-preview.4`,
      `${address}?format=html&api-version=7.1-preview.4`,
    ]);
    expect(sent.map((c) => c.headers["content-type"])).toEqual([
      "application/json",
      "application/json",
    ]);
    expect(bodyOf(sent[0])).toEqual({ text: "Looks **good**\nto me" });
  });

  it("does not comment in a project that is not listed, nor with nothing to say", async () => {
    http = serve(commented);
    expect(await refusalOf(comment({ body: "x" }, { AZURE_DEVOPS_PROJECTS: '["Pay"]' }))).toBe(
      'project "Web Shop" is not in AZURE_DEVOPS_PROJECTS; nothing was changed',
    );
    for (const body of ["", " \n ", "a\u0007b", "x".repeat(32_001)]) {
      expect(await caught(comment({ body }))).toBeInstanceOf(Error);
    }
    expect(changes(http)).toEqual([]);
  });

  it("fails as unsure when the answer shows no comment", async () => {
    http = serve(azure(() => "{}"));
    expect(await refusalOf(comment({ body: "x" }))).toBe(
      `Azure DevOps: the answer does not show the comment${MAYBE}`,
    );
  });
});

describe("azure_devops_ticket_update", () => {
  it("changes a title only at the revision that was read, and leaves the description alone", async () => {
    http = serve(after({ "System.Title": "Better title" }));
    expect(await update({ title: "Better title" })).toEqual({
      ok: true,
      ticket_id: 6,
      revision: 9,
      project: "Web Shop",
      page: PAGE,
      confirmed: true,
      title: "Better title",
    });
    const [sent] = changes(http);
    expect(sent?.method).toBe("PATCH");
    expect(sent?.url).toBe(`${ORG}/_apis/wit/workitems/6?api-version=7.1`);
    expect(bodyOf(sent)).toEqual([
      TEST_REV,
      { op: "add", path: "/fields/System.Title", value: "Better title" },
    ]);
  });

  it("changes a description with its format, also to an empty one", async () => {
    http = serve(
      after(
        { "System.Description": "" },
        { multilineFieldsFormat: { "System.Description": "markdown" } },
      ),
    );
    expect(await update({ description: "" })).toMatchObject({
      confirmed: true,
      description_format: "markdown",
    });
    expect(bodyOf(changes(http)[0])).toEqual([
      TEST_REV,
      { op: "add", path: "/fields/System.Description", value: "" },
      { op: "add", path: "/multilineFieldsFormat/System.Description", value: "Markdown" },
    ]);
  });

  it("sends a title's spaces as they are, which is how Azure DevOps keeps them", async () => {
    http = serve(after({ "System.Title": " Better  title " }));
    expect(await update({ title: " Better  title " })).toMatchObject({ confirmed: true });
    expect(bodyOf(changes(http)[0])).toContainEqual({
      op: "add",
      path: "/fields/System.Title",
      value: " Better  title ",
    });
  });

  it("says so when the answer holds another title", async () => {
    http = serve(after({ "System.Title": "Something else" }));
    expect(await update({ title: "Better title" })).toMatchObject({
      confirmed: false,
      title: "Something else",
    });
  });

  it("replaces a bug's repro steps, and leaves a description its form does not show", async () => {
    const bug = {
      "System.WorkItemType": "Bug",
      "Microsoft.VSTS.TCM.ReproSteps": "<p>old steps</p>",
    };
    const markdown = { "Microsoft.VSTS.TCM.ReproSteps": "markdown" };
    http = serve(
      azure(() => ticket(bug, { rev: 9, multilineFieldsFormat: markdown }), ticket(bug)),
    );
    expect(await update({ description: "new steps" })).toMatchObject({
      confirmed: true,
      description_field: "repro_steps",
      description_format: "markdown",
    });
    expect(bodyOf(changes(http)[0])).toEqual([
      TEST_REV,
      { op: "add", path: "/fields/Microsoft.VSTS.TCM.ReproSteps", value: "new steps" },
      {
        op: "add",
        path: "/multilineFieldsFormat/Microsoft.VSTS.TCM.ReproSteps",
        value: "Markdown",
      },
    ]);
  });

  it("does not confirm a description the answer shows in the old format, or not emptied", async () => {
    http = serve(after({}));
    expect(await update({ description: "new" })).toMatchObject({
      confirmed: false,
      description_format: "html",
    });
    expect(await update({ description: "" })).toMatchObject({ confirmed: false });
    expect(await update({ description: "<p>new</p>", format: "html" })).toMatchObject({
      confirmed: true,
    });
  });

  it("needs something to change, and a description for a format", async () => {
    http = serve(after({}));
    expect(await refusalOf(update({}))).toBe(
      "give a title, a description or both; nothing was changed",
    );
    expect(await refusalOf(update({ title: "x", format: "html" }))).toBe(
      "format is only for a description, and none is given; nothing was changed",
    );
    expect(http.calls).toEqual([]);
  });
});

describe("azure_devops_ticket_state_set", () => {
  it("asks for the one type, not for all of them", async () => {
    http = serve(after({ "System.State": "Active" }));
    await setState({ state: "Active" });
    expect(http.calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/contoso/_apis/wit/workitems/6",
      "/contoso/Web%20Shop/_apis/wit/workitemtypes/Task",
      "/contoso/_apis/wit/workitems/6",
    ]);
  });

  it("sets a state the ticket's type has", async () => {
    http = serve(after({ "System.State": "Active" }));
    expect(await setState({ state: "Active" })).toMatchObject({
      revision: 9,
      confirmed: true,
      state: "Active",
    });
    expect(bodyOf(changes(http)[0])).toEqual([
      TEST_REV,
      { op: "add", path: "/fields/System.State", value: "Active" },
    ]);
  });

  it("refuses any other, and says which there are", async () => {
    http = serve(after({}));
    for (const state of ["active", "Done"]) {
      expect(await refusalOf(setState({ state }))).toBe(
        `a Task in "Web Shop" has no state "${state}", but: New, Active, Closed; nothing was changed`,
      );
    }
    expect(changes(http)).toEqual([]);
  });

  it("refuses when the answer shows no type in use", async () => {
    for (const type of ["{}", '{"name":"Task","isDisabled":true}']) {
      const stub = serve((request) => (request.url.includes("types") ? type : ticket()));
      const message = await refusalOf(setState({ state: "New" }));
      stub.restore();
      expect(message).toBe(
        'Azure DevOps: the answer does not show the type "Task", or it is not in use; nothing was changed',
      );
    }
  });

  it("refuses when the project does not have the ticket's type", async () => {
    http = serve(azure(undefined, ticket({ "System.WorkItemType": "Gone" })));
    expect(await refusalOf(setState({ state: "New" }))).toBe(
      "Azure DevOps 404: VS402323: Work item type Gone does not exist; nothing was changed",
    );
  });
});

describe("azure_devops_ticket_assign", () => {
  const BOB = { displayName: "Bob", uniqueName: "Bob@Example.com" };

  it("assigns by address, whatever its case", async () => {
    http = serve(after({ "System.AssignedTo": BOB }));
    expect(await assign({ assignee: "bob@example.com" })).toMatchObject({
      confirmed: true,
      assigned_to: { name: "Bob", address: "Bob@Example.com" },
    });
    expect(bodyOf(changes(http)[0])).toEqual([
      TEST_REV,
      { op: "add", path: "/fields/System.AssignedTo", value: "bob@example.com" },
    ]);
  });

  it("assigns to nobody with an empty address", async () => {
    http = serve(after({ "System.AssignedTo": undefined }));
    expect(await assign({ assignee: "" })).toMatchObject({ confirmed: true, assigned_to: null });
  });

  it("says so when somebody else is assigned afterwards", async () => {
    http = serve(after({ "System.AssignedTo": ADA }));
    expect(await assign({ assignee: "bob@example.com" })).toMatchObject({ confirmed: false });
    expect(await assign({ assignee: "" })).toMatchObject({ confirmed: false });
  });

  it("takes one address only", async () => {
    http = serve(after({}));
    for (const assignee of ["Bob", "a@b, c@d", "Bob <b@x>", "a@b\n", "@x", "a b@x"]) {
      expect(await caught(assign({ assignee }))).toBeInstanceOf(Error);
    }
    expect(http.calls).toEqual([]);
  });
});

describe("what the three changes share", () => {
  const each = [
    ["update", () => update({ title: "x" })],
    ["state", () => setState({ state: "Active" })],
    ["assign", () => assign({ assignee: "" })],
  ] as const;

  for (const [name, change] of each) {
    it(`${name}: a ticket at another revision is not changed`, async () => {
      http = serve(azure(undefined, ticket({}, { rev: 9 })));
      expect(await refusalOf(change())).toBe(
        "ticket 6 has changed: it is at revision 9, not 8; read it again; nothing was changed",
      );
      expect(changes(http)).toEqual([]);
    });

    it(`${name}: one that changes in that very moment is refused by Azure DevOps`, async () => {
      http = serve(azure(() => ({ status: 412, body: refusal("VS403351") })));
      expect(await refusalOf(change())).toBe(
        "Azure DevOps 412: the ticket has changed meanwhile; read it again; nothing was changed",
      );
      expect(changes(http)).toHaveLength(1);
    });

    it(`${name}: a lost answer is not tried again`, async () => {
      http = serve(azure(() => ({ status: 502, body: "" })));
      expect(await refusalOf(change())).toBe(`Azure DevOps 502: no reason given${MAYBE}`);
      expect(changes(http)).toHaveLength(1);
    });

    it(`${name}: an answer without the ticket leaves it open`, async () => {
      http = serve(azure(() => "{}"));
      expect(await refusalOf(change())).toBe(
        `Azure DevOps: the answer does not show the ticket${MAYBE}`,
      );
    });
  }

  it("no ticket of a project that is not listed is changed", async () => {
    http = serve(after({}));
    const env = { AZURE_DEVOPS_PROJECTS: '["Payments"]' };
    const text = 'project "Web Shop" is not in AZURE_DEVOPS_PROJECTS; nothing was changed';
    expect(await refusalOf(update({ title: "x" }, env))).toBe(text);
    expect(await refusalOf(setState({ state: "Active" }, env))).toBe(text);
    expect(await refusalOf(assign({ assignee: "" }, env))).toBe(text);
    expect(changes(http)).toEqual([]);
  });

  it("a read before the write that fails says that nothing was changed", async () => {
    http = serve({ status: 500, body: refusal("boom") });
    const text = "Azure DevOps 500: boom; nothing was changed";
    expect(await refusalOf(update({ title: "x" }))).toBe(text);
    expect(await refusalOf(setState({ state: "Active" }))).toBe(text);
    expect(await refusalOf(assign({ assignee: "" }))).toBe(text);
    expect(await refusalOf(comment({ body: "x" }))).toBe(text);
    http.restore();
    http = serve((request) =>
      request.url.includes("/workitemtypes") ? { status: 500, body: refusal("boom") } : ticket(),
    );
    expect(await refusalOf(setState({ state: "Active" }))).toBe(text);
  });

  it("the rules of the company's process are never switched off", async () => {
    http = serve(after({}));
    await update({ title: "x" });
    await setState({ state: "Active" });
    await assign({ assignee: "" });
    for (const { url } of http.calls) {
      expect(url).not.toMatch(/bypassRules|suppressNotifications|validateOnly/i);
    }
  });
});
