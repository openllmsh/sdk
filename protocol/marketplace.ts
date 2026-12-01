import { Effect, Schema as S } from "effect";
import * as Result from "effect/Result";

/**
 * Marketplace entry — one integration a user can enable. Same shape for the
 * verified catalog (JSON in the repo) and, later, private user uploads.
 * See `docs/plan/2026-10-13-marketplace.md` §3.
 *
 * `kind` is transport only:
 * - `remote` — vendor MCP over HTTP (BYOK and/or included host-key proxy)
 * - `hosted` — MCP served by OpenLLM at `/api/marketplace/mcp/<id>`
 * - `openapi` — a vendor REST API described as operations; OpenLLM serves them
 *   as MCP tools at `/api/marketplace/mcp/<id>` with the user's BYOK secret
 * - `package` / `download` — reserved for the daemon pipeline
 */
export const MarketplaceEntryKind = S.Literals([
  "remote",
  "hosted",
  "openapi",
  "package",
  "download",
]);
export type TMarketplaceEntryKind = S.Schema.Type<typeof MarketplaceEntryKind>;

/** Where an integration can run. `team` entries appear on `/teams/[id]`. */
export const MarketplaceScope = S.Literals(["personal", "team"]);
export type TMarketplaceScope = S.Schema.Type<typeof MarketplaceScope>;

/** How access is provided — the pipeline acts on this, never on the vendor. */
export const MarketplacePolicy = S.Literals(["byok", "oauth", "none"]);
export type TMarketplacePolicy = S.Schema.Type<typeof MarketplacePolicy>;

export const MarketplaceTier = S.Literals(["free", "pro"]);
export type TMarketplaceTier = S.Schema.Type<typeof MarketplaceTier>;

/** A field the UI asks the user for. `secret` fields are vault-encrypted. */
export const MarketplaceConfigField = S.Struct({
  key: S.String.check(S.isPattern(/^[a-z][a-z0-9_]{0,63}$/)),
  label: S.String,
  secret: S.Boolean,
  required: S.Boolean,
  help_url: S.optional(S.String),
});
export type TMarketplaceConfigField = S.Schema.Type<
  typeof MarketplaceConfigField
>;

/**
 * How clients reach the server. String values may hold `{{secret:<key>}}` /
 * `{{config:<key>}}` placeholders, filled at launch.
 */
export const MarketplaceMcp = S.Struct({
  transport: S.Literals(["http", "sse", "stdio"]),
  url: S.optional(S.String),
  headers: S.optional(S.Record(S.String, S.String)),
  command: S.optional(S.String),
  args: S.optional(S.Array(S.String)),
  env: S.optional(S.Record(S.String, S.String)),
  /**
   * Upstream tool names never exposed to users — account-owner operations
   * (billing, logs, webhooks, account-wide jobs) that a consumer of the
   * integration must not reach. Hidden from `tools/list` by the CLI and
   * refused on `tools/call` by the included-usage proxy.
   */
  blocked_tools: S.optional(S.Array(S.String)),
  /**
   * When set, the ONLY upstream tools users may reach. Prefer it for a vendor
   * whose MCP mixes data tools with account tools: a tool the vendor adds
   * later stays hidden until it is reviewed and listed here, which a
   * blocklist can't do. `blocked_tools` still applies on top.
   */
  allowed_tools: S.optional(S.Array(S.String)),
});
export type TMarketplaceMcp = S.Schema.Type<typeof MarketplaceMcp>;

/**
 * Host-paid usage OpenLLM includes per plan tier, like the included inference
 * model (`included_usage` on catalog models). Calls go through the gateway's
 * metering proxy on OpenLLM's own vendor key — the key never reaches a client.
 * A user who brings their own key bypasses it entirely.
 */
export const MarketplaceIncludedUsage = S.Struct({
  /** What one unit is, as shown to users. Each MCP `tools/call` is metered. */
  unit: S.Literals(["tool_calls", "tokens"]),
  free: S.Number,
  trial: S.Number,
  pro: S.Number,
  /** Server env var holding the host key. Stripped from API responses. */
  host_key_env: S.optional(S.String),
});
export type TMarketplaceIncludedUsage = S.Schema.Type<
  typeof MarketplaceIncludedUsage
>;

/**
 * One REST operation of an `openapi` entry — the same shape as the generated
 * OpenLLM operations table (`TApiOperation`), so one tool builder serves both.
 * `path` is joined onto `openapi.base_url`.
 */
export const MarketplaceOpenApiOperation = S.Struct({
  /** Becomes the MCP tool name (`[a-zA-Z0-9_-]+`). */
  id: S.String.check(S.isPattern(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)),
  method: S.Literals(["get", "post", "put", "patch", "delete"]),
  path: S.String,
  summary: S.String,
  tags: S.Array(S.String),
  pathParams: S.Array(S.String),
  queryParams: S.Array(S.Struct({ name: S.String, required: S.Boolean })),
  hasBody: S.Boolean,
});
export type TMarketplaceOpenApiOperation = S.Schema.Type<
  typeof MarketplaceOpenApiOperation
>;

/**
 * REST description behind an `openapi` entry. `headers` may hold
 * `{{secret:<key>}}` / `{{config:<key>}}` placeholders, filled per request
 * from the user's sealed install exactly like a remote entry's MCP headers.
 */
