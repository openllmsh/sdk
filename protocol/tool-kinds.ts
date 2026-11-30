/**
 * Provider tool kinds: WHAT a tool in a request is, and nothing else.
 *
 * Data only (issue #1120, "The catalog"). The scope belongs to the kind, never
 * to a provider or a route: it answers "does anything outlive the request?".
 *
 * - `public`  — nothing outlives the request (layer 2, teams included).
 * - `account` — something lasts in the vendor account (layer 3, owner only).
 * - `caller`  — the caller defines or runs the tool itself; never judged.
 *
 * Who may use a scope (access) and how a route runs a kind (variant
 * capability) live elsewhere. This module imports nothing.
 *
 * Kinds match by TYPE FAMILY, not exact type: the family name, an optional
 * `_preview`, then an optional `_YYYYMMDD` / `_YYYY_MM_DD` date, each
 * independent. A typed tool outside every family is unknown, and unknown is
 * treated as account (fail closed) by the decoders.
 *
 * Every entry carries `why` + `evidence`; `tests/wire/tool-kinds-catalog.test.ts`
 * fails one without.
 */

export const TOOL_SCOPES = ["public", "account", "caller"] as const;
export type TToolScope = (typeof TOOL_SCOPES)[number];

export const TOOL_WIRES = ["anthropic", "responses", "chat"] as const;
export type TToolWire = (typeof TOOL_WIRES)[number];

/** A tested exception to the standard, as data (never a code branch). */
export type TToolKindOverride = {
  readonly action: "strip";
  /** Where the stripped capability is served instead. */
  readonly lane: string;
  readonly reason: string;
  /** Repo-relative path of the test that pins the exception. */
  readonly test: string;
};

export type TToolKindEntry = {
  readonly scope: TToolScope;
  /** Bare family names per wire (no `_preview`, no date). */
  readonly families: Readonly<Partial<Record<TToolWire, readonly string[]>>>;
  /** Why the kind has this scope. */
  readonly why: string;
  /** A source path, a doc URL, or a dated live check. */
  readonly evidence: string;
  readonly override?: TToolKindOverride;
};

