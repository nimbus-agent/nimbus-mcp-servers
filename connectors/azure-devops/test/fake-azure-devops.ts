/** A fake `fetch` answering as Azure DevOps does; the shapes were seen at the real service. */

import {
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";

/** Put together at run time, so no scanner takes it for a real one. */
export const TOKEN = ["made", "up", "access", "token"].join("-");
export const SENT_TOKEN = Buffer.from(`:${TOKEN}`).toString("base64");
export const ENV = {
  AZURE_DEVOPS_ORG: "contoso",
  AZURE_DEVOPS_TOKEN: TOKEN,
  AZURE_DEVOPS_PROJECTS: undefined,
};

export const ORG = "https://dev.azure.com/contoso";
export const SIGN_IN = "https://spsprodneu1.vssps.visualstudio.com/_signin?realm=dev.azure.com";

type Json = Record<string, unknown>;

export const ADA = { displayName: "Ada", uniqueName: "ada@example.com", id: "e6-ada" };

export const FIELDS: Json = {
  "System.TeamProject": "Web Shop",
  "System.WorkItemType": "Task",
  "System.State": "New",
  "System.Title": "Fix the checkout",
  "System.AssignedTo": ADA,
  "System.ChangedDate": "2026-12-30T10:00:00Z",
  "System.CommentCount": 2,
  "System.Description": "<p>It hangs</p>",
};

/** Ticket 6 at revision 8, with some fields changed or (`undefined`) taken away. */
export function ticket(fields: Json = {}, over: Json = {}): string {
  return JSON.stringify({
    id: 6,
    rev: 8,
    fields: { ...FIELDS, ...fields },
    multilineFieldsFormat: { "System.Description": "html" },
    url: `${ORG}/296e/_apis/wit/workItems/6`,
    ...over,
  });
}

const TYPE_LIST = [
  {
    name: "Task",
    isDisabled: false,
    states: [
      { name: "New", color: "b2b2b2", category: "Proposed" },
      { name: "Active", color: "007acc", category: "InProgress" },
      { name: "Closed", color: "339933", category: "Completed" },
    ],
    fields: [{ referenceName: "System.Description" }],
  },
  { name: "Old", isDisabled: true, states: [] },
  {
    name: "Bug",
    isDisabled: false,
    states: [{ name: "New", category: "Proposed" }],
    fields: [
      { referenceName: "System.Description" },
      { referenceName: "Microsoft.VSTS.TCM.ReproSteps" },
    ],
  },
];

export const TYPES = JSON.stringify({ count: TYPE_LIST.length, value: TYPE_LIST });

export function refusal(message: string): string {
  return JSON.stringify({ $id: "1", innerException: null, message, errorCode: 0 });
}

/** One type by name, or the refusal Azure DevOps gives for one the project does not have. */
function typeNamed(name: string): StubReply {
  const type = TYPE_LIST.find((t) => t.name === name);
  if (type !== undefined) return JSON.stringify(type);
  return { status: 404, body: refusal(`VS402323: Work item type ${name} does not exist`) };
}

/** Azure DevOps with ticket 6 and the types of its project; a change is answered by `written`. */
export function azure(
  written: (request: RecordedRequest) => StubReply | undefined = () => undefined,
  now: string = ticket(),
): (request: RecordedRequest) => StubReply | undefined {
  return (request) => {
    if (request.method !== "GET") return written(request);
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/workitemtypes")) return TYPES;
    const type = /\/workitemtypes\/([^/]+)$/.exec(pathname)?.[1];
    return type === undefined ? now : typeNamed(decodeURIComponent(type));
  };
}

export function serve(
  reply: StubReply | ((request: RecordedRequest) => StubReply | undefined),
): FetchStub {
  return stubFetch(reply);
}

export const changes = (stub: FetchStub): RecordedRequest[] =>
  stub.calls.filter((c) => c.method !== "GET");

export const bodyOf = (request: RecordedRequest | undefined): unknown =>
  JSON.parse(request?.body ?? "null");
