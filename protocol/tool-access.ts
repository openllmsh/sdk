import type { TPermission } from "./access";
import type { TToolScope } from "./tool-kinds";

/**
 * Tool access: WHO may use a tool scope (issue #1120, "Access").
 *
 * Pure and provider-free. The catalog (`tool-kinds.ts`) says what a kind
 * is, a route's variant capability says how it runs; this module only
 * answers "may this arrival use this scope?".
 *
 * The arrival is decided by the transport, never by a header a caller can
 * set: a team hop (the HMAC-signed team grant) is `"team"`, everything the
 * requester's own key reaches is `"owner"`. A team arrival is public only,
 * whatever the requester's key holds.
 */

/** The scopes a decoded tool can have (the caller class is never judged). */
export type TJudgedToolScope = Exclude<TToolScope, "caller">;

export type TToolArrival = "owner" | "team";

/** The part of a key (or session) policy access reads. */
export type TToolAccessKey = {
  readonly permissions: ReadonlyArray<TPermission>;
};

/**
 * The scopes an arrival may use. Team → public. Owner → public, plus account
 * iff the key's policy holds `provider_account.use`. A missing key (no valid
 * claim) is public only.
 */
export const allowedScopes = (
  arrival: TToolArrival,
  key: TToolAccessKey | null,
): ReadonlyArray<TJudgedToolScope> => {
  if (arrival === "team") return ["public"];
  if (key?.permissions.includes("provider_account.use") === true) {
    return ["public", "account"];
  }
  return ["public"];
};

/** The slice of a tool decoding access needs (structural: no wire import). */
export type TToolAccessSubject = {
  readonly hits: ReadonlyArray<{
    readonly kind: string;
    readonly scope: TJudgedToolScope;
  }>;
};

export type TToolAccessVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** Distinct refused kinds in first-seen order (`unknown` included). */
      readonly kinds: ReadonlyArray<string>;
    };

/** Refuse every hit whose scope is not in `scopes`. */
export const checkToolAccess = (
  subject: TToolAccessSubject,
  scopes: ReadonlyArray<TJudgedToolScope>,
): TToolAccessVerdict => {
  const refused: string[] = [];
  for (const hit of subject.hits) {
    if (!scopes.includes(hit.scope) && !refused.includes(hit.kind)) {
      refused.push(hit.kind);
    }
  }
  return refused.length === 0 ? { ok: true } : { ok: false, kinds: refused };
};

/**
 * Observe, then enforce. While false, a refusal is only reported (cloud:
 * `tool_access_refused` analytics event; daemon: a `tool-access` diagnostics
 * line) and the request is served as today. A compile-time constant shared by
 * cloud and daemon, never an env var or a bootstrap field: a missing field on
 * a security decision would have to refuse anyway.
 */
export const TOOL_ACCESS_ENFORCED: boolean = false;

/**
 * API-key providers whose upstream keeps a stored response (OpenAI, 30 days):
 * the only hops that can honour `store: true`. xAI also stores, but its
 * Responses route is the `grok` subscription (daemon-served, never an API
 * key), so it is not listed. Data, not a branch:
 * every other hop (a subscription route, a local server, Anthropic, a custom
 * endpoint) never stores, whatever the caller sent.
 */
export const STORING_API_KEY_PROVIDERS: Readonly<
  Record<string, { readonly why: string; readonly evidence: string }>
> = {
  openai: {
    why: "OpenAI keeps a stored response for 30 days when `store` is true.",
    evidence: "https://platform.openai.com/docs/api-reference/responses/create",
  },
};

/** Can this provider's upstream keep a stored response at all? */
export const providerCanStore = (provider: string): boolean =>
  Object.hasOwn(STORING_API_KEY_PROVIDERS, provider);

/**
 * May this hop keep a stored response? Only a hop that can store, for an
 * owner arrival whose key holds `provider_account.use`. Everything else
 * (a team hop, a key without the permission, a missing claim) has `store`
 * normalised to false: new keys that send `store: true` keep working.
 */
export const hopMayStore = (params: {
  readonly provider: string;
  readonly arrival: TToolArrival;
  readonly key: TToolAccessKey | null;
}): boolean =>
  providerCanStore(params.provider) &&
  allowedScopes(params.arrival, params.key).includes("account");

/** Access refused: the key (or the team arrival) may not use the scope. */
export const TOOL_NOT_ALLOWED_CODE = "tool_not_allowed";
export const TOOL_NOT_ALLOWED_STATUS = 403;
/** The route cannot run a declared kind (from `unsupported_execution_shape`). */
export const TOOL_UNSUPPORTED_CODE = "tool_unsupported";

export type TToolErrorCode =
  | typeof TOOL_NOT_ALLOWED_CODE
  | typeof TOOL_UNSUPPORTED_CODE;
