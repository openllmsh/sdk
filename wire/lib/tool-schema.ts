/**
 * Recursively remove JSON-Schema keywords a provider rejects from a tool
 * parameter schema (xAI 400s on `minContains`/`maxContains` — its partner
 * client strips exactly these before every request; see
 * docs/audit/2026-07-14-grok-upstream-wire-openclaw-comparison.md §F7).
 *
 * Values under name-map containers (`properties` / `patternProperties` /
 * `$defs` / `definitions`) are themselves schemas, but their KEYS are
 * user-chosen property/definition names — a property named `minContains`
 * must survive — so those maps are descended value-by-value without key
 * filtering. Everything else inside a parameters schema is schema-shaped
 * and is filtered + descended.
 */

const NAME_MAP_CONTAINERS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
]);

export const stripSchemaKeywords = (
  schema: unknown,
  keywords: ReadonlyArray<string>,
): unknown => {
  if (schema === null || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) {
    return schema.map((entry) => stripSchemaKeywords(entry, keywords));
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (keywords.includes(key)) continue;
    if (
      NAME_MAP_CONTAINERS.has(key) &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, sub]) => [
          name,
          stripSchemaKeywords(sub, keywords),
        ]),
      );
      continue;
    }
    out[key] = stripSchemaKeywords(value, keywords);
  }
  return out;
};

/**
 * Rewrite a tool `parameters` schema so every LOCAL definitions `$ref` points at
 * `#/$defs/…`, the only base Kimi/Moonshot's endpoint accepts (it 400s otherwise:
 * "not a valid moonshot flavored json schema … references must start with
 * #/$defs/"; see docs/proposals/kimi-tool-schema-ref-normalization.md).
 *
 * Three normalizations, all semantics-preserving:
 *   1. `$ref` string values `#/definitions/<name>` → `#/$defs/<name>`
 *      (already-`#/$defs/…` and EXTERNAL refs — `http…` — are left untouched;
 *      rewriting those would change meaning).
 *   2. A `definitions` map is merged into `$defs`. On a name collision
 *      (`definitions.Foo` AND `$defs.Foo` both present) the existing `$defs`
 *      entry is kept and the legacy one is re-homed under a fresh unique name,
 *      with only the `#/definitions/Foo` refs repointed there — so NEITHER
 *      schema is dropped.
 *   3. every OTHER local pointer (`#/properties/<x>`, `#`, …) is resolved
 *      against the document root and HOISTED into `$defs`, with the ref
 *      repointed there — see {@link isOtherLocalRef}. These are the common case
 *      in practice, not an edge: `zod-to-json-schema` emits sibling-dedup
 *      pointers, and Moonshot rejects them on the literal prefix.
 *
 * Recursion descends ONLY into schema-valued positions: name-map containers
 * (`properties`/`patternProperties`/`$defs`/`definitions` — values are schemas,
 * keys are user names) and everything else EXCEPT the instance/annotation
 * keywords (`const`/`default`/`examples`/`enum`), whose values are arbitrary
 * instance data and are copied verbatim (a `$ref`-looking string inside a
 * `const` must not be rewritten). `$ref` rewriting only ever touches a `$ref`
 * whose VALUE is a string.
 */
const DEFINITIONS_REF_PREFIX = "#/definitions/";

// Keywords whose VALUES are arbitrary instance/annotation data, not subschemas —
// never descended, so schema-shaped data inside them is preserved verbatim.
const INSTANCE_VALUE_KEYWORDS: ReadonlySet<string> = new Set([
  "const",
  "default",
  "examples",
  "enum",
]);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// JSON Pointer token escaping (RFC 6901): `~1`→`/`, `~0`→`~`. The definition
// NAME is one token; a `$ref` may address INTO it (`#/definitions/Foo/props/x`),
// so only the first token is the name — the rest is an untouched suffix.
const decodePointerToken = (t: string): string =>
  t.replace(/~1/g, "/").replace(/~0/g, "~");
