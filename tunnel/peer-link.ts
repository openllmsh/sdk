import type { TMuxChannel } from "./mux";

/** Shared timeout and retention policy for RTC→relay-mux peer links. */
export const PEER_LINK_DEFAULTS = {
  muxAckSameUserMs: 5_000,
  /**
   * A same-user relay open whose ACK misses `muxAckSameUserMs` keeps waiting
   * this much longer on the same channel id before it counts as a failure:
   * the relay is the always-available floor, so one slow ACK (a busy peer or
   * a host that just un-stalled) must not mark the route down.
   */
  muxAckGraceMs: 5_000,
  muxAckCrossUserMs: 3_000,
  rtcSignalingMs: 10_000,
  rtcIceMs: 20_000,
  idleTtlMs: 90_000,
  failureTtlMs: 60_000,
  presenceFailureTtlMs: 5_000,
  /**
   * First window for an escalating failure (`timeout`, `link_lost`). Repeat
   * failures double it up to `failureTtlMs`; a success resets it. A fixed
   * minute refused every provider to a peer after one missed ACK.
   */
  timeoutFailureTtlMs: 5_000,
  /** A failure streak older than this starts again from the first window. */
  failureStreakResetMs: 300_000,
} as const;

export type TPeerLinkPath = "rtc" | "mux";
export type TPeerLinkRtcMode = "use-if-open+warm" | "probe";
export type TPeerLinkFailureReason =
  | "aborted"
  | "presence"
  | "relay_unavailable"
  | "timeout"
  | "nack"
  | "not_capable"
  | "daemon_outdated"
  | "overloaded"
  | "tunnel_busy"
  | "transport"
  /** A live RTC link that dropped (ICE disconnected/failed, channel close). */
  | "link_lost"
  | "unknown";

export type TPeerLinkEvent = {
  readonly type: "selected" | "failed" | "fallback" | "released";
  readonly path: TPeerLinkPath;
  readonly reason?: TPeerLinkFailureReason;
  readonly reused: boolean;
  readonly openMs?: number;
};

export type TPeerLinkDialer = {
  /** A live channel can be selected without spending the open budget. */
  readonly open: () => TMuxChannel | null;
  /** Begins a best-effort warm-up; it must not reject the caller's request. */
  readonly warm?: () => void;
  /** Dials (or joins) a channel. `null` means this rung is unavailable. */
  readonly dial: (
    timeoutMs: number,
    signal: AbortSignal,
  ) => Promise<TMuxChannel | null>;
  /** Release a healthy channel after it has been idle for the configured TTL. */
  readonly release?: (channel: TMuxChannel) => void;
  /** Host teardown hook for a channel that failed before dispatch. */
  readonly drop?: (channel: TMuxChannel) => void;
};

export type TPeerLinkPolicy = {
  readonly rtcMode?: TPeerLinkRtcMode;
  /** The total time a `probe` call may spend across its rungs. */
  readonly openBudgetMs?: number;
  readonly rtcProbeMs?: number;
  readonly idleTtlMs?: number;
  readonly classifyFailure?: (error: unknown) => TPeerLinkFailureReason;
  /** False means a failed attempt may already have dispatched work. */
  readonly retrySafe?: (error: unknown) => boolean;
  readonly now?: () => number;
};

export type TPeerLinkOptions = {
  /** Stable peer identity; scopes the shared failure cache. */
  readonly target: string;
  readonly rtc?: TPeerLinkDialer;
  readonly mux: TPeerLinkDialer;
  readonly policy?: TPeerLinkPolicy;
  readonly onEvent?: (event: TPeerLinkEvent) => void;
};

export type TPeerLinkChannel = {
  readonly channel: TMuxChannel;
  readonly path: TPeerLinkPath;
  readonly reused: boolean;
  /** Starts idle retention after the caller's last stream finishes. */
  readonly release: () => void;
};

export type TPeerLink = {
  readonly channel: () => Promise<TPeerLinkChannel | null>;
  readonly attempt: <T>(
    fn: (resolved: TPeerLinkChannel) => Promise<T>,
  ) => Promise<T>;
  readonly clearFailures: () => void;
};

