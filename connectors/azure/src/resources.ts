/**
 * The App Service and AKS node pool calls, over the ARM REST API with the same client, and so the
 * same identity and token, as the cost tools. They replaced `az webapp list|restart` and
 * `az aks nodepool show|scale`, which did not read the service principal's variables.
 *
 * Every model-chosen value is checked by {@link inputRefusal} before any request and is then its own
 * encoded path segment. Results keep the shape `az` returned.
 *
 * References (2026-12-26):
 * - https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/list-by-resource-group?view=rest-appservice-2025-05-01
 * - https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/restart?view=rest-appservice-2025-05-01
 * - https://learn.microsoft.com/en-us/rest/api/aks/agent-pools/get?view=rest-aks-2026-10-01
 * - https://learn.microsoft.com/en-us/rest/api/aks/agent-pools/create-or-update?view=rest-aks-2026-10-01
 * - `az`: https://github.com/Azure/azure-cli/tree/dev/src/azure-cli/azure/cli/command_modules
 *   (`appservice/custom.py` `list_webapp`, `appservice/commands.py`, `acs/custom.py`
 *   `aks_agentpool_scale`)
 */
import { isRecord } from "../../../shared/cli-json-kit.ts";
import { type ArmCall, ArmError, skipTokenOf } from "./arm.ts";
import { encodedPath, isSafeArmSegment, subscriptionId } from "./arm-paths.ts";
import { armFailure, armOrExplain, armOrNotFound } from "./cost-tools/calls.ts";

/**
 * Not the newest version in the reference: on 2026-12-26 ARM did not list 2026-09-01 as supported,
 * and answered it with an EMPTY list of sites rather than an error. Before raising this, check that
 * a resource group with a site lists it.
 */
export const WEB_API_VERSION = "2025-05-01";
export const AKS_API_VERSION = "2026-10-01";

/** The most pages of a resource group's sites one list reads. */
export const SITE_PAGES = 10;

/**
 * The agent pool properties the API version above marks `readOnly`, left out of a PUT. From
 * Microsoft's own definition of that version, `ManagedClusterAgentPoolProfileProperties`:
 * https://github.com/Azure/azure-rest-api-specs/blob/main/specification/containerservice/resource-manager/Microsoft.ContainerService/aks/stable/2026-10-01/managedClusters.json
 * (the Create Or Update page's request body table leaves out the same first three). `status` is
 * in that table, but everything in it is read-only.
 */
export const READ_ONLY_POOL_PROPERTIES: readonly string[] = [
  "eTag",
  "currentOrchestratorVersion",
  "provisioningState",
  "status",
];

export interface SiteRef {
  readonly subscriptionId: string;
  readonly resourceGroup: string;
}
export interface AppRef extends SiteRef {
  readonly name: string;
}
export interface PoolRef extends SiteRef {
  readonly clusterName: string;
  readonly poolName: string;
}

/**
 * Why a call's values may not be put in a path, or undefined. The text names the argument and
 * never its value.
 */
export function inputRefusal(p: SiteRef | AppRef | PoolRef): string | undefined {
  if (!subscriptionId.safeParse(p.subscriptionId).success) return "subscriptionId must be a GUID";
  const named: ReadonlyArray<readonly [string, string]> = [
    ["resourceGroup", p.resourceGroup],
    ...("name" in p ? ([["name", p.name]] as const) : []),
    ...("clusterName" in p ? ([["clusterName", p.clusterName]] as const) : []),
    ...("poolName" in p ? ([["poolName", p.poolName]] as const) : []),
  ];
  for (const [field, value] of named) {
    if (!isSafeArmSegment(value)) {
      return `${field} must be one Azure resource name: letters, digits and . _ ( ) : ~ - only`;
    }
  }
  return undefined;
}

function checked(p: SiteRef | AppRef | PoolRef): void {
  const why = inputRefusal(p);
  if (why !== undefined) throw new Error(why);
}

function groupPath(p: SiteRef, ...rest: string[]): string {
  return encodedPath(
    "",
    "subscriptions",
    p.subscriptionId,
    "resourceGroups",
    p.resourceGroup,
    "providers",
    ...rest,
  );
}

const sitesPath = (p: SiteRef, ...rest: string[]) =>
  groupPath(p, "Microsoft.Web", "sites", ...rest);

const poolPath = (p: PoolRef) =>
  groupPath(
    p,
    "Microsoft.ContainerService",
    "managedClusters",
    p.clusterName,
    "agentPools",
    p.poolName,
  );

/** An ARM record as `az` shows it: the fields of `properties` lifted, the top level winning. */
export function azShape(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const { properties, ...top } = raw;
  return { ...(isRecord(properties) ? properties : {}), ...top };
}

/** One site as `az webapp list` shows it, or null for one it leaves out. */
function webApp(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  const kind = raw["kind"];
  // `list_webapp` drops a site with no kind, and every kind holding "function".
  if (typeof kind !== "string" || kind.toLowerCase().includes("function")) return null;
  const { serverFarmId, ...site } = azShape(raw) as Record<string, unknown>;
  // `az` renames serverFarmId to appServicePlanId.
  return serverFarmId === undefined ? site : { ...site, appServicePlanId: serverFarmId };
}

