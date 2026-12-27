// @formality-ui/react - Live views
//
// Field and form state objects get a new identity whenever anything in the form
// changes. Handing them to an input would re-render it every time. A live view
// remembers which properties were read, and keeps its identity until one of
// those has changed.

export interface LiveView<T extends object> {
  view: T;
  source: T;
  seen: Map<string, unknown>;
}

const isSame = (a: any, b: any): boolean =>
  Object.is(a, b) ||
  // Validation creates a new error object each time it runs.
  (typeof a === "object" &&
    typeof b === "object" &&
    a !== null &&
    b !== null &&
    typeof a.type === "string" &&
    a.type === b.type &&
    a.message === b.message &&
    a.types === b.types);

/**
 * @param mutable - The source updates its values in place (React Hook Form's
 *   `errors`), so values cannot be compared; any new source counts as a change.
 */
export function nextLiveView<T extends object>(
  previous: LiveView<T> | undefined,
  source: T,
  mutable = false,
): LiveView<T> {
  if (previous) {
    const unchanged =
      previous.source === source ||
      (mutable
        ? previous.seen.size === 0
        : [...previous.seen].every(([key, value]) =>
            isSame(value, (source as Record<string, unknown>)[key]),
          ));
    if (unchanged) {
      previous.source = source;
      return previous;
    }
  }

  const live: LiveView<T> = { view: {} as T, source, seen: new Map() };
  for (const key of Object.getOwnPropertyNames(source)) {
    Object.defineProperty(live.view, key, {
      enumerable: Object.prototype.propertyIsEnumerable.call(source, key),
      configurable: true,
      get: () => {
        const value = (live.source as Record<string, unknown>)[key];
        if (!live.seen.has(key)) live.seen.set(key, value);
        return value;
      },
    });
  }
  return live;
}

export function isShallowEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        Object.is(a[key], b[key]),
    )
  );
}
