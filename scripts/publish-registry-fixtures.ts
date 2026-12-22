/** The keys, the stand-in connector and the scratch setup the registry publish tests share. */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { derivePublicKey, type RegistryIndex } from "./publish-registry.ts";

export const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/** RFC 8032 §7.1, TEST 1. */
export const RFC8032_SEED_HEX = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const RFC8032_PUB_HEX = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
export const SEED_B64 = Buffer.from(RFC8032_SEED_HEX, "hex").toString("base64");
export const PUB_B64 = Buffer.from(RFC8032_PUB_HEX, "hex").toString("base64");
/** A second, different seed — all 0x01 bytes. Throwaway test material, not a real key. */
export const OTHER_SEED_B64 = Buffer.alloc(32, 1).toString("base64");

export const ID = "com.nimbus.readwise";
export const PUBLISHER = { id: "nimbus", key: PUB_B64 };

/** Parse a JSON object file as `unknown` and narrow it — never the `any` a bare JSON.parse gives. */
export function readJsonObject(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new TypeError(`${file} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export const READWISE_MANIFEST = join(ROOT, "connectors", "readwise", "nimbus.extension.json");

/** The real Readwise manifest's id@version, which runCli labels its log lines with. */
export const READWISE = (() => {
  const manifest = readJsonObject(READWISE_MANIFEST);
  const id = manifest["id"];
  const version = manifest["version"];
  if (typeof id !== "string" || typeof version !== "string") {
    throw new TypeError("the Readwise manifest needs a string id and version");
  }
  return { id, version };
})();

export function indexWith(extensions: RegistryIndex["extensions"], sequence = 3): RegistryIndex {
  return { rootKey: derivePublicKey(OTHER_SEED_B64), sequence, extensions };
}

export const fakeBuild = async (outFile: string): Promise<void> => {
  writeFileSync(outFile, "export {};\n");
};

export const PACKED_BYTES = "pretend-tgz-bytes";
export const sha256Of = (text: string | Buffer): string =>
  createHash("sha256").update(text).digest("hex");
