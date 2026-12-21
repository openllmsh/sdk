import type { TOAuthProviderSlug } from "./local-provider";
import {
  isLocalKeyProviderSlug,
  isLocalServerSlug,
  isOAuthProviderSlug,
} from "./local-provider";
import type { TModelProviderType } from "./models";

/** Catalog tagging only — execution still uses registry `authKind`. */
export const isSubscriptionProviderSlug = (
  provider: string,
): provider is TOAuthProviderSlug => isOAuthProviderSlug(provider);

/** Catalog tagging only — execution still uses registry `authKind`. */
export const catalogProviderType = (provider: string): TModelProviderType => {
  if (isLocalServerSlug(provider)) return "local";
  // local_key plans are subscriptions too: $0 per token, savings vs list.
  if (isSubscriptionProviderSlug(provider) || isLocalKeyProviderSlug(provider))
    return "subscription";
  return "api_key";
};
