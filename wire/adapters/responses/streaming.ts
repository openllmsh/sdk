import type { TChatCompletionChunk } from "@openllmsh/sdk/protocol";
import {
  droppedToolRecordComment,
  recordKindOf,
} from "@openllmsh/sdk/protocol";
import {
  APPLY_PATCH_FUNCTION_NAME,
  toApplyPatchCallItem,
} from "../../lib/responses-apply-patch";
import { responsesCallIdentity } from "../../lib/responses-namespace";
import { upstreamErrorFrom } from "../../lib/streaming/upstream-error";
import type { TWebSearchCallItem } from "./provider-tool-items";
import { responsesItemOfRecord } from "./provider-tool-items";
import { incompleteDetails } from "./response";

/**
 * Outbound adapter (streaming): canonical ChatCompletion chunks → OpenAI
 * **Responses API** SSE events, for a `/v1/responses` streaming client (Codex).
 * The inverse of `chatGptEventToChunk` (the decoder the daemon uses on the
 * chatgpt UPSTREAM), so the same event vocabulary round-trips.
 *
 * Emits named events (`event: <type>\ndata: <json>\n\n`) with a monotonic
 * `sequence_number`, covering the core choreography:
 *   response.created
 *   → response.output_item.added (message | function_call)
 *   → response.output_text.delta | response.function_call_arguments.delta
 *   → response.output_item.done
 *   → response.completed or response.incomplete (output[] + usage)
 *
 * Output items are assigned `output_index` in first-appearance order: a text
 * message (claimed on the first content delta) and one function_call per
 * canonical tool-call index. Usage rides in on the trailing usage-only chunk
 * (OpenAI delivers token counts in a separate final chunk) and is folded into
 * the terminal event, `response.completed` or `response.incomplete`.
 */

const enc = new TextEncoder();

type TMessageItem = {
  readonly kind: "message";
  readonly outputIndex: number;
  readonly id: string;
  text: string;
};
type TFunctionItem = {
  readonly kind: "function_call";
  readonly outputIndex: number;
  readonly id: string;
  readonly callId: string;
  name: string;
  args: string;
  /**
   * A call to the hosted `apply_patch` stand-in: it streams silently and is
   * announced whole at the end, once its arguments parse into an operation.
   * Decided when the function name arrives, which may be after the first chunk.
   */
  applyPatch: boolean;
  /** Whether `output_item.added` has been sent (deferred until the name is known). */
  announced: boolean;
};
/** A provider search: announced, run and done in one go the moment it lands. */
type TSearchItem = {
  readonly kind: "web_search_call";
  readonly outputIndex: number;
  readonly item: TWebSearchCallItem;
};
type TOutputItem = TMessageItem | TFunctionItem | TSearchItem;

type TItemStatus = "completed" | "incomplete";

const functionCallJson = (
  it: TFunctionItem,
  status: TItemStatus,
): Record<string, unknown> => ({
  type: "function_call",
  id: it.id,
  call_id: it.callId,
  ...responsesCallIdentity(it.name),
  arguments: it.args,
  status,
});

const itemJson = (it: TOutputItem, status: TItemStatus): unknown =>
  it.kind === "web_search_call"
    ? it.item
    : it.kind === "message"
      ? {
          type: "message",
          id: it.id,
          status,
          role: "assistant",
          content: [{ type: "output_text", text: it.text, annotations: [] }],
        }
      : it.applyPatch && status === "completed"
        ? (toApplyPatchCallItem(it.id, it.callId, it.args) ??
          functionCallJson(it, status))
        : functionCallJson(it, status);

