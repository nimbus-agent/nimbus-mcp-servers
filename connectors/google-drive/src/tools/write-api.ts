/** Drive API requests that create and change files. */

import { randomBytes } from "node:crypto";
import { driveFetch, driveJson } from "./drive-api.ts";

export async function drivePatchJson(
  token: string,
  fileId: string,
  body: Record<string, unknown>,
  query?: URLSearchParams,
): Promise<unknown> {
  const path = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`;
  const url = query !== undefined && [...query].length > 0 ? `${path}?${query.toString()}` : path;
  const res = await driveFetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return driveJson(res);
}

export async function drivePostCreateMetadata(
  token: string,
  metadata: Record<string, unknown>,
): Promise<unknown> {
  const res = await driveFetch("https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(metadata),
  });
  return driveJson(res);
}

export async function driveMultipartCreate(
  token: string,
  metadata: { name: string; mimeType: string; parents?: string[] },
  mediaBody: string,
  mediaMime: string,
): Promise<unknown> {
  const boundary = `nimbus_${randomBytes(16).toString("hex")}`;
  const metaJson = JSON.stringify(metadata);
  const crlf = "\r\n";
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    metaJson,
    `--${boundary}`,
    `Content-Type: ${mediaMime}`,
    "",
    mediaBody,
    `--${boundary}--`,
  ].join(crlf);
  const res = await driveFetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  return driveJson(res);
}

export async function driveListParents(token: string, fileId: string): Promise<string[]> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=parents`;
  const res = await driveFetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const json = await driveJson(res);
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return [];
  }
  const parentsRaw = (json as Record<string, unknown>)["parents"];
  if (!Array.isArray(parentsRaw)) {
    return [];
  }
  return parentsRaw.filter((p): p is string => typeof p === "string" && p !== "");
}
