// Fixtures shared by the GitHub write request tests.

import type { FetchStub } from "../../../scripts/connector-tool-harness.ts";

export const API = "https://api.github.com";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const REPO_ARGS = { owner: "acme", repo: "api" };

export const log = (stub: FetchStub): string[] => stub.calls.map((c) => `${c.method} ${c.url}`);
