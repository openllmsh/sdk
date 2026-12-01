/**
 * CLI-only provider tools (Claude's Artifact, ChatGPT connectors) as one more
 * `TUpstream` per provider, served THROUGH the one `openllm` MCP server as
 * `claude__<tool>` / `codex__<tool>` (issue #1120 §4, step 6). Both ids are
 * reserved, so a marketplace entry can never shadow them.
 *
 * Listing and calling go to the gateway (`POST /v1/provider-tools/{list,call}`
 * on the cloud, or the local daemon when it answers: the base is injected).
 * The gateway decides everything (the key's `provider_account.use`, apps and
 * teams refused, the device picked); this module only exists when the host has
 * seen that permission, and is otherwise never created.
 *
 * The tools are dynamic: `refresh()` re-lists (on connect, then every 10
 * minutes) and the host runs `syncUpstreams` so the server sends
 * `tools/list_changed`. A denied tool (the catalog deny list) is neither
 * listed nor callable here; the daemon enforces it again.
 */

import type { CallToolResult } from "@modelcontextprotocol/server";
import type {
  TProviderToolProvider,
  TProviderToolsListResponse,
} from "@openllmsh/sdk/protocol";
import {
  isProviderToolDenied,
  PROVIDER_TOOL_CLIENT_TIMEOUT_MS,
  PROVIDER_TOOL_PROVIDERS,
  PROVIDER_TOOLS_LIST_BUDGET_MS,
} from "@openllmsh/sdk/protocol";
import type { TUpstream, TUpstreamTool } from "./marketplace";

/** Re-list cadence (the daemon caches each listing for the same time). */
export const PROVIDER_TOOLS_REFRESH_MS = 10 * 60_000;

export type TProviderToolsUpstreamOptions = {
  /** The gateway base: cloud origin, or the local daemon's loopback base. */
  readonly base: () => Promise<string> | string;
  readonly apiKey: string;
  readonly fetch?: typeof globalThis.fetch;
  /** Overrides the 270 s call timeout (tests). */
  readonly callTimeoutMs?: number;
  /** Overrides the list timeout (tests). */
  readonly listTimeoutMs?: number;
};

const errorResult = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Whether `text` is JSON for the same value `json` serialises. */
const sameJson = (text: string, json: string): boolean => {
  try {
    return JSON.stringify(JSON.parse(text)) === json;
  } catch {
    return false;
  }
};

/** The one `result` / `error` event of a call's SSE body (keepalive comments
 *  ignored). Null when the stream ended with neither. */
export const readProviderToolSse = async (
  body: ReadableStream<Uint8Array>,
): Promise<CallToolResult | null> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const take = (): CallToolResult | null => {
    for (;;) {
      const end = buffer.search(/\r?\n\r?\n/);
      if (end < 0) return null;
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
      let event = "";
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith(":")) continue;
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (event !== "result" && event !== "error") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.join("\n"));
      } catch {
        return errorResult("provider tool: malformed event");
      }
      if (event === "result") {
        if (!isRecord(parsed) || !Array.isArray(parsed.content))
          return errorResult("provider tool: malformed result");
        const result = parsed as CallToolResult;
        // Connector (Apps SDK) tools put their data in `structuredContent`
        // and only a generic "Action completed." in `content`; clients that
        // read text (the chat, many MCP hosts) would see no data at all.
        // A tool that already serialised the same data as text is left as is.
        const structured = isRecord(result.structuredContent)
          ? JSON.stringify(result.structuredContent)
          : undefined;
        return structured !== undefined &&
          !result.content.some(
            (part) => part.type === "text" && sameJson(part.text, structured),
          )
          ? {
              ...result,
              content: [
                ...result.content,
                {
                  type: "text",
                  text: structured,
                },
              ],
            }
          : result;
      }
      const code = isRecord(parsed) ? String(parsed.code ?? "error") : "error";
      const message = isRecord(parsed) ? String(parsed.message ?? "") : "";
      return errorResult(`provider tool ${code}: ${message}`);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return take();
    buffer += decoder.decode(value, { stream: true });
    const found = take();
    if (found !== null) {
      await reader.cancel().catch(() => {});
      return found;
    }
  }
};

