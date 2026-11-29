import type { TChatCompletionRequest } from "@openllmsh/sdk/protocol";
import type { TClientSurface } from "../providers/upstream-request";

/**
 * Image input on a hop whose model can't take it. The hop is served with
 * every image swapped IN PLACE for this one fixed text part, never skipped
 * or refused: a screenshot early in a conversation would otherwise lock
 * every later turn out of a text-only model, and fail the request outright
 * when that model is the last hop left.
 *
 * The text is a constant — no size, hash or index — so a conversation's
 * history is byte-identical from turn to turn on that hop and its prompt
 * cache stays warm (the same reason LiteLLM's prompt-cache keys replace
 * images with a fixed placeholder before hashing). Position, role and part
 * order are kept, and a part's `cache_control` breakpoint moves onto the
 * text that replaces it. Only the hop's outbound body is stripped; a hop
 * that takes images still gets the original.
 */
export const IMAGE_OMITTED_TEXT =
  "[image omitted — this model can't view images]";

/** Image part types per wire, and the text part each is replaced with. */
const SURFACE_PARTS: Readonly<
  Record<
    TClientSurface,
    { readonly images: ReadonlySet<string>; readonly text: string }
  >
> = {
  chat_completions: { images: new Set(["image_url"]), text: "text" },
  responses: {
    images: new Set(["input_image", "image_url"]),
    text: "input_text",
  },
  messages: { images: new Set(["image"]), text: "text" },
};

type TRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One content array with its image parts replaced, plus the nested content
 * arrays a part can carry (a Messages `tool_result`'s `content`). Returns
 * the SAME array when nothing changed, so callers can tell.
 */
const stripParts = (
  parts: ReadonlyArray<unknown>,
  surface: TClientSurface,
): ReadonlyArray<unknown> => {
  const { images, text } = SURFACE_PARTS[surface];
  let changed = false;
  const next = parts.map((part) => {
    if (!isRecord(part) || typeof part.type !== "string") return part;
    if (images.has(part.type)) {
      changed = true;
      return {
        type: text,
        text: IMAGE_OMITTED_TEXT,
        ...(part.cache_control === undefined
          ? {}
          : { cache_control: part.cache_control }),
      };
    }
    const nested = stripNested(part, surface);
    if (nested !== part) changed = true;
    return nested;
  });
  return changed ? next : parts;
};

/** The part's own content arrays (`content`, a Responses `output`), stripped. */
const stripNested = (record: TRecord, surface: TClientSurface): TRecord => {
  let next = record;
  for (const key of ["content", "output"] as const) {
    const value = record[key];
    if (!Array.isArray(value)) continue;
    const stripped = stripParts(value, surface);
    if (stripped !== value) next = { ...next, [key]: stripped };
  }
  return next;
};

/** Each message / input item, its content arrays stripped. */
const stripItems = (
  items: ReadonlyArray<unknown>,
  surface: TClientSurface,
): ReadonlyArray<unknown> => {
  let changed = false;
  const next = items.map((item) => {
    if (!isRecord(item)) return item;
    const stripped = stripNested(item, surface);
    if (stripped !== item) changed = true;
    return stripped;
  });
  return changed ? next : items;
};

/** The conversation array of each inbound wire. */
const ITEMS_KEY: Readonly<Record<TClientSurface, string>> = {
  chat_completions: "messages",
  responses: "input",
  messages: "messages",
};

/**
 * The inbound body with every image part replaced by
 * {@link IMAGE_OMITTED_TEXT}. Only the conversation is walked (never `tools`
 * or schemas); the same body comes back when it held no image.
 */
export const stripImagesFromInbound = (
  surface: TClientSurface,
  rawBody: unknown,
): unknown => {
  if (!isRecord(rawBody)) return rawBody;
  const key = ITEMS_KEY[surface];
  const items = rawBody[key];
  if (!Array.isArray(items)) return rawBody;
  const stripped = stripItems(items, surface);
  return stripped === items ? rawBody : { ...rawBody, [key]: stripped };
};

/** {@link stripImagesFromInbound} for the canonical (chat-completions) request. */
export const stripImagesFromCanonical = (
  request: TChatCompletionRequest,
): TChatCompletionRequest =>
  stripImagesFromInbound("chat_completions", request) as TChatCompletionRequest;
