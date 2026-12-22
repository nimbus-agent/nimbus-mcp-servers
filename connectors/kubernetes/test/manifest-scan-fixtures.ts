// Manifest builders shared by the scan tests.

import { expect } from "bun:test";
import { scanNamespacedManifest } from "../src/manifest-scan.ts";

const NS = "shop";

export function scan(text: string, ns = NS) {
  return scanNamespacedManifest(text, ns);
}

/** Lines joined with LF. */
export function doc(...lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

export function refused(text: string, why: RegExp | string, ns = NS): void {
  expect(() => scan(text, ns)).toThrow(why);
}
