/**
 * Hosted tool descriptors (issue #1120 §3): the vendor-side tools-array entry
 * a served kind becomes on a handrolled Responses-wire body.
 *
 * Data only, keyed by catalog kind. A variant adapter names the kinds it
 * serves (and bundles, `brings`); this table is the one place the wire literal
 * of a kind lives, so the walker and the pipeline never spell one.
 */
import type { TToolKind } from "../../protocol/tool-kinds";

export type THostedToolDescriptor = Readonly<Record<string, unknown>>;

export const HOSTED_TOOL_DESCRIPTORS: Readonly<
  Partial<Record<TToolKind, THostedToolDescriptor>>
> = {
  web_search: { type: "web_search" },
  x_search: { type: "x_search" },
  code_execution_container: { type: "code_interpreter" },
};

const typeOf = (tool: unknown): string | null =>
  tool !== null &&
  typeof tool === "object" &&
  typeof (tool as { readonly type?: unknown }).type === "string"
    ? (tool as { readonly type: string }).type
    : null;

/**
 * Append the descriptor of each kind to a BUILT body's `tools`, skipping a
 * type the body already carries. A kind without a descriptor, or an empty
 * list, returns the body unchanged.
 */
export const withHostedToolDescriptors = (
  body: unknown,
  kinds: ReadonlyArray<TToolKind>,
): unknown => {
  if (body === null || typeof body !== "object") return body;
  const record = body as Record<string, unknown>;
  const tools = Array.isArray(record.tools) ? record.tools : [];
  const present = new Set(tools.flatMap((tool) => typeOf(tool) ?? []));
  const added = kinds.flatMap((kind) => {
    const descriptor = HOSTED_TOOL_DESCRIPTORS[kind];
    const type = descriptor === undefined ? null : typeOf(descriptor);
    if (descriptor === undefined || type === null || present.has(type)) {
      return [];
    }
    present.add(type);
    return [descriptor];
  });
  return added.length === 0 ? body : { ...record, tools: [...tools, ...added] };
};

/** The descriptors of `kinds`, in order; a kind without one contributes none. */
export const hostedToolDescriptorsOf = (
  kinds: ReadonlyArray<TToolKind>,
): ReadonlyArray<THostedToolDescriptor> =>
  kinds.flatMap((kind) => {
    const descriptor = HOSTED_TOOL_DESCRIPTORS[kind];
    return descriptor === undefined ? [] : [descriptor];
  });