const encodePointerToken = (t: string): string =>
  t.replace(/~/g, "~0").replace(/\//g, "~1");

const DEFS_REF_PREFIX = "#/$defs/";

/**
 * Every OTHER local `$ref` — a `#`-rooted pointer that is neither
 * `#/$defs/…` nor `#/definitions/…`. Moonshot rejects these too (the check is
 * on the literal prefix), and they are NOT exotic: `zod-to-json-schema` dedupes
 * identical sibling subschemas by pointer, so a tool taking `since` + `until` of
 * the same shape emits `until: {$ref: "#/properties/since"}` — the exact 400 we
 * were shipping ("At path 'properties.until.$ref': references must start with
 * #/$defs/"). `$ref: "#"` (whole-document recursion) lands here as well.
 *
 * Each distinct pointer is RESOLVED against the document root and the target
 * HOISTED into `$defs` under a derived name, with the ref repointed there.
 * Hoisting rather than inlining is uniformly correct: it handles a pointer to an
 * ANCESTOR (where inlining would not terminate) with no special case, and
 * several refs sharing one target collapse onto a single `$defs` entry.
 */
const isOtherLocalRef = (ref: string): boolean =>
  (ref === "#" || ref.startsWith("#/")) &&
  !ref.startsWith(DEFS_REF_PREFIX) &&
  !ref.startsWith(DEFINITIONS_REF_PREFIX);

/** Resolve a `#`-rooted JSON Pointer against the document root. `undefined`
 *  when any token is missing — an unresolvable pointer is a broken schema, and
 *  inventing a target would change meaning, so it is left verbatim. */
const resolveLocalPointer = (root: unknown, ref: string): unknown => {
  if (ref === "#") return root;
  let node: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const token = decodePointerToken(raw);
    if (Array.isArray(node)) {
      const i = Number(token);
      if (!Number.isInteger(i) || i < 0 || i >= node.length) return undefined;
      node = node[i];
      continue;
    }
    if (!isPlainObject(node) || !Object.hasOwn(node, token)) return undefined;
    node = node[token];
  }
  return node;
};

/** A `$defs` name derived from the pointer that produced it — readable in the
 *  wire payload (`#/properties/since` → `properties_since`, `#` → `root`) and
 *  deterministic, so the same schema always normalizes byte-identically. */
const defNameForPointer = (ref: string): string =>
  ref === "#"
    ? "root"
    : ref
        .slice(2)
        .split("/")
        .map(decodePointerToken)
        .join("_")
        .replace(/[^A-Za-z0-9_.-]/g, "_");

/** Rewrite one `$ref` string's legacy-definitions base to `#/$defs/`, honoring a
 *  per-name remap for collision-relocated definitions. Only the first pointer
 *  token (the definition name) is remapped; any deeper pointer suffix into that
 *  definition is preserved verbatim, and JSON-Pointer escaping is decoded for
 *  the remap lookup and re-encoded on output. A hoisted non-definitions pointer
 *  (see {@link isOtherLocalRef}) is repointed at its `$defs` name. */
const rewriteRef = (
  ref: string,
  remap: ReadonlyMap<string, string>,
  hoisted: ReadonlyMap<string, string> = new Map(),
): string => {
  const hoistedName = hoisted.get(ref);
  if (hoistedName !== undefined) {
    return `#/$defs/${encodePointerToken(hoistedName)}`;
  }
  if (!ref.startsWith(DEFINITIONS_REF_PREFIX)) return ref;
  const rest = ref.slice(DEFINITIONS_REF_PREFIX.length);
  const slash = rest.indexOf("/");
  const nameToken = slash === -1 ? rest : rest.slice(0, slash);
  const suffix = slash === -1 ? "" : rest.slice(slash); // includes leading "/"
  const name = decodePointerToken(nameToken);
  const target = remap.get(name) ?? name;
  return `#/$defs/${encodePointerToken(target)}${suffix}`;
};

// Transform ONE (key, value) of a schema object per the ref-normalization rules.
// The single source of truth shared by both `normalizeRefsInner` and
// `normalizeSchemaRefs` so they can't drift (the root function only additionally
// special-cases the `definitions`/`$defs` merge).
const normalizeKeyValue = (
  key: string,
  value: unknown,
  remap: ReadonlyMap<string, string>,
  hoisted: ReadonlyMap<string, string>,
): unknown => {
  if (key === "$ref" && typeof value === "string") {
    return rewriteRef(value, remap, hoisted);
  }
  // Instance/annotation data — copy verbatim, never descend.
  if (INSTANCE_VALUE_KEYWORDS.has(key)) return value;
  // Name-map container — keys are user names, values are schemas.
  if (NAME_MAP_CONTAINERS.has(key) && isPlainObject(value)) {
    return normalizeMap(value, remap, hoisted);
  }
  return normalizeRefsInner(value, remap, hoisted);
};

