import type { TToolKindCollector } from "./collector";
import {
  asArray,
  asString,
  createToolKindCollector,
  isRecord,
  nonEmptyString,
} from "./collector";
import type { TToolKindDecoding } from "./types";

/**
 * Chat Completions raw body → tool kinds.
 *
 * No Chat adapter exists in `wire/adapters`, so this decoder is new. Its only
 * public signal is `web_search_options`; every other typed tool outside the
 * caller-owned shapes (`function`, `custom`) is unknown and fails closed.
 * `store: true` is reported as `wantsStore`, never as a kind.
 */

const classifyTool = (
  tool: unknown,
  path: string,
  collector: TToolKindCollector,
): void => {
  if (!isRecord(tool)) return;
  const type = asString(tool.type);
  if (type === null) {
    // A typeless tool with a name is the caller's own function (lenient
    // clients omit `type`); it is served today and never judged.
    const name =
      asString(tool.name) ??
      asString(isRecord(tool.function) ? tool.function.name : null);
    if (name !== null && name !== "") collector.callerOwned(path, null, name);
    else collector.unknown(path, null);
    return;
  }
  collector.classifyTyped("chat", tool, path, type);
};

const scanMessageContent = (
  message: unknown,
  path: string,
  collector: TToolKindCollector,
): void => {
  if (!isRecord(message)) return;
  asArray(message.content).forEach((part, index) => {
    if (!isRecord(part) || part.type !== "file") return;
    if (isRecord(part.file) && nonEmptyString(part.file.file_id)) {
      collector.hit("file_ref", `${path}.content[${index}]`, "file");
    }
  });
};

export const decodeChatToolKinds = (rawBody: unknown): TToolKindDecoding => {
  const collector = createToolKindCollector();
  if (!isRecord(rawBody)) return collector.finish(false);

  asArray(rawBody.tools).forEach((tool, index) => {
    classifyTool(tool, `tools[${index}]`, collector);
  });
  if (
    rawBody.web_search_options !== undefined &&
    rawBody.web_search_options !== null
  ) {
    collector.hit("web_search", "web_search_options", null);
  }
  asArray(rawBody.messages).forEach((message, index) => {
    scanMessageContent(message, `messages[${index}]`, collector);
  });
  return collector.finish(rawBody.store === true);
};
