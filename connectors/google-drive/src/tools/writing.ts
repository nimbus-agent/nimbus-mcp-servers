/** Creating, trashing, moving and renaming files. */

import { z } from "zod";
import type { GoogleDriveRegistrars } from "./registrars.ts";
import {
  driveListParents,
  driveMultipartCreate,
  drivePatchJson,
  drivePostCreateMetadata,
} from "./write-api.ts";

export function registerWriteTools(kit: GoogleDriveRegistrars): void {
  const { registerDriveWriteTool } = kit;

  const gdriveFileCreateArgs = z.object({
    name: z.string().min(1).max(500),
    mimeType: z.string().min(1).max(200).optional(),
    parentId: z.string().min(1).optional(),
    content: z.string().max(4_000_000).optional(),
  });

  registerDriveWriteTool(
    "gdrive_file_create",
    {
      mutates: "google_drive.file.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "folder", value: p.parentId ?? "root" }),
    },
    "Create a Google Drive file. Optional text `content` uses multipart upload. Empty file if content omitted. Requires Gateway HITL file.create.",
    gdriveFileCreateArgs,
    (args, token) => {
      const mime = args.mimeType ?? "text/plain";
      const meta: { name: string; mimeType: string; parents?: string[] } = {
        name: args.name,
        mimeType: mime,
      };
      if (args.parentId !== undefined) {
        meta.parents = [args.parentId];
      }
      if (args.content !== undefined && args.content !== "") {
        return driveMultipartCreate(token, meta, args.content, mime);
      }
      return drivePostCreateMetadata(token, meta);
    },
  );

  const gdriveFileTrashArgs = z.object({
    fileId: z.string().min(1),
  });

  // A write, not a read: it was registered as a read before 0.6.0, so outside the gateway it had
  // no consent gate (the gateway already classified it as `google_drive.file.trash`).
  registerDriveWriteTool(
    "gdrive_file_trash",
    {
      mutates: "google_drive.file.trash",
      // Drive keeps a trashed item for 30 days and it can be restored from the trash.
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "file", value: p.fileId }),
    },
    "Move a Drive file or folder to trash (recoverable from the Drive trash for 30 days). Requires Gateway HITL google_drive.file.trash.",
    gdriveFileTrashArgs,
    (args, token) => drivePatchJson(token, args.fileId, { trashed: true }),
  );

  const gdriveFileMoveArgs = z.object({
    fileId: z.string().min(1),
    newParentId: z.string().min(1),
    removeParentId: z.string().min(1).optional(),
  });

  registerDriveWriteTool(
    "gdrive_file_move",
    {
      mutates: "google_drive.file.move",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "file", value: p.fileId }),
    },
    "Move a file or folder to another parent folder (Drive parents). If removeParentId is omitted, the first current parent is used. Requires Gateway HITL file.move.",
    gdriveFileMoveArgs,
    async (args, token) => {
      let remove = args.removeParentId;
      if (remove === undefined) {
        const parents = await driveListParents(token, args.fileId);
        const first = parents[0];
        if (first === undefined) {
          throw new Error("Cannot infer removeParentId: file has no parents (may be root-only)");
        }
        remove = first;
      }
      const q = new URLSearchParams({
        addParents: args.newParentId,
        removeParents: remove,
      });
      return drivePatchJson(token, args.fileId, {}, q);
    },
  );

  const gdriveFileRenameArgs = z.object({
    fileId: z.string().min(1),
    newName: z.string().min(1).max(500),
  });

  registerDriveWriteTool(
    "gdrive_file_rename",
    {
      mutates: "google_drive.file.rename",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "file", value: p.fileId }),
    },
    "Rename a Drive file or folder. Requires Gateway HITL file.rename.",
    gdriveFileRenameArgs,
    (args, token) => drivePatchJson(token, args.fileId, { name: args.newName }),
  );
}