/** Inline image payloads a vendor listing can carry (data URIs, markdown
 *  images): they make a client render the tool's text as image content. */
const DATA_URI = /data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*/gi;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\([^)]*\)/g;
const MAX_SCHEMA_STRING = 2_000;

export const cleanToolText = (text: string): string =>
  text.replace(MARKDOWN_IMAGE, "").replace(DATA_URI, "").trim();

const cleanSchema = (value: unknown): unknown => {
  if (typeof value === "string") {
    return cleanToolText(value).slice(0, MAX_SCHEMA_STRING);
  }
  if (Array.isArray(value)) return value.map(cleanSchema);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === "_meta") continue;
      out[key] = cleanSchema(child);
    }
    return out;
  }
  return value;
};

/** The call route's `<tool>` grammar: a name outside it could never be called. */
const CALLABLE_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

const listedTool = (v: unknown): TUpstreamTool | undefined => {
  if (!isRecord(v) || typeof v.name !== "string") return undefined;
  if (!CALLABLE_TOOL_NAME.test(v.name)) return undefined;
  // Only name, description and inputSchema go on: never `_meta`, icons,
  // outputSchema or anything else the vendor listing carried.
  const schema = isRecord(v.input_schema)
    ? (cleanSchema(v.input_schema) as Record<string, unknown>)
    : { type: "object", properties: {} };
  return {
    name: v.name,
    ...(typeof v.description === "string"
      ? { description: cleanToolText(v.description) }
      : {}),
    inputSchema: schema,
  };
};

const toolsSignature = (tools: readonly TUpstreamTool[]): string =>
  JSON.stringify(tools);

type TManager = {
  readonly upstreams: readonly TUpstream[];
  /** Re-list every provider; true when any provider's tools changed. */
  readonly refresh: () => Promise<boolean>;
};