export const TOOL_KINDS = {
  // layer 2 · public: nothing outlives the request
  web_search: {
    scope: "public",
    families: { anthropic: ["web_search"], responses: ["web_search"] },
    why: "Searches run inside the request and keep nothing in the account. Chat Completions declares it with `web_search_options`, not a typed tool, so the Chat decoder reads that field.",
    evidence:
      "https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/web-search-tool; https://platform.openai.com/docs/guides/tools-web-search; packages/cli/daemon/src/walker.ts (declaresAnthropicServerSearchTool)",
  },
  x_search: {
    scope: "public",
    families: { responses: ["x_search"] },
    why: "Grok's X search finishes inside the request.",
    evidence:
      "live check 2026-11-30: Grok x_search on the CLI proxy returned a real X post link (issue #1120 §7)",
  },
  web_fetch: {
    scope: "public",
    families: { anthropic: ["web_fetch"] },
    why: "Fetches a page inside the request; nothing persists.",
    evidence:
      "live check 2026-11-30: web_fetch on a Claude subscription returned server_tool_use + web_fetch_tool_result (issue #1120 §7)",
  },
  tool_search: {
    scope: "public",
    families: {
      anthropic: ["tool_search_tool_regex", "tool_search_tool_bm25"],
    },
    why: "Anthropic's server-side tool search is stateless (Q2). The Responses `tool_search` is Codex's own and is caller-owned.",
    evidence:
      "https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/tool-search-tool; issue #1120 Build decisions Q2",
  },
  vendor_mcp: {
    scope: "public",
    families: { anthropic: ["mcp_toolset"], responses: ["mcp"] },
    why: "MCP through a caller-supplied server URL touches no account state; the calls hit the caller's own server (Q1). Anthropic pairs `mcp_servers` with an `mcp_toolset` entry in tools[]. A Responses `mcp` with a `connector_id` is a connector, decided by the decoder.",
    evidence:
      "https://docs.anthropic.com/en/docs/agents-and-tools/mcp-connector; issue #1120 Build decisions Q1",
  },
  code_execution: {
    scope: "public",
    families: {},
    why: "Stateless code execution (Grok: 'doesn't persist between requests'). No wire type is unambiguously stateless, so no family decodes to it; a route's adapter declares it.",
    evidence:
      "https://docs.x.ai/docs/guides/tools/code-execution-tool; live check 2026-11-30: Grok code_interpreter executed (issue #1120 §7)",
  },
  image_generation: {
    scope: "public",
    families: { responses: ["image_generation"] },
    why: "Nothing outlives the request, but the inline tool is stripped by the standard; images go through /v1/images.",
    evidence:
      "packages/sdk/wire/adapters/responses/request.ts; tests/outbound-chatgpt/codex-tools-passthrough.test.ts",
    override: {
      action: "strip",
      lane: "/v1/images",
      reason:
        "inline base64 is replayed in history on every turn (multi-MB bodies, wasted quota, size-limit failures), the canonical pipeline has no carrier for it, and some models do not support it",
      test: "tests/outbound-chatgpt/codex-tools-passthrough.test.ts",
    },
  },
  // layer 3 · account: something outlives the request
  code_execution_container: {
    scope: "account",
    families: {
      anthropic: ["code_execution"],
      responses: ["code_interpreter"],
    },
    why: "Always creates a container that lasts: Anthropic keeps it 30 days with files and Python state; OpenAI keeps it until 20 minutes idle, even with `container: auto`.",
    evidence:
      "https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/code-execution-tool; https://platform.openai.com/docs/guides/tools-code-interpreter",
  },
  container_ref: {
    scope: "account",
    families: {},
    why: "Reusing a container id reads state a previous request left behind. Detected from the `container` field, not a tool type.",
    evidence:
      "https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/code-execution-tool#container-reuse",
  },
  stored_state: {
    scope: "account",
    families: {},
    why: "`previous_response_id` and `conversation` read responses the vendor stored for 30 days. `store: true` is NOT this kind: it is the separate `wantsStore` flag, normalised, never refused.",
    evidence:
      "https://platform.openai.com/docs/api-reference/responses/create; issue #1120 §1 table",
  },
  file_ref: {
    scope: "account",
    families: {},
    why: "A `file_id` points at the account's uploaded data (also code-interpreter `container.file_ids`). Detected from content and container fields.",
    evidence:
      "https://docs.anthropic.com/en/docs/build-with-claude/files; https://platform.openai.com/docs/api-reference/files",
  },
  skill: {
    scope: "account",
    families: {},
    why: "Skills are the account's own stored bundles. Detected from `container.skills`.",
    evidence:
      "https://docs.anthropic.com/en/docs/agents-and-tools/agent-skills",
  },
  collection: {
    scope: "account",
    families: { responses: ["file_search"] },
    why: "File search reads the account's vector stores / collections.",
    evidence:
      "https://platform.openai.com/docs/guides/tools-file-search; live check 2026-11-30: Grok collections_search accepted (issue #1120 §7)",
  },
  connector: {
    scope: "account",
    families: {},
    why: "A ChatGPT connector (`mcp` with `connector_id`, `codex_apps`) is the account's connected apps. Detected from the tool's fields, not its type.",
    evidence:
      "live check 2026-11-30: codex_apps listed 11 connectors and returned real account data (issue #1120 §7)",
  },
  artifact: {
    scope: "account",
    families: {},
    why: "Claude Artifact publishes a page that lasts. CLI-only: no request wire declares it.",
    evidence:
      "live check 2026-11-30: CLAUDE_CODE_ARTIFACT=1 claude mcp serve published a claude.ai URL (issue #1120 §7)",
  },
  cloud_task: {
    scope: "account",
    families: {},
    why: "Cloud scheduled tasks last by design. CLI-only: no request wire declares it.",
    evidence: "issue #1120 §1 table (Claude Artifact, cloud scheduled tasks)",
  },
  // caller-owned: recognised by shape, never judged
  client_tool: {
    scope: "caller",
    families: {
      anthropic: ["bash", "text_editor", "computer", "memory"],
      responses: [
        "local_shell",
        "shell",
        "computer",
        "text_editor",
        "computer_use",
        "apply_patch",
        "tool_search",
        "function",
        "custom",
        "namespace",
      ],
      chat: ["function", "custom"],
    },
    why: "The caller defines or runs these itself (client-schema tools, local shell, Codex's tool_search). Typeless Anthropic tools `{name, input_schema}` and Responses/Chat function tools are caller-owned by shape and are recognised by the decoders.",
    evidence:
      "tests/matrix/codex-harness/fixtures/codex-0.136-tools-request.json; tests/wire/fixtures/claude-code-2.1.332-request.json; OpenAI Responses tool types the CLIENT executes: `local_shell`, `shell` (https://platform.openai.com/docs/guides/tools-shell), `computer` / `computer_use_preview` (https://platform.openai.com/docs/guides/tools-computer-use), `apply_patch` (https://platform.openai.com/docs/guides/tools-apply-patch); Codex ToolSpec local_shell/function/custom in ref/codex-rust-v0.144.1/codex-rs/tools/src/tool_spec.rs",
  },
} as const satisfies Record<string, TToolKindEntry>;

export type TToolKind = keyof typeof TOOL_KINDS;

const FAMILY_SUFFIX = "(?:_preview)?(?:_\\d{8}|_\\d{4}_\\d{2}_\\d{2})?";

type TFamilyIndex = ReadonlyArray<{
  readonly kind: TToolKind;
  readonly pattern: RegExp;
}>;

const FAMILY_INDEX: Readonly<Record<TToolWire, TFamilyIndex>> = (() => {
  const index: Record<TToolWire, { kind: TToolKind; pattern: RegExp }[]> = {
    anthropic: [],
    responses: [],
    chat: [],
  };
  for (const kind of Object.keys(TOOL_KINDS) as TToolKind[]) {
    const { families } = TOOL_KINDS[kind] as TToolKindEntry;
    for (const wire of TOOL_WIRES) {
      for (const family of families[wire] ?? []) {
        index[wire].push({
          kind,
          pattern: new RegExp(`^${family}${FAMILY_SUFFIX}$`),
        });
      }
    }
  }
  return index;
})();

/** The kind whose family `type` belongs to on `wire`, or null when none. */
export const toolKindOfType = (
  wire: TToolWire,
  type: string,
): TToolKind | null => {
  for (const entry of FAMILY_INDEX[wire]) {
    if (entry.pattern.test(type)) return entry.kind;
  }
  return null;
};
