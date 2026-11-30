/**
 * The Grok handrolled variant adapter (issue #1120 §3). `web_search` brings
 * `x_search` (D8): xAI's Responses proxy runs both server-side.
 */
import type { TVariantAdapter } from "../../../protocol/variant-adapter";
import {
  isolationFragmentOf,
  mapAdapterBody,
} from "../../../protocol/variant-adapter";
import { serverSearchRecordsOfItem } from "../chatgpt/search-item";
import { withHostedToolDescriptors } from "../hosted-tool-descriptors";
import { withGrokNativeSearch } from "./web-search";

export const grokHandrolledAdapter: TVariantAdapter = {
  provider: "grok",
  variant: "handrolled",
  id: "grok:handrolled",
  kinds: {
    web_search: {
      brings: ["x_search"],
      why: "xAI's CLI chat proxy executes `web_search` and `x_search` server-side in one request; a search-declared turn gets both native tools.",
      evidence:
        "packages/sdk/wire/providers/grok/web-search.ts; live check 2026-11-30: Grok x_search returned a real X post link (issue #1120 §7)",
    },
    x_search: {
      why: "A caller that declares `x_search` itself gets xAI's server-side X search, no bundle needed.",
      evidence:
        "live check 2026-11-30: Grok x_search on the CLI proxy returned a real X post link (issue #1120 §7)",
    },
    code_execution: {
      why: "xAI's `code_interpreter` is stateless ('doesn't persist between requests'), so it stays layer 2.",
      evidence:
        "https://docs.x.ai/docs/guides/tools/code-execution-tool; live check 2026-11-30: Grok code_interpreter executed, input tokens rose 1,227 -> 4,023 (issue #1120 §7)",
    },
  },
  // `code_execution` has no decoder yet: Grok's `code_interpreter_call` item is
  // dropped today and lands with step 5e.
  recordKinds: ["web_search", "x_search", "code_execution"],
  isolation: [],
  isolate: (scopes) => isolationFragmentOf("body", [], scopes),
  enable: (req, served) =>
    mapAdapterBody(
      served.includes("web_search")
        ? mapAdapterBody(req, withGrokNativeSearch)
        : req,
      (body) =>
        withHostedToolDescriptors(
          body,
          served.filter((kind) => kind !== "web_search"),
        ),
    ),
  // Grok speaks the Responses wire: same search items as ChatGPT, plus x_*.
  records: serverSearchRecordsOfItem,
};
