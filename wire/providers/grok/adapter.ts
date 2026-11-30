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
  },
  recordKinds: ["web_search", "x_search"],
  isolation: [],
  isolate: (scopes) => isolationFragmentOf("body", [], scopes),
  enable: (req, served) =>
    served.includes("web_search")
      ? mapAdapterBody(req, withGrokNativeSearch)
      : req,
  // Grok speaks the Responses wire: same search items as ChatGPT, plus x_*.
  records: serverSearchRecordsOfItem,
};
