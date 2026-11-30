/**
 * Variant capability for declared tool kinds (issue #1120, "Variant
 * capability" axis). Pure and provider-blind: it reads an adapter's `kinds`
 * data and the catalog, never a provider or variant name, and never access.
 *
 * `toolCapabilityOf` answers "which of these kinds can this variant run?":
 *   - `served`      the variant's `kinds` map has it (or it is a passthrough
 *                   variant, which forwards the body byte-verbatim);
 *   - `ignored`     a catalog override strips it on every route (the image
 *                   override): never a reason to decline;
 *   - `unsupported` neither; the walker declines to a later hop that maps it,
 *                   else strips it and reports.
 */
import type { TToolKind, TToolWire } from "./tool-kinds";
import { TOOL_KINDS } from "./tool-kinds";
import type { TVariantToolKinds } from "./variant-adapter";

/** A kind a request can hit: every catalog kind except the caller class. */
export type TToolHitKind = Exclude<TToolKind, "client_tool"> | "unknown";

export type TToolCapability = {
  readonly served: ReadonlyArray<TToolHitKind>;
  readonly ignored: ReadonlyArray<TToolHitKind>;
  readonly unsupported: ReadonlyArray<TToolHitKind>;
};

/** The slice of an adapter capability reads. */
export type TCapabilitySource = {
  readonly kinds: TVariantToolKinds;
  readonly passthrough?: true;
};

/** True when the catalog strips this kind on every route (an override). */
export const isOverrideStrippedKind = (kind: TToolHitKind): boolean =>
  kind !== "unknown" &&
  (TOOL_KINDS[kind] as { readonly override?: { readonly action: string } })
    .override?.action === "strip";

/** True when `kinds` serves `kind` from the request `wire` (an entry with no
 *  `wires` serves every wire; one with `wires` needs the wire given). */
export const servesToolKind = (
  kinds: TVariantToolKinds,
  kind: TToolKind | "unknown",
  wire?: TToolWire,
): boolean => {
  if (kind === "unknown" || !(kind in kinds)) return false;
  const wires = kinds[kind]?.wires;
  return wires === undefined || (wire !== undefined && wires.includes(wire));
};

const unique = (
  kinds: ReadonlyArray<TToolHitKind>,
): ReadonlyArray<TToolHitKind> => [...new Set(kinds)];

export const toolCapabilityOf = (
  source: TCapabilitySource,
  kinds: ReadonlyArray<TToolHitKind>,
  /** The request wire the kinds were decoded from. */
  wire?: TToolWire,
): TToolCapability => {
  const served: TToolHitKind[] = [];
  const ignored: TToolHitKind[] = [];
  const unsupported: TToolHitKind[] = [];
  for (const kind of unique(kinds)) {
    // An unknown tool type is outside the catalog: capability never strips or
    // declines it (access still fails it closed); it is served unchanged.
    if (kind === "unknown") served.push(kind);
    else if (isOverrideStrippedKind(kind)) ignored.push(kind);
    else if (source.passthrough === true) served.push(kind);
    else if (servesToolKind(source.kinds, kind, wire)) served.push(kind);
    else unsupported.push(kind);
  }
  return { served, ignored, unsupported };
};

/**
 * Combine the verdicts of the transports one hop may use (a native runtime
 * that can decline to a manual one): a kind is unsupported only when no
 * transport runs it.
 */
export const mergeToolCapabilities = (
  capabilities: ReadonlyArray<TToolCapability>,
): TToolCapability => {
  const served = unique(capabilities.flatMap((c) => c.served));
  const ignored = unique(capabilities.flatMap((c) => c.ignored));
  const unsupported = unique(capabilities.flatMap((c) => c.unsupported)).filter(
    (kind) => !served.includes(kind),
  );
  return { served, ignored, unsupported };
};