export const MarketplaceOpenApi = S.Struct({
  base_url: S.String,
  headers: S.optional(S.Record(S.String, S.String)),
  operations: S.Array(MarketplaceOpenApiOperation),
});
export type TMarketplaceOpenApi = S.Schema.Type<typeof MarketplaceOpenApi>;

/**
 * How `/v1/search` uses an entry: which MCP tool to call, how the request maps
 * onto its arguments and where the result rows sit in the tool's output.
 * Entries that carry this form the ordered search fallback list (catalog
 * order).
 */
export const MarketplaceSearch = S.Struct({
  tool: S.String,
  query_arg: S.String,
  max_results_arg: S.optional(S.String),
  /** The tool's own range for `max_results_arg`; requests are clamped to it. */
  max_results_min: S.optional(S.Number),
  max_results_max: S.optional(S.Number),
  country_arg: S.optional(S.String),
  results: S.Struct({
    /** Dot path to the rows array inside the tool's structured output. */
    path: S.String,
    title: S.String,
    url: S.String,
    snippet: S.optional(S.String),
    page_age: S.optional(S.String),
  }),
});
export type TMarketplaceSearch = S.Schema.Type<typeof MarketplaceSearch>;

export const MarketplaceEntry = S.Struct({
  /** Becomes the client's MCP server name — must not shadow `openllm`. */
  id: S.String.check(S.isPattern(/^[a-z][a-z0-9-]{1,47}$/)),
  version: S.String,
  name: S.String,
  description: S.String,
  homepage: S.String,
  /** Optional logo URL, shown on the row tile. */
  image: S.optional(S.String),
  kind: MarketplaceEntryKind,
  policy: MarketplacePolicy,
  tier: MarketplaceTier.pipe(
    S.withDecodingDefault(Effect.succeed("free" as const)),
  ),
  included_usage: S.optional(MarketplaceIncludedUsage),
  /**
   * On for every user until they turn it off — no installation row needed.
   * Meaningful for included-usage remotes and for hosted entries that need
   * no user key (e.g. OpenLLM Memory).
   */
  default_enabled: S.optional(S.Boolean),
  /**
   * Scopes this entry can be toggled in. `["personal"]` (default) is the
   * per-user marketplace switch; `["personal","team"]` also appears on a
   * team's Integrations tab (owner-toggled). Schema-decoded; an entry whose
   * scopes lack `"team"` is never offered there and the API rejects it.
   */
  scopes: S.Array(MarketplaceScope).pipe(
    S.optional,
    S.withDecodingDefault(Effect.succeed(["personal"] as const)),
  ),
  /**
   * MCP wiring. `remote` fills `url` / headers (placeholders allowed);
   * `hosted` only needs `transport` — launch points at the gateway MCP
   * path for the entry id.
   */
  mcp: MarketplaceMcp,
  /** Required for `kind: "openapi"`: the REST operations served as tools. */
  openapi: S.optional(MarketplaceOpenApi),
  /** Makes the entry a `/v1/search` backend (see `MarketplaceSearch`). */
  search: S.optional(MarketplaceSearch),
  config: S.Array(MarketplaceConfigField).pipe(
    S.optional,
    S.withDecodingDefault(Effect.succeed([])),
  ),
});
export type TMarketplaceEntry = S.Schema.Type<typeof MarketplaceEntry>;

/**
 * A resolved MCP server for one launch: placeholders filled, secrets
 * decrypted. Returned only to the owning user's own CLI.
 */
export const MarketplaceLaunchServer = S.Struct({
  id: S.String.check(S.isPattern(/^[a-z][a-z0-9-]{1,47}$/)),
  transport: S.Literals(["http", "sse", "stdio"]),
  url: S.optional(S.String),
  headers: S.optional(S.Record(S.String, S.String)),
  command: S.optional(S.String),
  args: S.optional(S.Array(S.String)),
  env: S.optional(S.Record(S.String, S.String)),
  /** Carried from the entry's `mcp.blocked_tools`; the CLI drops these. */
  blocked_tools: S.optional(S.Array(S.String)),
  /** Carried from the entry's `mcp.allowed_tools`; only these are kept. */
  allowed_tools: S.optional(S.Array(S.String)),
});

/**
 * Whether users may reach upstream tool `name` under an entry's lists: listed
 * in `allowed_tools` (when there is one) and not in `blocked_tools`. The one
 * rule the client filter and the included-usage proxy both apply.
 */
export const isUpstreamToolExposed = (
  lists: {
    readonly allowed_tools?: readonly string[] | undefined;
    readonly blocked_tools?: readonly string[] | undefined;
  },
  name: string,
): boolean =>
  (lists.allowed_tools === undefined || lists.allowed_tools.includes(name)) &&
  !(lists.blocked_tools ?? []).includes(name);
export type TMarketplaceLaunchServer = S.Schema.Type<
  typeof MarketplaceLaunchServer
>;

/** Fail-open predicate for one `/api/marketplace/launch` server entry. */
export const isMarketplaceLaunchServer = (
  value: unknown,
): value is TMarketplaceLaunchServer => {
  const result = S.decodeUnknownResult(MarketplaceLaunchServer)(value);
  return Result.isSuccess(result);
};

export const MarketplaceLaunchResponse = S.Struct({
  servers: S.Array(MarketplaceLaunchServer),
  /** Read only by binaries up to v2.10.4; current ones use `servers`. */
  builtins: S.optional(S.Array(S.String)),
});
export type TMarketplaceLaunchResponse = S.Schema.Type<
  typeof MarketplaceLaunchResponse
>;
