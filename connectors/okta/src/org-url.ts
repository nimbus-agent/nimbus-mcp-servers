import { requiredEnv } from "../../../shared/env-json-api.ts";

const URL_ENV = "OKTA_ORG_URL";

/** An IPv4 or IPv6 literal, as the URL parser writes it (`0x7f.1` is already `127.0.0.1`). */
const IP_LITERAL = /^(?:\[.*\]|\d{1,3}(?:\.\d{1,3}){3})$/;

/** A name that can be an Okta org: not an address, not this machine, and with a domain. */
function isPublicName(hostname: string): boolean {
  const name = hostname.replace(/\.$/, "");
  return name.includes(".") && !IP_LITERAL.test(name) && !name.endsWith(".localhost");
}

/**
 * The org's origin from `OKTA_ORG_URL`, read per call. Required, with no default. Okta orgs may use
 * a custom domain, so there is no list of accepted suffixes; the value must be a bare https origin
 * on the default port, and never an IP address or this machine. It is never quoted back.
 */
export function oktaOrgOrigin(): string {
  const raw = requiredEnv(URL_ENV);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${URL_ENV} must be an https URL such as https://example.okta.com`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${URL_ENV} must be an https URL; the token would travel in clear text`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`${URL_ENV} must not carry credentials; use OKTA_API_TOKEN instead`);
  }
  if (parsed.port !== "") {
    throw new Error(`${URL_ENV} must use the default https port`);
  }
  if (parsed.pathname !== "/" || raw.includes("?") || raw.includes("#")) {
    throw new Error(`${URL_ENV} must be the org's address alone: no path, query or fragment`);
  }
  if (!isPublicName(parsed.hostname)) {
    throw new Error(`${URL_ENV} must name an Okta org, not an IP address or a local host`);
  }
  return parsed.origin;
}