/** The resource group's web apps; `cut` when Azure had more than was read. */
export async function listWebApps(
  arm: ArmCall,
  p: SiteRef,
): Promise<{ apps: Record<string, unknown>[]; cut: boolean }> {
  checked(p);
  const apps: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let token: string | null = null;
  for (let page = 0; page < SITE_PAGES; page += 1) {
    const query: Record<string, string> = { "api-version": WEB_API_VERSION };
    if (token !== null) query["$skiptoken"] = token;
    const reply = await armOrNotFound(
      () => arm("GET", sitesPath(p), query),
      `no resource group ${p.resourceGroup} in that subscription`,
    );
    const body = reply.body;
    if (!isRecord(body) || !Array.isArray(body["value"])) {
      throw new Error("Azure returned no readable list of App Services");
    }
    for (const raw of body["value"]) {
      const app = webApp(raw);
      if (app !== null) apps.push(app);
    }
    const next = body["nextLink"];
    if (typeof next !== "string" || next === "") return { apps, cut: false };
    token = skipTokenOf(next);
    // A next page this cannot ask for, or one already asked for, ends a list that is not whole.
    if (token === null || seen.has(token)) return { apps, cut: true };
    seen.add(token);
  }
  return { apps, cut: true };
}

export async function restartWebApp(arm: ArmCall, p: AppRef): Promise<void> {
  checked(p);
  await armOrNotFound(
    () => arm("POST", sitesPath(p, p.name, "restart"), { "api-version": WEB_API_VERSION }),
    `no App Service ${p.name} in resource group ${p.resourceGroup}`,
  );
}

const noPool = (p: PoolRef) => `no node pool ${p.poolName} in cluster ${p.clusterName}`;

/** The pool's ARM record as Azure sent it. */
export async function getNodePool(arm: ArmCall, p: PoolRef): Promise<unknown> {
  checked(p);
  const reply = await armOrNotFound(
    () => arm("GET", poolPath(p), { "api-version": AKS_API_VERSION }),
    noPool(p),
  );
  return reply.body;
}

/** A VirtualMachines pool's profile with its one manual size set to `count`, as `az` does it. */
function scaledVmProfile(profile: unknown, count: number): Record<string, unknown> {
  const scale = isRecord(profile) ? profile["scale"] : undefined;
  const manual = isRecord(scale) ? scale["manual"] : undefined;
  const only: unknown = Array.isArray(manual) && manual.length === 1 ? manual[0] : undefined;
  if (!isRecord(profile) || !isRecord(scale) || !isRecord(only)) {
    throw new Error(
      "cannot scale a VirtualMachines node pool that does not have exactly one manual size; nothing was changed",
    );
  }
  return { ...profile, scale: { ...scale, manual: [{ ...only, count }] } };
}

/** The properties a PUT sends: the ones read, without the read-only ones, with the count changed. */
function scaledProperties(
  current: Record<string, unknown>,
  count: number,
): Record<string, unknown> {
  // With autoscaling on, `az` refuses too: the autoscaler owns the count.
  if (current["enableAutoScaling"] === true) {
    throw new Error("cannot scale a node pool with autoscaling on; nothing was changed");
  }
  const writable = Object.fromEntries(
    Object.entries(current).filter(([key]) => !READ_ONLY_POOL_PROPERTIES.includes(key)),
  );
  return current["type"] === "VirtualMachines"
    ? {
        ...writable,
        virtualMachinesProfile: scaledVmProfile(current["virtualMachinesProfile"], count),
      }
    : { ...writable, count };
}

/**
 * Read the pool, then PUT it back with another node count. Azure accepts the change and scales
 * afterwards; this does not wait for the end.
 */
export async function scaleNodePool(
  arm: ArmCall,
  p: PoolRef,
  nodeCount: number,
): Promise<{ provisioningState: string | null }> {
  const current = await getNodePool(arm, p);
  const properties = isRecord(current) ? current["properties"] : undefined;
  if (!isRecord(properties)) {
    throw new Error("Azure returned no readable node pool; nothing was changed");
  }
  const body = { properties: scaledProperties(properties, nodeCount) };
  const eTag = properties["eTag"];
  const headers: Record<string, string> = {};
  if (typeof eTag === "string" && eTag !== "") headers["If-Match"] = eTag;
  const reply = await armOrExplain(async () => {
    try {
      return await arm("PUT", poolPath(p), { "api-version": AKS_API_VERSION }, body, { headers });
    } catch (e) {
      if (e instanceof ArmError && e.status === 412) {
        throw new Error(
          `the node pool ${p.poolName} changed since it was read, so nothing was changed; try again`,
        );
      }
      if (e instanceof ArmError && e.status === 404) throw new Error(noPool(p));
      return armFailure(e);
    }
  });
  const after = isRecord(reply.body) ? reply.body["properties"] : undefined;
  const state = isRecord(after) ? after["provisioningState"] : undefined;
  return { provisioningState: typeof state === "string" ? state : null };
}
