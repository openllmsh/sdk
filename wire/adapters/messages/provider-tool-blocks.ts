import type {
  TAnthropicContentBlock,
  TProviderToolRecord,
} from "@openllmsh/sdk/protocol";
import {
  isSearchRecord,
  recordEncodingOf,
  recordKindOf,
} from "@openllmsh/sdk/protocol";

/**
 * Provider tool records → the Anthropic wire's server-tool vocabulary (issue
 * #1120 5c). What each kind becomes is `RECORD_ENCODING.anthropic`, never a
 * branch here: `encode` speaks the kind's own blocks, `{as}` speaks another
 * kind's (X search rides the `web_search` blocks, Q3), `drop` emits nothing.
 *
 * Each record is a self-contained pair: a `server_tool_use` the provider ran
 * and the result block that answers it. Result CONTENT stays provider-internal
 * (only what the record reports is visible: queries, source links, the fetched
 * URL, the code and its output); the findings ride the grounded answer text.
 * Clients like Claude Code count these blocks and the `server_tool_use` usage
 * counters for their "Did N searches".
 */

/** The `usage.server_tool_use` counter a pair is counted under. */
export type TServerToolCounter = "web_search_requests" | "web_fetch_requests";

export type TServerToolPair = {
  readonly use: {
    readonly id: string;
    readonly name: string;
    readonly input: Readonly<Record<string, unknown>>;
  };
  readonly result: TAnthropicContentBlock;
  readonly counter: TServerToolCounter | null;
};

export type TServerToolCounters = Partial<Record<TServerToolCounter, number>>;

const searchPair = (
  record: Extract<TProviderToolRecord, { query: string }>,
): TServerToolPair => ({
  use: {
    id: record.id,
    name: "web_search",
    input: { query: record.query },
  },
  result: {
    type: "web_search_tool_result",
    tool_use_id: record.id,
    // Only a web search reports source links; other search records have none.
    content: ("results" in record ? (record.results ?? []) : []).map((r) => ({
      type: "web_search_result",
      url: r.url,
      title: r.title ?? r.url,
    })),
  },
  counter: "web_search_requests",
});

const fetchPair = (
  record: Extract<TProviderToolRecord, { kind: "web_fetch" }>,
): TServerToolPair => ({
  use: { id: record.id, name: "web_fetch", input: { url: record.url } },
  result: {
    type: "web_fetch_tool_result",
    tool_use_id: record.id,
    content: {
      type: "web_fetch_result",
      url: record.url,
      // The gateway does not fetch the page, so it has no retrieval time.
      retrieved_at: null,
      content: {
        type: "document",
        source: { type: "text", media_type: "text/plain", data: "" },
        title: record.title ?? record.url,
      },
    },
  },
  counter: "web_fetch_requests",
});

const codePair = (
  record: Extract<TProviderToolRecord, { kind: "code_execution" }>,
): TServerToolPair => {
  const bash = record.language === "bash";
  const content = {
    type: bash ? "bash_code_execution_result" : "code_execution_result",
    stdout: record.output ?? "",
    stderr: "",
    return_code: 0,
    content: [],
  };
  return {
    use: {
      id: record.id,
      name: bash ? "bash_code_execution" : "code_execution",
      input: bash ? { command: record.code } : { code: record.code },
    },
    result: {
      type: bash
        ? "bash_code_execution_tool_result"
        : "code_execution_tool_result",
      tool_use_id: record.id,
      content,
    },
    counter: null,
  };
};

/** The server-tool pair for one record, or null when the wire drops it. */
export const anthropicPairOfRecord = (
  record: TProviderToolRecord,
): TServerToolPair | null => {
  const encoding = recordEncodingOf("anthropic", recordKindOf(record));
  if (encoding.action === "drop") return null;
  switch (encoding.as) {
    case "web_search":
      return isSearchRecord(record) ? searchPair(record) : null;
    case "web_fetch":
      return record.kind === "web_fetch" ? fetchPair(record) : null;
    case "code_execution":
      return record.kind === "code_execution" ? codePair(record) : null;
    default:
      return null;
  }
};

/** The `usage.server_tool_use` object for the pairs, or null when none count. */
export const serverToolCountersOf = (
  counts: ReadonlyMap<TServerToolCounter, number>,
): TServerToolCounters | null => {
  const entries = [...counts.entries()].filter(([, n]) => n > 0);
  return entries.length === 0 ? null : Object.fromEntries(entries);
};
