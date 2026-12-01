/**
 * Re-export the native-API tool dispatcher for hosts that only need CallTool
 * handling without constructing a full MCP server.
 */

export {
  MODELS_TOOL_NAME,
  prioritizeSubscriptionModels,
} from "./tools/model-priority";
export {
  handleOpenllmTool,
  inputSchemaFor,
  isFreeTierOnlyTool,
  isMcpListedTool,
  isMediaOptionalModelTool,
  isOpenllmTool,
  LOCAL_TRANSCRIPTION_TIMEOUT_MS,
  MAX_TRANSCRIPTION_BYTES,
  openllmAdminToolDefs,
  openllmToolDefs,
  openllmToolDefsAll,
  TRANSCRIPTION_TIMEOUT_MS,
  TRANSCRIPTION_TOOL_NAME,
  toolNameFor,
  uploadTranscription,
} from "./tools/openllm";