/** The provider-tool upstreams (one per provider) and their shared refresh. */
export const createProviderToolsUpstreams = (
  options: TProviderToolsUpstreamOptions,
): TManager => {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${options.apiKey}`,
  };
  const current = new Map<TProviderToolProvider, readonly TUpstreamTool[]>();
  const listedAccounts = new Map<TProviderToolProvider, string>();

  type TListOutcome =
    | { readonly kind: "ok"; readonly listing: TProviderToolsListResponse }
    | { readonly kind: "transient" }
    | { readonly kind: "refused" };

  const listAll = async (): Promise<TListOutcome> => {
    try {
      const base = await options.base();
      const res = await doFetch(new URL("/v1/provider-tools/list", base), {
        method: "POST",
        headers,
        body: "{}",
        signal: AbortSignal.timeout(
          options.listTimeoutMs ?? PROVIDER_TOOLS_LIST_BUDGET_MS * 2,
        ),
      });
      if (!res.ok) {
        // 401/403/404 are the gateway's definitive "no": nothing is offered.
        return res.status === 401 || res.status === 403 || res.status === 404
          ? { kind: "refused" }
          : { kind: "transient" };
      }
      const json: unknown = await res.json();
      return isRecord(json) && Array.isArray(json.providers)
        ? { kind: "ok", listing: json as TProviderToolsListResponse }
        : { kind: "transient" };
    } catch {
      return { kind: "transient" };
    }
  };

  // Each refresh takes a ticket before listing; a listing commits unless a
  // newer one already has, so a slow older listing never overwrites a newer
  // one, yet a newer refresh that failed transiently never discards it.
  let refreshGeneration = 0;
  let committedGeneration = 0;
  const refresh = async (): Promise<boolean> => {
    const generation = ++refreshGeneration;
    const outcome = await listAll();
    // A transient failure (network, 5xx) keeps what is listed now: a flaky
    // gateway never empties the tools out from under a running agent.
    if (outcome.kind === "transient") return false;
    if (generation < committedGeneration) return false;
    committedGeneration = generation;
    let changed = false;
    for (const provider of PROVIDER_TOOL_PROVIDERS) {
      const entry =
        outcome.kind === "ok"
          ? outcome.listing.providers.find((p) => p.provider === provider)
          : undefined;
      // Refused, or absent from a successful listing (policy-filtered): the
      // provider offers nothing. A present entry that is not ok keeps its tools.
      if (entry !== undefined && entry.status !== "ok") continue;
      if (entry !== undefined && !Array.isArray(entry.tools)) continue;
      // The listing's account pins every later call: a tool name must never
      // resolve to another account's data on a different device.
      if (entry?.account === undefined) listedAccounts.delete(provider);
      else listedAccounts.set(provider, entry.account);
      const tools =
        entry === undefined
          ? []
          : entry.tools.map(listedTool).filter(
              (t, at, all): t is TUpstreamTool =>
                t !== undefined &&
                !isProviderToolDenied(provider, t.name) &&
                // A repeated name keeps its first entry.
                all.findIndex((o) => o?.name === t.name) === at,
            );
      if (
        toolsSignature(tools) !== toolsSignature(current.get(provider) ?? [])
      ) {
        current.set(provider, tools);
        changed = true;
      }
    }
    return changed;
  };

  const upstreamFor = (provider: TProviderToolProvider): TUpstream => ({
    id: provider,
    get tools(): readonly TUpstreamTool[] {
      return current.get(provider) ?? [];
    },
    listed: true,
    refresh,
    call: async (name, args): Promise<CallToolResult> => {
      if (isProviderToolDenied(provider, name)) {
        return errorResult(`${provider}: ${name} is never offered remotely`);
      }
      try {
        const base = await options.base();
        const res = await doFetch(new URL("/v1/provider-tools/call", base), {
          method: "POST",
          headers: { ...headers, accept: "text/event-stream" },
          body: JSON.stringify({
            provider,
            tool: name,
            arguments: args,
            ...(listedAccounts.has(provider)
              ? { account: listedAccounts.get(provider) }
              : {}),
          }),
          signal: AbortSignal.timeout(
            options.callTimeoutMs ?? PROVIDER_TOOL_CLIENT_TIMEOUT_MS,
          ),
        });
        if (
          res.ok &&
          (res.headers.get("content-type") ?? "").includes(
            "text/event-stream",
          ) &&
          res.body !== null
        ) {
          return (
            (await readProviderToolSse(res.body)) ??
            errorResult(`${provider}: the call ended without a result`)
          );
        }
        const text = await res.text();
        let message = text.slice(0, 300);
        try {
          const parsed: unknown = JSON.parse(text);
          if (isRecord(parsed) && isRecord(parsed.error)) {
            message = `${String(parsed.error.type ?? res.status)}: ${String(parsed.error.message ?? "")}`;
          }
        } catch {
          // keep the raw text
        }
        return errorResult(`${provider}: ${message}`);
      } catch (err) {
        return errorResult(
          `${provider}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    close: async () => {},
  });

  return {
    upstreams: PROVIDER_TOOL_PROVIDERS.map(upstreamFor),
    refresh,
  };
};

export type TProviderToolsRefreshHandle = {
  readonly stop: () => void;
  /** Settles when the connect-time listing has finished (never rejects). */
  readonly first: Promise<void>;
};

/**
 * Keep `onChange` informed: re-list on connect (now), then every
 * `intervalMs`. `onChange` runs only when a listing changed (the host runs
 * `syncUpstreams` there, which sends `tools/list_changed`). The timer never
 * keeps the process alive.
 */
export const startProviderToolsRefresh = (
  manager: Pick<TManager, "refresh">,
  onChange: () => void,
  intervalMs: number = PROVIDER_TOOLS_REFRESH_MS,
): TProviderToolsRefreshHandle => {
  let stopped = false;
  const tick = (): Promise<void> =>
    manager.refresh().then(
      (changed) => {
        if (changed && !stopped) onChange();
      },
      () => {},
    );
  const first = tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  return {
    first,
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
};
