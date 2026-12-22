import { z } from "zod";
import { textOrNull } from "../../../../shared/cost-kit.ts";
import { at, listOrEmpty } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { ANOMALY, anomalyFeedback, anomalyIdArg, tenantOf } from "../anomaly.ts";
import type { CloudhealthClient } from "../client.ts";
import { gqlEnum, gqlLiteral } from "../graphql.ts";
import { readNode } from "../node.ts";
import type { WriteRegistrar } from "./registrars.ts";

export function registerFeedbackWrite({
  registerWriteTool,
  client,
}: {
  registerWriteTool: WriteRegistrar;
  client: CloudhealthClient;
}): void {
  registerWriteTool(
    "cloudhealth_cost_anomaly_feedback_update",
    {
      mutates: "cloudhealth.anomaly.update",
      // CloudHealth documents no way to take feedback back; the earlier answers are recorded.
      recoverable: false,
      capturePreState: async (p) => ({
        id: p.anomalyId,
        feedback: anomalyFeedback(await readNode(client, ANOMALY, p.anomalyId)),
      }),
      // An anomaly's id is made when it is found, so no scope could name it beforehand.
      scopeTargetOf: (p) => ({ kind: "tenant", value: tenantOf(p.anomalyId) }),
    },
    'Give feedback on one CloudHealth cost anomaly by its `anomalyId`, the CRN from `cloudhealth_cost_anomaly_list` (GraphQL `saveAnomalyFeedback`), as the user the API key belongs to. `feedback` is one of CloudHealth\'s own answers, in its words: `YES`, "the anomaly was expected"; `NO`, "this was an unexpected anomaly"; `EXPECTED`, "no, this was an expected anomaly". `YES` and `EXPECTED` read alike there: ask the user which one their team uses. CloudHealth documents no way to take feedback back. The anomaly is read first, so an unknown id is refused. Returns `{ ok, anomalyId, feedback, createdAt }`.',
    z.object({ anomalyId: anomalyIdArg, feedback: z.enum(["YES", "NO", "EXPECTED"]) }),
    async (p) => {
      await readNode(client, ANOMALY, p.anomalyId);
      const input = gqlLiteral({ anomalyIds: [p.anomalyId], feedback: gqlEnum(p.feedback) });
      const data = await client.mutate(
        `mutation { saveAnomalyFeedback(input: ${input}) { costAnomalyFeedback { feedback createdAt } } }`,
      );
      const saved = listOrEmpty(at(data, ["saveAnomalyFeedback", "costAnomalyFeedback"]));
      if (saved.length !== 1 || at(saved[0], ["feedback"]) !== p.feedback) {
        throw new Error(
          "CloudHealth's reply did not confirm the feedback; it was sent, read the anomaly back before retrying",
        );
      }
      return jsonResult({
        ok: true,
        anomalyId: p.anomalyId,
        feedback: p.feedback,
        createdAt: textOrNull(at(saved[0], ["createdAt"])),
      });
    },
  );
}
