/**
 * Typed field readers over a freeform Responses-wire item (the events are
 * hand-discriminated JSON, see `./streaming`).
 */

export const stringField = (
  obj: Record<string, unknown>,
  key: string,
): string | undefined => {
  const v = obj[key];
  return typeof v === "string" ? v : undefined;
};

export const objectField = (
  obj: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined => {
  const v = obj[key];
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
};

export const arrayField = (
  obj: Record<string, unknown>,
  key: string,
): Array<unknown> | undefined => {
  const v = obj[key];
  return Array.isArray(v) ? v : undefined;
};

export const stringArrayField = (
  obj: Record<string, unknown>,
  key: string,
): ReadonlyArray<string> | undefined => {
  const values = arrayField(obj, key);
  if (values === undefined) return undefined;
  const strings = values.filter(
    (value): value is string => typeof value === "string",
  );
  return strings.length > 0 ? strings : undefined;
};