/**
 * Collect every distinct non-definitions local `$ref` in the document, walking
 * the SAME positions {@link normalizeKeyValue} descends — the two MUST agree, or
 * the normalizer rewrites a `$ref` this pass never planned a hoist for and the
 * vendor 400s on the leftover pointer.
 *
 * That means name-map containers are descended VALUE-BY-VALUE with no key
 * filtering, exactly as `normalizeMap` does: inside `properties` the keys are
 * user-chosen NAMES, so a property named `default` is a schema (descend it), not
 * annotation data (skip it) — and a property named `$ref` is a schema too, not a
 * reference. Instance/annotation keywords are only skipped in genuine KEYWORD
 * position, where a `$ref`-shaped string really is data.
 */
const collectOtherLocalRefs = (schema: unknown, out: Set<string>): void => {
  if (Array.isArray(schema)) {
    for (const entry of schema) collectOtherLocalRefs(entry, out);
    return;
  }
  if (!isPlainObject(schema)) return;
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$ref") {
      if (typeof value === "string" && isOtherLocalRef(value)) out.add(value);
      continue;
    }
    if (INSTANCE_VALUE_KEYWORDS.has(key)) continue;
    if (NAME_MAP_CONTAINERS.has(key) && isPlainObject(value)) {
      for (const sub of Object.values(value)) collectOtherLocalRefs(sub, out);
      continue;
    }
    collectOtherLocalRefs(value, out);
  }
};

// Normalize every value of a name-map container / definitions map. `fromEntries`
// DEFINES own data properties, so a user key literally named `__proto__` stays
// data and can't pollute the object's prototype (the `out[key] = …` assignment
// form would instead trip the `__proto__` setter).
const normalizeMap = (
  map: Record<string, unknown>,
  remap: ReadonlyMap<string, string>,
  hoisted: ReadonlyMap<string, string>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(map).map(([name, sub]) => [
      name,
      normalizeRefsInner(sub, remap, hoisted),
    ]),
  );

const normalizeRefsInner = (
  schema: unknown,
  remap: ReadonlyMap<string, string>,
  hoisted: ReadonlyMap<string, string> = new Map(),
): unknown => {
  if (!isPlainObject(schema)) {
    return Array.isArray(schema)
      ? schema.map((entry) => normalizeRefsInner(entry, remap, hoisted))
      : schema;
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      normalizeKeyValue(key, value, remap, hoisted),
    ]),
  );
};

export const normalizeSchemaRefs = (schema: unknown): unknown => {
  if (!isPlainObject(schema)) return normalizeRefsInner(schema, new Map());

  // Plan the `definitions` → `$defs` merge FIRST so ref rewriting can honor
  // collision relocations in a single pass. Only the ROOT `definitions`/`$defs`
  // participate (JSON-Schema resolves `#/definitions/*` / `#/$defs/*` from the
  // document root); nested maps are descended as ordinary schemas.
  const rootDefinitions = isPlainObject(schema.definitions)
    ? schema.definitions
    : null;
  const rootDefs = isPlainObject(schema.$defs) ? schema.$defs : null;
  const remap = new Map<string, string>();
  // `fromEntries` keeps a literal `__proto__` definition name as own data.
  const mergedEntries: Array<[string, unknown]> = Object.entries(
    rootDefs ?? {},
  );
  const taken = new Set(mergedEntries.map(([name]) => name));

  if (rootDefinitions !== null) {
    for (const [name, sub] of Object.entries(rootDefinitions)) {
      let target = name;
      if (taken.has(name)) {
        // Collision: keep the existing `$defs.<name>`, re-home the legacy one.
        let i = 2;
        while (taken.has(`${name}_${i}`)) i += 1;
        target = `${name}_${i}`;
        remap.set(name, target);
      }
      taken.add(target);
      // `sub` is normalized below (once the remap is complete).
      mergedEntries.push([target, sub]);
    }
  }

  // Plan the HOISTS second (names are uniquified against the merged `$defs`
  // above, so a hoist can never shadow a real definition). Resolution runs
  // against the ORIGINAL document — the pointers address it, not the output.
  const otherRefs = new Set<string>();
  collectOtherLocalRefs(schema, otherRefs);
  const hoisted = new Map<string, string>();
  const hoistEntries: Array<[string, unknown]> = [];
  // Sorted so the emitted `$defs` order is deterministic regardless of where in
  // the document each pointer was first seen.
  for (const ref of [...otherRefs].sort()) {
    const resolved = resolveLocalPointer(schema, ref);
    // Unresolvable pointer → leave the `$ref` verbatim. A broken schema is the
    // vendor's to reject; inventing a target would change meaning.
    if (resolved === undefined) continue;
    const base = defNameForPointer(ref);
    let name = base;
    let i = 2;
    while (taken.has(name)) {
      name = `${base}_${i}`;
      i += 1;
    }
    taken.add(name);
    hoisted.set(ref, name);
    hoistEntries.push([name, resolved]);
  }

  const hasDefs =
    rootDefinitions !== null || rootDefs !== null || hoistEntries.length > 0;
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => key !== "definitions" && key !== "$defs")
      .map(([key, value]) => [
        key,
        normalizeKeyValue(key, value, remap, hoisted),
      ]),
  );
  if (hasDefs) {
    // Hoisted targets are normalized with the same maps, so a pointer INTO an
    // ancestor (or `#` itself) resolves to a `$defs` entry instead of recursing.
    out.$defs = Object.fromEntries(
      [...mergedEntries, ...hoistEntries].map(([name, sub]) => [
        name,
        normalizeRefsInner(sub, remap, hoisted),
      ]),
    );
  }
  return out;
};

