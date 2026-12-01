import type { TToolHitKind, TToolWire } from "@openllmsh/sdk/protocol";

import { isRecord } from "./collector";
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

/**
 * A reference INSIDE a tool entry (`tools[0].container`, `.container.id`,
 * `.container.file_ids`): stripping it removes that one field, never the whole
 * `code_interpreter` entry the reference sits on. Null for anything else.
 */
const fieldRemovalOf = (hit: TToolKindHit): TSegment[] | null => {
  if (hit.kind !== "container_ref" && hit.kind !== "file_ref") return null;
  const root = removalOf(hit);
  if (root === null) return null;
  const segments = segmentsOf(hit.path);
  const field = segments.slice(root.parent.length + 1);
  return field.length > 0 ? [...root.parent, root.index, ...field] : null;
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

/** A tool type without its `_preview` / date suffix: its family. */
const familyOf = (type: string): string =>
  type.replace(/(?:_preview)?(?:_\d{8}|_\d{4}_\d{2}_\d{2})?$/, "");

const labelOf = (tool: unknown): string | null =>
  isRecord(tool) && typeof tool.server_label === "string"
    ? tool.server_label
    : null;

/**
 * True when the chosen tool entry names one of the REMOVED tools: by name when
 * both carry one, else by type family (so `web_search_preview` matches a
 * removed `web_search_20250305`) and, for a server-labelled tool (MCP), by
 * label. A choice of a tool that stays is never dropped.
 */
const entryNamesRemoved = (
  entry: unknown,
  removed: ReadonlyArray<unknown>,
): boolean => {
  if (!isRecord(entry)) return false;
  const chosenName =
    typeof entry.name === "string"
      ? entry.name
      : isRecord(entry.function) && typeof entry.function.name === "string"
        ? entry.function.name
        : null;
  const chosenType = typeof entry.type === "string" ? entry.type : null;
  const hosted =
    chosenType !== null &&
    chosenType !== "function" &&
    chosenType !== "tool" &&
    chosenType !== "any" &&
    chosenType !== "auto" &&
    chosenType !== "allowed_tools";
  const chosenLabel = labelOf(entry);
  return removed.some((tool) => {
    const removedName = nameOf(tool);
    if (chosenName !== null && removedName !== null) {
      return chosenName === removedName;
    }
    if (!hosted) return false;
    const removedType = typeOf(tool);
    if (
      removedType === null ||
      familyOf(chosenType) !== familyOf(removedType)
    ) {
      return false;
    }
    const removedLabel = labelOf(tool);
    return (
      chosenLabel === null ||
      removedLabel === null ||
      chosenLabel === removedLabel
    );
  });
};

/**
 * The `tool_choice` after the removal: `undefined` when it forced a removed
 * tool (by name, or by type FAMILY so `web_search_preview` matches a removed
 * `web_search_20250305`), the list with the removed entries filtered out for an
 * `allowed_tools` choice (undefined when none is left), else the choice as is.
 */
const choiceAfterRemoval = (
  choice: unknown,
  removed: ReadonlyArray<unknown>,
): unknown => {
  if (!isRecord(choice)) return choice;
  if (choice.type === "allowed_tools") {
    // Responses: `tools` on the choice; Chat: nested under `allowed_tools`.
    const holder = isRecord(choice.allowed_tools)
      ? choice.allowed_tools
      : choice;
    const listed = Array.isArray(holder.tools) ? holder.tools : [];
    const kept = listed.filter((entry) => !entryNamesRemoved(entry, removed));
    if (kept.length === listed.length) return choice;
    if (kept.length === 0) return undefined;
    const next = { ...holder, tools: kept };
    return holder === choice ? next : { ...choice, allowed_tools: next };
  }
  return entryNamesRemoved(choice, removed) ? undefined : choice;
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
  // Field removals address ORIGINAL indices, so they run before any splice
  // shifts the array under them.
  for (const hit of hits) {
    const field = fieldRemovalOf(hit);
    if (field === null) continue;
    const owner = walkTo(body, field.slice(0, -1));
    const key = field[field.length - 1];
    if (isRecord(owner) && typeof key === "string") delete owner[key];
  }
  // Highest index first, so earlier removals never shift a later one.
  const removals = hits
    .filter((hit) => fieldRemovalOf(hit) === null)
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
  const hadTools = body.tools !== undefined;
  for (const key of ["tools", "mcp_servers"] as const) {
    if (Array.isArray(body[key]) && body[key].length === 0) delete body[key];
  }
  if (body.tool_choice !== undefined) {
    // A choice can also point into `additional_tools` / `tool_addition`, so it
    // is judged against what was removed; it is dropped outright only when this
    // strip emptied the `tools` array it would have chosen from.
    const next =
      hadTools && body.tools === undefined
        ? undefined
        : choiceAfterRemoval(body.tool_choice, removedTools);
    if (next === undefined) delete body.tool_choice;
    else body.tool_choice = next;
  }
  const stripped = [...new Set(hits.map((hit) => hit.kind))];
  return { body, stripped };
};

/**
 * Normalise `store` on a RAW request body (issue #1120, T14): a `store: true`
 * the hop may not honour is never refused. A hop whose provider can store gets
 * an explicit `store: false`; every other hop gets the field OMITTED
 * (`omit: true`), so an OpenAI-compatible backend that rejects unknown fields
 * is not newly sent `store`. A literal `true` is rewritten, and an explicit `false` is omitted for a hop that cannot store; every other
 * field, and a body without it, is returned as is (same object), so a
 * byte-verbatim route stays verbatim.
 */
export const forceStoreOff = (
  rawBody: unknown,
  options: { readonly omit: boolean } = { omit: false },
): { readonly body: unknown; readonly rewritten: boolean } => {
  if (
    rawBody === null ||
    typeof rawBody !== "object" ||
    Array.isArray(rawBody) ||
    (rawBody as { store?: unknown }).store !== true
  ) {
    // An explicit `store: false` stays for a hop that can store (the upstream
    // default would store) and is omitted for one that cannot.
    if (
      options.omit &&
      rawBody !== null &&
      typeof rawBody === "object" &&
      !Array.isArray(rawBody) &&
      (rawBody as { store?: unknown }).store === false
    ) {
      const { store: _store, ...rest } = rawBody as Record<string, unknown>;
      return { body: rest, rewritten: true };
    }
    return { body: rawBody, rewritten: false };
  }
  if (options.omit) {
    const { store: _store, ...rest } = rawBody as Record<string, unknown>;
    return { body: rest, rewritten: true };
  }
  return {
    body: { ...(rawBody as Record<string, unknown>), store: false },
    rewritten: true,
  };
};
