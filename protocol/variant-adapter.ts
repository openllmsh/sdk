/**
 * The variant adapter contract (issue #1120, §3 "Variant capability").
 *
 * One adapter per routing variant. The shared pipeline decides (decode kinds,
 * access, serve / decline / strip); an adapter only TRANSLATES in and out of
 * its vendor's wire. This module is types plus pure helpers: it imports no
 * runtime, no provider and no access. Adapters live with the runtime / wire
 * module they describe; `PROVIDER_EXECUTION_REGISTRY` only names them.
 *
 * Every `kinds` entry, every `isolation` switch and every override carries a
 * `why` and an `evidence` (a source path, a doc URL, or a dated live check);
 * `tests/transport/variant-adapter-contract.test.ts` fails one without.
 */

import type { TBridgeVariant } from "./execution-selection";
import type {
  TProviderToolRecord,
  TProviderToolRecordKind,
} from "./provider-tool-record";
import { recordKindOfToolKind } from "./provider-tool-record";
import type {
  TProviderToolCallResult,
  TProviderToolDescriptor,
  TProviderToolProvider,
} from "./provider-tools";
import type { TSubscriptionProviderSlug } from "./subscription-provider";
import type { TToolKind, TToolScope, TToolWire } from "./tool-kinds";

export type TAdapterVariant = TBridgeVariant | "handrolled";

/** `<provider>:<variant>` — how `PROVIDER_EXECUTION_REGISTRY` names an adapter. */
export type TVariantAdapterId =
  `${TSubscriptionProviderSlug}:${TAdapterVariant}`;

export const variantAdapterIdOf = (
  provider: TSubscriptionProviderSlug,
  variant: TAdapterVariant,
): TVariantAdapterId => `${provider}:${variant}`;

/** A fact an adapter declares as data, with the proof of it. */
export type TAdapterFact = {
  /** Why this entry is what it is. */
  readonly why: string;
  /** A source path, a doc URL, or a dated live check. */
  readonly evidence: string;
};

/** One kind an adapter serves; `brings` lists kinds the vendor adds with it. */
export type TVariantToolKind = TAdapterFact & {
  readonly brings?: ReadonlyArray<TToolKind>;
  /** Request wires this entry serves the kind from. Omitted: every wire. A
   *  kind that two wires file differently (Responses `code_interpreter` runs on
   *  Grok, Anthropic `code_execution_*` does not) lists the wires that do. */
  readonly wires?: ReadonlyArray<TToolWire>;
};

export type TVariantToolKinds = Readonly<
  Partial<Record<TToolKind, TVariantToolKind>>
>;

/**
 * Two request shapes exist, so the adapter's target is a union: a handrolled
 * variant edits the wire body, a native variant edits the runtime's config.
 */
export type TAdapterRequest =
  | { readonly form: "body"; readonly body: unknown }
  | {
      readonly form: "runtime";
      readonly config: Readonly<Record<string, unknown>>;
    };

/** A vendor approval answer (Muse: an approve-once `choiceId`). */
export type TApprovalChoice = { readonly choiceId: string };

/** One round of a multi-round protocol (Kimi's argument echo). */
export type TRound = {
  readonly request: TAdapterRequest;
  /** The vendor's raw reply for this round. */
  readonly response: unknown;
  /** Usage summed over the rounds so far. */
  readonly usage: {
    readonly tokens_in: number;
    readonly tokens_out: number;
  };
};

/**
 * One vendor account feature that must be off unless the request's scopes
 * include `account`. Declared as data; the pipeline calls `isolate`
 * once the request's scopes are known.
 */
export type TIsolateSwitch = TAdapterFact & {
  /** The vendor's own switch (a config key, a flag, an env name). */
  readonly key: string;
  /** The value that turns the feature off. */
  readonly off: unknown;
};

