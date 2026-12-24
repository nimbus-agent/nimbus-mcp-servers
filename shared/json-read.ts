/**
 * Reading a 2xx body that should be JSON.
 *
 * An expired SSO session, a proxy or a captive portal answers a request with its own HTML page and
 * status 200. Parsed as JSON that page failed as `JSON Parse error: Unrecognized token '<'`, which
 * names neither the service nor the cause; passed on unparsed it read as a successful answer.
 */

const HTML_PAGE_START = /^<(?:!doctype\s+html|html|head|body)[\s>]/i;

/**
 * True when a body is an HTML page rather than data. Comments may come before the doctype, so
 * they are stepped over first; in a loop, not in the pattern, so a body of many comments cannot
 * make the match backtrack. A comment that never closes is not a page.
 */
export function looksLikeHtmlPage(text: string): boolean {
  // `trimStart` also takes a byte order mark.
  let rest = text.trimStart();
  while (rest.startsWith("<!--")) {
    const end = rest.indexOf("-->", 4);
    if (end === -1) return false;
    rest = rest.slice(end + 3).trimStart();
  }
  return HTML_PAGE_START.test(rest);
}

/**
 * What to say when `label` answered a read with an HTML page where `expected` (JSON, unless the
 * read is for something else) should have been. Nothing of the page is repeated.
 */
export function htmlInsteadOfJson(label: string, expected = "JSON"): string {
  return (
    `${label} answered with an HTML page where ${expected} was expected. That is usually a sign-in or ` +
    "proxy page: check the address, and that the credential is still valid."
  );
}

/**
 * Refuse a read that was answered 2xx with an HTML page. For the clients that keep a body that is
 * not JSON as `json: null` and leave its meaning to the tool: without this an HTML page came back
 * from the tool as `null`, a success. Any other body is left to the tool, as before.
 */
export function refuseHtmlPageRead(
  label: string,
  result: { readonly ok: boolean; readonly json: unknown; readonly text: string },
): void {
  if (result.ok && result.json === null && looksLikeHtmlPage(result.text)) {
    throw new Error(htmlInsteadOfJson(label));
  }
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
