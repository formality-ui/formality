// @formality-ui/core - Config Normalization
//
// Config often comes from a database or a generator and is slightly wrong.
// These functions turn it into what the rest of the code expects: a bad part is
// dropped with a development warning, so it can neither crash the form nor
// quietly mean something else. Correct config is returned unchanged (same
// reference), and results are cached per object, so a warning appears once.
//
// ZERO framework dependencies

import type {
  ConditionDescriptor,
  FieldConfig,
  FormConfig,
  FormFieldsConfig,
  GroupConfig,
  InputConfig,
} from "../types";
import { isPlainObject, warnDev } from "../utils";
import { isSafeTag, stripUnsafeProps } from "./sanitize";

type Bag = Record<string, unknown>;

const isObject = (value: unknown): value is Bag =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const cache = new WeakMap<object, unknown>();
function cached<T>(source: object, make: () => T): T {
  if (!cache.has(source)) cache.set(source, make());
  return cache.get(source) as T;
}

/** Copy `source` only when an edit is really made. */
function editor(source: Bag) {
  let copy: Bag | undefined;
  return {
    get: (key: string) => (copy ?? source)[key],
    set(key: string, value: unknown) {
      if ((copy ?? source)[key] === value) return;
      copy ??= { ...source };
      copy[key] = value;
    },
    drop(key: string) {
      if (!(key in (copy ?? source))) return;
      copy ??= { ...source };
      delete copy[key];
    },
    done: () => copy ?? source,
  };
}
type Editor = ReturnType<typeof editor>;

const dropNulls = (edit: Editor, keys: readonly string[]) =>
  keys.forEach((key) => edit.get(key) === null && edit.drop(key));

/** Databases and generators like to write booleans as text. */
function fixBooleans(edit: Editor, keys: readonly string[]) {
  for (const key of keys) {
    const value = edit.get(key);
    if (value === "true") edit.set(key, true);
    if (value === "false") edit.set(key, false);
  }
}

function normalizeNames(value: unknown, where: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.every((v) => typeof v === "string")
      ? value
      : value.filter((v) => typeof v === "string");
  }
  warnDev(`${where}: \`subscribesTo\` must be a list of field names. Ignored.`);
  return undefined;
}

// ── Conditions ──────────────────────────────────────────────────────────────

const VALUE_MATCHERS = ["is", "truthy", "isTruthy", "isValid", "isDisabled"];
const CONDITION_KEYS = [
  "when",
  "selectWhen",
  ...VALUE_MATCHERS,
  "disabled",
  "visible",
  "set",
  "selectSet",
  "subscribesTo",
];
const CONDITION_FLAGS = [
  "truthy",
  "isTruthy",
  "isValid",
  "isDisabled",
  "disabled",
  "visible",
];

/** Words that look like a comparison. Ignoring one would match any value. */
const LOOKS_LIKE_MATCHER =
  /^(equals?|eq|value|values|not|in|is_?not|isNot|not_?equals?|neq?|gte?|lte?|greater.*|less.*|min|max|between|contains|includes|matches|pattern|regex|one_?of|oneOf|not_?in|notIn|any_?of|anyOf|exists|empty|is_?empty|isEmpty|isNotEmpty|falsy|isFalsy|operator|op|comparison|[=!<>]+)$/i;

/** Harmless bookkeeping that people keep next to a rule. */
const IS_NOTE =
  /^(_.*|\$.*|id|key|name|label|title|description|comment|note)$/i;

/** @returns false when the rule cannot be trusted and must not apply. */
function checkWords(source: Bag, known: string[], where: string): boolean {
  let usable = true;
  const hasMatcher = VALUE_MATCHERS.some(
    (key) => source[key] !== undefined && source[key] !== null,
  );
  for (const key of Object.keys(source)) {
    if (known.includes(key) || source[key] === undefined || IS_NOTE.test(key)) {
      continue;
    }
    if (LOOKS_LIKE_MATCHER.test(key) && !hasMatcher) {
      usable = false;
      warnDev(
        `${where}: unknown matcher "${key}". The rule is skipped, because ` +
          `without it the rule would match any value. Use "is", "truthy", ` +
          `"isValid" or "isDisabled", or write a \`selectWhen\` expression.`,
      );
    } else {
      warnDev(`${where}: unknown key "${key}" in a condition is ignored.`);
    }
  }
  return usable;
}

