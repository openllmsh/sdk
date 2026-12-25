import { Schema as S } from "effect";

export const ErrorBody = S.Struct({
  message: S.String,
  type: S.String,
  code: S.optional(S.String),
  param: S.optional(S.NullOr(S.String)),
});
export type TErrorBody = S.Schema.Type<typeof ErrorBody>;

export const ErrorEnvelope = S.Struct({
  error: ErrorBody,
});
export type TErrorEnvelope = S.Schema.Type<typeof ErrorEnvelope>;

/**
 * What every `error.type` of an included-model refusal starts with: the
 * gateway's answer to ONE request (its allowance, its size, where it came
 * from), so it says nothing about the model for the next one.
 */
export const INCLUDED_REFUSAL_PREFIX = "included_";

export const isIncludedRefusal = (
  envelope: TErrorEnvelope | undefined,
): boolean =>
  envelope?.error?.type?.startsWith(INCLUDED_REFUSAL_PREFIX) === true;
