import { Option, Schema as S } from "effect";
import { Permission } from "./access";

/**
 * A signed statement of what a key may do, minted by the cloud for ONE serving
 * device and checked both at the cloud and at that device. It is the only
 * thing that can turn on a provider account's own features (the
 * `provider_account.use` permission): a request with no valid claim is public
 * only. Never read the permission from `x-openllm-tunneled` (a caller can set
 * it) or from the plan signature (every daemon holds the per-user plan key, so
 * a line in it would be forgeable).
 *
 * The HMAC key is per serving device (`perDeviceClaimKey`), so a device can
 * verify its own claims and can forge none for another device. The claim is
 * bound to the user, the key, the audience device, the consumer type that
 * presents it, and the key's policy revision.
 *
 * Pure protocol: bytes in, bytes out. Delivery (headers, the daemon cache)
 * lives with the callers.
 */

export const PERMISSION_CLAIM_VERSION = 1;

/** Upper bound on an encoded claim on the wire (payload + signature). */
export const PERMISSION_CLAIM_B64_MAX = 2048;

/** Domain separation: a claim signature is never valid as another HMAC. */
const DOMAIN = "openllm-permission-claim-v1:";

export const PermissionClaimConsumer = S.Literals([
  "browser",
  "daemon",
  "loopback",
]);
export type TPermissionClaimConsumer = S.Schema.Type<
  typeof PermissionClaimConsumer
>;

export const PermissionClaim = S.Struct({
  v: S.Literal(PERMISSION_CLAIM_VERSION),
  user_id: S.String,
  /** The requesting key, or null for a browser session. */
  key_id: S.NullOr(S.String),
  /** The device key id that serves the request and holds the HMAC key. */
  aud: S.String,
  consumer: PermissionClaimConsumer,
  perms: S.Array(Permission),
  /** The key policy's revision; a changed policy outdates older claims. */
  policy_rev: S.Number,
  /** Issued and expiry times, epoch milliseconds. */
  iat: S.Number,
  exp: S.Number,
});
export type TPermissionClaim = S.Schema.Type<typeof PermissionClaim>;

/** What the verifier requires of a claim beyond a valid signature. */
export type TPermissionClaimExpectation = {
  readonly user_id: string;
  readonly aud: string;
  readonly consumer: TPermissionClaimConsumer;
  readonly now?: number;
};

const decodeClaim = S.decodeUnknownOption(PermissionClaim);

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
};

const fromBase64Url = (text: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
};

const hmacHex = async (
  key: string,
  payload: string,
): Promise<string | null> => {
  if (key.length === 0) return null;
  try {
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(
      await globalThis.crypto.subtle.sign(
        "HMAC",
        cryptoKey,
        new TextEncoder().encode(DOMAIN + payload),
      ),
    );
    return Array.from(sig, (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  } catch {
    return null;
  }
};

const sameHex = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

/**
 * Sign a claim with the serving device's key. Null when no key is configured
 * (unsigned deployments grant nothing) or the encoded claim would be too long.
 */
export const mintPermissionClaim = async (
  key: string | null,
  claim: TPermissionClaim,
): Promise<string | null> => {
  if (key === null) return null;
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claim)));
  const sig = await hmacHex(key, payload);
  if (sig === null) return null;
  const token = `${payload}.${sig}`;
  return token.length > PERMISSION_CLAIM_B64_MAX ? null : token;
};

/**
 * The claim when `token` is well formed, signed with `key`, unexpired and made
 * for exactly this user, audience device and consumer; otherwise null (which
 * means public only). Never throws.
 */
export const verifyPermissionClaim = async (
  key: string | null,
  token: string,
  expected: TPermissionClaimExpectation,
): Promise<TPermissionClaim | null> => {
  if (key === null || token.length > PERMISSION_CLAIM_B64_MAX) return null;
  const parts = token.split(".");
  const payload = parts[0];
  const sig = parts[1];
  if (
    parts.length !== 2 ||
    payload === undefined ||
    sig === undefined ||
    !/^[a-f0-9]{64}$/.test(sig)
  )
    return null;
  const actual = await hmacHex(key, payload);
  if (actual === null || !sameHex(actual, sig)) return null;
  const bytes = fromBase64Url(payload);
  if (bytes === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  const decoded = decodeClaim(value);
  if (Option.isNone(decoded)) return null;
  const claim = decoded.value;
  const now = expected.now ?? Date.now();
  if (
    claim.user_id !== expected.user_id ||
    claim.aud !== expected.aud ||
    claim.consumer !== expected.consumer ||
    !Number.isFinite(claim.exp) ||
    claim.exp <= now
  )
    return null;
  return claim;
};

/** True when a verified claim carries `provider_account.use`. */
export const claimAllowsProviderAccount = (
  claim: TPermissionClaim | null,
): boolean => claim?.perms.includes("provider_account.use") === true;

/**
 * A key policy's revision (the 16-hex-digit `policyRevision`) as the claim's
 * numeric `policy_rev`: the first 12 digits, a safe integer. A claim and the
 * plan's signed `rev:` line agree when this maps one to the other.
 */
export const policyRevNumber = (rev: string): number =>
  /^[a-f0-9]{12,}/.test(rev) ? Number.parseInt(rev.slice(0, 12), 16) : -1;
