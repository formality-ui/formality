// @formality-ui/react - Field names as React Hook Form keys
//
// React Hook Form reads `.`, `[`, `]` and quotes in a name as a path, and looks
// names up on plain objects. A question copied from a form ("Applicant's name",
// "Tel.") or a name such as `toString` would be stored somewhere else than it
// is read from. Such names get an unambiguous key inside React Hook Form; all
// other names are used as they are.

import type { FieldValues, UseFormReturn } from "react-hook-form";

const PREFIX = "__f_";
const PATH = /^\w+(\.\w+)*$/;

export type KeyOf = (name: string) => string;

const isReserved = (name: string) =>
  name in Object.prototype || name === "prototype";

const encode = (name: string) =>
  PREFIX +
  name.replace(
    /[^A-Za-z0-9]/gu,
    (char) => `_${char.codePointAt(0)!.toString(16)}_`,
  );

const decode = (key: string) =>
  key.startsWith(PREFIX)
    ? key
        .slice(PREFIX.length)
        .replace(/_([0-9a-f]+)_/g, (_, code) =>
          String.fromCodePoint(parseInt(code, 16)),
        )
    : key;

/**
 * Name → key for one form. A dotted name that is not a configured field keeps
 * its meaning as a path into another field's value (`client.id`).
 */
export function createKeyOf(config: object): KeyOf {
  return (name) => {
    if (isReserved(name) || name.startsWith(PREFIX)) return encode(name);
    if (/^\w+$/.test(name)) return name;
    const isField = Object.prototype.hasOwnProperty.call(config, name);
    return !isField && PATH.test(name) ? name : encode(name);
  };
}

/** Replace names by keys. Returns the same object when nothing changes. */
export function encodeKeys<T extends object>(source: T, keyOf: KeyOf): T {
  const names = Object.keys(source);
  if (names.every((name) => keyOf(name) === name)) return source;
  return Object.fromEntries(
    Object.entries(source).map(([name, value]) => [keyOf(name), value]),
  ) as T;
}

/** Replace keys by names. Returns the same object when nothing changes. */
export function decodeKeys<T>(source: T): T {
  if (typeof source !== "object" || source === null) return source;
  if (!Object.keys(source).some((key) => key.startsWith(PREFIX))) return source;
  return Object.fromEntries(
    Object.entries(source).map(([key, value]) => [decode(key), value]),
  ) as T;
}

const KEYED = [
  "errors",
  "dirtyFields",
  "touchedFields",
  "validatingFields",
  "defaultValues",
];

/** A form state whose maps are keyed by name. Reads stay lazy. */
export function decodeFormState<T extends object>(state: T): T {
  const result = {};
  for (const key of Object.getOwnPropertyNames(state)) {
    Object.defineProperty(result, key, {
      // React Hook Form hides its getters from spreading; keep it that way.
      enumerable: Object.prototype.propertyIsEnumerable.call(state, key),
      get: () => {
        const value = (state as Record<string, unknown>)[key];
        return KEYED.includes(key) ? decodeKeys(value) : value;
      },
    });
  }
  return result as T;
}

/** React Hook Form's methods, taking and returning field names. */
export function translateMethods<T extends FieldValues>(
  methods: UseFormReturn<T>,
  keyOf: KeyOf,
): UseFormReturn<T> {
  const raw = methods as any;
  const keys = (names: any) =>
    Array.isArray(names)
      ? names.map(keyOf)
      : typeof names === "string"
        ? keyOf(names)
        : names;
  const byName =
    (fn: (...args: any[]) => any) =>
    (names?: any, ...rest: any[]) =>
      fn(keys(names), ...rest);

  return {
    ...raw,
    setValue: byName(raw.setValue),
    setError: byName(raw.setError),
    clearErrors: byName(raw.clearErrors),
    trigger: byName(raw.trigger),
    resetField: byName(raw.resetField),
    setFocus: byName(raw.setFocus),
    register: byName(raw.register),
    unregister: byName(raw.unregister),
    getFieldState: (name: string, state?: any) => {
      // The state passed in is keyed by name; reading it is what subscribes.
      if (state) void [state.errors, state.dirtyFields, state.touchedFields];
      return raw.getFieldState(keyOf(name));
    },
    getValues: (names?: any, ...rest: any[]) =>
      names === undefined
        ? decodeKeys(raw.getValues(names, ...rest))
        : raw.getValues(keys(names), ...rest),
    watch: (names?: any, fallback?: any) =>
      typeof names === "function"
        ? raw.watch(
            (values: any, info: any) =>
              names(decodeKeys(values), {
                ...info,
                name: info.name && decode(info.name),
              }),
            fallback,
          )
        : names === undefined
          ? decodeKeys(raw.watch())
          : raw.watch(keys(names), fallback),
    reset: (values?: any, options?: any) =>
      raw.reset(
        typeof values === "function"
          ? (current: any) => encodeKeys(values(decodeKeys(current)), keyOf)
          : values && encodeKeys(values, keyOf),
        options,
      ),
    handleSubmit: (onValid: any, onInvalid?: any) =>
      raw.handleSubmit(
        (values: any, event: any) => onValid(decodeKeys(values), event),
        onInvalid &&
          ((errors: any, event: any) => onInvalid(decodeKeys(errors), event)),
      ),
  } as UseFormReturn<T>;
}
