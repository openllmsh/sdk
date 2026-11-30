/**
 * The provider-executed tool record (issue #1120, D5).
 *
 * One record per tool run the PROVIDER did inside a turn (the gateway never
 * executes anything to produce one; it only reports what ran), keyed by
 * `kind`. It replaces the old server-search carrier: a `web_search` record keeps the old
 * shape, so searches the chat UI already stored need no migration (its `kind`
 * is optional on the wire, and an absent `kind` IS `web_search`).
 *
 * `RECORD_ENCODING[format][kind]` says how each client wire carries each kind:
 * `encode` (own vocabulary), `{as}` (another kind's vocabulary: an encoding
 * alias only) or `drop` (reported, never silent). It is exhaustive and
 * type-checked, so a new kind cannot ship without a decision for every wire.
 *
 * Pure data and schemas; imports only the tool-kind names.
 */
import { Schema as S } from "effect";
import type { TToolKind } from "./tool-kinds";

export const PROVIDER_TOOL_RECORD_KINDS = [
  "web_search",
  "x_search",
  "web_fetch",
  "code_execution",
] as const;
export type TProviderToolRecordKind =
  (typeof PROVIDER_TOOL_RECORD_KINDS)[number];

/** A provider search (Codex, Grok, Kimi, Muse, Anthropic). The stored shape. */
const WebSearchRecord = S.Struct({
  kind: S.optional(S.Literal("web_search")),
  /** Provider item id (e.g. Codex `ws_…`) — becomes the block id. */
  id: S.String,
  /** The primary query the provider searched. */
  query: S.String,
  /** Fan-out queries when the provider reports them (Codex `action.queries`). */
  queries: S.optional(S.Array(S.String)),
  /** Source links when the provider reports them (grok `action.sources`). */
  results: S.optional(
    S.Array(S.Struct({ url: S.String, title: S.optional(S.String) })),
  ),
});

/** Grok's X search. */
const XSearchRecord = S.Struct({
  kind: S.Literal("x_search"),
  id: S.String,
  query: S.String,
});

/** A page the provider fetched (Anthropic `web_fetch`). */
const WebFetchRecord = S.Struct({
  kind: S.Literal("web_fetch"),
  id: S.String,
  url: S.String,
  title: S.optional(S.String),
});

/** Code the provider ran (Grok `code_interpreter_call`, Anthropic
 *  `bash_code_execution`). */
const CodeExecutionRecord = S.Struct({
  kind: S.Literal("code_execution"),
  id: S.String,
  code: S.String,
  language: S.optional(S.String),
  /** What the run printed, when the provider reports it. */
  output: S.optional(S.String),
});

export const ProviderToolRecord = S.Union([
  XSearchRecord,
  WebFetchRecord,
  CodeExecutionRecord,
  WebSearchRecord,
]);
export type TProviderToolRecord = S.Schema.Type<typeof ProviderToolRecord>;

export type TWebSearchRecord = S.Schema.Type<typeof WebSearchRecord>;
export type TXSearchRecord = S.Schema.Type<typeof XSearchRecord>;
export type TWebFetchRecord = S.Schema.Type<typeof WebFetchRecord>;
export type TCodeExecutionRecord = S.Schema.Type<typeof CodeExecutionRecord>;

/** The record's kind; an absent `kind` is `web_search` (the stored shape). */
export const recordKindOf = (
  record: TProviderToolRecord,
): TProviderToolRecordKind => record.kind ?? "web_search";

/** A record that reports a search query (the chat UI's "searched" line). */
export type TSearchRecord = TWebSearchRecord | TXSearchRecord;

export const isSearchRecord = (
  record: TProviderToolRecord,
): record is TSearchRecord => {
  const kind = recordKindOf(record);
  return kind === "web_search" || kind === "x_search";
};

/** The client wire formats a record is encoded for. */
export const RECORD_FORMATS = ["anthropic", "responses", "chat"] as const;
export type TRecordFormat = (typeof RECORD_FORMATS)[number];

/** `encode` own vocabulary · `{as}` another kind's vocabulary · `drop`. */
export type TRecordEncodingEntry =
  | "encode"
  | { readonly as: TProviderToolRecordKind }
  | "drop";

export type TRecordEncoding =
  | { readonly action: "encode"; readonly as: TProviderToolRecordKind }
  | { readonly action: "drop" };

export const RECORD_ENCODING: Readonly<
  Record<
    TRecordFormat,
    Readonly<Record<TProviderToolRecordKind, TRecordEncodingEntry>>
  >