const failureTtlMs = (reason: TPeerLinkFailureReason): number => {
  switch (reason) {
    case "aborted":
      return 0;
    case "overloaded":
    case "tunnel_busy":
      return 2_000;
    case "presence":
    case "not_capable":
    case "daemon_outdated":
      return PEER_LINK_DEFAULTS.presenceFailureTtlMs;
    case "timeout":
    case "link_lost":
      return PEER_LINK_DEFAULTS.timeoutFailureTtlMs;
    default:
      return PEER_LINK_DEFAULTS.failureTtlMs;
  }
};

/** Reasons whose window doubles per consecutive failure (circuit-breaker backoff). */
const escalates = (reason: TPeerLinkFailureReason): boolean =>
  reason === "timeout" || reason === "link_lost";

/**
 * The window for the `streak`-th consecutive failure: doubled per repeat up to
 * `failureTtlMs`, and from the second failure on trimmed by up to 20% jitter so
 * a fleet that failed together does not re-probe in lockstep.
 */
const escalatedTtlMs = (
  baseMs: number,
  streak: number,
  random: () => number,
): number => {
  if (streak <= 1) return baseMs;
  const capped = Math.min(
    baseMs * 2 ** (streak - 1),
    PEER_LINK_DEFAULTS.failureTtlMs,
  );
  return Math.round(capped * (1 - 0.2 * random()));
};

const MAX_FAILURE_CACHE_ENTRIES = 1_024;

const cacheKeyOf = (target: string, path: TPeerLinkPath): string =>
  `${target}\u0000${path}`;

export type TPeerLinkFailureCache = {
  readonly clear: (target?: string, path?: TPeerLinkPath) => void;
  /** Clear one transport's failures without erasing the independent rung. */
  readonly clearPath: (path: TPeerLinkPath) => void;
  readonly has: (target: string, path: TPeerLinkPath, now?: number) => boolean;
  readonly reason: (
    target: string,
    path: TPeerLinkPath,
    now?: number,
  ) => TPeerLinkFailureReason | null;
  readonly until: (
    target: string,
    path: TPeerLinkPath,
    now?: number,
  ) => number | null;
  readonly set: (
    target: string,
    path: TPeerLinkPath,
    reason: TPeerLinkFailureReason,
    now?: number,
  ) => void;
};

/**
 * Fresh negative-cache map. Relay-mux instances each own one so two clients
 * cannot poison or clear each other; RTC host glue and `createPeerLink` keep
 * the process-global {@link peerLinkFailureCache}.
 */
export const createPeerLinkFailureCache = (
  random: () => number = Math.random,
): TPeerLinkFailureCache => {
  const failureCache = new Map<
    string,
    { until: number; reason: TPeerLinkFailureReason }
  >();
  // Consecutive escalating failures per key. Outlives the cache entry (the
  // next failure after expiry must still escalate); a clear — which every
  // success path performs — or a quiet `failureStreakResetMs` resets it.
  const streaks = new Map<string, { count: number; lastAt: number }>();

  const sweepFailureCache = (now: number): void => {
    for (const [key, entry] of failureCache) {
      if (entry.until <= now) failureCache.delete(key);
    }
    while (failureCache.size > MAX_FAILURE_CACHE_ENTRIES) {
      const oldest = failureCache.keys().next().value;
      if (oldest === undefined) return;
      failureCache.delete(oldest);
    }
    for (const [key, streak] of streaks) {
      if (now - streak.lastAt >= PEER_LINK_DEFAULTS.failureStreakResetMs)
        streaks.delete(key);
    }
    while (streaks.size > MAX_FAILURE_CACHE_ENTRIES) {
      const oldest = streaks.keys().next().value;
      if (oldest === undefined) return;
      streaks.delete(oldest);
    }
  };
  const forget = (key: string): void => {
    failureCache.delete(key);
    streaks.delete(key);
  };

  return {
    clear(target?: string, path?: TPeerLinkPath): void {
      if (target === undefined) {
        failureCache.clear();
        streaks.clear();
        return;
      }
      if (path !== undefined) {
        forget(cacheKeyOf(target, path));
        return;
      }
      for (const key of [...failureCache.keys(), ...streaks.keys()]) {
        if (key.startsWith(`${target}\u0000`)) forget(key);
      }
    },
    clearPath(path: TPeerLinkPath): void {
      for (const key of [...failureCache.keys(), ...streaks.keys()]) {
        if (key.endsWith(`\u0000${path}`)) forget(key);
      }
    },
    has(target: string, path: TPeerLinkPath, now = Date.now()): boolean {
      const key = cacheKeyOf(target, path);
      const until = failureCache.get(key);
      if (until === undefined) return false;
      if (until.until > now) return true;
      failureCache.delete(key);
      return false;
    },
    reason(
      target: string,
      path: TPeerLinkPath,
      now = Date.now(),
    ): TPeerLinkFailureReason | null {
      const entry = failureCache.get(cacheKeyOf(target, path));
      return entry !== undefined && entry.until > now ? entry.reason : null;
    },
    until(
      target: string,
      path: TPeerLinkPath,
      now = Date.now(),
    ): number | null {
      const key = cacheKeyOf(target, path);
      const until = failureCache.get(key);
      if (until === undefined) return null;
      if (until.until > now) return until.until;
      failureCache.delete(key);
      return null;
    },
    set(
      target: string,
      path: TPeerLinkPath,
      reason: TPeerLinkFailureReason,
      now = Date.now(),
    ): void {
      sweepFailureCache(now);
      const key = cacheKeyOf(target, path);
      let ttl = failureTtlMs(reason);
      if (ttl > 0 && escalates(reason)) {
        const prior = streaks.get(key);
        const count = (prior?.count ?? 0) + 1;
        streaks.delete(key);
        streaks.set(key, { count, lastAt: now });
        ttl = escalatedTtlMs(ttl, count, random);
      }
      if (ttl > 0) {
        failureCache.delete(key);
        failureCache.set(key, { until: now + ttl, reason });
        sweepFailureCache(now);
      }
    },
  };
};

