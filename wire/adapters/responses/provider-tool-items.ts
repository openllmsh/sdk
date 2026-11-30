import type { TProviderToolRecord } from "@openllmsh/sdk/protocol";
import {
  isSearchRecord,
  recordEncodingOf,
  recordKindOf,
} from "@openllmsh/sdk/protocol";

/**
 * Provider tool records → Responses output items (issue #1120 5d). What each
 * kind becomes is `RECORD_ENCODING.responses`: a provider search is a
 * `web_search_call` item (the item OpenAI's API returns for hosted search, so a
 * Codex client renders it as a search), and a kind the table drops yields no
 * item (the caller reports it).
 */

export type TWebSearchCallItem = {
  readonly type: "web_search_call";
  readonly id: string;
  readonly status: "completed";
  readonly action: {
    readonly type: "search";
    readonly query: string;
    readonly queries?: ReadonlyArray<string>;
    readonly sources?: ReadonlyArray<{
      readonly type: "url";
      readonly url: string;
    }>;
  };
};

/** The completed `web_search_call` item for a record, or null when dropped. */
export const responsesItemOfRecord = (
  record: TProviderToolRecord,
): TWebSearchCallItem | null => {
  const encoding = recordEncodingOf("responses", recordKindOf(record));
  if (
    encoding.action === "drop" ||
    encoding.as !== "web_search" ||
    !isSearchRecord(record)
  ) {
    return null;
  }
  // Only a web search reports source links and fan-out queries.
  const sources = "results" in record ? (record.results ?? []) : [];
  return {
    type: "web_search_call",
    id: record.id,
    status: "completed",
    action: {
      type: "search",
      query: record.query,
      ...("queries" in record && record.queries !== undefined
        ? { queries: [...record.queries] }
        : {}),
      ...(sources.length > 0
        ? {
            sources: sources.map((source) => ({
              type: "url" as const,
              url: source.url,
            })),
          }
        : {}),
    },
  };
};
