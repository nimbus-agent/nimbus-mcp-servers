/** Deleting and moving items. */

import { z } from "zod";
import { mcpJsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { graphRequest } from "./graph.ts";
import type { OnedriveRegistrars } from "./registrars.ts";

export function registerWriteTools(kit: OnedriveRegistrars): void {
  const { registerOnedriveWriteTool, registerWriteTool } = kit;

  const onedriveItemDeleteArgs = z.object({
    itemId: z.string().min(1),
  });

  registerWriteTool(
    "onedrive_item_delete",
    {
      mutates: "onedrive.item.delete",
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ itemId: p.itemId }),
      scopeTargetOf: (p) => ({ kind: "item", value: p.itemId }),
    },
    "Permanently delete a OneDrive item. Requires Gateway HITL onedrive.delete.",
    onedriveItemDeleteArgs,
    async (data) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const r = await graphRequest(token, `/me/drive/items/${encodeURIComponent(data.itemId)}`, {
        method: "DELETE",
      });
      if (!r.ok && r.status !== 204) {
        throw new Error(`Graph ${String(r.status)}: ${r.text.slice(0, 200)}`);
      }
      return mcpJsonResult({ ok: true });
    },
  );

  const onedriveItemMoveArgs = z.object({
    itemId: z.string().min(1),
    newParentId: z.string().min(1),
    newName: z.string().min(1).max(500).optional(),
  });

  registerOnedriveWriteTool(
    "onedrive_item_move",
    {
      mutates: "onedrive.item.move",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "item", value: p.itemId }),
    },
    "Move (and optionally rename) a drive item. Requires Gateway HITL onedrive.move.",
    onedriveItemMoveArgs,
    (data) => `/me/drive/items/${encodeURIComponent(data.itemId)}`,
    (data) => {
      const body: Record<string, unknown> = {
        parentReference: { id: data.newParentId },
      };
      if (data.newName !== undefined) {
        body["name"] = data.newName;
      }
      return {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      };
    },
  );
}
