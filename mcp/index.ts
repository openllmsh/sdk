/**
 * Public `@openllmsh/sdk/mcp` surface — transport-free MCP tools + server.
 */

export {
  handleOpenllmTool,
  inputSchemaFor,
  isFreeTierOnlyTool,
  isMcpListedTool,
  isMediaOptionalModelTool,
  isOpenllmTool,
  LOCAL_TRANSCRIPTION_TIMEOUT_MS,
  MAX_TRANSCRIPTION_BYTES,
  MODELS_TOOL_NAME,
  openllmAdminToolDefs,
  openllmToolDefs,
  openllmToolDefsAll,
  prioritizeSubscriptionModels,
  TRANSCRIPTION_TIMEOUT_MS,
  TRANSCRIPTION_TOOL_NAME,
  toolNameFor,
  uploadTranscription,
} from "./handle";
export type { THostUpstreams, THostUpstreamsOptions } from "./host-upstreams";
export {
  availableProviderUpstreams,
  beginHostUpstreams,
  fetchKeyPermissions,
} from "./host-upstreams";
export type {
  TBeginMarketplaceLoadOptions,
  TCreateMcpServerOptions,
  THostTool,
  TLaunchConnected,
  TMarketplaceLoad,
  TMcpGatewayConfig,
  TPermission,
} from "./server";
export {
  attachMarketplaceUpstreams,
  beginMarketplaceLoad,
  createMcpServer,
  filterLaunchServers,
  OPENLLM_MEMORY_BUILTIN_ID,
  OPENLLM_MEMORY_ENTRY_ID,
  parseKeyPermissions,
  syncUpstreams,
} from "./server";
export type {
  TConnectUpstreamOptions,
  TConnectUpstreamsOptions,
  TFetchMarketplaceLaunchParams,
  TMarketplaceLaunch,
  TMarketplaceLaunchServer,
  TMcpChannel,
  TUpstream,
  TUpstreamTool,
  TUpstreamToolEntriesOptions,
  TUpstreamToolEntry,
} from "./tools/marketplace";
export {
  CALL_TIMEOUT_MS,
  CONNECT_TIMEOUT_MS,
  connectUpstream,
  connectUpstreams,
  fetchMarketplaceLaunch,
  httpChannel,
  LAUNCH_TIMEOUT_MS,
  UPSTREAM_TOOL_SEPARATOR,
  upstreamToolEntries,
  upstreamToolName,
} from "./tools/marketplace";
export { handleMemoryTool, memoryToolDefs } from "./tools/memory";
export type {
  MatchedTeam,
  Memory,
  SaveOptions,
  SearchOptions,
  SearchResult,
  WhoamiResult,
} from "./tools/memory-client";
export { MemoryClient } from "./tools/memory-client";
export type { MemoryConfig, TProjectRef } from "./tools/memory-config";
export { COLLECTION_NAME } from "./tools/memory-config";
export type {
  TProviderToolsRefreshHandle,
  TProviderToolsUpstreamOptions,
} from "./tools/provider-tools";
export {
  createProviderToolsUpstreams,
  PROVIDER_TOOLS_REFRESH_MS,
  readProviderToolSse,
  startProviderToolsRefresh,
} from "./tools/provider-tools";
export type { TToolResult, TToolResultContent } from "./types";
export { toolResultText } from "./types";