function normalizeCondition(
  source: unknown,
  where: string,
): ConditionDescriptor | null {
  if (!isObject(source)) {
    warnDev(`${where}: a condition must be an object. Ignored.`);
    return null;
  }
  if (!checkWords(source, CONDITION_KEYS, where)) return null;

  const edit = editor(source);

  // `is: null` and `set: null` are real values. In a database row, where every
  // unused column is null, they only mean "not used".
  const isRow = CONDITION_KEYS.some(
    (key) => key !== "is" && key !== "set" && source[key] === null,
  );
  const hasTruthy = [source.truthy, source.isTruthy].some(
    (v) => v !== undefined && v !== null,
  );
  if (source.is === null && (isRow || hasTruthy)) edit.drop("is");
  if (source.set === null && isRow) edit.drop("set");
  dropNulls(
    edit,
    CONDITION_KEYS.filter((key) => key !== "is" && key !== "set"),
  );
  fixBooleans(edit, CONDITION_FLAGS);

  const alias = edit.get("isTruthy");
  if (alias !== undefined) {
    if (edit.get("truthy") === undefined) edit.set("truthy", alias);
    edit.drop("isTruthy");
  }

  const when = edit.get("when");
  if (isPlainObject(when)) {
    const matchers = editor(when);
    for (const [field, matcher] of Object.entries(when)) {
      if (!isPlainObject(matcher)) continue;
      if (!checkWords(matcher, VALUE_MATCHERS, `${where}, "${field}"`)) {
        return null;
      }
      const fix = editor(matcher);
      const rowLike = VALUE_MATCHERS.some(
        (key) => key !== "is" && matcher[key] === null,
      );
      if (matcher.is === null && rowLike) fix.drop("is");
      dropNulls(fix, VALUE_MATCHERS.slice(1));
      fixBooleans(fix, VALUE_MATCHERS.slice(1));
      matchers.set(field, fix.done());
    }
    edit.set("when", matchers.done());
  } else if (when !== undefined && typeof when !== "string") {
    warnDev(`${where}: \`when\` must be a field name or an object. Ignored.`);
    edit.drop("when");
  }

  const names = normalizeNames(edit.get("subscribesTo"), where);
  if (names) edit.set("subscribesTo", names);
  else edit.drop("subscribesTo");

  return edit.done() as ConditionDescriptor;
}

const NO_CONDITIONS: ConditionDescriptor[] = [];

/** Turn whatever was stored as `conditions` into a list of usable rules. */
export function normalizeConditions(
  source: unknown,
  where = "Condition",
): ConditionDescriptor[] {
  if (source === undefined || source === null) return NO_CONDITIONS;
  if (typeof source !== "object") {
    warnDev(`${where}: \`conditions\` must be a list. Ignored.`);
    return NO_CONDITIONS;
  }
  return cached(source, () => {
    if (!Array.isArray(source)) {
      warnDev(`${where}: \`conditions\` must be a list; read as one rule.`);
      const rule = normalizeCondition(source, where);
      return rule ? [rule] : NO_CONDITIONS;
    }
    const rules = source.map((rule) => normalizeCondition(rule, where));
    const result = rules.every((rule, i) => rule !== null && rule === source[i])
      ? source
      : rules.filter((rule) => rule !== null);
    cache.set(result, result); // normalizing twice is a no-op
    return result;
  });
}

// ── Fields ──────────────────────────────────────────────────────────────────

/** Options for which `null` has no meaning of its own (§6.4.5 lists the rest). */
const NULL_MEANS_UNSET = [
  "type",
  "label",
  "title",
  "disabled",
  "hidden",
  "order",
  "recordKey",
  "debounce",
  "rules",
  "validator",
  "props",
  "selectProps",
  "conditions",
  "subscribesTo",
  "provideState",
  "passSubscriptions",
  "passSubscriptionsAs",
];

function toRegExp(value: unknown, where: string): RegExp | undefined {
  if (value instanceof RegExp) return value;
  if (typeof value === "string") {
    try {
      const literal = /^\/(.+)\/([dgimsuvy]*)$/s.exec(value);
      return literal ? new RegExp(literal[1], literal[2]) : new RegExp(value);
    } catch {
      // fall through to the warning
    }
  }
  warnDev(`${where}: \`rules.pattern\` is not a valid pattern. Ignored.`);
  return undefined;
}

function normalizeRules(source: Bag, where: string): Bag {
  const edit = editor(source);
  fixBooleans(edit, ["required"]);
  const pattern = source.pattern;
  if (pattern === null) {
    edit.drop("pattern");
  } else if (pattern !== undefined && !(pattern instanceof RegExp)) {
    if (isObject(pattern)) {
      const value = toRegExp(pattern.value, where);
      if (!value) edit.drop("pattern");
      else if (value !== pattern.value) {
        edit.set("pattern", { ...pattern, value });
      }
    } else {
      const value = toRegExp(pattern, where);
      if (value) edit.set("pattern", value);
      else edit.drop("pattern");
    }
  }
  return edit.done();
}

const EMPTY_FIELD: FieldConfig = {};

