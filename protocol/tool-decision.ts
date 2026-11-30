/**
 * The per-hop tool decision (issue #1120, "Verdicts and the walker decision").
 *
 * Pure and provider-blind: it takes a route's capability verdict, who chose
 * the route and whether a later hop maps a kind, and answers one of three
 * things. Capability never errors:
 *
 *   serve    run the hop, stripping `strip` from the request first;
 *   decline  skip the hop undialled, because a later hop maps the kind;
 *   refuse   an explicit selection cannot run a declared kind (access is
 *            separate and refused before routing).
 *
 * A default route declines to a later hop that maps the kind, else strips the
 * kind and serves. An explicit route refuses (`tool_unsupported`), records it
 * and lets the walk continue; it surfaces only if nothing serves.
 */
import type { TToolCapability, TToolHitKind } from "./tool-capability";

export type THopToolDecision =
  | { readonly action: "serve"; readonly strip: ReadonlyArray<TToolHitKind> }
  | { readonly action: "decline"; readonly kinds: ReadonlyArray<TToolHitKind> }
  | { readonly action: "refuse"; readonly kinds: ReadonlyArray<TToolHitKind> };

export type TDecideHopToolsInput = {
  readonly capability: TToolCapability;
  /** `explicit`: a configured selection. `default`: registry / caller policy. */
  readonly origin: "explicit" | "default";
  /** True when a hop LATER in the plan may map the kind (an API-key or team
   *  hop the walker cannot inspect counts as "may map"). */
  readonly laterHopMaps: (kind: TToolHitKind) => boolean;
  /** The come-back dial: no later hop is consulted, the kind is stripped. */
  readonly comeBack?: boolean;
  /** The kinds the request can actually have removed (a tool entry, a server
   *  list). An unsupported kind outside it is served unchanged, never
   *  stripped, so a request that works today keeps working. */
  readonly strippable: ReadonlyArray<TToolHitKind>;
};

export const decideHopTools = (
  input: TDecideHopToolsInput,
): THopToolDecision => {
  const { capability } = input;
  const ignored = capability.ignored.filter((kind) =>
    input.strippable.includes(kind),
  );
  if (capability.unsupported.length === 0) {
    return { action: "serve", strip: ignored };
  }
  if (input.origin === "explicit") {
    return { action: "refuse", kinds: capability.unsupported };
  }
  if (
    input.comeBack !== true &&
    capability.unsupported.some((kind) => input.laterHopMaps(kind))
  ) {
    return { action: "decline", kinds: capability.unsupported };
  }
  return {
    action: "serve",
    strip: [
      ...ignored,
      ...capability.unsupported.filter((kind) =>
        input.strippable.includes(kind),
      ),
    ],
  };
};
