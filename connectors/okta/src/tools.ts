import { z } from "zod";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { changeLifecycle, type LifecycleChange, type OktaUser, readUser } from "./client.ts";

/** Tool names exposed by this connector, for contract and introspection tests. */
export const OKTA_TOOL_NAMES = [
  "okta_user_get",
  "okta_user_suspend",
  "okta_user_unsuspend",
] as const;

/**
 * Okta's own user id. Its API also takes a login, a short name or `me` (the token's own user) in
 * this place; none of those is accepted, so a call names exactly one account.
 */
const userArgs = z.object({
  userId: z
    .string()
    .regex(/^00u[A-Za-z0-9]{17}$/, "an Okta user id: 00u and 17 more letters or digits"),
});

/**
 * A change also names the login, which is what a person approving it can recognise. It is compared
 * with the account the id leads to, so the two can never be different people.
 */
const changeArgs = userArgs.extend({
  login: z
    .string()
    .min(1)
    .max(180)
    .describe("the user's Okta login, exactly as `okta_user_get` gives it"),
});

type ChangeArgs = z.infer<typeof changeArgs>;

interface ChangeRule {
  /** The only status the change starts from. */
  readonly from: string;
  /** The status Okta documents it ends in. */
  readonly to: string;
  readonly note: string;
}

const RULES: Readonly<Record<LifecycleChange, ChangeRule>> = {
  suspend: {
    from: "ACTIVE",
    to: "SUSPENDED",
    note: "Okta documents that a suspended user's active Okta sessions are stopped and no new one can start. Whether OAuth tokens already issued, or sessions already open in other apps, also end is not documented there: end those in the apps themselves.",
  },
  unsuspend: {
    from: "SUSPENDED",
    to: "ACTIVE",
    note: "The user can sign in to Okta again. Sessions that the suspension ended are not restored.",
  },
};

/** The user after an applied change, or why it could not be read: never thrown, the write ran. */
async function readBack(userId: string): Promise<{ user?: OktaUser; confirmError?: string }> {
  try {
    return { user: await readUser(userId) };
  } catch (err) {
    return { confirmError: err instanceof Error ? err.message : String(err) };
  }
}

async function change({ userId, login }: ChangeArgs, kind: LifecycleChange) {
  const rule = RULES[kind];
  const before = await readUser(userId);
  if (before.login !== login) {
    throw new Error("Okta: this id belongs to an account with another login; nothing was changed");
  }
  if (before.status !== rule.from) {
    throw new Error(
      `Okta: a user can be ${kind}ed only from ${rule.from}, and this one is ${before.status ?? "in an unknown status"}; nothing was changed`,
    );
  }
  await changeLifecycle(userId, kind);
  const after = await readBack(userId);
  return jsonResult({
    ok: true,
    userId,
    login: before.login,
    previousStatus: before.status,
    status: after.user?.status ?? null,
    // A login renamed in between makes it an account other than the one that was named.
    confirmed: after.user?.status === rule.to && after.user.login === login,
    ...(after.confirmError === undefined ? {} : { confirmError: after.confirmError }),
    note: rule.note,
  });
}

const userScope = (p: ChangeArgs) => ({ kind: "user", value: p.userId });

export function registerOktaTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "okta",
    scopeEnv: "NIMBUS_MCP_OKTA_WRITE_SCOPE",
    scopeKinds: ["user"],
  });

  reg(
    "okta_user_get",
    "Read one Okta user by id (`GET /api/v1/users/{id}`), to show what a suspend or unsuspend would change. Returns only `id`, `login`, `status` and `lastLogin` (the last sign-in to Okta, not to an app); no other profile field.",
    userArgs,
    async (p) => jsonResult(await readUser(p.userId)),
  );

  registerWriteTool(
    "okta_user_suspend",
    {
      mutates: "okta.user.suspend",
      // Unsuspending brings the account back, but not the sessions this ends.
      recoverable: false,
      capturePreState: (p: ChangeArgs) => readUser(p.userId),
      scopeTargetOf: userScope,
    },
    `Suspend one Okta user (\`POST /api/v1/users/{id}/lifecycle/suspend\`): they can no longer sign in to Okta or to the apps behind it. Refused unless \`login\` is the login of the user \`userId\` names, and the user is ACTIVE. Group and app assignments are kept, and \`okta_user_unsuspend\` lifts it. ${RULES.suspend.note} \`confirmed\` is true only when a read after the write shows the same login and SUSPENDED.`,
    changeArgs,
    (p) => change(p, "suspend"),
  );

  registerWriteTool(
    "okta_user_unsuspend",
    {
      mutates: "okta.user.unsuspend",
      // It gives access back: a sign-in made before a new suspension cannot be undone.
      recoverable: false,
      capturePreState: (p: ChangeArgs) => readUser(p.userId),
      scopeTargetOf: userScope,
    },
    `Lift the suspension of one Okta user (\`POST /api/v1/users/{id}/lifecycle/unsuspend\`). Refused unless \`login\` is the login of the user \`userId\` names, and the user is SUSPENDED. ${RULES.unsuspend.note} \`confirmed\` is true only when a read after the write shows the same login and ACTIVE.`,
    changeArgs,
    (p) => change(p, "unsuspend"),
  );
}
