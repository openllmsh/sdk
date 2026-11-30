import type { TToolHitKind, TToolWire } from "@openllmsh/sdk/protocol";

import { decodeToolKinds } from "./decode";
import type { TToolKindDecoding, TToolKindHit } from "./types";

/**
 * Remove tool kinds from a RAW request body (issue #1120, T6).
 *
 * Works on the body as the client sent it, never on a parsed form, so a kind
 * is gone before anything canonicalises it into an unexecutable function.
 * Removes the kind's entry from `tools[]`, from `tool_addition` /
 * `additional_tools` blocks inside messages, from `mcp_servers`, and
 * `web_search_options`; then a forced `tool_choice` that named a removed tool.
 * Everything else is left as sent. A kind outside those shapes (a stored
 * response id, a file reference) is NOT strippable: it is reported by
 * `strippableToolKinds` as such and left in place.
 */

type TSegment = string | number;

const segmentsOf = (path: string): TSegment[] =>
  [...path.matchAll(/([A-Za-z_][\w]*)|\[(\d+)\]/g)].map((match) =>
    match[2] !== undefined ? Number(match[2]) : (match[1] as string),
  );

/** The array entry a hit removes, or null when the hit has no removable root. */
const removalOf = (
  hit: TToolKindHit,
): { readonly parent: TSegment[]; readonly index: number } | null => {
  const segments = segmentsOf(hit.path);
  for (let i = 0; i < segments.length - 1; i += 1) {
    const name = segments[i];
    const index = segments[i + 1];
    if (
      (name === "tools" || name === "mcp_servers") &&
      typeof index === "number"
    ) {
      return { parent: segments.slice(0, i + 1), index };
    }
  }
  return null;
};

const isTopLevelOption = (hit: TToolKindHit): boolean =>
  hit.path === "web_search_options";

const isStrippableHit = (hit: TToolKindHit): boolean =>
  isTopLevelOption(hit) || removalOf(hit) !== null;

/**
 * The hits a ROUTE'S capability is judged on. A tool entry with no `type` at
 * all is shapeless, not a vendor tool: the decoders fail it closed for ACCESS,
 * but no route "runs" it, so it is never a capability question and always
 * passes through as the caller sent it.
 */
export const capabilityHitsOf = (
  decoding: TToolKindDecoding,
): ReadonlyArray<TToolKindHit> =>
  decoding.hits.filter((hit) => !(hit.kind === "unknown" && hit.type === null));

/** Distinct kinds of {@link capabilityHitsOf}, first-seen order. */
export const capabilityKindsOf = (
  decoding: TToolKindDecoding,
): ReadonlyArray<TToolHitKind> => [
  ...new Set(capabilityHitsOf(decoding).map((hit) => hit.kind)),
];

/**
 * The kinds whose every hit sits in a removable place. An unsupported kind
 * outside this list is served unchanged rather than stripped.
 */
export const strippableToolKinds = (
  decoding: TToolKindDecoding,
): ReadonlyArray<TToolHitKind> => {
  const hits = capabilityHitsOf(decoding);
  const kinds = new Set<TToolHitKind>(hits.map((hit) => hit.kind));
  return [...kinds].filter((kind) =>
    hits.every((hit) => hit.kind !== kind || isStrippableHit(hit)),
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const walkTo = (root: unknown, path: ReadonlyArray<TSegment>): unknown =>
  path.reduce<unknown>((node, segment) => {
    if (typeof segment === "number") {
      return Array.isArray(node) ? node[segment] : undefined;
    }
    return isRecord(node) ? node[segment] : undefined;
  }, root);

const nameOf = (tool: unknown): string | null =>
  isRecord(tool) && typeof tool.name === "string" ? tool.name : null;

const typeOf = (tool: unknown): string | null =>
  isRecord(tool) && typeof tool.type === "string" ? tool.type : null;

/** True when `choice` forces one of the removed tools (by name or type). */
const forcesRemoved = (
  choice: unknown,
  removed: ReadonlyArray<unknown>,
): boolean => {
  if (!isRecord(choice)) return false;
  const names = new Set(removed.flatMap((tool) => nameOf(tool) ?? []));
  const types = new Set(removed.flatMap((tool) => typeOf(tool) ?? []));
  const chosenName =
    typeof choice.name === "string"
      ? choice.name
      : isRecord(choice.function) && typeof choice.function.name === "string"
        ? choice.function.name
        : null;
  if (chosenName !== null && names.has(chosenName)) return true;
  return (
    typeof choice.type === "string" &&
    choice.type !== "function" &&
    choice.type !== "tool" &&
    choice.type !== "any" &&
    choice.type !== "auto" &&
    types.has(choice.type)
  );
};

export type TStripResult = {
  /** The body without the stripped kinds; the SAME object when none matched. */
  readonly body: unknown;
  /** Distinct kinds actually removed. */
  readonly stripped: ReadonlyArray<TToolHitKind>;
};

export const stripToolKinds = (
  wire: TToolWire,
  rawBody: unknown,
  kinds: ReadonlyArray<TToolHitKind>,
): TStripResult => {
  const decoding = decodeToolKinds(wire, rawBody);
  const hits = capabilityHitsOf(decoding).filter(
    (hit) => kinds.includes(hit.kind) && isStrippableHit(hit),
  );
  if (hits.length === 0 || !isRecord(rawBody)) {
    return { body: rawBody, stripped: [] };
  }
  const body = structuredClone(rawBody) as Record<string, unknown>;
  const removedTools: unknown[] = [];
  // Highest index first, so earlier removals never shift a later one.
  const removals = hits
    .flatMap((hit) => {
      const removal = removalOf(hit);
      return removal === null ? [] : [{ hit, ...removal }];
    })
    .sort((a, b) => b.index - a.index);
  const done = new Set<string>();
  for (const { parent, index } of removals) {
    const key = `${parent.join(".")}#${index}`;
    if (done.has(key)) continue;
    done.add(key);
    const array = walkTo(body, parent);
    if (!Array.isArray(array)) continue;
    const [removed] = array.splice(index, 1);
    removedTools.push(removed);
  }
  for (const hit of hits) {
    if (isTopLevelOption(hit)) delete body[hit.path];
  }
  for (const key of ["tools", "mcp_servers"] as const) {
    if (Array.isArray(body[key]) && body[key].length === 0) delete body[key];
  }
  if (
    body.tool_choice !== undefined &&
    (body.tools === undefined || forcesRemoved(body.tool_choice, removedTools))
  ) {
    delete body.tool_choice;
  }
  const stripped = [...new Set(hits.map((hit) => hit.kind))];
  return { body, stripped };
};

/**
 * Normalise `store` on a RAW request body (issue #1120, T14): a `store: true`
 * the hop may not honour is rewritten to `store: false`, never refused. Only
 * a literal `true` is touched; every other field, and a body without it, is
 * returned as is (same object), so a byte-verbatim route stays verbatim.
 */
export const forceStoreOff = (
  rawBody: unknown,
): { readonly body: unknown; readonly rewritten: boolean } => {
  if (
    rawBody === null ||
    typeof rawBody !== "object" ||
    Array.isArray(rawBody) ||
    (rawBody as { store?: unknown }).store !== true
  ) {
    return { body: rawBody, rewritten: false };
  }
  return {
    body: { ...(rawBody as Record<string, unknown>), store: false },
    rewritten: true,
  };
};
