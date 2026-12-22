/** CloudFormation tools: change sets, deploy and stack reads. */

import { z } from "zod";
import { awsCliArg } from "../../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { str } from "./aws-cli.ts";
import {
  changeSetDiscard,
  changeSetGet,
  changeSetsList,
  describeChangeSetOrMissing,
  discardProblem,
} from "./change-set-admin.ts";
import { changeSetCreate, changeSetExecute, deployProblem } from "./change-set-deploy.ts";
import { describeStack } from "./change-set-stack.ts";
import { capabilitiesSchema, changeSetArn, templateDocument } from "./cloudformation-inputs.ts";
import type { IacRegistrars } from "./registrars.ts";

export function registerCloudFormationTools(kit: IacRegistrars): void {
  const { reg, registerPrepareTool, registerWriteTool, stackScope } = kit;

  registerPrepareTool(
    "iac_cloudformation_changeset_create",
    { scopeTargetOf: stackScope },
    "Create a CloudFormation change set for a template and list its resource changes. Nothing is executed.",
    z.object({
      stackName: awsCliArg,
      templateBody: templateDocument,
      capabilities: capabilitiesSchema,
    }),
    changeSetCreate,
  );

  registerWriteTool(
    "iac_cloudformation_changeset_discard",
    {
      mutates: "iac.cloudformation.changeset.discard",
      recoverable: false,
      capturePreState: async (p) => {
        const d = await describeChangeSetOrMissing(p.changeSetId);
        return d === undefined
          ? { exists: false }
          : {
              exists: true,
              status: str(d["Status"]) ?? null,
              executionStatus: str(d["ExecutionStatus"]) ?? null,
            };
      },
      scopeTargetOf: stackScope,
      refuseBefore: (p) => discardProblem(p.changeSetId),
    },
    "Delete a change set made by iac_cloudformation_changeset_create, and the empty stack shell it left.",
    z.object({ stackName: awsCliArg, changeSetId: changeSetArn }),
    changeSetDiscard,
  );

  registerWriteTool(
    "iac_cloudformation_deploy",
    {
      mutates: "iac.cloudformation.deploy",
      recoverable: false,
      capturePreState: async (p) => {
        const s = await describeStack(p.stackName);
        return s.exists
          ? { exists: true, stackStatus: s.status, lastUpdatedTime: s.lastUpdatedTime ?? null }
          : { exists: false, stackStatus: null, lastUpdatedTime: null };
      },
      scopeTargetOf: stackScope,
      refuseBefore: deployProblem,
    },
    "Execute a reviewed CloudFormation change set (made by iac_cloudformation_changeset_create for exactly this template).",
    z.object({
      stackName: awsCliArg,
      templateBody: templateDocument,
      capabilities: capabilitiesSchema,
      changeSetId: changeSetArn,
    }),
    changeSetExecute,
  );

  reg(
    "iac_cloudformation_stack_get",
    "Describe a CloudFormation stack's status.",
    z.object({ stackName: awsCliArg }),
    async (p) => {
      const s = await describeStack(p.stackName);
      return jsonResult(
        s.exists
          ? {
              exists: true,
              status: s.status,
              statusReason: s.statusReason ?? null,
              lastUpdatedTime: s.lastUpdatedTime ?? null,
            }
          : { exists: false },
      );
    },
  );

  reg(
    "iac_cloudformation_changesets_list",
    "List a CloudFormation stack's change sets (one page, at most 100): {stackName, changeSets:[{changeSetName, changeSetId, status, executionStatus, statusReason, creationTime}], more}.",
    z.object({ stackName: awsCliArg }),
    (p) => changeSetsList(p.stackName),
  );

  reg(
    "iac_cloudformation_changeset_get",
    "Describe one change set of a CloudFormation stack, by name or ARN: its status, execution status, capabilities, parameter keys (never values) and resource changes [{action, logicalId, physicalId, resourceType, replacement, scope}].",
    z.object({ stackName: awsCliArg, changeSetName: awsCliArg }),
    changeSetGet,
  );
}
