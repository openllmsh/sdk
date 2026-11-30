import type { TToolKind, TToolScope } from "@openllmsh/sdk/protocol";

/** A kind that can be a hit: every catalog kind except the caller class. */
export type TToolHitKind = Exclude<TToolKind, "client_tool"> | "unknown";

/** One tool, field or block in the raw body that maps to a kind. */
export type TToolKindHit = {
  readonly kind: TToolHitKind;
  /** `unknown` is always `account` (fail closed). */
  readonly scope: Exclude<TToolScope, "caller">;
  /** Where in the raw body, e.g. `tools[3]` or `messages[1].content[0]`. */
  readonly path: string;
  /** The tool's `type` when it has one. */
  readonly type: string | null;
};

/** A tool the caller defines or runs itself; never judged. */
export type TCallerOwnedTool = {
  readonly path: string;
  readonly type: string | null;
  readonly name: string | null;
};

export type TToolKindDecoding = {
  readonly hits: readonly TToolKindHit[];
  readonly callerOwned: readonly TCallerOwnedTool[];
  /** Distinct recognised kinds in `hits` (never `unknown`). */
  readonly kinds: readonly TToolKind[];
  /** Any hit is account scope, including `unknown`. */
  readonly needsAccount: boolean;
  /** `store: true` was sent. Not a kind, never sets `needsAccount`. */
  readonly wantsStore: boolean;
};
