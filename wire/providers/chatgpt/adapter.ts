/**
 * The ChatGPT handrolled variant adapter (issue #1120 §3). Translates the
 * served `web_search` kind into the Responses API's hosted `web_search` tool
 * on a built Responses-wire body.
 */
import type { TVariantAdapter } from "../../../protocol/variant-adapter";
import {
  isolationFragmentOf,
  mapAdapterBody,
} from "../../../protocol/variant-adapter";
import { withHostedToolDescriptors } from "../hosted-tool-descriptors";
import { serverSearchRecordsOfItem } from "./search-item";
import { withChatGptNativeSearch } from "./web-search";

export const chatgptHandrolledAdapter: TVariantAdapter = {
  provider: "chatgpt",
  variant: "handrolled",
  id: "chatgpt:handrolled",
  kinds: {
    web_search: {
      why: "The Responses API's hosted `web_search` tool runs inside one request; the completed `web_search_call` item is decoded into canonical search records.",
      evidence: "packages/sdk/wire/providers/chatgpt/web-search.ts",
    },
  },
  recordKinds: ["web_search"],
  isolation: [],
  isolate: (scopes) => isolationFragmentOf("body", [], scopes),
  // Swap the canonicalised `web_search` function for the hosted tool, then make
  // sure the hosted tool is present: a Chat `web_search_options` declaration
  // leaves no canonical function to swap, yet still declares search.
  enable: (req, served) =>
    served.includes("web_search")
      ? mapAdapterBody(req, (body) =>
          withHostedToolDescriptors(withChatGptNativeSearch(body), [
            "web_search",
          ]),
        )
      : req,
  records: serverSearchRecordsOfItem,
};