export type TVariantAdapter = {
  readonly provider: TSubscriptionProviderSlug;
  readonly variant: TAdapterVariant;
  /** `<provider>:<variant>`, the name the registry uses. */
  readonly id: TVariantAdapterId;
  /** Byte-verbatim (Claude handrolled): no `enable`, records come from the
   *  shared Anthropic decode. Exempt from the `enable` static check only. */
  readonly passthrough?: true;
  /** Data: which kinds this variant serves, plus bundles. */
  readonly kinds: TVariantToolKinds;
  /** Kinds `records` can emit, served or not (Muse and Codex emit search
   *  records whenever one arrives). `kinds` must be a subset. */
  readonly recordKinds: ReadonlyArray<TProviderToolRecordKind>;
  /** True when the runtime applies `isolation` per request scope, so a stored
   *  thread must not cross scopes (it joins the session and context keys).
   *  The Claude bridges always run sealed whatever the scope and omit it. */
  readonly followsScope?: true;
  /** The vendor account switches that follow scope (data). */
  readonly isolation: ReadonlyArray<TIsolateSwitch>;
  /** The adapter request with account features on only when `scopes` include
   *  `account`, and off otherwise (team hops, keys without the permission, a
   *  missing claim). */
  isolate(scopes: ReadonlySet<TToolScope>): TAdapterRequest;
  /** Kinds → the vendor's own switches. */
  enable(
    req: TAdapterRequest,
    served: ReadonlyArray<TToolKind>,
  ): TAdapterRequest;
  /** Provider tool records found in one vendor event / item / reply. */
  records(event: unknown): ReadonlyArray<TProviderToolRecord>;
  /** Vendors that ask before running a tool: the vendor's own choice, or null.
   *  Approval of the caller's own tools stays independent of served kinds. */
  approve?(
    request: unknown,
    served: ReadonlyArray<TToolKind>,
  ): TApprovalChoice | null;
  /** Multi-round protocols: the next round's request, or null when done. The
   *  shared pipeline owns the driver (sending, usage sums, reporting,
   *  cooldown, retry). */
  continue?(round: TRound): TAdapterRequest | null;
  /** Ceiling for `continue` rounds (a runaway guard). */
  readonly maxRounds?: number;
};

/** The device-local account a provider-tool call runs as. `index` is local to
 *  one device (`cliEnv(provider, index)`); `hash` is the cross-device id. */
export type TProviderToolAccount = {
  readonly index: number;
  readonly hash: string | null;
};

/** What a host call is bounded by: the caller's abort and a ceiling. */
export type TProviderToolCallOptions = {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  /**
   * For a vendor call that cannot be cancelled (Codex app-server has no cancel
   * for `mcpServer/tool/call`): register the work still running after an abort.
   * The daemon keeps the call's capacity slot until it ends or a bounded grace
   * passes, so an abandoned tool never runs behind a free slot.
   */
  readonly holdSlot?: (finished: Promise<void>) => void;
};

/**
 * CLI-only layer-3 tools, per provider (§4): a host that drives the vendor's
 * own logged-in CLI. `list` returns only tools the catalog classifies (the
 * deny list is applied by the daemon handler as well, so a host never has to
 * be the last line). The registration data lives in
 * `provider-tool-catalog.ts`.
 */
export type TProviderToolHost = {
  readonly provider: TProviderToolProvider;
  /** The vendor CLI's version, part of the daemon's listing cache key. */
  cliVersion?(account: TProviderToolAccount): Promise<string | null>;
  /** A caller mistake the host can see before anything runs (a path from the
   *  caller): answered as an HTTP error, no capacity taken, no host started. */
  preflight?(
    tool: string,
    args: Record<string, unknown>,
  ): { readonly status: 400; readonly message: string } | null;
  list(
    account: TProviderToolAccount,
    opts: TProviderToolCallOptions,
  ): Promise<ReadonlyArray<TProviderToolDescriptor>>;
  call(
    account: TProviderToolAccount,
    tool: string,
    args: Record<string, unknown>,
    opts: TProviderToolCallOptions,
  ): Promise<TProviderToolCallResult>;
};

/** The off-switch fragment `isolate` returns for a form. */
export const isolationFragmentOf = (
  form: TAdapterRequest["form"],
  switches: ReadonlyArray<TIsolateSwitch>,
  scopes: ReadonlySet<TToolScope>,
): TAdapterRequest => {
  const fragment: Record<string, unknown> = {};
  if (!scopes.has("account")) {
    for (const entry of switches) fragment[entry.key] = entry.off;
  }
  return form === "body"
    ? { form: "body", body: fragment }
    : { form: "runtime", config: fragment };
};

/**
 * An adapter for a variant that serves no hosted kind (Claude's bridges,
 * Cursor, Antigravity): `kinds` is empty, so nothing is enabled and no record
 * is emitted. Their caller tools still ride the daemon's MCP, unaffected.
 */
export const noKindsAdapter = (
  provider: TSubscriptionProviderSlug,
  variant: TAdapterVariant,
  isolation: ReadonlyArray<TIsolateSwitch> = [],
): TVariantAdapter => ({
  provider,
  variant,
  id: variantAdapterIdOf(provider, variant),
  kinds: {},
  recordKinds: [],
  isolation,
  isolate: (scopes) => isolationFragmentOf("runtime", isolation, scopes),
  enable: (req) => req,
  records: () => [],
});

