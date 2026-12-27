// @formality-ui/core - Small shared helpers
// ZERO framework dependencies

/** Own property lookup, so a name such as `toString` never finds a built-in. */
export function own<T>(
  source: Record<string, T> | null | undefined,
  key: string,
): T | undefined {
  return source !== null &&
    source !== undefined &&
    Object.prototype.hasOwnProperty.call(source, key)
    ? source[key]
    : undefined;
}

/** `key in source`, ignoring what every object inherits from Object.prototype. */
export function hasKey(source: object, key: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(source, key) ||
    (key in source && !(key in Object.prototype))
  );
}

/** True for `{}`-style data; false for arrays, class instances and components. */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || "$$typeof" in value) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** Structural equality for form values (plain data, arrays and dates). */
export function isSameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth > 30) return false; // cyclic or absurdly deep data
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (a instanceof RegExp && b instanceof RegExp) {
    return String(a) === String(b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((v, i) => isSameValue(v, b[i], depth + 1))
    );
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (k) =>
          Object.prototype.hasOwnProperty.call(b, k) &&
          isSameValue(a[k], b[k], depth + 1),
      )
    );
  }
  return false;
}

/** Development-only warning. */
export function warnDev(message: string): void {
  if (process.env.NODE_ENV !== "production") {
    console.warn(`[Formality] ${message}`);
  }
}
