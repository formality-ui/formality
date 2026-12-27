// @formality-ui/core - Unsafe prop removal
// Config may come from a database, so it must not be able to run code.
// ZERO framework dependencies

import { isPlainObject, warnDev } from "../utils";

/** Props that inject markup, whatever their value. */
const MARKUP_PROPS = new Set([
  "dangerouslysetinnerhtml",
  "srcdoc",
  "innerhtml",
]);

/** Props whose value a browser treats as an address it may run. */
const URL_PROPS = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "xlinkhref",
  "xlink:href",
  "data",
]);

/** Props with which a component is told what element to draw. */
const ELEMENT_PROPS = new Set(["component", "as"]);

/** Plain elements a stored config may ask for by name. */
const SAFE_TAGS = new Set([
  "input",
  "textarea",
  "select",
  "button",
  "div",
  "span",
  "p",
  "label",
  "output",
  "meter",
  "progress",
  "fieldset",
  "section",
  "strong",
  "em",
  "small",
  "pre",
  "code",
]);

/** Is `tag` an element that cannot load or run anything by itself? */
export function isSafeTag(tag: string): boolean {
  return SAFE_TAGS.has(tag) || /^[a-z][a-z0-9]*-[a-z0-9-]*$/.test(tag);
}

const RUNNABLE_TAGS =
  /^(script|iframe|frame|object|embed|applet|link|style|base|meta)$/i;

function isUnsafe(key: string, value: unknown): boolean {
  const name = key.toLowerCase();
  if (MARKUP_PROPS.has(name)) return true;
  if (typeof value !== "string") return false;
  if (URL_PROPS.has(name)) {
    // Browsers skip control characters and spaces inside the scheme.
    // eslint-disable-next-line no-control-regex
    const url = value.replace(/[\u0000-\u0020]/g, "").toLowerCase();
    return /^(javascript|vbscript):/.test(url) || /^data:text\/html/.test(url);
  }
  return ELEMENT_PROPS.has(name) && RUNNABLE_TAGS.test(value.trim());
}

/** Objects already found clean; they are not walked again. */
const clean = new WeakSet<object>();

/**
 * Remove props that could run code from config-provided props, at any depth.
 * Returns the same object when there is nothing to remove.
 */
export function stripUnsafeProps<T>(value: T): T {
  if (Array.isArray(value)) {
    if (clean.has(value)) return value;
    clean.add(value); // also ends cycles
    const items = value.map((item) => stripUnsafeProps(item));
    if (items.every((item, i) => item === value[i])) return value;
    clean.delete(value);
    return items as T;
  }
  if (!isPlainObject(value) || clean.has(value)) return value;

  clean.add(value);
  let changed = false;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isUnsafe(key, item)) {
      changed = true;
      warnDev(
        `Removed the prop "${key}" from the form's config because it can run ` +
          `code. Pass it in JSX or in the provider's inputs if you need it.`,
      );
      continue;
    }
    result[key] = stripUnsafeProps(item);
    if (result[key] !== item) changed = true;
  }
  if (!changed) return value;
  clean.delete(value);
  return result as T;
}
