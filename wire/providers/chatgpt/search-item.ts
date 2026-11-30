/**
 * Server-search items on the Responses wire — the ChatGPT and Grok record
 * producer (issue #1120 step 3b-3). `web_search_call` (OpenAI-native; xAI's
 * grok proxy adds `action.sources`) and grok's `x_*` custom tool calls report a
 * search the provider already ran inside the turn. `./streaming` folds these
 * into its canonical chunk stream; the adapters' `records` return the same
 * decode as `ProviderToolRecord`s.
 */
import type {
  TCodeExecutionRecord,
  TProviderToolRecord,
  TXSearchRecord,
} from "@openllmsh/sdk/protocol";
import {
  arrayField,
  objectField,
  stringArrayField,
  stringField,
} from "./item-fields";

// Both shapes map onto the canonical `provider_tool_calls` carrier, so the
// client wires re-encode them exactly like Codex hosted search.

/** xAI's X-search item names, pinned from the live probe. An EXPLICIT
 *  whitelist (not an `x_` prefix match): a Codex client's own passthrough
 *  custom tool that happens to start with `x_` must keep ordinary client-tool
 *  semantics. A new xAI search item name must be added here to be recognised
 *  (unlisted ones degrade to client-tool handling, never silently vanish). */
const X_SEARCH_TOOL_NAMES: ReadonlySet<string> = new Set([
  "x_semantic_search",
  "x_keyword_search",
]);

export const isServerSearchItem = (item: Record<string, unknown>): boolean => {
  const type = stringField(item, "type");
  if (type === "web_search_call" || type === "code_interpreter_call") {
    return true;
  }
  return (
    type === "custom_tool_call" &&
    X_SEARCH_TOOL_NAMES.has(stringField(item, "name") ?? "")
  );
};

/**
 * Decode a COMPLETED server-search item. Codex represents one logical query as
 * a `search` item followed by one or more `open_page` items with distinct ids.
 * The caller attaches those page URLs to the preceding search instead of
 * emitting page operations as new searches, keeping Claude Code's count useful.
 */
export type TServerSearchItem =
  | {
      kind: "search";
      id: string;
      query: string;
      queries?: ReadonlyArray<string>;
      results: ReadonlyArray<{ url: string }>;
    }
  | { kind: "open_page"; url: string }
  | { kind: "immediate"; call: TXSearchRecord | TCodeExecutionRecord };

export const serverSearchOfItem = (
  item: Record<string, unknown>,
): TServerSearchItem | null => {
  if (!isServerSearchItem(item)) return null;
  const type = stringField(item, "type");
  if (type === "code_interpreter_call") {
    const id = stringField(item, "id") ?? stringField(item, "call_id");
    const code = stringField(item, "code");
    // An empty program is still a call that ran: it keeps its record.
    if (id === undefined || code === undefined) return null;
    // Only the text logs: image outputs are provider-side files.
    const logs = (arrayField(item, "outputs") ?? []).flatMap(
      (output): string[] => {
        if (output === null || typeof output !== "object") return [];
        const fields = output as Record<string, unknown>;
        const text =
          stringField(fields, "type") === "logs"
            ? stringField(fields, "logs")
            : undefined;
        return text === undefined ? [] : [text];
      },
    );
    return {
      kind: "immediate",
      call: {
        kind: "code_execution",
        id,
        code,
        language: "python",
        ...(logs.length > 0 ? { output: logs.join("") } : {}),
      },
    };
  }
  if (type === "web_search_call") {
    const action = objectField(item, "action");
    if (action === undefined) return null;
    const url = stringField(action, "url");
    if (url !== undefined) return { kind: "open_page", url };
    const id = stringField(item, "id") ?? stringField(item, "call_id");
    if (id === undefined) return null;
    const query =
      stringField(action, "query") ??
      stringField(item, "query") ??
      stringArrayField(action, "queries")?.[0] ??
      "";
    const queries = stringArrayField(action, "queries");
    const sources = arrayField(action, "sources");
    const results =
      sources === undefined
        ? []
        : sources.flatMap((source): Array<{ url: string }> => {
            const url =
              source !== null && typeof source === "object"
                ? stringField(source as Record<string, unknown>, "url")
                : undefined;
            return url === undefined ? [] : [{ url }];
          });
    return { kind: "search", id, query, queries, results };
  }
  const id = stringField(item, "id") ?? stringField(item, "call_id");
  if (id === undefined) return null;
  // x_* custom tool — query rides the JSON `input` string.
  let query = "";
  try {
    const input = JSON.parse(stringField(item, "input") ?? "{}") as {
      readonly query?: unknown;
    };
    if (typeof input.query === "string") query = input.query;
  } catch {
    // Unparseable input — report the search with an empty query.
  }
  return { kind: "immediate", call: { kind: "x_search", id, query } };
};

/**
 * The records one COMPLETED item reports on its own: a search with its query
 * (and sources when the vendor sent them) or an x_* search. An `open_page`
 * entry only decorates the search before it, so it reports nothing.
 */
export const serverSearchRecordsOfItem = (
  item: unknown,
): ReadonlyArray<TProviderToolRecord> => {
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return [];
  }
  const decoded = serverSearchOfItem(item as Record<string, unknown>);
  if (decoded === null || decoded.kind === "open_page") return [];
  if (decoded.kind === "immediate") return [decoded.call];
  return [
    {
      id: decoded.id,
      query: decoded.query,
      ...(decoded.queries !== undefined
        ? { queries: [...decoded.queries] }
        : {}),
      ...(decoded.results.length > 0 ? { results: [...decoded.results] } : {}),
    },
  ];
};
