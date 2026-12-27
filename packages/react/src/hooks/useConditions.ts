// @formality-ui/react - useConditions Hook
// Evaluates conditions against current field values

import { useEffect, useMemo, useReducer, useRef } from "react";
import { useFormState as useRHFFormState } from "react-hook-form";
import {
  evaluateConditions,
  inferFieldsFromConditions,
  isSameValue,
  normalizeConditions,
  usesDisabledState,
  type ConditionResult,
  type FieldStateInput,
} from "@formality-ui/core";
import type { ConditionDescriptor, FormFieldsConfig } from "@formality-ui/core";
import { useFormContext } from "../context/FormContext";
import { useFormInternals } from "../context/FormInternals";
import { useFieldValues } from "./useFieldValues";
import { useInferredInputs } from "./useInferredInputs";
import { useStable } from "./useStable";

interface UseConditionsOptions {
  /** Conditions to evaluate */
  conditions: ConditionDescriptor[];

  /** Explicit field subscriptions */
  subscribesTo?: string[];

  /** Additional props for expression context */
  props?: Record<string, unknown>;

  /** Optional: All field configs for computing disabled states in fieldStates */
  allFieldsConfig?: FormFieldsConfig;
}

const NO_RESULT: ConditionResult = {
  disabled: undefined,
  visible: undefined,
  setValue: undefined,
  hasDisabledCondition: false,
  hasVisibleCondition: false,
  hasSetCondition: false,
};

/** Disabled states settle quickly; a contradiction never does. */
const MAX_DISABLED_PASSES = 10;

/** Do these rules look at validity, touched or dirty state? */
const usesFieldState = (conditions: ConditionDescriptor[]) =>
  /"isValid"|\b(isTouched|isDirty|isValidating|error|invalid)\b/.test(
    JSON.stringify(conditions),
  );

const ownConfig = (config: FormFieldsConfig | undefined, name: string) =>
  config && Object.prototype.hasOwnProperty.call(config, name)
    ? config[name]
    : undefined;

/**
 * Evaluates conditions against current field values
 *
 * This hook:
 * 1. Infers which fields to watch from conditions
 * 2. Subscribes to those fields via useWatch
 * 3. Evaluates conditions whenever watched values change
 *
 * Implements the condition evaluation rules:
 * - disabled: OR logic (any true = disabled)
 * - visible: AND logic (any false = hidden)
 * - setValue: last matching condition wins
 *
 * When a rule asks whether another field is disabled, that field's own rules are
 * evaluated too (and theirs, if they ask the same), over every field involved.
 * A cycle is resolved by repeating until the answer is stable.
 *
 * The result keeps its identity until its content changes.
 *
 * @param options - Conditions and subscription config
 * @returns Evaluation result with disabled, visible, and setValue states
 *
 * @example
 * ```tsx
 * const result = useConditions({
 *   conditions: [
 *     { when: 'signed', is: false, disabled: true },
 *     { when: 'archived', truthy: true, visible: false },
 *   ],
 * });
 * // result.disabled === true when signed is false
 * // result.visible === false when archived is truthy
 * ```
 */
export function useConditions(options: UseConditionsOptions): ConditionResult {
  const { subscribesTo, allFieldsConfig } = options;
  const conditions = normalizeConditions(options.conditions);
  const props = useStable(options.props);
  const { record, methods } = useFormContext();
  const { keyOf, registry } = useFormInternals();

  const ownFields = useInferredInputs({ conditions, subscribesTo });

  // The fields whose disabled state matters, and everything that decides it.
  const { sources, watchFields } = useMemo(() => {
    const found = new Set<string>();
    const watched = new Set(ownFields);
    const queue = usesDisabledState(conditions) ? [...ownFields] : [];
    for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
      if (found.has(name)) continue;
      found.add(name);
      const rules = ownConfig(allFieldsConfig, name)?.conditions ?? [];
      const targets = inferFieldsFromConditions(rules);
      targets.forEach((target) => watched.add(target));
      if (usesDisabledState(rules)) queue.push(...targets);
    }
    return { sources: [...found], watchFields: [...watched] };
  }, [ownFields, conditions, allFieldsConfig]);

  const watchedValues = useFieldValues(watchFields);

  // Those fields can also be disabled by a prop or by their group.
  const readOuter = () =>
    sources.map((name) => registry.getOuterDisabled(name));
  const outerDisabled = useStable(readOuter());
  const outerRef = useRef(outerDisabled);
  outerRef.current = outerDisabled;
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (sources.length === 0) return;
    const check = () => {
      if (!isSameValue(readOuter(), outerRef.current)) render();
    };
    check();
    return registry.subscribe(check);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `readOuter` only uses these
  }, [sources, registry]);

  // Subscribe to errors/touched/dirty only when a rule depends on them.
  const needsFieldState = useMemo(
    () => usesFieldState(conditions),
    [conditions],
  );
  const watchKeys = useMemo(() => watchFields.map(keyOf), [watchFields, keyOf]);
  const liveState = useRHFFormState({
    control: methods.control,
    name: watchKeys as any,
    disabled: !needsFieldState,
  });
  if (needsFieldState) {
    void [liveState.errors, liveState.touchedFields, liveState.dirtyFields];
  }

  const result = useMemo(() => {
    if (conditions.length === 0) return NO_RESULT;

    const fieldValues: Record<string, unknown> = {};
    const fieldStates: Record<string, FieldStateInput> = {};
    watchFields.forEach((name, i) => {
      const state = methods.getFieldState(name as any);
      fieldValues[name] = watchedValues[i];
      fieldStates[name] = {
        value: watchedValues[i],
        isTouched: state.isTouched,
        isDirty: state.isDirty,
        error: state.error,
        invalid: state.invalid,
        isValidating: false,
      };
    });

    for (let pass = 0; pass < MAX_DISABLED_PASSES; pass++) {
      const before = sources.map((name) => fieldStates[name]?.disabled);
      const after = sources.map((name, i) => {
        const field = ownConfig(allFieldsConfig, name);
        return (
          outerDisabled[i]?.prop ??
          field?.disabled ??
          evaluateConditions({
            conditions: field?.conditions ?? [],
            fieldValues,
            fieldStates,
            record,
            props: { name },
          }).disabled ??
          outerDisabled[i]?.group ??
          false
        );
      });
      sources.forEach((name, i) => {
        fieldStates[name] = { ...fieldStates[name], disabled: after[i] };
      });
      if (after.every((value, i) => value === before[i])) break;
    }

    return evaluateConditions({
      conditions,
      fieldValues,
      fieldStates,
      record,
      props,
    });
    // `liveState` changes identity whenever a state read above may have changed.
  }, [
    conditions,
    watchFields,
    watchedValues,
    sources,
    outerDisabled,
    allFieldsConfig,
    record,
    props,
    methods,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    liveState,
  ]);

  return useStable(result);
}
