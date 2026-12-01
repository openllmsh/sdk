/**
 * Anthropic server-tool blocks → provider tool records (issue #1120 5e): the
 * ONE decode shared by the non-streaming and streaming upstream decoders and
 * by the Claude handrolled adapter's `records`. A `server_tool_use` the
 * provider ran and the result block that answers it are one record; a use with
 * no result yet reports nothing. Result CONTENT beyond what a record carries
 * (source links, the fetched URL and title, the code's stdout) is not kept.
 */
import type { TProviderToolRecord } from "@openllmsh/sdk/protocol";

export type TServerToolUse = {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
};

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** The server tool use a block announces, or null when it is not one. */
export const serverToolUseOf = (block: unknown): TServerToolUse | null => {
  const fields = asObject(block);
  if (fields === undefined || fields.type !== "server_tool_use") return null;
  const id = stringOf(fields.id);
  const name = stringOf(fields.name);
  return id === undefined || name === undefined
    ? null
    : { id, name, input: fields.input };
};

/** The `tool_use_id` a server-tool result block answers, or undefined. */
export const serverToolResultIdOf = (block: unknown): string | undefined => {
  const fields = asObject(block);
  if (fields === undefined) return undefined;
  const type = stringOf(fields.type);
  return type?.endsWith("_tool_result") === true
    ? stringOf(fields.tool_use_id)
    : undefined;
};

const searchRecord = (
  use: TServerToolUse,
  result: Record<string, unknown>,
): TProviderToolRecord | null => {
  const query = stringOf(asObject(use.input)?.query);
  if (query === undefined) return null;
  const items = Array.isArray(result.content) ? result.content : [];
  const results = items.flatMap(
    (item): Array<{ url: string; title?: string }> => {
      const fields = asObject(item);
      const url = stringOf(fields?.url);
      if (url === undefined) return [];
      const title = stringOf(fields?.title);
      return [{ url, ...(title !== undefined ? { title } : {}) }];
    },
  );
  return {
    id: use.id,
    query,
    ...(results.length > 0 ? { results } : {}),
  };
};

const fetchRecord = (
  use: TServerToolUse,
  result: Record<string, unknown>,
): TProviderToolRecord | null => {
  const content = asObject(result.content);
  const url = stringOf(asObject(use.input)?.url) ?? stringOf(content?.url);
  if (url === undefined) return null;
  const title = stringOf(asObject(content?.content)?.title);
  return {
    kind: "web_fetch",
    id: use.id,
    url,
    ...(title !== undefined ? { title } : {}),
  };
};

const codeRecord = (
  use: TServerToolUse,
  result: Record<string, unknown>,
  language: string,
  codeField: string,
): TProviderToolRecord | null => {
  const code = stringOf(asObject(use.input)?.[codeField]);
  if (code === undefined) return null;
  const stdout = stringOf(asObject(result.content)?.stdout);
  return {
    kind: "code_execution",
    id: use.id,
    code,
    language,
    ...(stdout !== undefined && stdout !== "" ? { output: stdout } : {}),
  };
};

/**
 * The record a use + result pair reports, or null for a server tool with no
 * record kind (tool search, MCP, the text editor) or a malformed pair.
 */
export const serverToolRecordOf = (
  use: TServerToolUse,
  resultBlock: unknown,
): TProviderToolRecord | null => {
  const result = asObject(resultBlock);
  if (result === undefined) return null;
  // Anthropic does not bill (or count) a server tool whose result content is
  // an error object (`web_search_tool_result_error`, `web_fetch_tool_error`,
  // `code_execution_tool_result_error`, ...), so it is no record.
  const contentType = stringOf(asObject(result.content)?.type);
  if (contentType !== undefined && contentType.endsWith("_error")) return null;
  switch (`${use.name}:${stringOf(result.type)}`) {
    case "web_search:web_search_tool_result":
      return searchRecord(use, result);
    case "web_fetch:web_fetch_tool_result":
      return fetchRecord(use, result);
    case "bash_code_execution:bash_code_execution_tool_result":
      return codeRecord(use, result, "bash", "command");
    case "code_execution:code_execution_tool_result":
      return codeRecord(use, result, "python", "code");
    default:
      return null;
  }
};

/** The records of a reply's content blocks: each use paired with its result. */
export const serverToolRecordsOfContent = (
  content: unknown,
): ReadonlyArray<TProviderToolRecord> => {
  if (!Array.isArray(content)) return [];
  const uses = new Map<string, TServerToolUse>();
  const records: TProviderToolRecord[] = [];
  for (const block of content) {
    const use = serverToolUseOf(block);
    if (use !== null) {
      uses.set(use.id, use);
      continue;
    }
    const resultId = serverToolResultIdOf(block);
    const matched = resultId === undefined ? undefined : uses.get(resultId);
    if (matched === undefined) continue;
    const record = serverToolRecordOf(matched, block);
    if (record !== null) records.push(record);
  }
  return records;
};
