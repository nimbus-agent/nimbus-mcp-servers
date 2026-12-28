/** The connectors a property does not describe, each with the reason, and how to drive the rest. */

/**
 * Connectors excluded from the HTTP properties, each with the reason. Not a
 * convenience list: every entry is a connector whose tools do not make
 * credentialed HTTP requests, so the properties below are not about them.
 */
export const NOT_HTTP = new Map<string, string>([
  ["localdb", "reads local SQLite/DuckDB files; no network"],
  ["dataprofile", "profiles local files; no network"],
  ["great-expectations", "parses local GX result JSON; no network"],
  ["obsidian", "reads a local vault directory; no network"],
  ["storybook", "reads a local storybook static build; no network"],
  ["workday", "spawns the Workday CLI rather than fetching"],
  ["iac", "spawns terraform, pulumi and aws rather than fetching"],
  ["apple", "drives local AppleScript/CalDAV, not a bearer API"],
  ["fastmail", "JMAP session bootstrap, asserted by its own test"],
  ["imap", "IMAP/SMTP sockets, covered by shared/imapflow-adapter.test.ts"],
  ["protonmail", "IMAP/SMTP sockets, covered by shared/imapflow-adapter.test.ts"],
]);

/**
 * Connectors that reach their service by spawning a CLI, with the binary.
 *
 * These have no credential of their own — the CLI holds the session — so the
 * HTTP properties do not describe them. What DOES describe them is the `cli
 * contract` block below: they must invoke the binary they are named for, and
 * nothing else. Running them without a spawn stub runs the real binaries, which
 * is both slow (two seconds for `az` alone) and a genuine subprocess on
 * whatever machine runs the suite.
 */
export const CLI_BACKED = new Map<string, readonly string[]>([
  ["aws", ["aws"]],
  ["athena", ["aws"]],
  ["cloudwatch", ["aws"]],
  ["sagemaker", ["aws"]],
  ["cloud-logging", ["gcloud"]],
  ["vertex-ai", ["gcloud"]],
  // gcp reaches GKE through kubectl as well as gcloud; bigquery drives the
  // BigQuery API through `gcloud`, not the standalone `bq` its name suggests.
  ["gcp", ["gcloud", "kubectl"]],
  ["bigquery", ["gcloud"]],
  ["azure", ["az"]],
  ["kubernetes", ["kubectl"]],
]);

/**
 * CLI-backed connectors whose tools also speak HTTPS with a token the CLI mints: how the CLI answers,
 * the environment the call runs in, and the tools that must reach the network.
 *
 * gcp's cost tools take their token from a GOOGLE_APPLICATION_CREDENTIALS key file when it is set,
 * so it is unset here: on a machine that has one, the suite would otherwise read a real key. With
 * it unset the token comes from the stubbed `gcloud config config-helper`, and each tool must then
 * make a request: one that failed before any would pass the https check with nothing checked.
 *
 * azure's App Service and AKS tools do the same with `az account get-access-token`, with the service
 * principal variables unset.
 */
export const CLI_HTTPS = new Map<
  string,
  {
    readonly stdout: string;
    readonly env: Record<string, undefined>;
    readonly tools: readonly string[];
  }
>([
  [
    "azure",
    {
      stdout: JSON.stringify({ accessToken: "cli-token" }),
      env: {
        AZURE_TENANT_ID: undefined,
        AZURE_CLIENT_ID: undefined,
        AZURE_CLIENT_SECRET: undefined,
      },
      tools: [
        "azure_app_service_list",
        "azure_aks_node_pool_get",
        "azure_app_service_restart",
        "azure_aks_node_pool_scale",
      ],
    },
  ],
  [
    "gcp",
    {
      stdout: JSON.stringify({ credential: { access_token: "cli-token" } }),
      env: { GOOGLE_APPLICATION_CREDENTIALS: undefined },
      tools: [
        "gcp_cost_list",
        "gcp_budget_list",
        "gcp_budget_get",
        "gcp_budget_create",
        "gcp_budget_update",
        "gcp_budget_delete",
        "gcp_cost_recommendation_list",
        "gcp_recommendation_get",
        "gcp_recommendation_mark_claimed",
        "gcp_recommendation_mark_succeeded",
        "gcp_recommendation_mark_failed",
        "gcp_recommendation_mark_dismissed",
      ],
    },
  ],
]);

/**
 * Connectors that legitimately demand no credential, with the reason.
 *
 * This list is what makes the credential assertions bite. Without it, a
 * connector that stopped reading its API key at all would demand nothing, and
 * every per-tool credential check would find nothing to check and pass — which
 * is precisely how a dropped `Authorization` header would reach production.
 * Verified by mutation: deleting Stripe's auth header is caught here and
 * nowhere else.
 */
export const KEYLESS = new Map<string, string>([
  ["prefect", "self-hosted Prefect Server may run without an API key; the header is optional"],
  [
    "opencost",
    "a cluster-local OpenCost service is unauthenticated by default; the bearer token is optional",
  ],
  [
    "kubecost",
    "a cluster-local Kubecost service is unauthenticated by default; the bearer token is optional",
  ],
]);

/**
 * Connectors whose registrar takes injected domain collaborators, not just the
 * server, with the reason.
 *
 * `registerAppleTools(server, params)` and `registerFastmailTools(server,
 * client)` cannot be driven by a generic recorder because their second argument
 * is an IMAP/CalDAV/JMAP client, not a registration surface. Each already has a
 * dedicated test that supplies a real fake for it; a generic pass here would
 * add nothing they do not already assert.
 */
export const NEEDS_COLLABORATORS = new Map<string, string>([
  ["apple", "registerAppleTools(server, { client, mailer, calendar, … })"],
  ["fastmail", "registerFastmailTools(server, jmapClient)"],
  ["imap", "registerImapTools(server, imapClient, smtpMailer)"],
  ["protonmail", "registerProtonmailTools(server, imapClient, smtpMailer)"],
]);