export const chunksToResponsesSseBytes = (
  chunks: ReadableStream<TChatCompletionChunk>,
): ReadableStream<Uint8Array> => {
  const reader = chunks.getReader();
  let seq = 0;
  let details: ReturnType<typeof incompleteDetails>;
  let createdEmitted = false;
  // A turn whose only output was a record this wire drops still ran and
  // completed: it is an empty COMPLETION, not an empty upstream.
  let droppedRecord = false;
  let responseId = "resp_unknown";
  let createdAt = 0;
  let model = "";
  let nextOutputIndex = 0;
  let textItem: TMessageItem | null = null;
  const toolItems = new Map<number, TFunctionItem>();
  const order: TOutputItem[] = [];
  let usage: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  } | null = null;

  const ev = (type: string, payload: Record<string, unknown>): Uint8Array =>
    enc.encode(
      `event: ${type}\ndata: ${JSON.stringify({
        type,
        sequence_number: seq++,
        ...payload,
      })}\n\n`,
    );

  const responseObject = (status: string): Record<string, unknown> => ({
    id: responseId,
    object: "response",
    created_at: createdAt,
    status,
    model,
    output: order.map((it) =>
      itemJson(it, status === "incomplete" ? "incomplete" : "completed"),
    ),
    ...(status === "incomplete" && { incomplete_details: details }),
    ...(usage !== null ? { usage } : {}),
  });

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        // Read chunks until we have at least one event to emit (or the
        // upstream ends) — so we never enqueue an empty pull.
        for (;;) {
          const read = await reader.read();
          if (read.done) {
            const tail: Uint8Array[] = [];
            // An upstream that produced NO output item at all (no text, no
            // tool call) is a failure, not a completion — e.g. the chatgpt
            // backend's documented `output=[]` reply for an unavailable /
            // misconfigured model (observed on `gpt-5.3-codex-spark`). Emit
            // `response.failed` with a clear reason instead of a silent
            // `response.completed` that leaves Codex showing a blank turn.
            // (`response.created` is emitted first so the client sees a
            // well-formed stream even when zero chunks arrived.)
            if (order.length === 0 && !droppedRecord && !details) {
              if (!createdEmitted) {
                controller.enqueue(
                  ev("response.created", {
                    response: responseObject("in_progress"),
                  }),
                );
              }
              controller.enqueue(
                ev("response.failed", {
                  response: {
                    ...responseObject("failed"),
                    error: {
                      code: "empty_output",
                      message:
                        "The upstream model returned no output. The model id may be unavailable or misconfigured for this account.",
                    },
                  },
                }),
              );
              controller.close();
              return;
            }
            const status = details ? "incomplete" : "completed";
            for (const it of order) {
              // A search item was announced and finished when it arrived.
              if (it.kind === "web_search_call") continue;
              if (it.kind === "function_call" && !it.announced) {
                tail.push(
                  ev("response.output_item.added", {
                    output_index: it.outputIndex,
                    item: itemJson(it, status),
                  }),
                );
              }
              tail.push(
                ev("response.output_item.done", {
                  output_index: it.outputIndex,
                  item: itemJson(it, status),
                }),
              );
            }
            tail.push(
              ev(`response.${status}`, {
                response: responseObject(status),
              }),
            );
            for (const b of tail) controller.enqueue(b);
            controller.close();
            return;
          }

          const chunk = read.value;
          const out: Uint8Array[] = [];

          if (!createdEmitted) {
            responseId = `resp_${chunk.id}`;
            createdAt = chunk.created;
            model = chunk.model;
            createdEmitted = true;
            out.push(
              ev("response.created", {
                response: responseObject("in_progress"),
              }),
            );
          }
          if (chunk.usage != null) {
            usage = {
              input_tokens: chunk.usage.prompt_tokens,
              output_tokens: chunk.usage.completion_tokens,
              total_tokens: chunk.usage.total_tokens,
            };
          }

          // Usage-only trailers have no choice and must not erase a cutoff.
          details ??= incompleteDetails(chunk.choices[0]?.finish_reason);
          const delta = chunk.choices[0]?.delta;
          for (const record of delta?.provider_tool_calls ?? []) {
            const item = responsesItemOfRecord(record);
            if (item === null) {
              // The table drops this kind on Responses: say so where it
              // happened. Text and tool calls are never dropped.
              droppedRecord = true;
              out.push(
                enc.encode(droppedToolRecordComment(recordKindOf(record))),
              );
              continue;
            }
            const searchItem: TSearchItem = {
              kind: "web_search_call",
              outputIndex: nextOutputIndex++,
              item,
            };
            order.push(searchItem);
            const ref = {
              item_id: item.id,
              output_index: searchItem.outputIndex,
            };
            out.push(
              ev("response.output_item.added", {
                output_index: searchItem.outputIndex,
                item: { type: item.type, id: item.id, status: "in_progress" },
              }),
              ev("response.web_search_call.in_progress", ref),
              ev("response.web_search_call.searching", ref),
              ev("response.web_search_call.completed", ref),
              ev("response.output_item.done", {
                output_index: searchItem.outputIndex,
                item,
              }),
            );
          }
          const content = delta?.content;
          if (typeof content === "string" && content.length > 0) {
            if (textItem === null) {
              textItem = {
                kind: "message",
                outputIndex: nextOutputIndex++,
                id: `msg_${chunk.id}`,
                text: "",
              };
              order.push(textItem);
              out.push(
                ev("response.output_item.added", {
                  output_index: textItem.outputIndex,
                  item: {
                    type: "message",
                    id: textItem.id,
                    status: "in_progress",
                    role: "assistant",
                    content: [],
                  },
                }),
              );
            }
            textItem.text += content;
            out.push(
              ev("response.output_text.delta", {
                item_id: textItem.id,
                output_index: textItem.outputIndex,
                content_index: 0,
                delta: content,
              }),
            );
          }

          for (const tc of delta?.tool_calls ?? []) {
            let item = toolItems.get(tc.index);
            if (item === undefined) {
              const callId = tc.id ?? `call_${tc.index}`;
              item = {
                kind: "function_call",
                outputIndex: nextOutputIndex++,
                id: `fc_${callId}`,
                callId,
                name: tc.function?.name ?? "",
                args: "",
                applyPatch: false,
                announced: false,
              };
              toolItems.set(tc.index, item);
              order.push(item);
            }
            if (
              tc.function?.name != null &&
              tc.function.name.length > 0 &&
              item.name === ""
            ) {
              item.name = tc.function.name;
            }
            if (!item.announced && item.name !== "" && !item.applyPatch) {
              item.applyPatch = item.name === APPLY_PATCH_FUNCTION_NAME;
              if (!item.applyPatch) {
                item.announced = true;
                out.push(
                  ev("response.output_item.added", {
                    output_index: item.outputIndex,
                    item: {
                      type: "function_call",
                      id: item.id,
                      call_id: item.callId,
                      ...responsesCallIdentity(item.name),
                      arguments: "",
                    },
                  }),
                );
                // Arguments that streamed before the name arrived.
                if (item.args.length > 0)
                  out.push(
                    ev("response.function_call_arguments.delta", {
                      item_id: item.id,
                      output_index: item.outputIndex,
                      delta: item.args,
                    }),
                  );
              }
            }
            const argsDelta = tc.function?.arguments;
            if (typeof argsDelta === "string" && argsDelta.length > 0) {
              item.args += argsDelta;
              if (item.announced)
                out.push(
                  ev("response.function_call_arguments.delta", {
                    item_id: item.id,
                    output_index: item.outputIndex,
                    delta: argsDelta,
                  }),
                );
            }
          }

          if (out.length > 0) {
            for (const b of out) controller.enqueue(b);
            return;
          }
          // else: nothing emittable (e.g. a role-only opener) — read again.
        }
      } catch (err) {
        const { type, message } = upstreamErrorFrom(err);
        // Emit a terminal failed event so the client sees a cleanly-closed
        // stream and can handle the error as a failure instead of an abrupt
        // transport abort. This mirrors sibling adapters (chatgpt wire and
        // Anthropic adapters) that emit explicit failure/error frames on
        // mid-stream faults.
        if (!createdEmitted) {
          controller.enqueue(
            ev("response.created", {
              response: responseObject("in_progress"),
            }),
          );
          createdEmitted = true;
        }
        controller.enqueue(
          ev("response.failed", {
            response: {
              ...responseObject("failed"),
              error: {
                type,
                message,
              },
            },
          }),
        );
        controller.close();
      }
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });
};
