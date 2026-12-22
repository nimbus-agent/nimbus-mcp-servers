/** Requests to Linear's GraphQL API. */

import { guardedFetch } from "../../../../shared/guarded-fetch.ts";

const LINEAR_GQL = "https://api.linear.app/graphql";

type LinearGqlResponse<T> = {
  data?: T;
  errors?: ReadonlyArray<{ message: string }>;
};

export async function linearGraphql<T>(
  apiKey: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<{ ok: true; data: T; text: string } | { ok: false; status: number; text: string }> {
  // guardedFetch: every GraphQL call is a POST, so any redirect is refused rather than replayed,
  // and the API key never follows one to another origin.
  const res = await guardedFetch("Linear", LINEAR_GQL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: apiKey,
    },
    body: JSON.stringify({ query, variables }),
  });
  const text = await res.text();
  if (!res.ok) {
    return { ok: false, status: res.status, text };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, status: res.status, text: "invalid JSON" };
  }
  const body = parsed as LinearGqlResponse<T>;
  if (body.errors !== undefined && body.errors.length > 0) {
    const msg = body.errors.map((e) => e.message).join("; ");
    throw new Error(`Linear GraphQL: ${msg.slice(0, 400)}`);
  }
  if (body.data === undefined) {
    throw new Error("Linear GraphQL: missing data");
  }
  return { ok: true, data: body.data, text };
}

export function linearGqlData<T>(
  res: { ok: true; data: T; text: string } | { ok: false; status: number; text: string },
): T {
  if (!res.ok) {
    throw new Error(`Linear ${String(res.status)}: ${res.text.slice(0, 300)}`);
  }
  return res.data;
}
