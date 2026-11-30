/**
 * The Claude handrolled variant adapter (issue #1120 §3): identity. A Claude
 * Code originator stays byte-verbatim, so `enable` never edits the body and
 * records come from the shared Anthropic decode (step 5e).
 */
import type { TVariantAdapter } from "../../../protocol/variant-adapter";
import { isolationFragmentOf } from "../../../protocol/variant-adapter";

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
    code_execution_container: {
      why: "Container code execution ran on a Claude subscription through handrolled; the container outlives the request, so it stays account scope.",
      evidence:
        "live check 2026-11-30: code_execution_20250825 ran bash_code_execution (issue #1120 §7)",
    },
  },
  recordKinds: [],
  isolation: [],
  isolate: (scopes) => isolationFragmentOf("body", [], scopes),
  enable: (req) => req,
  records: () => [],
};