const isLocalRef = (ref: string): boolean =>
  ref === "#" || ref.startsWith("#/");

/** Resolve a local ref whose fragment may be percent-encoded (a URI fragment,
 *  e.g. `#/$defs/My%20Node`). An undecodable fragment resolves as written. */
const resolveLocalRef = (root: unknown, ref: string): unknown => {
  let pointer = ref;
  try {
    pointer = decodeURIComponent(ref);
  } catch {
    // Malformed escape: keep the literal spelling.
  }
  return resolveLocalPointer(root, pointer);
};

/** Upper bound on nodes produced while inlining one schema. Shared refs
 *  re-inline per use, so a deep `$defs` DAG can grow exponentially. */
const MAX_INLINED_NODES = 10_000;
const MAX_INLINED_LITERAL_BYTES = 1_000_000;
const INLINE_BUDGET_EXCEEDED = new Error("inline budget exceeded");

/** Each schema-position node, with instance data skipped and name maps
 *  descended value-by-value (as in {@link breakRecursiveSchemaRefs}). */
const forEachSchemaChild = (
  node: Record<string, unknown>,
  fn: (child: unknown) => void,
): void => {
  for (const [key, value] of Object.entries(node)) {
    if (INSTANCE_VALUE_KEYWORDS.has(key)) continue;
    if (NAME_MAP_CONTAINERS.has(key) && isPlainObject(value)) {
      for (const sub of Object.values(value)) fn(sub);
    } else {
      fn(value);
    }
  }
};

/** Traverse structural and reference edges once per node, without recursion. */
const hasLocalRefCycle = (schema: unknown): boolean => {
  const state = new Map<object, "open" | "done">();
  const targets = new Map<string, unknown>();
  const stack: Array<{ node: unknown; exit: boolean }> = [
    { node: schema, exit: false },
  ];
  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) break;
    const { node, exit } = item;
    if (!Array.isArray(node) && !isPlainObject(node)) continue;
    if (exit) {
      state.set(node, "done");
      continue;
    }
    const seen = state.get(node);
    if (seen === "open") return true;
    if (seen === "done") continue;
    state.set(node, "open");
    stack.push({ node, exit: true });
    const push = (child: unknown): void => {
      stack.push({ node: child, exit: false });
    };
    if (Array.isArray(node)) {
      for (const child of node) push(child);
    } else {
      forEachSchemaChild(node, push);
      const ref = node.$ref;
      if (typeof ref === "string" && isLocalRef(ref)) {
        if (!targets.has(ref)) targets.set(ref, resolveLocalRef(schema, ref));
        push(targets.get(ref));
      }
    }
  }
  return false;
};

/** Every resolvable local `$ref` → `{}` (its siblings kept). */
const cutAllLocalRefs = (schema: unknown): unknown => {
  const root: { value: unknown } = { value: undefined };
  const pending: Array<{
    value: unknown;
    parent: Record<string, unknown> | unknown[];
    key: string | number;
    names: boolean;
  }> = [{ value: schema, parent: root, key: "value", names: false }];
  while (pending.length > 0) {
    const item = pending.pop();
    if (item === undefined) break;
    const { value, parent, key, names } = item;
    const set = (v: unknown): void => {
      Reflect.set(parent, key, v);
    };
    if (!Array.isArray(value) && !isPlainObject(value)) {
      set(value);
      continue;
    }
    const out: Record<string, unknown> | unknown[] = Array.isArray(value)
      ? []
      : {};
    set(out);
    for (const [childKey, child] of Object.entries(value)) {
      if (
        !names &&
        childKey === "$ref" &&
        typeof child === "string" &&
        isLocalRef(child) &&
        resolveLocalRef(schema, child) !== undefined
      )
        continue;
      if (!names && INSTANCE_VALUE_KEYWORDS.has(childKey))
        Reflect.set(out, childKey, child);
      else
        pending.push({
          value: child,
          parent: out,
          key: childKey,
          names:
            !names && NAME_MAP_CONTAINERS.has(childKey) && isPlainObject(child),
        });
    }
  }
  return root.value;
};

