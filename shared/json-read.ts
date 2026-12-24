/**
 * Reading a 2xx body that should be JSON.
 *
 * An expired SSO session, a proxy or a captive portal answers a request with its own HTML page and
 * status 200. Parsed as JSON that page failed as `JSON Parse error: Unrecognized token '<'`, which
 * names neither the service nor the cause; passed on unparsed it read as a successful answer.
 */

const HTML_PAGE_START = /^\s*<(?:!doctype\s+html|html|head|body)[\s>]/i;

/** True when a body is an HTML page rather than data. */
export function looksLikeHtmlPage(text: string): boolean {
  return HTML_PAGE_START.test(text);
}

/** What to say when `label` answered a read with an HTML page. Nothing of the page is repeated. */
export function htmlInsteadOfJson(label: string): string {
  return (
    `${label} answered with an HTML page where JSON was expected. That is usually a sign-in or ` +
    "proxy page: check the address, and that the credential is still valid."
  );
}

/**
 * A read's 2xx body as JSON. A body that is not JSON is an error that names the service and, for
 * an HTML page, the likely cause. For reads only: a write was applied whatever its answer looks
 * like, and an error after it would invite a retry.
 */
export function parseJsonRead(label: string, text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      looksLikeHtmlPage(text)
        ? htmlInsteadOfJson(label)
        : `${label} answered with a body that is not JSON.`,
    );
  }
}