/** Map a body-form request; a runtime-form request passes through untouched. */
export const mapAdapterBody = (
  req: TAdapterRequest,
  transform: (body: unknown) => unknown,
): TAdapterRequest =>
  req.form === "body" ? { form: "body", body: transform(req.body) } : req;

/**
 * The scopes a request without a verified account claim has: public only. A
 * missing scope set (team hop, key without the permission, no claim) is this
 * one, never `account`.
 */
export const PUBLIC_TOOL_SCOPES: ReadonlySet<TToolScope> = new Set<TToolScope>([
  "public",
]);

/**
 * The adapter's request with its account features isolated for `scopes`, then
 * `enable`d for `served`: `isolate` always runs BEFORE `enable`, so a vendor
 * switch `enable` writes can never be undone by, or skip, the isolation. The
 * shared pipeline calls this for every adapter; `base` is the request the
 * adapter starts from (its own explicit defaults).
 */
export const isolateThenEnable = (
  adapter: Pick<TVariantAdapter, "isolate" | "enable">,
  base: TAdapterRequest,
  scopes: ReadonlySet<TToolScope>,
  served: ReadonlyArray<TToolKind>,
): TAdapterRequest => {
  const isolated = adapter.isolate(scopes);
  // Fail closed: a base of another form would reach `enable` without the
  // isolation applied.
  if (base.form !== isolated.form) {
    throw new Error(
      `isolateThenEnable: base form "${base.form}" does not match isolate form "${isolated.form}"`,
    );
  }
  const merged: TAdapterRequest =
    base.form === "runtime" && isolated.form === "runtime"
      ? { form: "runtime", config: { ...base.config, ...isolated.config } }
      : base.form === "body" && isolated.form === "body"
        ? {
            form: "body",
            body: {
              ...(base.body as Record<string, unknown>),
              ...(isolated.body as Record<string, unknown>),
            },
          }
        : base;
  return adapter.enable(merged, served);
};

/** Map a runtime-form request; a body-form request passes through untouched. */
export const mapAdapterConfig = (
  req: TAdapterRequest,
  transform: (
    config: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>,
): TAdapterRequest =>
  req.form === "runtime"
    ? { form: "runtime", config: transform(req.config) }
    : req;

/**
 * The caller function a served kind replaces. A provider-owned search and a
 * caller function of the same name must stay mutually exclusive on one turn
 * (exactly one owner).
 */
export const KIND_CLIENT_FUNCTION_NAMES: Readonly<
  Partial<Record<TToolKind, string>>
> = { web_search: "web_search" };

/**
 * Drop each caller function tool that a served kind replaces. Other caller
 * tools, including ones whose names merely contain the word, pass unchanged.
 * The ONE suppress function (it replaces the Codex and Muse helpers).
 */
export const suppressServedKindClientTools = <
  T extends { readonly name: string },
>(
  tools: ReadonlyArray<T>,
  served: ReadonlyArray<TToolKind>,
): ReadonlyArray<T> => {
  const dropped = new Set(
    served.flatMap((kind) => {
      const name = KIND_CLIENT_FUNCTION_NAMES[kind];
      return name === undefined ? [] : [name];
    }),
  );
  return tools.filter((tool) => !dropped.has(tool.name));
};

/**
 * The record kinds the runs of `kinds` (and of what they bring) report,
 * derived from the catalog (`RECORD_KIND_OF_TOOL_KIND`), never spelled again:
 * a request-side modifier reports none.
 */
export const recordKindsOfKinds = (
  kinds: TVariantToolKinds,
): ReadonlyArray<TProviderToolRecordKind> => [
  ...new Set(
    kindsWithBrings(kinds, Object.keys(kinds) as TToolKind[]).flatMap(
      (kind) => recordKindOfToolKind(kind) ?? [],
    ),
  ),
];

/**
 * `served` plus every kind each one brings (a bundle, D8), in order, without
 * repeats. The adapter's `kinds` map is the only place a bundle is declared.
 */
export const kindsWithBrings = (
  kinds: TVariantToolKinds,
  served: ReadonlyArray<TToolKind>,
): ReadonlyArray<TToolKind> => [
  ...new Set(served.flatMap((kind) => [kind, ...(kinds[kind]?.brings ?? [])])),
];