/**
 * Make a tool `parameters` schema non-recursive for providers that reject
 * cycles (Muse: "Recursive JSON schemas are not currently supported", which
 * fails the whole turn). Every resolvable LOCAL `$ref` is inlined; a ref back
 * to a schema already being inlined on the current path becomes the
 * permissive `{}`, so the tool stays callable with a looser inner shape.
 *
 * {@link normalizeSchemaRefs} hoists instead and deliberately keeps cycles —
 * right for Kimi, wrong here. A schema with no cycle is returned UNCHANGED
 * (same object): non-recursive refs are accepted, and an untouched schema
 * keeps the request byte-stable. External and unresolvable refs stay verbatim.
 */
export const breakRecursiveSchemaRefs = (schema: unknown): unknown => {
  if (!hasLocalRefCycle(schema)) return schema;
  let budget = MAX_INLINED_NODES;
  let literalBudget = MAX_INLINED_LITERAL_BYTES;
  const chargeLiteral = (value: unknown): void => {
    const pending: unknown[] = [value];
    while (pending.length > 0) {
      const item = pending.pop();
      literalBudget -= typeof item === "string" ? item.length * 6 + 2 : 32;
      if (literalBudget < 0) throw INLINE_BUDGET_EXCEEDED;
      if (Array.isArray(item)) {
        for (const child of item) pending.push(child);
      } else if (isPlainObject(item)) {
        for (const [key, child] of Object.entries(item)) {
          literalBudget -= key.length * 6 + 2;
          pending.push(child);
        }
      }
    }
  };
  let cut = false;
  const visit = (node: unknown, path: ReadonlyArray<string>): unknown => {
    budget -= 1;
    if (budget < 0) throw INLINE_BUDGET_EXCEEDED;
    if (Array.isArray(node)) return node.map((entry) => visit(entry, path));
    if (!isPlainObject(node)) return node;
    const ref = node.$ref;
    if (typeof ref === "string" && isLocalRef(ref)) {
      const target = resolveLocalRef(schema, ref);
      if (target !== undefined) {
        const { $ref: _ref, ...siblings } = node;
        let inlined: unknown = {};
        if (path.includes(ref)) cut = true;
        else inlined = visit(target, [...path, ref]);
        if (Object.keys(siblings).length === 0) return inlined;
        // Keywords beside `$ref` apply TOGETHER with the target (2019-09+), so
        // combine rather than let a sibling `properties` replace the target's.
        const rewrittenSiblings = visit(siblings, path);
        const allOf = [inlined, rewrittenSiblings];
        return allOf.some(
          (part) => isPlainObject(part) && part.type === "object",
        )
          ? { type: "object", allOf }
          : { allOf };
      }
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (NAME_MAP_CONTAINERS.has(key) && isPlainObject(value)) {
        // Keys are user-chosen names; every value is a schema.
        out[key] = Object.fromEntries(
          Object.entries(value).map(([name, sub]) => [name, visit(sub, path)]),
        );
      } else {
        if (INSTANCE_VALUE_KEYWORDS.has(key)) {
          chargeLiteral(value);
          out[key] = value;
        } else out[key] = visit(value, path);
      }
    }
    return out;
  };
  let result: unknown;
  try {
    result = visit(schema, []);
  } catch (err) {
    if (err !== INLINE_BUDGET_EXCEEDED && !(err instanceof RangeError)) {
      throw err;
    }
    // A heavily shared or very deep definition graph would expand too far (or
    // overflow the stack): cut EVERY local ref instead. Linear, still
    // non-recursive, just looser.
    result = cutAllLocalRefs(schema);
    cut = true;
  }
  if (!cut || !isPlainObject(result)) return schema;
  // A surviving named fragment may point to an anchor in a definition map.
  const { $defs: _defs, definitions: _definitions, ...rest } = result;
  const pending: unknown[] = [rest];
  while (pending.length > 0) {
    const node = pending.pop();
    if (Array.isArray(node)) {
      for (const child of node) pending.push(child);
      continue;
    }
    if (!isPlainObject(node)) continue;
    const ref = node.$ref;
    if (typeof ref === "string" && /#[^/]/.test(ref)) return result;
    forEachSchemaChild(node, (child) => pending.push(child));
  }
  return rest;
};