> = {
  // Claude Code keeps its search counter: X search rides the web_search blocks
  // (Q3). Anthropic has blocks for fetches and code runs too.
  anthropic: {
    web_search: "encode",
    x_search: { as: "web_search" },
    web_fetch: "encode",
    code_execution: "encode",
  },
  // Codex over Responses gets `web_search_call` items. The rest have no item a
  // Responses client understands yet: dropped and reported.
  responses: {
    web_search: "encode",
    x_search: "drop",
    web_fetch: "drop",
    code_execution: "drop",
  },
  // Chat clients get the record verbatim (the chat UI reads it).
  chat: {
    web_search: "encode",
    x_search: "encode",
    web_fetch: "encode",
    code_execution: "encode",
  },
};

/** What `format` does with a `kind` record, resolved. */
export const recordEncodingOf = (
  format: TRecordFormat,
  kind: TProviderToolRecordKind,
): TRecordEncoding => {
  const entry = RECORD_ENCODING[format][kind];
  if (entry === "drop") return { action: "drop" };
  return { action: "encode", as: entry === "encode" ? kind : entry.as };
};

/** The kinds `format` drops out of `records`, each once, in first-seen order. */
export const droppedRecordKinds = (
  format: TRecordFormat,
  records: ReadonlyArray<TProviderToolRecord>,
): ReadonlyArray<TProviderToolRecordKind> => {
  const dropped: TProviderToolRecordKind[] = [];
  for (const record of records) {
    const kind = recordKindOf(record);
    if (
      recordEncodingOf(format, kind).action === "drop" &&
      !dropped.includes(kind)
    ) {
      dropped.push(kind);
    }
  }
  return dropped;
};

/**
 * The record formats of the client surfaces (`/v1/messages`, `/v1/responses`,
 * `/v1/chat/completions`). A `chat_completions` caller that speaks the
 * Anthropic wire (`clientWire`) is `anthropic`.
 */
export const recordFormatOfSurface = (
  surface: "chat_completions" | "messages" | "responses",
): TRecordFormat =>
  surface === "messages"
    ? "anthropic"
    : surface === "responses"
      ? "responses"
      : "chat";

/**
 * The kinds a STREAM may drop, predicted before the first byte (a header
 * cannot follow the body): the record kinds of the tool kinds the request
 * declared plus the ones the route bundles. A prediction, not a promise: the
 * stream may never emit such a record, and the SSE comment marks each real drop.
 */
export const predictedDroppedRecordKinds = (
  format: TRecordFormat,
  toolKinds: ReadonlyArray<TToolKind>,
): ReadonlyArray<TProviderToolRecordKind> => {
  const predicted: TProviderToolRecordKind[] = [];
  for (const toolKind of toolKinds) {
    const kind = RECORD_KIND_OF_TOOL_KIND[toolKind];
    if (
      kind !== null &&
      recordEncodingOf(format, kind).action === "drop" &&
      !predicted.includes(kind)
    ) {
      predicted.push(kind);
    }
  }
  return predicted;
};

/** The response header naming the record kinds a client wire dropped. */
export const DROPPED_TOOL_RECORD_HEADER = "x-openllm-dropped-tool-records";

/** The response header naming the tool kinds the serving hop stripped. */
export const STRIPPED_TOOLS_HEADER = "x-openllm-stripped-tools";

/** The SSE comment frame left at the point a streaming encoder dropped a kind. */
export const droppedToolRecordComment = (
  kind: TProviderToolRecordKind,
): string => `: openllm-dropped-tool-record ${kind}\n\n`;

/**
 * The record kind a tool kind's runs report, or null when its runs carry no
 * record (request-side modifiers like `container_ref`, and kinds whose result
 * has no record yet). Exhaustive over the catalog.
 */
export const RECORD_KIND_OF_TOOL_KIND: Readonly<
  Record<TToolKind, TProviderToolRecordKind | null>
> = {
  web_search: "web_search",
  x_search: "x_search",
  web_fetch: "web_fetch",
  tool_search: null,
  vendor_mcp: null,
  code_execution: "code_execution",
  image_generation: null,
  code_execution_container: "code_execution",
  container_ref: null,
  stored_state: null,
  file_ref: null,
  skill: null,
  collection: null,
  connector: null,
  artifact: null,
  cloud_task: null,
  client_tool: null,
};

export const recordKindOfToolKind = (
  kind: TToolKind,
): TProviderToolRecordKind | null => RECORD_KIND_OF_TOOL_KIND[kind];
