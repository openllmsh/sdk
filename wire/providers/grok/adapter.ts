/**
 * The Grok handrolled variant adapter (issue #1120 §3). The kinds it serves,
 * and the bundle `web_search` brings (D8), are the registry data in
 * `./kinds.ts`; the wire literal of each kind is the descriptor table's.
 */
import type { TToolKind } from "../../../protocol/tool-kinds";
import type { TVariantAdapter } from "../../../protocol/variant-adapter";
import {
  isolationFragmentOf,
  kindsWithBrings,
  mapAdapterBody,
} from "../../../protocol/variant-adapter";
import { serverSearchRecordsOfItem } from "../chatgpt/search-item";
import { withHostedToolDescriptors } from "../hosted-tool-descriptors";
import { GROK_KINDS } from "./kinds";
import { withGrokNativeSearch } from "./web-search";

const SERVED_KINDS = Object.keys(GROK_KINDS) as TToolKind[];

export const grokHandrolledAdapter: TVariantAdapter = {
  provider: "grok",
  variant: "handrolled",
  id: "grok:handrolled",
  kinds: GROK_KINDS,
  // `code_execution` has no decoder yet: Grok's `code_interpreter_call` item is
  // dropped today and lands with step 5e.
  recordKinds: kindsWithBrings(GROK_KINDS, SERVED_KINDS),
  isolation: [],
  isolate: (scopes) => isolationFragmentOf("body", [], scopes),
  enable: (req, served) => {
    const kinds = kindsWithBrings(GROK_KINDS, served);
    if (kinds.length === 0) return req;
    return mapAdapterBody(req, (body) =>
      // A served web_search also replaces the canonicalised function (one
      // search owner per turn); every other served kind is just its tool.
      served.includes("web_search")
        ? withGrokNativeSearch(body, kinds)
        : withHostedToolDescriptors(body, kinds),
    );
  },
  // Grok speaks the Responses wire: same search items as ChatGPT, plus x_*.
  records: serverSearchRecordsOfItem,
};
