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
 * OpenAI Responses raw body → tool kinds.
 *
 * Looks past the `type`: `mcp` is a connector with a `connector_id` and
 * `vendor_mcp` with a `server_url`; `code_interpreter` always creates a
 * container; `file_search` reads the account's vector stores. Replayed output
 * items (`*_call`) are ignored. `store: true` is NOT a kind: it is reported as
 * `wantsStore` and never sets `needsAccount`.
 */

const scanCodeInterpreter = (
  tool: Readonly<Record<string, unknown>>,
  path: string,
  collector: TToolKindCollector,
): void => {
  collector.hit("code_execution_container", path, "code_interpreter");
  const { container } = tool;
  if (nonEmptyString(container) && container !== "auto") {
    collector.hit("container_ref", `${path}.container`, "code_interpreter");
    return;
  }
  if (!isRecord(container)) return;
  if (nonEmptyString(container.id)) {
    collector.hit("container_ref", `${path}.container.id`, "code_interpreter");
  }
  if (asArray(container.file_ids).length > 0) {
    collector.hit("file_ref", `${path}.container.file_ids`, "code_interpreter");
  }
};

/**
 * A `shell` tool is the caller's own only in a `local` (or absent)
 * environment; any other environment type is a vendor-hosted container.
 */
const scanShell = (
  tool: Readonly<Record<string, unknown>>,
  path: string,
  collector: TToolKindCollector,
): void => {
  const { environment } = tool;
  if (
    !isRecord(environment) ||
    environment.type === "local" ||
    environment.type === undefined
  ) {
    collector.classifyTyped("responses", tool, path, "shell");
    return;
  }
  collector.hit("code_execution_container", path, "shell");
  if (nonEmptyString(environment.container_id)) {
    collector.hit("container_ref", `${path}.environment.container_id`, "shell");
  }
  if (asArray(environment.skills).length > 0) {
    collector.hit("skill", `${path}.environment.skills`, "shell");
  }
};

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
    const name = asString(tool.name);
    if (name !== null && name !== "") collector.callerOwned(path, null, name);
    else collector.unknown(path, null);
    return;
  }
  if (type === "mcp") {
    if (nonEmptyString(tool.connector_id))
      collector.hit("connector", path, type);
    else if (nonEmptyString(tool.server_url)) {
      collector.hit("vendor_mcp", path, type);
    } else collector.unknown(path, type);
    return;
  }
  if (type === "code_interpreter") {
    scanCodeInterpreter(tool, path, collector);
    return;
  }
  if (type === "shell") {
    scanShell(tool, path, collector);
    return;
  }
  collector.classifyTyped("responses", tool, path, type);
};

const scanInputItem = (
  item: unknown,
  path: string,
  collector: TToolKindCollector,
): void => {
  if (!isRecord(item)) return;
  // A reference may omit `type`; an ordinary message never lacks role/content.
  const isReference =
    item.type === "item_reference" ||
    (item.type === undefined &&
      item.role === undefined &&
      item.content === undefined);
  if (isReference && nonEmptyString(item.id)) {
    collector.hit("stored_state", path, "item_reference");
    return;
  }
  if (item.type === "additional_tools") {
    asArray(item.tools).forEach((tool, index) => {
      classifyTool(tool, `${path}.tools[${index}]`, collector);
    });
    return;
  }
  const scanParts = (parts: unknown, key: "content" | "output"): void => {
    // `computer_call_output.output` is one screenshot object, not an array.
    (isRecord(parts) ? [parts] : asArray(parts)).forEach((part, index) => {
      if (!isRecord(part)) return;
      if (
        (part.type === "input_file" ||
          part.type === "input_image" ||
          part.type === "computer_screenshot") &&
        nonEmptyString(part.file_id)
      ) {
        collector.hit(
          "file_ref",
          `${path}.${key}[${index}]`,
          asString(part.type),
        );
      }
    });
  };
  scanParts(item.content, "content");
  scanParts(item.output, "output");
};

export const decodeResponsesToolKinds = (
  rawBody: unknown,
): TToolKindDecoding => {
  const collector = createToolKindCollector();
  if (!isRecord(rawBody)) return collector.finish(false);

  asArray(rawBody.tools).forEach((tool, index) => {
    classifyTool(tool, `tools[${index}]`, collector);
  });
  if (nonEmptyString(rawBody.previous_response_id)) {
    collector.hit("stored_state", "previous_response_id", null);
  }
  const { conversation } = rawBody;
  if (
    nonEmptyString(conversation) ||
    (isRecord(conversation) && nonEmptyString(conversation.id))
  ) {
    collector.hit("stored_state", "conversation", null);
  }
  if (isRecord(rawBody.prompt) && nonEmptyString(rawBody.prompt.id)) {
    collector.hit("stored_state", "prompt", null);
  }
  asArray(rawBody.input).forEach((item, index) => {
    scanInputItem(item, `input[${index}]`, collector);
  });
  return collector.finish(rawBody.store === true);
};
