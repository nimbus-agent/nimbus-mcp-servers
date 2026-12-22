/** Downloading a file, exporting Google Docs formats, within the size cap. */

import { fetchWithSignedHandoff } from "../../../../shared/signed-download.ts";
import { driveFetch, GOOGLE_APPS_EXPORT_MIME } from "./drive-api.ts";

type DownloadOk = {
  fileId: string;
  name: string;
  mimeType: string;
  encoding: "base64" | "utf-8";
  exportMimeType?: string;
  truncated: boolean;
  content: string;
};

function jsonFileTooLarge(sizeBytes: number, maxBytes: number, message: string): string {
  return JSON.stringify({
    code: "FILE_TOO_LARGE",
    sizeBytes,
    maxBytes,
    message,
  });
}

async function driveDownloadGoogleAppsExport(
  token: string,
  fileId: string,
  name: string,
  mimeType: string,
  exportMime: string,
  maxBytes: number,
): Promise<{ ok: true; payload: DownloadOk } | { ok: false; message: string }> {
  const exportUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`;
  const res = await driveFetch(exportUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const body = await res.text();
    return { ok: false, message: `export ${String(res.status)}: ${body.slice(0, 200)}` };
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  const truncated = buf.byteLength > maxBytes;
  const slice = truncated ? buf.slice(0, maxBytes) : buf;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(slice);
  return {
    ok: true,
    payload: {
      fileId,
      name,
      mimeType,
      encoding: "utf-8",
      exportMimeType: exportMime,
      truncated,
      content: text,
    },
  };
}

async function driveDownloadMediaPayload(
  token: string,
  fileId: string,
  name: string,
  mimeType: string,
  meta: Record<string, unknown>,
  maxBytes: number,
): Promise<{ ok: true; payload: DownloadOk } | { ok: false; message: string }> {
  const sizeStr = meta["size"];
  if (typeof sizeStr === "string" && sizeStr !== "") {
    const n = Number.parseInt(sizeStr, 10);
    if (Number.isFinite(n) && n > maxBytes) {
      return {
        ok: false,
        message: jsonFileTooLarge(n, maxBytes, "File exceeds maxBytes."),
      };
    }
  }

  const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  // `alt=media` may answer with a 302 to a signed download URL on another Google host. The token
  // goes to the Drive API only; that URL is fetched without it. (`/export` and the rest stream
  // from the API itself, so they use the plain guarded fetch.)
  const res = await fetchWithSignedHandoff("Google Drive", mediaUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const body = await res.text();
    return { ok: false, message: `download ${String(res.status)}: ${body.slice(0, 200)}` };
  }
  const contentLength = res.headers.get("content-length");
  if (contentLength !== null && contentLength !== "") {
    const n = Number.parseInt(contentLength, 10);
    if (Number.isFinite(n) && n > maxBytes) {
      return {
        ok: false,
        message: jsonFileTooLarge(n, maxBytes, "File exceeds maxBytes."),
      };
    }
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    return {
      ok: false,
      message: jsonFileTooLarge(buf.byteLength, maxBytes, "Downloaded content exceeds maxBytes."),
    };
  }
  const isTextLike = mimeType === "text/plain" || mimeType.startsWith("text/");
  if (isTextLike) {
    return {
      ok: true,
      payload: {
        fileId,
        name,
        mimeType,
        encoding: "utf-8",
        truncated: false,
        content: new TextDecoder("utf-8", { fatal: false }).decode(buf),
      },
    };
  }
  return {
    ok: true,
    payload: {
      fileId,
      name,
      mimeType,
      encoding: "base64",
      truncated: false,
      content: Buffer.from(buf).toString("base64"),
    },
  };
}

export async function driveDownloadFile(
  token: string,
  fileId: string,
  maxBytes: number,
): Promise<{ ok: true; payload: DownloadOk } | { ok: false; message: string }> {
  const params = new URLSearchParams({
    fields: "id,name,mimeType,size,webViewLink",
  });
  const metaRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!metaRes.ok) {
    const body = await metaRes.text();
    return { ok: false, message: `metadata ${String(metaRes.status)}: ${body.slice(0, 200)}` };
  }
  const metaUnknown: unknown = await metaRes.json();
  if (metaUnknown === null || typeof metaUnknown !== "object" || Array.isArray(metaUnknown)) {
    return { ok: false, message: "metadata: invalid response" };
  }
  const meta = metaUnknown as Record<string, unknown>;
  const mimeType = typeof meta["mimeType"] === "string" ? meta["mimeType"] : "";
  const name = typeof meta["name"] === "string" ? meta["name"] : fileId;

  if (mimeType.startsWith("application/vnd.google-apps.")) {
    const exportMime = GOOGLE_APPS_EXPORT_MIME[mimeType];
    if (exportMime === undefined) {
      const webViewLink = typeof meta["webViewLink"] === "string" ? meta["webViewLink"] : null;
      return {
        ok: false,
        message: JSON.stringify({
          code: "EXPORT_NOT_SUPPORTED",
          mimeType,
          webViewLink,
          message:
            "This Google Workspace type is not exported as text here; use gdrive_file_metadata for webViewLink.",
        }),
      };
    }
    return driveDownloadGoogleAppsExport(token, fileId, name, mimeType, exportMime, maxBytes);
  }

  return driveDownloadMediaPayload(token, fileId, name, mimeType, meta, maxBytes);
}
