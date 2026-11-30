/**
 * The catalog of CLI-only provider tools (issue #1120 §3 "Tool hosts", §4).
 * Data only. Every host, classification and deny entry carries a `why` and an
 * `evidence` (a source path, a doc URL, or a dated live check);
 * `tests/protocol/provider-tool-catalog.test.ts` fails one without.
 *
 * The scope belongs to the kind (`tool-kinds.ts`): these are all layer 3
 * (`account`), so only a key holding `provider_account.use` reaches them and a
 * team never does. This catalog adds the per-tool part: which of a host's
 * tools are offered at all, and which are never offered remotely.
 */

import type { TProviderToolProvider } from "./provider-tools";
import type { TToolKind } from "./tool-kinds";

export type TProviderToolEvidence = {
  /** Why the entry exists. */
  readonly why: string;
  /** A source path, a doc URL, or a dated live check. */
  readonly evidence: string;
};

export type TProviderToolKind = Extract<
  TToolKind,
  "artifact" | "cloud_task" | "connector"
>;

/** One tool host registration (§3 "Tool hosts", separate from a routing
 *  variant). */
export type TProviderToolHostEntry = TProviderToolEvidence & {
  readonly provider: TProviderToolProvider;
  readonly host: "mcp-serve" | "app-server";
  readonly kinds: ReadonlyArray<TProviderToolKind>;
};

export const PROVIDER_TOOL_HOSTS: ReadonlyArray<TProviderToolHostEntry> = [
  {
    provider: "claude",
    host: "mcp-serve",
    kinds: ["artifact", "cloud_task"],
    why: "Artifact and RemoteTrigger exist only inside the Claude Code CLI; `mcp serve` exposes them without a model turn once CLAUDE_CODE_ARTIFACT=1.",
    evidence:
      "live 2026-11-30: CLAUDE_CODE_ARTIFACT=1 claude mcp serve published a private page with no model turn; Claude Code 2.1.332",
  },
  {
    provider: "codex",
    host: "app-server",
    kinds: ["connector"],
    why: "ChatGPT connectors (codex_apps) are reachable only through the logged-in Codex app-server's mcpServer/tool/call.",
    evidence:
      "live 2026-11-30: codex app-server 0.172, mcpServerStatus/list lists codex_apps (11 connectors, 80+ tools); thread/start {ephemeral:true} + mcpServer/tool/call returned account data; app/list failed",
  },
];

/** A Claude `mcp serve` tool name the catalog offers, and its kind. */
export type TClaudeToolEntry = TProviderToolEvidence & {
  readonly tool: string;
  readonly kind: TProviderToolKind;
};

/** The ONLY Claude tools offered; every other `mcp serve` tool is a
 *  machine-local CLI tool (Bash, Read, ...) that is never served. */
export const CLAUDE_PROVIDER_TOOLS: ReadonlyArray<TClaudeToolEntry> = [
  {
    tool: "Artifact",
    kind: "artifact",
    why: "Publishes a page to the account (outlives the request).",
    evidence:
      "live 2026-11-30: publish returned a claude.ai URL, audience owner",
  },
  {
    tool: "ArtifactComments",
    kind: "artifact",
    why: "Reads and writes comments on the account's published pages.",
    evidence:
      "tools/list under CLAUDE_CODE_ARTIFACT=1, Claude Code 2.1.332 (2026-11-30)",
  },
  {
    tool: "ArtifactData",
    kind: "artifact",
    why: "Reads and writes an artifact's stored data.",
    evidence:
      "tools/list under CLAUDE_CODE_ARTIFACT=1, Claude Code 2.1.332 (2026-11-30)",
  },
  {
    tool: "RemoteTrigger",
    kind: "cloud_task",
    why: "Creates or runs cloud scheduled tasks in the account.",
    evidence:
      "docs/plan issue #1120 §1 table (cloud scheduled tasks, CLI-only)",
  },
];

export const claudeProviderToolKind = (
  tool: string,
): TProviderToolKind | null =>
  CLAUDE_PROVIDER_TOOLS.find((entry) => entry.tool === tool)?.kind ?? null;

/** A tool never offered remotely, even to a permitted key (a "write" to a
 *  sensitive account control). */
export type TProviderToolDenyEntry = TProviderToolEvidence & {
  readonly provider: TProviderToolProvider;
  readonly tool: string;
};

export const PROVIDER_TOOL_DENY: ReadonlyArray<TProviderToolDenyEntry> = [
  {
    provider: "codex",
    tool: "safety_settings.update_parental_control",
    why: "Changes the account's parental controls: a sensitive account control, never an agent action.",
    evidence:
      "live listing 2026-11-30 (codex_apps, Safety Settings); issue #1120 §7",
  },
  {
    provider: "codex",
    tool: "plugin_management.update_app_permissions",
    why: "Changes which apps may act on the account: an account-permission change.",
    evidence:
      "live listing 2026-11-30 (codex_apps, Plugin Management); issue #1120 §7",
  },
  {
    provider: "codex",
    tool: "sites.delete_site",
    why: "Deletes a published site: irreversible and outside what a remote key should do unattended.",
    evidence: "live listing 2026-11-30 (codex_apps, Sites); issue #1120 §7",
  },
];

/** A whole connector group never offered remotely: every tool whose bare
 *  name starts with `<group>.`. Account-control surfaces are denied as a
 *  family so a tool the vendor adds later is refused too. */
export type TProviderToolDenyGroupEntry = TProviderToolEvidence & {
  readonly provider: TProviderToolProvider;
  readonly group: string;
};

export const PROVIDER_TOOL_DENY_GROUPS: ReadonlyArray<TProviderToolDenyGroupEntry> =
  [
    {
      provider: "codex",
      group: "safety_settings",
      why: "Parental controls and other account safety settings (read, prepare and update): an account-control surface, never offered remotely.",
      evidence:
        "live 2026-12-01: real codex_apps listing (169 tools) incl. safety_settings.prepare_parental_control_update, safety_settings.get_parental_controls",
    },
    {
      provider: "codex",
      group: "plugin_management",
      why: "Controls which apps and plugins may act on the account: an account-control surface, never offered remotely.",
      evidence: "live 2026-12-01: real codex_apps listing (169 tools)",
    },
  ];

/** The connector tool name without the `codex_apps` server prefix. */
export const bareProviderToolName = (tool: string): string =>
  tool.replace(/^(?:mcp__)?codex_apps(?:__|\.)/, "");

export const isProviderToolDenied = (
  provider: TProviderToolProvider,
  tool: string,
): boolean => {
  const bare = bareProviderToolName(tool);
  return (
    PROVIDER_TOOL_DENY.some(
      (entry) => entry.provider === provider && entry.tool === bare,
    ) ||
    PROVIDER_TOOL_DENY_GROUPS.some(
      (entry) =>
        entry.provider === provider && bare.startsWith(`${entry.group}.`),
    )
  );
};
