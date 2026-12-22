/**
 * The real Fastmail JMAP client over `fetch`.
 *
 * Moved out of `server.ts` for the same reason as every other connector's
 * transport: an entry point that constructs its client at module scope cannot
 * be imported by a test, so none of the session discovery, capability checks or
 * request building below was reachable from one.
 */

import { optionalEnv } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { requireProcessEnv } from "../../../shared/mcp-tool-kit.ts";
import {
  buildGetRequest,
  buildListRequest,
  buildSearchRequest,
  extractEmailList,
  type JmapClient,
  type JmapEmailView,
  type JmapSession,
  parseSession,
  type SendMailInput,
  type SendMailResult,
  validateApiUrl,
  viewEmail,
} from "./jmap-core.ts";
import { sendMail } from "./jmap-send.ts";

const DEFAULT_BASE_URL = "https://api.fastmail.com";

/** FASTMAIL_BASE_URL may name a self-hosted JMAP server over plain http, as it always could. */
const GUARD_OPTIONS = { requireSecureBase: false } as const;

/** Real Fastmail JMAP client over fetch. Discovers the session once, then reuses it. */
class FetchJmapClient implements JmapClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private session: JmapSession | null = null;

  constructor() {
    this.token = requireProcessEnv("FASTMAIL_API_TOKEN");
    // Only ONE trailing slash is dropped here — not `optionalBaseUrl`'s strip-them-all.
    this.baseUrl = optionalEnv("FASTMAIL_BASE_URL", DEFAULT_BASE_URL).replace(/\/$/, "");
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  private async ensureSession(): Promise<JmapSession> {
    if (this.session !== null) {
      return this.session;
    }
    const res = await guardedFetch(
      "Fastmail",
      `${this.baseUrl}/jmap/session`,
      { headers: this.headers() },
      GUARD_OPTIONS,
    );
    if (!res.ok) {
      throw new Error(`JMAP session failed: HTTP ${String(res.status)}`);
    }
    const session = parseSession(await res.json());
    if (session === null) {
      throw new Error("JMAP session response missing apiUrl / mail account");
    }
    // The apiUrl is server-controlled; pin it to the configured host before any
    // authenticated POST is sent there (SSRF guard).
    const validated: JmapSession = {
      ...session,
      apiUrl: validateApiUrl(session.apiUrl, this.baseUrl),
    };
    this.session = validated;
    return validated;
  }

  private async api(body: unknown): Promise<unknown> {
    const session = await this.ensureSession();
    const res = await guardedFetch(
      "Fastmail",
      session.apiUrl,
      { method: "POST", headers: this.headers(), body: JSON.stringify(body) },
      GUARD_OPTIONS,
    );
    if (!res.ok) {
      throw new Error(`JMAP api failed: HTTP ${String(res.status)}`);
    }
    return res.json();
  }

  private async views(request: unknown): Promise<JmapEmailView[]> {
    const out: JmapEmailView[] = [];
    for (const raw of extractEmailList(await this.api(request))) {
      const v = viewEmail(raw);
      if (v !== null) {
        out.push(v);
      }
    }
    return out;
  }

  async list(limit: number): Promise<JmapEmailView[]> {
    const session = await this.ensureSession();
    return this.views(buildListRequest(session.accountId, limit));
  }

  async search(query: string, limit: number): Promise<JmapEmailView[]> {
    const session = await this.ensureSession();
    return this.views(buildSearchRequest(session.accountId, query, limit));
  }

  async get(id: string): Promise<JmapEmailView | null> {
    const session = await this.ensureSession();
    const views = await this.views(buildGetRequest(session.accountId, id));
    return views[0] ?? null;
  }

  async send(input: SendMailInput): Promise<SendMailResult> {
    const session = await this.ensureSession();
    return sendMail((request) => this.api(request), session.accountId, input);
  }
}

/** The client the entry point uses. Credentials are read at construction. */
export function createFetchJmapClient(): JmapClient {
  return new FetchJmapClient();
}

export { parseAddressList } from "./jmap-send.ts";
