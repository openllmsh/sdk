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
import {
  KIMI_SEARCH_MAX_ROUNDS,
  kimiBuiltinSearchCalls,
  kimiSearchEchoMessages,
  withKimiBuiltinSearch,
} from "./web-search";

export const kimiHandrolledAdapter: TVariantAdapter = {
  provider: "kimi_code",
  variant: "handrolled",
  id: "kimi_code:handrolled",
  kinds: {
    web_search: {
      why: "Moonshot's builtin `$web_search` executes server-side; the caller only echoes its opaque arguments back.",
      evidence:
        "packages/sdk/wire/providers/kimi/web-search.ts (probed live 2026-07-15)",
      // The Kimi request drops `responses_tools` (core/providers/kimi-code),
      // so a Responses caller's hosted search would silently never run.
      wires: ["anthropic", "chat"],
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
  // The protocol echo: answer a round that paused on builtin `$web_search`
  // calls by appending the assistant turn and each call's opaque arguments
  // verbatim. Nothing is extracted, executed or synthesized here.
  continue: (round) => {
    if (round.request.form !== "body") return null;
    const calls = kimiBuiltinSearchCalls(round.response);
    if (calls === null) return null;
    const body = round.request.body as Record<string, unknown>;
    return {
      form: "body",
      body: {
        ...body,
        messages: [
          ...((body.messages as unknown[] | undefined) ?? []),
          ...kimiSearchEchoMessages(round.response, calls),
        ],
      },
    };
  },
  // Each builtin `$web_search` call of a paused round is a search that ALREADY
  // ran server-side; its query is opaque (Moonshot never exposes it).
  records: (event) =>
    (kimiBuiltinSearchCalls(event) ?? []).map((call) => ({
      id: call.id,
      query: "",
    })),
};
