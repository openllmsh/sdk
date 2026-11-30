import type { TToolKind, TToolWire } from "@openllmsh/sdk/protocol";
import { TOOL_KINDS, toolKindOfType } from "@openllmsh/sdk/protocol";

import type {
  TCallerOwnedTool,
  TToolHitKind,
  TToolKindDecoding,
  TToolKindHit,
} from "./types";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const asArray = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

export const asString = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

export const nonEmptyString = (value: unknown): boolean =>
  typeof value === "string" && value.length > 0;

/** Accumulates hits while a decoder walks the raw body. */
export type TToolKindCollector = {
  /** Record a recognised kind at `path`. */
  readonly hit: (
    kind: Exclude<TToolHitKind, "unknown">,
    path: string,
    type: string | null,
  ) => void;
  /** Record a typed tool outside every family and shape (fail closed). */
  readonly unknown: (path: string, type: string | null) => void;
  readonly callerOwned: (
    path: string,
    type: string | null,
    name: string | null,
  ) => void;
  /**
   * Classify a tool entry by its `type` on `wire`: a catalog family, a
   * caller-owned family, or unknown. Returns the kind it resolved to.
   */
  readonly classifyTyped: (
    wire: TToolWire,
    tool: Readonly<Record<string, unknown>>,
    path: string,
    type: string,
  ) => TToolKind | null;
  readonly finish: (wantsStore: boolean) => TToolKindDecoding;
};

export const createToolKindCollector = (): TToolKindCollector => {
  const hits: TToolKindHit[] = [];
  const callerOwned: TCallerOwnedTool[] = [];

  const hit: TToolKindCollector["hit"] = (kind, path, type) => {
    const scope = TOOL_KINDS[kind].scope;
    hits.push({
      kind,
      scope: scope === "public" ? "public" : "account",
      path,
      type,
    });
  };

  const caller: TToolKindCollector["callerOwned"] = (path, type, name) => {
    callerOwned.push({ path, type, name });
  };

  return {
    hit,
    unknown: (path, type) => {
      hits.push({ kind: "unknown", scope: "account", path, type });
    },
    callerOwned: caller,
    classifyTyped: (wire, tool, path, type) => {
      const kind = toolKindOfType(wire, type);
      if (kind === null) {
        hits.push({ kind: "unknown", scope: "account", path, type });
        return null;
      }
      if (kind === "client_tool") {
        caller(path, type, asString(tool.name));
        return kind;
      }
      hit(kind, path, type);
      return kind;
    },
    finish: (wantsStore) => {
      const kinds: TToolKind[] = [];
      for (const entry of hits) {
        if (entry.kind !== "unknown" && !kinds.includes(entry.kind)) {
          kinds.push(entry.kind);
        }
      }
      return {
        hits,
        callerOwned,
        kinds,
        needsAccount: hits.some((entry) => entry.scope === "account"),
        wantsStore,
      };
    },
  };
};
