/**
 * The Kimi handrolled variant adapter (issue #1120 §3). Moonshot's builtin
 * `$web_search` pauses for a verbatim argument echo per search, so the adapter
 * is multi-round: `continue` answers each paused round, the shared driver
 * owns sending, usage and reporting.
 */
import type { TVariantAdapter } from "../../../protocol/variant-adapter";
import {
  isolationFragmentOf,
  mapAdapterBody,
} from "../../../protocol/variant-adapter";
import { KIMI_SEARCH_MAX_ROUNDS, withKimiBuiltinSearch } from "./web-search";

export const kimiHandrolledAdapter: TVariantAdapter = {
  provider: "kimi_code",
  variant: "handrolled",
  id: "kimi_code:handrolled",
  kinds: {
    web_search: {
      why: "Moonshot's builtin `$web_search` executes server-side; the caller only echoes its opaque arguments back.",
      evidence:
        "packages/sdk/wire/providers/kimi/web-search.ts (probed live 2026-07-15)",
    },
  },
  recordKinds: ["web_search"],
  isolation: [],
  isolate: (scopes) => isolationFragmentOf("body", [], scopes),
  enable: (req, served) =>
    served.includes("web_search")
      ? mapAdapterBody(req, withKimiBuiltinSearch)
      : req,
  maxRounds: KIMI_SEARCH_MAX_ROUNDS,
  // Filled in by the record-producer move (step 3b-3).
  records: () => [],
};
