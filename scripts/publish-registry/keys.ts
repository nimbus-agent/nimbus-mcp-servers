/** The signing seeds and the package digest, checked before use. */

import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstatOrNull } from "./files.ts";

/** DER prefix of a PKCS#8 Ed25519 private key; the 32-byte seed follows it. */
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SEED_BASE64 = /^[A-Za-z0-9+/]{43}=$/;

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

/**
 * Decode a key file's text — one line of base64 holding a 32-byte Ed25519 seed, as
 * `nimbus extension keygen --out` and `nimbus registry maintain init --key` write it. The error
 * never quotes the input: it is a secret.
 */
export function decodeSeed(text: string): Buffer {
  const trimmed = text.trim();
  if (!SEED_BASE64.test(trimmed)) {
    throw new Error("key file is not one line of base64 holding a 32-byte Ed25519 seed");
  }
  return Buffer.from(trimmed, "base64");
}

/** The base64 Ed25519 public key for a base64 seed. */
export function derivePublicKey(seedBase64: string): string {
  const seed = decodeSeed(seedBase64);
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return Buffer.from(spki.subarray(-32)).toString("base64");
}

/**
 * A key file's seed. The file must be a regular file, not a symlink, and on POSIX unreadable by
 * group and others. No error quotes the contents.
 */
export function readSeedFile(file: string, what: string): string {
  const stats = lstatOrNull(file);
  if (stats === null) throw new Error(`${what} file ${file} does not exist`);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${what} file ${file} is not a regular file`);
  }
  if (process.platform !== "win32" && (stats.mode & 0o077) !== 0) {
    throw new Error(`${what} file ${file} is readable by group or others; chmod 600 it`);
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
    decodeSeed(text);
  } catch {
    throw new Error(`${what} file ${file} is not one line of base64 holding a 32-byte seed`);
  }
  return text.trim();
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Refuse anything but 64 lowercase hex. The message never repeats the value. */
export function assertSha256Hex(value: string): void {
  if (!SHA256_HEX.test(value)) {
    throw new Error(
      `--package-sha256 must be exactly 64 lowercase hex characters (got ${value.length} characters)`,
    );
  }
}
