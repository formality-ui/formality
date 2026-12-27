// @formality-ui/core - Derived Values
// Applies `set` / `selectSet` rules to a set of values, outside any framework.
// ZERO framework dependencies

import type { ConditionDescriptor, FormFieldsConfig } from "../types";
import { isSameValue, own } from "../utils";
import { quietly } from "../expression/evaluate";
import { evaluateConditions, inferFieldsFromConditions } from "./evaluate";

/** Read `name`, or follow it as a path when it is not a field itself. */
export function readValue(
  values: Record<string, unknown>,
  name: string,
): unknown {
  if (Object.prototype.hasOwnProperty.call(values, name)) return values[name];
  if (!name.includes(".")) return undefined;
  return name
    .split(".")
    .reduce<unknown>(
      (at, key) =>
        typeof at === "object" && at !== null
          ? own(at as Record<string, unknown>, key)
          : undefined,
      values,
    );
}

/** Can the outcome of these rules depend on whether a field is disabled? */
export function usesDisabledState(conditions: ConditionDescriptor[]): boolean {
  const mentions = (value: unknown): boolean =>
    typeof value === "function" ||
    (typeof value === "string" && /\bdisabled\b/.test(value)) ||
    (typeof value === "object" &&
      value !== null &&
      Object.values(value).some(mentions));
  return conditions.some(
    (rule) =>
      rule.isDisabled !== undefined ||
      (typeof rule.when === "object" &&
        Object.values(rule.when).some(
          (m) =>
            typeof m === "object" && m !== null && m.isDisabled !== undefined,
        )) ||
      mentions(rule.selectWhen) ||
      mentions(rule.selectSet),
  );
}

const MAX_PASSES = 10;

/**
 * Apply the `set` / `selectSet` rules that already match, so a form can open
 * with its derived values in place. Rules may feed each other; if they never
 * settle, `values` is returned unchanged.
 *
 * @param config - Field configs
 * @param values - Values by field name
 * @param record - Record for `record.*` expressions
 * @param only - Limit to these fields
 */
export function resolveDerivedValues(
  config: FormFieldsConfig,
  values: Record<string, unknown>,
  record?: Record<string, unknown>,
  only?: (name: string) => boolean,
): Record<string, unknown> {
  const rules = Object.entries(config).filter(
    ([name, field]) =>
      field.conditions?.some(
        (c) => c.set !== undefined || c.selectSet !== undefined,
      ) &&
      (!only || only(name)),
  );
  if (rules.length === 0) return values;

  let result = values;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let changed = false;
    for (const [name, field] of rules) {
      const conditions = field.conditions ?? [];
      const fieldValues: Record<string, unknown> = {};
      for (const watched of [
        ...inferFieldsFromConditions(conditions),
        ...(field.subscribesTo ?? []),
      ]) {
        fieldValues[watched] = readValue(result, watched);
      }
      const { hasSetCondition, setValue } = quietly(() =>
        evaluateConditions({
          conditions,
          fieldValues,
          record,
          props: { name },
        }),
      );
      if (
        hasSetCondition &&
        setValue !== undefined &&
        !isSameValue(result[name], setValue)
      ) {
        result = { ...result, [name]: setValue };
        changed = true;
      }
    }
    if (!changed) return result;
  }
  return values;
}
