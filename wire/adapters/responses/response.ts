import type {
  TChatCompletionResponse,
  TResponsesOutputItem,
  TResponsesResponse,
} from "@openllmsh/sdk/protocol";
import { extractMessageText } from "../../lib/canonical/message";
import {
  APPLY_PATCH_FUNCTION_NAME,
  toApplyPatchCallItem,
} from "../../lib/responses-apply-patch";
import { responsesCallIdentity } from "../../lib/responses-namespace";
import {
  reasoningItemsFromUnknown,
  reasoningItemToResponsesInput,
} from "../messages/reasoning-signature";
import { responsesItemOfRecord } from "./provider-tool-items";

/** Both JSON and SSE must distinguish an explicit cutoff from an empty upstream. */
export const incompleteDetails = (
  finish:
    | TChatCompletionResponse["choices"][number]["finish_reason"]
    | undefined,
): NonNullable<TResponsesResponse["incomplete_details"]> | undefined => {
  if (finish === "length") return { reason: "max_output_tokens" };
  if (finish === "content_filter") return { reason: "content_filter" };
  return undefined;
};

/**
 * Outbound adapter (non-streaming): canonical ChatCompletion response →
 * OpenAI **Responses API** response. The inverse direction of the inbound
 * request adapter; lets a Codex client read a `/v1/responses` reply.
 *
 * Output-item order mirrors the Responses API: reasoning item(s) first, then
 * the assistant message (if it has text), then any function calls. Explicit token or filter
 * cutoffs keep partial output, without advertising a runnable tool call.
 */
export const toResponsesResponse = (
  resp: TChatCompletionResponse,
): TResponsesResponse => {
  const choice = resp.choices[0];
  const msg = choice?.message;
  const details = incompleteDetails(choice?.finish_reason);
  const status = details ? "incomplete" : "completed";
  const output: TResponsesOutputItem[] = [];

  if (msg?.reasoning_items != null) {
    for (const r of reasoningItemsFromUnknown(msg.reasoning_items)) {
      const item = reasoningItemToResponsesInput(r);
      output.push({
        ...item,
        id: item.id ?? (r.id.length > 0 ? r.id : `rs_${crypto.randomUUID()}`),
      });
    }
  }

  // Provider-executed tool runs the table encodes (hosted searches) precede
  // the message that cites them; a dropped kind adds nothing here and is
  // reported by the caller (`droppedRecordKinds`).
  for (const record of msg?.provider_tool_calls ?? []) {
    const item = responsesItemOfRecord(record);
    if (item !== null) output.push(item);
  }

  const text = msg != null ? extractMessageText(msg.content) : "";
  if (text.length > 0) {
    output.push({
      type: "message",
      id: `msg_${resp.id}`,
      role: "assistant",
      status,
      content: [{ type: "output_text", text }],
    });
  }

  if (msg?.tool_calls != null) {
    for (const tc of msg.tool_calls) {
      const applyPatch =
        !details && tc.function.name === APPLY_PATCH_FUNCTION_NAME
          ? toApplyPatchCallItem(`fc_${tc.id}`, tc.id, tc.function.arguments)
          : undefined;
      if (applyPatch !== undefined) {
        output.push(applyPatch);
        continue;
      }
      output.push({
        type: "function_call",
        id: `fc_${tc.id}`,
        call_id: tc.id,
        ...responsesCallIdentity(tc.function.name),
        arguments: tc.function.arguments,
        status,
      });
    }
  }

  return {
    id: resp.id,
    object: "response",
    created_at: resp.created,
    status,
    ...(details && { incomplete_details: details }),
    model: resp.model,
    output,
    usage: {
      input_tokens: resp.usage.prompt_tokens,
      output_tokens: resp.usage.completion_tokens,
      total_tokens: resp.usage.total_tokens,
    },
  };
};
