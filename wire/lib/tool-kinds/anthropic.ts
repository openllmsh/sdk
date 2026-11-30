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
 * Anthropic Messages raw body → tool kinds.
 *
 * Reads the RAW body: the parsed request drops `mcp_servers`, `container` and
 * `container.skills`. Replayed history (`server_tool_use`, `mcp_tool_use`,
 * `*_tool_result`) is ignored, otherwise a long conversation would be refused
 * after one search. A `tool_addition` block adds tools mid-conversation (Claude
 * Code); its tools are judged like `tools[]`.
 */

const isReplayedBlock = (type: string | null): boolean =>
  type === "server_tool_use" ||
  type === "mcp_tool_use" ||
  (type !== null && type !== "tool_result" && type.endsWith("_tool_result"));

const classifyTool = (
  tool: unknown,
  path: string,
  collector: TToolKindCollector,
): void => {
  if (!isRecord(tool)) return;
  const { type } = tool;
  if (type === undefined || type === "custom") {
    collector.callerOwned(path, asString(type), asString(tool.name));
    return;
  }
  if (typeof type !== "string") {
    collector.unknown(path, null);
    return;
  }
  collector.classifyTyped("anthropic", tool, path, type);
};

const scanBlock = (
  block: unknown,
  path: string,
  collector: TToolKindCollector,
): void => {
  if (!isRecord(block)) return;
  const type = asString(block.type);
  if (type === "tool_addition") {
    asArray(block.tools).forEach((tool, index) => {
      classifyTool(tool, `${path}.tools[${index}]`, collector);
    });
    return;
  }
  if (isReplayedBlock(type)) return;
  if (type === "container_upload" && nonEmptyString(block.file_id)) {
    collector.hit("file_ref", path, type);
  } else if (isRecord(block.source) && block.source.type === "file") {
    collector.hit("file_ref", path, type);
  }
  asArray(block.content).forEach((child, index) => {
    scanBlock(child, `${path}.content[${index}]`, collector);
  });
};

const scanContainer = (
  container: unknown,
  collector: TToolKindCollector,
): void => {
  if (nonEmptyString(container)) {
    collector.hit("container_ref", "container", null);
    return;
  }
  if (!isRecord(container)) return;
  if (nonEmptyString(container.id)) {
    collector.hit("container_ref", "container.id", null);
  }
  asArray(container.skills).forEach((_, index) => {
    collector.hit("skill", `container.skills[${index}]`, null);
  });
};

export const decodeAnthropicToolKinds = (
  rawBody: unknown,
): TToolKindDecoding => {
  const collector = createToolKindCollector();
  if (!isRecord(rawBody)) return collector.finish(false);

  asArray(rawBody.tools).forEach((tool, index) => {
    classifyTool(tool, `tools[${index}]`, collector);
  });
  asArray(rawBody.mcp_servers).forEach((_, index) => {
    collector.hit("vendor_mcp", `mcp_servers[${index}]`, null);
  });
  scanContainer(rawBody.container, collector);
  asArray(rawBody.messages).forEach((message, index) => {
    if (!isRecord(message)) return;
    asArray(message.content).forEach((block, blockIndex) => {
      scanBlock(block, `messages[${index}].content[${blockIndex}]`, collector);
    });
  });
  return collector.finish(false);
};
