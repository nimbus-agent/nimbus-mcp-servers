/** The connector's settings, read from the environment on every call. */

import { requireProcessEnv } from "../../../shared/mcp-tool-kit.ts";
import { jsonOrUndefined } from "../../../shared/send-change.ts";
import { isLine, isProjectName } from "./names.ts";

const ORG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,48}[A-Za-z0-9])?$/;
const MAX_PROJECTS = 200;

export interface AzureSettings {
  readonly org: string;
  readonly token: string;
  /** The only projects this connector touches, or undefined for every one the token can see. */
  readonly projects: readonly string[] | undefined;
}

function organization(): string {
  const org = requireProcessEnv("AZURE_DEVOPS_ORG");
  if (ORG.test(org)) return org;
  throw new Error(
    'AZURE_DEVOPS_ORG is not an organization\'s name: for https://dev.azure.com/contoso it is "contoso"',
  );
}

function accessToken(): string {
  const token = requireProcessEnv("AZURE_DEVOPS_TOKEN");
  if (isLine(token) && !/\s/.test(token)) return token;
  throw new Error("AZURE_DEVOPS_TOKEN holds whitespace or a control character");
}

/** A list that cannot be read refuses every call: read as "every project" it would open them all. */
function listedProjects(): readonly string[] | undefined {
  const setting = process.env["AZURE_DEVOPS_PROJECTS"];
  if (setting === undefined) return undefined;
  const list = jsonOrUndefined(setting);
  const usable =
    Array.isArray(list) &&
    list.length > 0 &&
    list.length <= MAX_PROJECTS &&
    list.every((name): name is string => typeof name === "string" && isProjectName(name));
  if (usable) return list;
  throw new Error(
    `AZURE_DEVOPS_PROJECTS is not a JSON list of 1 to ${String(MAX_PROJECTS)} project names, such as ["Payments", "Web Shop"]`,
  );
}

export function azureSettings(): AzureSettings {
  return { org: organization(), token: accessToken(), projects: listedProjects() };
}

/** Whether `project` may be touched. Azure DevOps takes a project's name in any case. */
export function isListed({ projects }: AzureSettings, project: string): boolean {
  const wanted = project.toLowerCase();
  return projects?.some((name) => name.toLowerCase() === wanted) ?? true;
}

/** For a project the caller named; the refusal of a ticket does not say which project it is in. */
export function requireListed(settings: AzureSettings, project: string): void {
  if (isListed(settings, project)) return;
  throw new Error(`project "${project}" is not in AZURE_DEVOPS_PROJECTS`);
}
