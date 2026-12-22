/** Listing, searching, reading and downloading files. */

import { z } from "zod";
import { escapeDriveQueryLiteral } from "../drive-query.ts";
import { driveDownloadFile } from "./download.ts";
import { driveGetFileMetadata, driveListFiles } from "./drive-api.ts";
import type { GoogleDriveRegistrars } from "./registrars.ts";

export function registerReadTools(kit: GoogleDriveRegistrars): void {
  const { registerDriveTool } = kit;

  const gdriveFileListArgs = z.object({
    pageSize: z.number().int().min(1).max(100).optional(),
    pageToken: z.string().optional(),
  });

  registerDriveTool(
    "gdrive_file_list",
    "List Google Drive files (metadata only). Supports pagination via pageToken from the previous response.",
    gdriveFileListArgs,
    (args, token) => driveListFiles(token, args.pageSize ?? 25, args.pageToken, "trashed = false"),
  );

  const gdriveFileMetadataArgs = z.object({
    fileId: z.string().min(1),
  });

  registerDriveTool(
    "gdrive_file_metadata",
    "Get metadata for a single Drive file or folder (owners, parents, links, mimeType, description).",
    gdriveFileMetadataArgs,
    (args, token) => driveGetFileMetadata(token, args.fileId),
  );

  const gdriveFileSearchArgs = z.object({
    query: z.string().min(1).max(500),
    pageSize: z.number().int().min(1).max(100).optional(),
    pageToken: z.string().optional(),
  });

  registerDriveTool(
    "gdrive_file_search",
    "Full-text search over Drive using the Drive search API (fullText contains your phrase). Non-trashed files only.",
    gdriveFileSearchArgs,
    (args, token) => {
      const escaped = escapeDriveQueryLiteral(args.query);
      const q = `fullText contains '${escaped}' and trashed = false`;
      return driveListFiles(token, args.pageSize ?? 25, args.pageToken, q);
    },
  );

  const gdriveFileDownloadArgs = z.object({
    fileId: z.string().min(1),
    maxBytes: z
      .number()
      .int()
      .min(1024)
      .max(16 * 1024 * 1024)
      .optional(),
  });

  registerDriveTool(
    "gdrive_file_download",
    "Download file bytes (base64) or text (utf-8 for text/*). Google Docs → plain text export; Sheets → CSV. Capped by maxBytes (default 256 KiB, max 16 MiB).",
    gdriveFileDownloadArgs,
    async (args, token) => {
      const result = await driveDownloadFile(token, args.fileId, args.maxBytes ?? 256 * 1024);
      if (!result.ok) {
        throw new Error(result.message);
      }
      return result.payload;
    },
  );
}
