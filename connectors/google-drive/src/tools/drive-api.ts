/** Drive API requests for reading files and their metadata. */

import { guardedFetch } from "../../../../shared/guarded-fetch.ts";

/** Every Drive API call: a redirect never carries the token to another origin, and each hop times out. */
export function driveFetch(url: string, init: RequestInit): Promise<Response> {
  return guardedFetch("Google Drive", url, init);
}

const METADATA_FIELDS =
  "id, name, mimeType, description, starred, trashed, parents, webViewLink, webContentLink, size, createdTime, modifiedTime, owners(displayName,emailAddress), shared";

export const GOOGLE_APPS_EXPORT_MIME: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
};

/** A Drive API response's JSON; throws `Drive API <status>: <first 200 chars>` when it is not ok. */
export async function driveJson(res: Response): Promise<unknown> {
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Drive API ${String(res.status)}: ${body.slice(0, 200)}`);
  }
  return (await res.json()) as unknown;
}

export async function driveListFiles(
  token: string,
  pageSize: number,
  pageToken: string | undefined,
  q: string,
): Promise<unknown> {
  const params = new URLSearchParams({
    pageSize: String(pageSize),
    fields:
      "nextPageToken, files(id, name, mimeType, modifiedTime, webViewLink, size, description)",
    q,
  });
  if (pageToken !== undefined && pageToken !== "") {
    params.set("pageToken", pageToken);
  }
  const res = await driveFetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return driveJson(res);
}

export async function driveGetFileMetadata(token: string, fileId: string): Promise<unknown> {
  const params = new URLSearchParams({ fields: METADATA_FIELDS });
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return driveJson(res);
}
