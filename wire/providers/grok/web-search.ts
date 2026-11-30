import type { TToolKind } from "../../../protocol/tool-kinds";
import { kindsWithBrings } from "../../../protocol/variant-adapter";
import { hostedToolDescriptorsOf } from "../hosted-tool-descriptors";
import { GROK_KINDS } from "./kinds";

/**
 * Grok (xAI) provider-native search — the grok analogue of
 * `codex-web-search.ts`'s hosted search. The xAI CLI chat proxy speaks the
 * OpenAI Responses wire and natively supports two SERVER-executed search
 * tools (probed live 2026-07-15 against `cli-chat-proxy.grok.com/v1/responses`):
 * web search (the completed `web_search_call` item carries the query AND
 * `action.sources` result urls) and X/Twitter search (executed server-side as
 * `custom_tool_call` items named `x_semantic_search`/`x_keyword_search`,
 * status "completed", query in the item's JSON `input`). Which tools a served
 * `web_search` brings is the registry data in `./kinds.ts`; each tool's wire
 * literal is the descriptor table's.
 *
 * When the CLIENT declared a search server tool (the shared decoder's
 * `web_search` kind), the walker swaps its canonicalised
 * `web_search` FUNCTION tool for these native tools — one search owner per
 * turn, execution fully provider-side (no gateway loop; the turn completes
 * in one request). The chatgpt streaming decoder re-emits the lifecycle as
 * canonical `server_search_calls`, and the messages encoders re-encode the
 * blocks + usage the client expects.
 */

/** What a served `web_search` enables: itself plus everything it brings. */
const SEARCH_BUNDLE: ReadonlyArray<TToolKind> = kindsWithBrings(GROK_KINDS, [
  "web_search",
]);

/** The native tools injected on a search-declared grok hop. */
export const GROK_NATIVE_SEARCH_TOOLS: ReadonlyArray<
  Readonly<Record<string, unknown>>
> = hostedToolDescriptorsOf(SEARCH_BUNDLE);

/**
 * Swap the canonicalised `web_search` function tool for grok's NATIVE search
 * tools on a BUILT Responses-wire payload. Every other tool passes through
 * unchanged; the payload is otherwise untouched. Idempotent-ish: native
 * entries are only appended when absent.
 */
const isCanonicalSearchTool = (tool: unknown): boolean =>
  tool !== null &&
  typeof tool === "object" &&
  (tool as { readonly type?: unknown }).type === "function" &&
  (tool as { readonly name?: unknown }).name === "web_search";

/**
 * A FORCED choice naming the canonicalised `web_search` function. The
 * Responses wire spells this flat (`{type:"function", name}`) — see
 * `toResponsesToolChoice` in `../chatgpt/request.ts`.
 */
const isForcedCanonicalSearchChoice = (choice: unknown): boolean =>
  choice !== null &&
  typeof choice === "object" &&
  (choice as { readonly type?: unknown }).type === "function" &&
  (choice as { readonly name?: unknown }).name === "web_search";

export const withGrokNativeSearch = (
  body: unknown,
  bundle: ReadonlyArray<TToolKind> = SEARCH_BUNDLE,
): unknown => {
  if (body === null || typeof body !== "object") return body;
  const record = body as Record<string, unknown>;
  const { tool_choice: toolChoice, ...rest } = record;
  const tools = Array.isArray(record.tools) ? record.tools : [];
  const kept = tools.filter((t) => !isCanonicalSearchTool(t));
  const present = new Set(
    kept.flatMap((t) =>
      t !== null &&
      typeof t === "object" &&
      typeof (t as { readonly type?: unknown }).type === "string"
        ? [(t as { readonly type: string }).type]
        : [],
    ),
  );
  const injected = bundle
    .flatMap((kind) => hostedToolDescriptorsOf([kind]))
    .filter((t) => !present.has(t.type as string));
  // No early no-op return here, unlike the chatgpt twin: the walker calls this
  // ONLY on a search-declared turn, where injecting the native tools is the
  // whole point — a body that merely lacks the canonical function still needs
  // them. (Prompt-cache prefix stability is not at stake either: this rewrites
  // an OUTBOUND Responses payload, not the Anthropic `system`/`messages`
  // prefix that carries the client's `cache_control` breakpoints.)
  return {
    ...rest,
    tools: [...kept, ...injected],
    // A client that DECLARED the Anthropic server tool may also FORCE it
    // (`tool_choice: {type:"tool", name:"web_search"}`), which canonicalises
    // to a forced function choice. That function is gone now, so keeping the
    // choice would point the payload at a tool it no longer carries — an
    // upstream-rejection risk. Drop only that choice; anything else (including
    // a forced choice naming a DIFFERENT function) passes through.
    ...(toolChoice !== undefined && !isForcedCanonicalSearchChoice(toolChoice)
      ? { tool_choice: toolChoice }
      : {}),
  };
};
