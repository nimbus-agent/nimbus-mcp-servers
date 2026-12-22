/** Project, cycle, roadmap and member listing tools. */

import { z } from "zod";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { linearGqlData, linearGraphql } from "./graphql.ts";
import type { LinearRegistrars } from "./registrars.ts";

const linearFirstOptionalSchema = z.object({
  first: z.number().int().min(1).max(100).optional(),
});

export function registerPlanningTools(kit: LinearRegistrars): void {
  const { reg } = kit;

  reg("linear_project_list", "List Linear projects.", linearFirstOptionalSchema, async (parsed) => {
    const apiKey = requireProcessEnv("LINEAR_API_KEY");
    const q = `
        query ProjectList($first: Int!) {
          projects(first: $first) {
            nodes {
              id
              name
              description
              slugId
              url
              updatedAt
              state
            }
          }
        }
      `;
    type Out = { projects: { nodes: ReadonlyArray<Record<string, unknown>> } };
    const res = await linearGraphql<Out>(apiKey, q, { first: parsed.first ?? 50 });
    return jsonResult(linearGqlData(res));
  });

  const linearProjectIdSchema = z.object({ projectId: z.string().min(1) });

  reg(
    "linear_project_get",
    "Get a Linear project by id.",
    linearProjectIdSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const q = `
        query ProjectGet($id: String!) {
          project(id: $id) {
            id
            name
            description
            slugId
            url
            updatedAt
            state
            lead { id displayName }
          }
        }
      `;
      type Out = { project: Record<string, unknown> | null };
      const res = await linearGraphql<Out>(apiKey, q, { id: parsed.projectId });
      return jsonResult(linearGqlData(res));
    },
  );

  const linearCycleListSchema = z.object({
    teamId: z.string().min(1),
    first: z.number().int().min(1).max(50).optional(),
  });

  reg(
    "linear_cycle_list",
    "List Linear cycles for a team.",
    linearCycleListSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const q = `
        query CycleList($teamId: ID!, $first: Int!) {
          team(id: $teamId) {
            id
            cycles(first: $first) {
              nodes {
                id
                name
                number
                startsAt
                endsAt
                completedAt
              }
            }
          }
        }
      `;
      type Out = {
        team: {
          id: string;
          cycles: { nodes: ReadonlyArray<Record<string, unknown>> };
        } | null;
      };
      const res = await linearGraphql<Out>(apiKey, q, {
        teamId: parsed.teamId,
        first: parsed.first ?? 20,
      });
      return jsonResult(linearGqlData(res));
    },
  );
}

export function registerDirectoryTools(kit: LinearRegistrars): void {
  const { reg } = kit;

  const linearRoadmapFirstSchema = z.object({
    first: z.number().int().min(1).max(50).optional(),
  });

  reg(
    "linear_roadmap_list",
    "List Linear initiatives (roadmap).",
    linearRoadmapFirstSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const q = `
        query InitiativeList($first: Int!) {
          initiatives(first: $first) {
            nodes {
              id
              name
              description
              targetDate
              updatedAt
              url
            }
          }
        }
      `;
      type Out = { initiatives: { nodes: ReadonlyArray<Record<string, unknown>> } };
      const res = await linearGraphql<Out>(apiKey, q, { first: parsed.first ?? 30 });
      return jsonResult(linearGqlData(res));
    },
  );

  reg(
    "linear_member_list",
    "List users in the workspace.",
    linearFirstOptionalSchema,
    async (parsed) => {
      const apiKey = requireProcessEnv("LINEAR_API_KEY");
      const q = `
        query Users($first: Int!) {
          users(first: $first) {
            nodes {
              id
              name
              displayName
              email
              active
            }
          }
        }
      `;
      type Out = { users: { nodes: ReadonlyArray<Record<string, unknown>> } };
      const res = await linearGraphql<Out>(apiKey, q, { first: parsed.first ?? 50 });
      return jsonResult(linearGqlData(res));
    },
  );
}
