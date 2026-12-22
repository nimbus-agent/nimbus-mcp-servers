import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { registerCloudFormationTools } from "./tools/cloudformation-tools.ts";
import { registerPulumiTools } from "./tools/pulumi-tools.ts";
import { createIacRegistrars } from "./tools/registrars.ts";
import { registerTerraformTools } from "./tools/terraform-tools.ts";

export { iacTimeHooks } from "./tools/change-set-deploy.ts";

export { templateProblem } from "./tools/cloudformation-inputs.ts";
export { IAC_PLAN_DIR_ENV } from "./tools/terraform-plan-files.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const IAC_TOOL_NAMES = [
  "iac_terraform_plan",
  "iac_terraform_destroy_plan",
  "iac_terraform_plan_refresh_only",
  "iac_terraform_show_json",
  "iac_terraform_apply",
  "iac_terraform_destroy",
  "iac_terraform_apply_refresh_only",
  "iac_terraform_init",
  "iac_cloudformation_changeset_create",
  "iac_cloudformation_changeset_discard",
  "iac_cloudformation_deploy",
  "iac_cloudformation_stack_get",
  "iac_cloudformation_changesets_list",
  "iac_cloudformation_changeset_get",
  "iac_pulumi_preview",
  "iac_pulumi_up",
] as const;

export function registerIacTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const kit = createIacRegistrars(server);
  registerTerraformTools(kit);
  registerCloudFormationTools(kit);
  registerPulumiTools(kit);
}
