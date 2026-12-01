import { Schema as S } from "effect";

/**
 * CLI-only provider tools (issue #1120 §4): tools that exist only inside a
 * logged-in vendor CLI (Claude's Artifact, a ChatGPT connector reached through
 * `codex app-server`). They ride the existing request tunnel as two surfaces,
 * `provider_tools_list` and `provider_tool_call`, gated by
 * {@link PROVIDER_TOOLS_CAP}. Pure protocol: shapes and limits only.
 */

/**
 * The serving daemon handles the two provider-tool surfaces. Advertised LAST
 * (after the host, handler and routes exist); a consumer checks it before the
 * OPEN and otherwise fails with `daemon_outdated`.
 */
export const PROVIDER_TOOLS_CAP = "provider_tools1";

/** The providers that have a tool host. Reserved as upstream ids too. */
export const PROVIDER_TOOL_PROVIDERS = ["claude", "codex"] as const;
export type TProviderToolProvider = (typeof PROVIDER_TOOL_PROVIDERS)[number];
export const ProviderToolProvider = S.Literals(PROVIDER_TOOL_PROVIDERS);

/**
 * The subscription provider slug each tool host serves. The protocol names
 * (`claude`, `codex`) are the `<provider>__<tool>` upstream ids.
 */
export const PROVIDER_TOOL_SUBSCRIPTION_PROVIDER: Readonly<
  Record<TProviderToolProvider, string>
> = {
  claude: "claude_code",
  codex: "chatgpt",
};

/** A call request body is at most 2 MiB (bytes), checked before parsing. */
export const PROVIDER_TOOL_CALL_MAX_BYTES = 2 * 1024 * 1024;

/** A call's serialized result is at most 16 MiB (bytes), else an error event. */
export const PROVIDER_TOOL_RESULT_MAX_BYTES = 16 * 1024 * 1024;

/** `: keepalive` cadence of the SSE response, and the ceilings around it. */
export const PROVIDER_TOOL_KEEPALIVE_MS = 15_000;
/** The cloud route aborts here (`maxDuration` is 300 s). */
export const PROVIDER_TOOL_CLOUD_ABORT_MS = 250_000;
/** The serving daemon's own ceiling for one call. */
export const PROVIDER_TOOL_DAEMON_CEILING_MS = 240_000;
/** The `openllm mcp` client's timeout for a call (separate from 120 s). */
export const PROVIDER_TOOL_CLIENT_TIMEOUT_MS = 270_000;
/** Cloud listing budget per provider. */
export const PROVIDER_TOOLS_LIST_BUDGET_MS = 20_000;

/** The error vocabulary of the provider-tool surfaces. */
export const PROVIDER_TOOL_ERROR_CODES = [
  "tool_not_allowed",
  "tool_denied",
  "daemon_outdated",
  "subscription_requires_daemon",
  "provider_tool_unavailable",
  "account_not_found",
  "provider_tool_busy",
  "provider_tool_timeout",
  "device_tunnel_failed",
] as const;
export type TProviderToolErrorCode = (typeof PROVIDER_TOOL_ERROR_CODES)[number];
export const ProviderToolErrorCode = S.Literals(PROVIDER_TOOL_ERROR_CODES);

/** `account` is an `account_hash`: the account index is local to one device. */
const AccountHash = S.String.check(
  S.isMinLength(1),
  S.isMaxLength(128),
  S.isPattern(/^[A-Za-z0-9._-]+$/),
);

/** `<tool>` names stay inside the MCP name grammar. */
const ToolName = S.String.check(
  S.isMinLength(1),
  S.isMaxLength(128),
  S.isPattern(/^[A-Za-z0-9_.-]+$/),
);

/** `POST /v1/provider-tools/call`. Strict: unknown keys are refused. */
export const ProviderToolCallRequest = S.Struct({
  provider: ProviderToolProvider,
  tool: ToolName,
  arguments: S.Record(S.String, S.Unknown),
  account: S.optional(AccountHash),
});
export type TProviderToolCallRequest = S.Schema.Type<
  typeof ProviderToolCallRequest
>;

/** `POST /v1/provider-tools/list`. */
export const ProviderToolsListRequest = S.Struct({
  provider: S.optional(ProviderToolProvider),
  account: S.optional(AccountHash),
});
export type TProviderToolsListRequest = S.Schema.Type<
  typeof ProviderToolsListRequest
>;

/** One listed tool: the MCP tool shape plus the catalog kind it serves. */
export const ProviderToolDescriptor = S.Struct({
  provider: ProviderToolProvider,
  name: ToolName,
  description: S.optional(S.String),
  input_schema: S.Record(S.String, S.Unknown),
  /** The catalog kind (`artifact`, `cloud_task`, `connector`). */
  kind: S.Literals(["artifact", "cloud_task", "connector"]),
});
export type TProviderToolDescriptor = S.Schema.Type<
  typeof ProviderToolDescriptor
>;

/** Per-provider outcome of a listing; a failed provider is `unavailable`. */
export const ProviderToolsProviderListing = S.Struct({
  provider: ProviderToolProvider,
  status: S.Literals(["ok", "unavailable"]),
  tools: S.Array(ProviderToolDescriptor),
  /**
   * The `account_hash`es signed in on the device that answered: what a caller
   * passes as `account` to pin a call. Hashes only, never an account id or
   * email. Absent when the provider is unavailable.
   */
  accounts: S.optional(S.Array(AccountHash)),
  /**
   * The `account_hash` this listing was made with. A caller sends it back as
   * `account` on every call so the tools it was shown run on that account.
   */
  account: S.optional(AccountHash),
  error: S.optional(ProviderToolErrorCode),
});
export type TProviderToolsProviderListing = S.Schema.Type<
  typeof ProviderToolsProviderListing
>;

export const ProviderToolsListResponse = S.Struct({
  providers: S.Array(ProviderToolsProviderListing),
});
export type TProviderToolsListResponse = S.Schema.Type<
  typeof ProviderToolsListResponse
>;

/** An MCP `CallToolResult`, the one `result` event of the call's SSE. */
export const ProviderToolCallResult = S.Struct({
  content: S.Array(S.Record(S.String, S.Unknown)),
  isError: S.optional(S.Boolean),
  structuredContent: S.optional(S.Record(S.String, S.Unknown)),
});
export type TProviderToolCallResult = S.Schema.Type<
  typeof ProviderToolCallResult
>;

/** The one `error` event of a call's SSE. */
export const ProviderToolCallErrorEvent = S.Struct({
  code: ProviderToolErrorCode,
  message: S.String.check(S.isMaxLength(512)),
});
export type TProviderToolCallErrorEvent = S.Schema.Type<
  typeof ProviderToolCallErrorEvent
>;

/** Wire framing of the call response (SSE). */
export const PROVIDER_TOOL_SSE_KEEPALIVE = ": keepalive\n\n";

/** HTTP status the cloud/daemon answers an error code with. */
export const providerToolErrorStatus = (
  code: TProviderToolErrorCode,
): number => {
  switch (code) {
    case "daemon_outdated":
      return 426;
    case "tool_not_allowed":
    case "tool_denied":
    case "subscription_requires_daemon":
      return 403;
    case "account_not_found":
    case "provider_tool_unavailable":
      return 404;
    case "provider_tool_busy":
      return 429;
    case "provider_tool_timeout":
      return 504;
    case "device_tunnel_failed":
      return 502;
  }
};
