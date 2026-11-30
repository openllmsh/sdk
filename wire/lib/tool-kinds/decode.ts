import type { TToolWire } from "@openllmsh/sdk/protocol";

import { decodeAnthropicToolKinds } from "./anthropic";
import { decodeChatToolKinds } from "./chat";
import { decodeResponsesToolKinds } from "./responses";
import type { TToolKindDecoding } from "./types";

/** The wire format a client surface speaks. */
export const toolWireOfSurface = (
  surface: "messages" | "responses" | "chat_completions",
): TToolWire =>
  surface === "messages"
    ? "anthropic"
    : surface === "responses"
      ? "responses"
      : "chat";

/** Decode the tool kinds of a RAW request body, by its wire format. */
export const decodeToolKinds = (
  wire: TToolWire,
  rawBody: unknown,
): TToolKindDecoding => {
  switch (wire) {
    case "anthropic":
      return decodeAnthropicToolKinds(rawBody);
    case "responses":
      return decodeResponsesToolKinds(rawBody);
    case "chat":
      return decodeChatToolKinds(rawBody);
  }
};
