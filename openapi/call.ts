/**
 * Thin runtime wrapper over the generated operations table — the OpenLLM
 * OpenAPI transport. Resolves an operation's path/query/body from the tool
 * args, authenticates with the user's `sk-llm-...` key, and returns the
 * parsed response. Lives in `@openllmsh/sdk/openapi` so the browser, CLI
 * and external consumers share one caller.
 */

import type { TApiOperation } from "./operations";

/** Optional transport controls for latency-sensitive embedded consumers. */
export type THttpClientOptions = {
  readonly fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
  /** Cancels the request with the caller (e.g. its HTTP request aborting). */
  readonly signal?: AbortSignal;
};

export type TSdkConfig = {
  readonly baseUrl: string;
  readonly apiKey: string;
};

export type TSdkResponse = {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  readonly headers: Headers;
};

/** Append an operation's query params to `url`. */
export const buildOperationUrl = (
  url: URL,
  op: TApiOperation,
  args: Record<string, unknown>,
): string => {
  for (const q of op.queryParams) {
    const v = args[q.name];
    if (v === undefined || v === null) {
      if (q.required)
        throw new Error(`missing required query parameter "${q.name}"`);
      continue;
    }
    url.searchParams.set(q.name, String(v));
  }
  return url.toString();
};

/** Substitute `{param}` path segments. */
const fillPath = (op: TApiOperation, args: Record<string, unknown>): string => {
  let path = op.path;
  for (const p of op.pathParams) {
    const v = args[p];
    if (v === undefined || v === null || String(v).length === 0) {
      throw new Error(`missing required path parameter "${p}"`);
    }
    // URL parsing collapses dot segments, which would move the request off
    // the operation's path.
    if (String(v) === "." || String(v) === "..") {
      throw new Error(`invalid path parameter "${p}"`);
    }
    path = path.replace(`{${p}}`, encodeURIComponent(String(v)));
  }
  return path;
};

export const resolveUrl = (
  config: TSdkConfig,
  op: TApiOperation,
  args: Record<string, unknown>,
): string => {
  const path = fillPath(op, args);
  return buildOperationUrl(
    // The spec binds operations to the `/api` server (same as the served
    // swagger doc); `/v1/*` paths are already absolute under the origin.
    new URL(path.startsWith("/v1/") ? path : `/api${path}`, config.baseUrl),
    op,
    args,
  );
};

/** A vendor REST API an operation is called against (marketplace `openapi`). */
export type TExternalApi = {
  /** Origin and path prefix the operation's `path` is appended to. */
  readonly baseUrl: string;
  /** Auth and any other fixed request headers, placeholders already filled. */
  readonly headers: Readonly<Record<string, string>>;
};

// Generous ceiling: some native operations proxy long-running provider calls
// (image generation, chat), but a tool call must never hang the MCP server
// forever on a wedged upstream.
const REQUEST_TIMEOUT_MS = 120_000;

export const callOperation = async (
  config: TSdkConfig,
  op: TApiOperation,
  args: Record<string, unknown>,
  options: THttpClientOptions = {},
): Promise<TSdkResponse> => {
  return sendOperation(
    resolveUrl(config, op, args),
    op,
    args,
    { Authorization: `Bearer ${config.apiKey}` },
    options,
  );
};

/** Call one operation of a vendor REST API with the caller-supplied headers. */
export const callExternalOperation = async (
  api: TExternalApi,
  op: TApiOperation,
  args: Record<string, unknown>,
  options: THttpClientOptions = {},
): Promise<TSdkResponse> => {
  const base = new URL(
    api.baseUrl.endsWith("/") ? api.baseUrl : `${api.baseUrl}/`,
  );
  const target = new URL(fillPath(op, args).replace(/^\/+/, ""), base);
  // The path comes from a vendor spec: an absolute URL, a scheme-relative
  // one or dot segments must never carry the credential headers elsewhere.
  if (
    target.origin !== base.origin ||
    !target.pathname.startsWith(base.pathname)
  ) {
    throw new Error(`operation path "${op.path}" leaves the API base`);
  }
  const url = buildOperationUrl(target, op, args);
  return sendOperation(url, op, args, api.headers, options);
};

const sendOperation = async (
  url: string,
  op: TApiOperation,
  args: Record<string, unknown>,
  headers: Readonly<Record<string, string>>,
  options: THttpClientOptions,
): Promise<TSdkResponse> => {
  const init: RequestInit = {
    method: op.method.toUpperCase(),
    headers: {
      ...headers,
      ...(op.hasBody ? { "content-type": "application/json" } : {}),
    },
    ...(op.hasBody && args.body !== undefined
      ? { body: JSON.stringify(args.body) }
      : {}),
    signal: AbortSignal.any([
      AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
      ...(options.signal !== undefined ? [options.signal] : []),
    ]),
  };
  const res = await (options.fetch ?? fetch)(url, init);
  const ct = res.headers.get("content-type") ?? "";
  const body = ct.includes("application/json")
    ? await res.json().catch(() => null)
    : await res.text();
  return { ok: res.ok, status: res.status, body, headers: res.headers };
};