/** Repair one field's config. */
export function normalizeFieldConfig(
  name: string,
  source: unknown,
): FieldConfig {
  const where = `Field "${name}"`;
  if (!isObject(source)) {
    if (source !== undefined) {
      warnDev(`${where}: its config must be an object. Using defaults.`);
    }
    return EMPTY_FIELD;
  }
  return cached(source, () => {
    const edit = editor(source);
    dropNulls(edit, NULL_MEANS_UNSET);
    fixBooleans(edit, [
      "disabled",
      "hidden",
      "provideState",
      "passSubscriptions",
    ]);

    for (const key of ["label", "title"]) {
      const value = edit.get(key);
      if (isPlainObject(value) || Array.isArray(value)) {
        warnDev(`${where}: \`${key}\` must be text. Ignored.`);
        edit.drop(key);
      }
    }
    for (const key of ["props", "rules"]) {
      const value = edit.get(key);
      if (value !== undefined && !isObject(value)) {
        warnDev(`${where}: \`${key}\` must be an object. Ignored.`);
        edit.drop(key);
      }
    }
    const { props, rules, selectProps } = edit.done();
    if (props) edit.set("props", stripUnsafeProps(props));
    if (selectProps) edit.set("selectProps", stripUnsafeProps(selectProps));
    if (rules) edit.set("rules", normalizeRules(rules as Bag, where));

    const conditions = edit.get("conditions");
    if (conditions !== undefined) {
      edit.set("conditions", normalizeConditions(conditions, where));
    }
    const names = normalizeNames(edit.get("subscribesTo"), where);
    if (names) edit.set("subscribesTo", names);
    else edit.drop("subscribesTo");

    const result = edit.done() as FieldConfig;
    cache.set(result, result);
    return result;
  });
}

const EMPTY_FIELDS: FormFieldsConfig = {};

/** Repair a form's `config`. */
export function normalizeFieldsConfig(source: unknown): FormFieldsConfig {
  if (!isObject(source)) {
    if (source !== undefined) {
      warnDev("Form: `config` must be an object. Using an empty one.");
    }
    return EMPTY_FIELDS;
  }
  return cached(source, () => {
    const edit = editor(source);
    for (const [name, field] of Object.entries(source)) {
      edit.set(name, normalizeFieldConfig(name, field));
    }
    return edit.done() as FormFieldsConfig;
  });
}

// ── Form ────────────────────────────────────────────────────────────────────

function normalizeInput(type: string, source: Bag): Partial<InputConfig> {
  const edit = editor(source);
  const { component, template } = source;
  const isBad = (value: unknown) =>
    value !== undefined &&
    (value === null ||
      (typeof value !== "function" && typeof value !== "object"));

  if (typeof component === "string") {
    if (!isSafeTag(component)) {
      warnDev(
        `Input type "${type}": the element "${component}" is not allowed in ` +
          `formConfig.inputs. Use a component.`,
      );
      edit.drop("component");
    }
  } else if (isBad(component)) {
    edit.drop("component");
  }
  if (isBad(template)) edit.drop("template");
  if (source.props === null) edit.drop("props");
  else if (source.props) edit.set("props", stripUnsafeProps(source.props));
  return edit.done() as Partial<InputConfig>;
}

const EMPTY_FORM: FormConfig = {};

/** Repair a form's `formConfig`. */
export function normalizeFormConfig(source: unknown): FormConfig {
  if (!isObject(source)) {
    if (source !== undefined && source !== null) {
      warnDev("Form: `formConfig` must be an object. Ignored.");
    }
    return EMPTY_FORM;
  }
  return cached(source, () => {
    const edit = editor(source);
    dropNulls(edit, Object.keys(source));

    const { inputs, groups, defaultFieldProps, selectDefaultFieldProps } =
      edit.done();
    // The function form is code, not stored data, so it is trusted as is.
    if (isObject(inputs)) {
      const kinds = editor(inputs);
      for (const [type, input] of Object.entries(inputs)) {
        if (isObject(input)) kinds.set(type, normalizeInput(type, input));
        else kinds.drop(type);
      }
      edit.set("inputs", kinds.done());
    } else if (inputs !== undefined && typeof inputs !== "function") {
      edit.drop("inputs");
    }

    if (isObject(groups)) {
      const sections = editor(groups);
      for (const [name, group] of Object.entries(groups)) {
        const where = `Group "${name}"`;
        if (!isObject(group)) {
          sections.set(name, {});
          continue;
        }
        const fix = editor(group);
        if (group.conditions !== undefined) {
          fix.set("conditions", normalizeConditions(group.conditions, where));
        }
        const names = normalizeNames(group.subscribesTo, where);
        if (names) fix.set("subscribesTo", names);
        else fix.drop("subscribesTo");
        sections.set(name, fix.done() as GroupConfig);
      }
      edit.set("groups", sections.done());
    } else {
      edit.drop("groups");
    }

    if (defaultFieldProps) {
      edit.set("defaultFieldProps", stripUnsafeProps(defaultFieldProps));
    }
    if (selectDefaultFieldProps) {
      edit.set(
        "selectDefaultFieldProps",
        stripUnsafeProps(selectDefaultFieldProps),
      );
    }
    return edit.done() as FormConfig;
  });
}