/**
 * Process-global cache for RTC host dialers and `createPeerLink`. Mux channel
 * maps own a separate instance via {@link createPeerLinkFailureCache}.
 */
export const peerLinkFailureCache = createPeerLinkFailureCache();

export const peerLinkFailureReasonOf = (
  error: unknown,
): TPeerLinkFailureReason => {
  if (error instanceof DOMException && error.name === "TimeoutError")
    return "timeout";
  if (error instanceof DOMException && error.name === "AbortError") {
    return "aborted";
  }
  if (!(error instanceof Error)) return "unknown";
  if (error.message.includes("not_capable")) return "not_capable";
  if (error.message.includes("daemon_outdated")) return "daemon_outdated";
  if (error.message.includes("overloaded")) return "overloaded";
  if (error.message.includes("tunnel_busy")) return "tunnel_busy";
  return "transport";
};

/**
 * Sans-I/O RTC-first channel ladder. Hosts provide their RTC and relay mechanics;
 * this module owns selection, bounded probing, negative caching and idle release.
 */
export const createPeerLink = (options: TPeerLinkOptions): TPeerLink => {
  const now = options.policy?.now ?? Date.now;
  const rtcMode = options.policy?.rtcMode ?? "use-if-open+warm";
  const openBudgetMs =
    options.policy?.openBudgetMs ?? PEER_LINK_DEFAULTS.muxAckSameUserMs;
  const rtcProbeMs =
    options.policy?.rtcProbeMs ?? Math.min(2_000, openBudgetMs);
  const idleTtlMs = options.policy?.idleTtlMs ?? PEER_LINK_DEFAULTS.idleTtlMs;
  const classify = (error: unknown): TPeerLinkFailureReason =>
    error instanceof DOMException && error.name === "TimeoutError"
      ? "timeout"
      : (options.policy?.classifyFailure ?? peerLinkFailureReasonOf)(error);
  // Retrying a dispatched inference can duplicate provider work. Callers must
  // prove that the failure happened before dispatch to opt into a fallback.
  const retrySafe = options.policy?.retrySafe ?? (() => false);
  const idleTimers = new Map<TMuxChannel, ReturnType<typeof setTimeout>>();

  const emit = (event: TPeerLinkEvent): void => options.onEvent?.(event);
  const cached = (path: TPeerLinkPath): boolean =>
    peerLinkFailureCache.has(options.target, path, now());
  const cache = (path: TPeerLinkPath, error: unknown): void => {
    const reason = classify(error);
    peerLinkFailureCache.set(options.target, path, reason, now());
    emit({ type: "failed", path, reason, reused: false });
  };
  const release = (
    path: TPeerLinkPath,
    dialer: TPeerLinkDialer,
    channel: TMuxChannel,
  ): void => {
    const prior = idleTimers.get(channel);
    if (prior !== undefined) clearTimeout(prior);
    idleTimers.set(
      channel,
      setTimeout(() => {
        idleTimers.delete(channel);
        if (channel.openStreamCount() === 0) dialer.release?.(channel);
      }, idleTtlMs),
    );
    emit({ type: "released", path, reused: true });
  };
  const resultOf = (
    path: TPeerLinkPath,
    dialer: TPeerLinkDialer,
    channel: TMuxChannel,
    reused: boolean,
    openedAt: number,
  ): TPeerLinkChannel => {
    const prior = idleTimers.get(channel);
    if (prior !== undefined) {
      clearTimeout(prior);
      idleTimers.delete(channel);
    }
    emit({ type: "selected", path, reused, openMs: now() - openedAt });
    return {
      channel,
      path,
      reused,
      release: () => release(path, dialer, channel),
    };
  };

  const dialWithin = async (
    dialer: TPeerLinkDialer,
    timeoutMs: number,
  ): Promise<TMuxChannel | null> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new DOMException("Timed out", "TimeoutError"));
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        dialer.dial(timeoutMs, controller.signal),
        timedOut,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    }
  };

  const channel = async (): Promise<TPeerLinkChannel | null> => {
    const startedAt = now();
    const rtc = options.rtc;
    if (rtc !== undefined && !cached("rtc")) {
      const open = rtc.open();
      if (open !== null) return resultOf("rtc", rtc, open, true, startedAt);
      try {
        rtc.warm?.();
      } catch (error) {
        cache("rtc", error);
        emit({
          type: "fallback",
          path: "rtc",
          reason: classify(error),
          reused: false,
        });
      }
      if (rtcMode === "probe") {
        try {
          const probe = await dialWithin(
            rtc,
            Math.min(rtcProbeMs, openBudgetMs),
          );
          if (probe !== null)
            return resultOf("rtc", rtc, probe, false, startedAt);
        } catch (error) {
          cache("rtc", error);
          emit({
            type: "fallback",
            path: "rtc",
            reason: classify(error),
            reused: false,
          });
        }
      }
    }
    if (cached("mux")) return null;
    const remaining = Math.max(0, openBudgetMs - (now() - startedAt));
    if (remaining === 0) return null;
    try {
      const mux = await dialWithin(options.mux, remaining);
      if (mux === null) return null;
      return resultOf(
        "mux",
        options.mux,
        mux,
        options.mux.open() === mux,
        startedAt,
      );
    } catch (error) {
      cache("mux", error);
      return null;
    }
  };

  const attempt = async <T>(
    fn: (resolved: TPeerLinkChannel) => Promise<T>,
  ): Promise<T> => {
    const resolved = await channel();
    if (resolved === null) throw new Error("peer link unavailable");
    try {
      return await fn(resolved);
    } catch (error) {
      if (!retrySafe(error)) throw error;
      cache(resolved.path, error);
      const dialer = resolved.path === "rtc" ? options.rtc : options.mux;
      dialer?.drop?.(resolved.channel);
      if (resolved.path === "mux") {
        if (dialer?.drop === undefined) throw error;
        peerLinkFailureCache.clear(options.target, "mux");
        const startedAt = now();
        let fresh: TMuxChannel | null;
        try {
          fresh = await dialWithin(options.mux, openBudgetMs);
        } catch (dialError) {
          cache("mux", dialError);
          throw error;
        }
        if (fresh === null || fresh === resolved.channel) throw error;
        const reopened = fresh;
        try {
          return await fn(
            resultOf("mux", options.mux, reopened, false, startedAt),
          );
        } catch (retryError) {
          // One reopen only: a second pre-dispatch failure is cached and its
          // channel dropped, so the next request honours the failure TTL.
          if (retrySafe(retryError)) {
            cache("mux", retryError);
            dialer.drop(reopened);
          }
          throw retryError;
        }
      }
      emit({
        type: "fallback",
        path: "rtc",
        reason: classify(error),
        reused: resolved.reused,
      });
      const mux = await channel();
      if (mux === null || mux.path !== "mux") throw error;
      return fn(mux);
    }
  };

  return {
    channel,
    attempt,
    clearFailures: (): void => peerLinkFailureCache.clear(options.target),
  };
};
