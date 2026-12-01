/**
 * The ONE place a host (the `openllm mcp` CLI server, the browser chat) learns
 * which upstreams it offers: the marketplace launch servers plus the provider
 * tools (`claude__*`, `codex__*`). Hosts differ only in how they dial
 * (`connect`) and when provider tools are allowed; the composition is shared,
 * so the two can no longer drift.
 */

import type { TPermission } from "@openllmsh/sdk/protocol";
import { allowedScopes } from "@openllmsh/sdk/protocol";
import type { TBeginMarketplaceLoadOptions, TMarketplaceLoad } from "./server";
import { beginMarketplaceLoad, parseKeyPermissions } from "./server";
import type { TUpstream } from "./tools/marketplace";
import { createProviderToolsUpstreams } from "./tools/provider-tools";

type TProviderToolsManager = ReturnType<typeof createProviderToolsUpstreams>;

export type THostUpstreamsOptions = TBeginMarketplaceLoadOptions & {
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Gateway base for provider-tool list/call (default `baseUrl`). */
  readonly providerToolsBase?: () => Promise<string> | string;
  /** The key's own permissions (`/api/user/tier`, {@link fetchKeyPermissions}).
   *  Provider tools need the `account` tool scope, which is `allowedScopes`'
   *  rule: the key holds `provider_account.use`. Unknown (undefined) offers
   *  none. */
  readonly permissions:
    | Promise<readonly TPermission[] | undefined>
    | readonly TPermission[]
    | undefined;
  /** Host policy on top of the permission (CLI: the `openllm` MCP group and
   *  tier). Default: allowed. */
  readonly providerToolsEnabled?: Promise<boolean> | boolean;
};

export type THostUpstreams = TMarketplaceLoad & {
  /** The provider-tools manager; undefined when not allowed. */
  readonly providerTools: Promise<TProviderToolsManager | undefined>;
  /** Marketplace upstreams plus provider-tool upstreams that list at least
   *  one tool after one listing. Lazy: only a host that reads it (the chat)
   *  pays for the listing; the CLI drives its own through the refresh loop.
   *  Every failure fails open to fewer tools. */
  readonly loadUpstreams: () => Promise<readonly TUpstream[]>;
};

/** The provider upstreams whose listing reported `ok` with at least one
 *  tool (`refresh` leaves anything else empty): no empty upstream is offered. */
export const availableProviderUpstreams = (
  manager: Pick<TProviderToolsManager, "upstreams">,
): readonly TUpstream[] =>
  manager.upstreams.filter((upstream) => upstream.tools.length > 0);

/** This key's permissions from `/api/user/tier`; undefined when unknown. */
export const fetchKeyPermissions = async (
  baseUrl: string,
  apiKey: string,
): Promise<readonly TPermission[] | undefined> => {
  try {
    const res = await fetch(new URL("/api/user/tier", baseUrl), {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return undefined;
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null
      ? parseKeyPermissions((body as { permissions?: unknown }).permissions)
      : undefined;
  } catch {
    return undefined;
  }
};

export const beginHostUpstreams = (
  options: THostUpstreamsOptions,
): THostUpstreams => {
  const load = beginMarketplaceLoad(
    { baseUrl: options.baseUrl, apiKey: options.apiKey },
    options,
  );
  const providerTools = Promise.all([
    options.permissions,
    options.providerToolsEnabled ?? true,
  ])
    .then(([permissions, enabled]): TProviderToolsManager | undefined =>
      enabled &&
      allowedScopes(
        "owner",
        permissions === undefined ? null : { permissions },
      ).includes("account")
        ? createProviderToolsUpstreams({
            base: options.providerToolsBase ?? (() => options.baseUrl),
            apiKey: options.apiKey,
          })
        : undefined,
    )
    .catch((): undefined => undefined);
  const loadUpstreams = (): Promise<readonly TUpstream[]> =>
    Promise.all([
      load.marketplacePromise.then(
        (connected) => connected.upstreams,
        (): readonly TUpstream[] => [],
      ),
      providerTools.then(async (manager): Promise<readonly TUpstream[]> => {
        if (manager === undefined) return [];
        await manager.refresh();
        return availableProviderUpstreams(manager);
      }),
    ]).then(([marketplace, provider]) => [...marketplace, ...provider]);
  return { ...load, providerTools, loadUpstreams };
};
