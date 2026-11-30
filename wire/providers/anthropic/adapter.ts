/**
 * The Claude handrolled variant adapter (issue #1120 §3): identity. A Claude
 * Code originator stays byte-verbatim, so `enable` never edits the body and
 * records come from the shared Anthropic decode (`./server-tool-records`).
 */
import type { TVariantAdapter } from "../../../protocol/variant-adapter";
import { isolationFragmentOf } from "../../../protocol/variant-adapter";
import { serverToolRecordsOfContent } from "./server-tool-records";

export const claudeHandrolledAdapter: TVariantAdapter = {
  provider: "claude_code",
  variant: "handrolled",
  id: "claude_code:handrolled",
  passthrough: true,
  kinds: {
    web_search: {
      why: "Anthropic runs the server tool inside the request; the body is forwarded byte-verbatim.",
      evidence:
        "https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/web-search-tool; tests/transport/claude-code-stream-search-passthrough.test.ts",
    },
    web_fetch: {
      why: "Fetches a page inside the request on a Claude subscription.",
      evidence:
        "live check 2026-11-30: web_fetch on a Claude subscription returned server_tool_use + web_fetch_tool_result (issue #1120 §7)",
    },
    tool_search: {
      why: "Anthropic's server-side tool search is stateless and runs inside the request; the body is forwarded byte-verbatim.",
      evidence:
        "https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/tool-search-tool; packages/sdk/protocol/tool-kinds.ts",
    },
    vendor_mcp: {
      why: "`mcp_servers` with an `mcp_toolset` entry: Anthropic calls the caller-supplied server URL inside the request, touching no account state.",
      evidence:
        "https://docs.anthropic.com/en/docs/agents-and-tools/mcp-connector; packages/sdk/protocol/tool-kinds.ts",
    },
    container_ref: {
      why: "A reused `container` id rides the byte-verbatim body; the container belongs to the account, so it stays account scope.",
      evidence:
        "https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/code-execution-tool#container-reuse",
    },
    file_ref: {
      why: "A `file_id` rides the byte-verbatim body to Anthropic's Files API; account scope.",
      evidence: "https://docs.anthropic.com/en/docs/build-with-claude/files",
    },
    skill: {
      why: "`container.skills` ride the byte-verbatim body; the skills are the account's own, so account scope.",
      evidence:
        "https://docs.anthropic.com/en/docs/agents-and-tools/agent-skills",
    },
    code_execution_container: {
      why: "Container code execution ran on a Claude subscription through handrolled; the container outlives the request, so it stays account scope.",
      evidence:
        "live check 2026-11-30: code_execution_20250825 ran bash_code_execution (issue #1120 §7)",
    },
  },
  recordKinds: ["web_search", "web_fetch", "code_execution"],
  isolation: [],
  isolate: (scopes) => isolationFragmentOf("body", [], scopes),
  enable: (req) => req,
  // A reply's content blocks: each `server_tool_use` paired with its result.
  records: (event) =>
    serverToolRecordsOfContent(
      event !== null && typeof event === "object" && "content" in event
        ? event.content
        : undefined,
    ),
};
