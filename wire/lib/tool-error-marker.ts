/**
 * The canonical (OpenAI-shaped) `tool` message has no error flag, so an
 * Anthropic `tool_result` with `is_error: true` is carried as text that
 * starts with this marker (#1152). Without it the model never learns its call
 * failed and retries the same call blind. A canonical → Anthropic hop turns
 * the marker back into `is_error`, so that wire is unchanged.
 */
export const TOOL_ERROR_MARKER = "[tool error]";

/** Mark a tool result's text as a failed call. */
export const markToolError = (text: string): string =>
  `${TOOL_ERROR_MARKER} ${text}`;

/** The text without the marker, or null when the result is not an error. */
export const unmarkToolError = (text: string): string | null => {
  if (!text.startsWith(TOOL_ERROR_MARKER)) return null;
  const rest = text.slice(TOOL_ERROR_MARKER.length);
  return rest.startsWith(" ") ? rest.slice(1) : rest;
};
