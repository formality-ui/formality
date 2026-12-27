// @formality-ui/react - useField Hook
// RHF Controller integration for a single Field (PRD §1.3.3 / §5.3 / §20)

import {
  useMemo,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  createElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  Controller,
  type ControllerFieldState,
  type UseFormStateReturn,
  type FieldValues,
} from "react-hook-form";
import {
  mergeInputConfigs,
  resolveInputConfig,
  mergeFieldProps,
  resolveLabel,
  parse,
  format,
  runValidator,
  resolveErrorMessage,
  resolveFieldOverType,
  createErrorMessages,
  isSameValue,
} from "@formality-ui/core";
import type {
  FieldConfig,
  InputConfig,
  ValidatorSpec,
} from "@formality-ui/core";
import type { FormalityFieldComponentProps } from "../overlays";
import { useFormContext } from "../context/FormContext";
import { useFormInternals } from "../context/FormInternals";
import { useConfigContext } from "../context/ConfigContext";
import { useGroupContext } from "../context/GroupContext";
import { useConditions } from "../hooks/useConditions";
import { usePropsEvaluation } from "../hooks/usePropsEvaluation";
import { useInferredInputs } from "../hooks/useInferredInputs";
import { useSubscriptions } from "../hooks/useSubscriptions";
import { useFieldValues } from "../hooks/useFieldValues";
import { makeProxyState } from "../utils/makeProxyState";
import { decodeFormState } from "../utils/fieldKeys";
import { isShallowEqual, nextLiveView, type LiveView } from "../utils/liveView";
import type { CustomFieldState } from "../types";

/** Drawn when neither the field's type nor `textField` can be drawn. */
const BARE_INPUT: InputConfig = { component: "input", defaultValue: "" };

const NO_CONDITIONS: NonNullable<FieldConfig["conditions"]> = [];
const NO_NAMES: string[] = [];
const NO_FIELD: FieldConfig = {};

/** Can React draw this? (function, tag name, or memo/forwardRef object) */
const isDrawable = (component: unknown): boolean =>
  typeof component === "function" ||
  (typeof component === "string" && component !== "") ||
  (typeof component === "object" &&
    component !== null &&
    "$$typeof" in component);

const ownEntry = <T,>(
  source: Record<string, T> | undefined,
  key: string,
): T | undefined =>
  source && Object.prototype.hasOwnProperty.call(source, key)
    ? source[key]
    : undefined;

/**
 * How often a rule may set the same field without anyone typing. Chains of
 * rules need a handful; rules that feed each other would never stop.
 */
const MAX_RULE_RUNS = 20;
/** A pause this long means the runs are not one runaway chain. */
const RULE_RUN_PAUSE_MS = 1000;

const isSameList = (a: unknown[] | undefined, b: unknown[]) =>
  a !== undefined &&
  a.length === b.length &&
  a.every((v, i) => Object.is(v, b[i]));

function useShallowStable<T extends Record<string, unknown>>(value: T): T {
  const ref = useRef(value);
  if (!isShallowEqual(ref.current, value)) ref.current = value;
  return ref.current;
}

/** One decoded form state per view, so its identity follows the view's. */
const decodedViews = new WeakMap<object, object>();
function decodedView<T extends object>(view: T): T {
  if (!decodedViews.has(view)) decodedViews.set(view, decodeFormState(view));
  return decodedViews.get(view) as T;
}

/**
 * Parameters for {@link useField}.
 *
 * Mirrors the subset of `FieldProps` (in `../components/Field`) that the hook
 * consumes as the single seam for **RHF Controller integration** (gap_analysis.md
 * **G6**; PRD §1.3.3).
 *
 * Per PRD §1.3.3, `hooks/useField` is the module that owns **RHF Controller
 * integration** for a field — "Uses Core: transform/pipeline, validation/
 * validate". This interface is the **input contract** for that module: it
 * carries the field identity + the overrides + the passthrough props threaded
 * into the parse/format pipeline (§5.3.5), change handler (§5.3.6), validation
 * wiring (§5.3.7), forwardRef delivery (§20.1), and template/host rendering
 * (§5.3.8).
 *
 * Generic over `TName` (default `string`) so a narrowed name type from
 * `FieldProps<TName>` can be threaded straight through (PRD §C.4 / T2.1). The
 * default keeps a bare `UseFieldParams` identical to `UseFieldParams<string>`.
 *
 * @template TName - Field name literal/union type (default `string`).
 */
export interface UseFieldParams<TName extends string = string> {
  /**
   * Field name (must match a key in Form's config). When `TName` is narrowed,
   * this is checked against `TName` at compile time.
   */
  name: TName;

  /** Override the input type resolved from config. */
  type?: string;

  /**
   * Override disabled state. Highest priority in the §5.3.4 disabled
   * resolution (prop > condition > config).
   */
  disabled?: boolean;

  /** Override hidden state (inverse of visible). */
  hidden?: boolean;

  /**
   * Whether to register this field in Form's field registry (default `true`).
   *
   * NOTE: the registration `useEffect` itself is OWNED by the `<Field>`
   * component (contract bullet b) — this flag is threaded through so a future
   * direct-hook consumer can opt out. `useField` does NOT call
   * `registerField`/`unregisterField`.
   */
  shouldRegister?: boolean;

  /**
   * Per-field input-config override. Merged at the highest-priority layer over
   * provider/form config (e.g. per-field debounce). See `resolveInputConfig`.
   */
  inputConfig?: Partial<InputConfig>;

  /**
   * Optional render-prop. Applied INSIDE the hook's Controller render callback
   * (§5.3.8) against {@link UseFieldReturn}, so the render-prop always sees the
   * live `fieldState`/`formState`/`fieldProps` values.
   */
  children?: ReactNode | ((api: UseFieldReturn) => ReactNode);

  /**
   * Additional props forwarded to the input component (the 8-layer
   * `componentProps` merge layer, §5.3.2). Captured by `mergeFieldProps`.
   */
  [key: string]: unknown;
}

/**
 * Return value of {@link useField}.
 *
 * **Structurally identical** to `FieldRenderAPI` (in `../components/Field`) —
 * the data the render layer (template / host / render-prop `children`) consumes.
 * This equivalence is enforced bidirectionally by
 * `__typechecks__/useField.test-d.ts`.
 *
 * Per PRD §1.3.3, the hook owns the RHF Controller integration, so the fields
 * below are exactly the Controller-produced state the render layer needs:
 * `fieldState` + `formState` come from the Controller render callback;
 * `renderedField` is the RAW rendered input (template/component/host) when
 * visible, `null` when hidden (the Controller mounts ONLY when visible, so
 * hidden fields are not RHF-registered — §5.3.8 / §20);
 * `fieldProps` is the final 8-layer-merged props (§5.3.2, via `mergeFieldProps`);
 * `watchers` is the map of fields currently watching this field (§5.3.1 step 3).
 */
export interface UseFieldReturn {
  /**
   * RHF field state from the Controller render callback
   * (`invalid` / `isTouched` / `isDirty` / `error` / …).
   */
  fieldState: ControllerFieldState;

  /**
   * The RAW rendered input (template / component / host element), or `null`
   * when the field is not visible. The render-prop `children` is applied
   * INSIDE the Controller render callback that produces this element.
   */
  renderedField: ReactNode;

  /**
   * Final merged props passed to the input — the output of the 8-layer
   * `mergeFieldProps` pipeline (§5.3.2).
   */
  fieldProps: Record<string, unknown>;

  /**
   * Map of fields watching this field (`true` = currently subscribed). Populated
   * via the watcher-setter registered with `useSubscriptions` (§5.3.1 step 3).
   */
  watchers: Record<string, boolean>;

  /**
   * RHF form state from the Controller. Typed as `UseFormStateReturn<FieldValues>`
   * to match `FieldRenderAPI` exactly (NOT bare `UseFormStateReturn`).
   */
  formState: UseFormStateReturn<FieldValues>;
}

/**
 * useField — RHF Controller integration for a single Field (PRD §1.3.3 / §20).
 *
 * This hook owns the **entire** Controller lifecycle for one field: it reads
 * the form/config/group contexts, resolves the input config, sets up watchers
 * + subscriptions + conditions, builds the setValue effect (ref pattern,
 * §7.1.1), resolves the disabled/visible/label state, builds the validation
 * rules + change handler, mounts the `<Controller>` element with its full
 * render callback (format → state injection → `mergeFieldProps` 8-layer merge →
 * forwardRef delivery §20.1/§20.4 → template/host/component → render-prop
 * `children`), and returns the {@link UseFieldReturn}.
 *
 * ## Responsibilities (PRD §1.3.3 + §5.3.x + §20)
 *
 * - **Controller integration** — wraps RHF's `<Controller>` render callback.
 *   The `<Controller>` mounts ONLY when the field is visible (the
 *   `renderedField` is `null` when hidden), preserving the
 *   conditionally-hidden-field invariant (hidden fields are NOT RHF-registered).
 * - **Parse/format pipeline (§5.3.5)** — Core `parse` / `format` from
 *   `@formality-ui/core` (`transform/pipeline`).
 * - **Change handler (§5.3.6)** — `changeField` + watcher fan-out.
 * - **Validation (§5.3.7)** — Core `runValidator` / `resolveErrorMessage`
 *   (`validation/validate`).
 * - **forwardRef delivery (§20.1)** — delivers the input's ref via the merged
 *   props' `forwardRef` key (the CURRENT implemented behavior — NOT the legacy
 *   `ref` key shown in the stale §5.3.2 pseudo-code). The host-element path
 *   (§20.4 narrow exception) translates `forwardRef` back into React's special
 *   `ref` key for string components.
 * - **Props merge (§5.3.2)** — `resolveInputConfig` + `resolveLabel` +
 *   `mergeFieldProps` (the 8-layer merge).
 * - **Template/host render (§5.3.8)** — produces the RAW `renderedField`.
 *
 * It consumes these context hooks (`useFormContext`, `useConfigContext`,
 * `useGroupContext`) and composed hooks (`useConditions`, `usePropsEvaluation`,
 * `useInferredInputs`, `useSubscriptions`), and the Core fns above.
 *
 * NOTE: field **registration** (`registerField`/`unregisterField`) is OWNED by
 * the `<Field>` component (contract bullet b), NOT this hook. The hook reads
 * `useFormContext()` for everything else (config, methods, changeField,
 * setFieldValidating, register/unregisterWatcherSetter).
 *
 * @param params - Field parameters (see {@link UseFieldParams}).
 * @returns The Controller-produced state + the RAW rendered input
 *   (see {@link UseFieldReturn}).
 *
 * @example
 * ```tsx
 * // Direct hook usage (custom layout):
 * function MyField() {
 *   const { renderedField, fieldState } = useField({ name: "email" });
 *   return <div className={fieldState.error ? "has-error" : ""}>{renderedField}</div>;
 * }
 *
 * // Equivalent via the thin wrapper component:
 * <Field name="email" />;
 * ```
 */
export function useField<TName extends string = string>({
  name,
  type: typeProp,
  disabled: disabledProp,
  hidden: hiddenProp,
  children,
  inputConfig: inputConfigProp,
  ...restProps
}: UseFieldParams<TName>): UseFieldReturn {
  const {
    config,
    formConfig,
    methods,
    registerWatcherSetter,
    unregisterWatcherSetter,
    changeField,
    setFieldValidating,
  } = useFormContext();
  const { keyOf, epoch, onReset, registry } = useFormInternals();
  const restPropsStable = useShallowStable(restProps);

  const providerConfig = useConfigContext();
  const groupContext = useGroupContext();

  // Other fields' `isDisabled` rules need to know this. Written while rendering,
  // so that they are right the first time; later changes are announced.
  const isGroupDisabled = groupContext.state.isDisabled;
  registry.setOuterDisabled(name, {
    prop: disabledProp,
    group: isGroupDisabled,
  });
  const isAnnounced = useRef(false);
  useEffect(() => {
    if (isAnnounced.current || disabledProp || isGroupDisabled) {
      registry.notify();
    }
    isAnnounced.current = true;
  }, [registry, disabledProp, isGroupDisabled]);

  // Get field config
  const fieldConfig: FieldConfig = ownEntry(config, name) ?? NO_FIELD;

  // Resolve type
  const requestedType = typeProp ?? fieldConfig.type;
  const type = requestedType ?? "textField";

  // Resolve input config (merge provider + form + prop)
  const { inputConfig, isUnknownType } = useMemo(() => {
    const mergedInputs = mergeInputConfigs(
      providerConfig.inputs,
      formConfig.inputs,
    );
    // inputConfig prop has highest priority
    const withProp = (base: InputConfig): InputConfig =>
      inputConfigProp ? ({ ...base, ...inputConfigProp } as InputConfig) : base;

    const own = ownEntry(mergedInputs, type);
    if (own && isDrawable(withProp(own).component)) {
      return { inputConfig: withProp(own), isUnknownType: false };
    }

    // The type is not registered, or has no component to draw: use the default
    // text field.
    const textField = resolveInputConfig("textField", mergedInputs);
    return {
      inputConfig: withProp(
        textField && isDrawable(textField.component) ? textField : BARE_INPUT,
      ),
      isUnknownType: !inputConfigProp?.component,
    };
  }, [type, providerConfig.inputs, formConfig.inputs, inputConfigProp]);

  // Warn (in development) when the requested type cannot be drawn. The ref
  // keeps it to once per field and type across re-renders and StrictMode.
  const warnedTypeRef = useRef<string>();
  useEffect(() => {
    if (
      process.env.NODE_ENV !== "production" &&
      isUnknownType &&
      requestedType !== undefined &&
      warnedTypeRef.current !== requestedType
    ) {
      warnedTypeRef.current = requestedType;
      console.warn(
        `Field: No input type "${requestedType}" with a component found for ` +
          `field "${name}". Rendering the default text field instead. ` +
          `Make sure to define it in the provider's inputs or in formConfig.inputs.`,
      );
    }
  }, [isUnknownType, requestedType, name]);

  // === WATCHER STATE ===

  // Kept in a ref: only a consumer that reads `watchers` re-renders for it.
  const watchersRef = useRef<Record<string, boolean>>({});
  const watchersRead = useRef(false);
  const [, renderForWatchers] = useReducer((n: number) => n + 1, 0);
  const readWatchers = () => {
    watchersRead.current = true;
    return watchersRef.current;
  };

  useEffect(() => {
    registerWatcherSetter(name, (update) => {
      const before = watchersRef.current;
      const next = typeof update === "function" ? update(before) : update;
      if (isShallowEqual(before, next)) return;
      watchersRef.current = next;
      if (watchersRead.current) renderForWatchers();
    });
    return () => unregisterWatcherSetter(name);
  }, [name, registerWatcherSetter, unregisterWatcherSetter]);

  // === SUBSCRIPTIONS ===

  const inferredSubscriptions = useInferredInputs({
    selectProps: fieldConfig.selectProps,
    conditions: fieldConfig.conditions,
    subscribesTo: fieldConfig.subscribesTo,
  });

  // Merge with group subscriptions
  const allSubscriptions = useMemo(() => {
    return [
      ...new Set([...inferredSubscriptions, ...groupContext.subscriptions]),
    ];
  }, [inferredSubscriptions, groupContext.subscriptions]);

  useSubscriptions(name, allSubscriptions);

  // === CONDITIONS ===

  const conditionResult = useConditions({
    conditions: fieldConfig.conditions ?? NO_CONDITIONS,
    subscribesTo: fieldConfig.subscribesTo,
    props: { name },
    allFieldsConfig: config, // Pass all field configs for two-pass evaluation of disabled states
  });

  // === APPLY SET VALUE FROM CONDITIONS ===
  // When a condition's set/selectSet evaluates, apply the value to the field
  // Priority: field-level conditions > group-level conditions
  // Store methods.setValue in a ref to avoid dependency issues
  const setValueRef = useRef(methods.setValue);
  setValueRef.current = methods.setValue;
  const getValuesRef = useRef(methods.getValues);
  getValuesRef.current = methods.getValues;

  // Determine effective setValue: field-level takes priority over group-level
  const effectiveSetValue = useMemo(() => {
    if (conditionResult.hasSetCondition) {
      return { hasCondition: true, value: conditionResult.setValue };
    }
    if (groupContext.state.hasSetCondition) {
      return { hasCondition: true, value: groupContext.state.setValue };
    }
    return { hasCondition: false, value: undefined };
  }, [
    conditionResult.hasSetCondition,
    conditionResult.setValue,
    groupContext.state.hasSetCondition,
    groupContext.state.setValue,
  ]);

  // Rules are also applied when the form opens (Form does so before the first
  // render; this covers groups and fields that appear later).
  const isSetBlank =
    !effectiveSetValue.hasCondition || effectiveSetValue.value === undefined
      ? conditionResult.isSetBlank === true
      : false;
  const isFirstRun = useRef(true);
  const derivedRef = useRef<{ value: unknown } | null>(null);
  const runsRef = useRef({
    epoch: -1,
    count: 0,
    at: 0,
    before: undefined as unknown,
  });
  const emptyValue = resolveFieldOverType(
    fieldConfig.defaultValue,
    inputConfig.defaultValue,
  );

  const applyRule = () => {
    const opening = isFirstRun.current;
    isFirstRun.current = false;
    const currentValue = getValuesRef.current(name);
    const put = (value: unknown) =>
      // `methods` comes from the un-parameterized `useFormContext()`; the
      // generic name is a string at runtime.
      setValueRef.current(name as string, value, {
        shouldValidate: !opening, // do not greet the user with errors
        shouldDirty: true,
        shouldTouch: false,
      });

    if (
      effectiveSetValue.hasCondition &&
      effectiveSetValue.value !== undefined
    ) {
      derivedRef.current = { value: effectiveSetValue.value };
      // Only update if the value is actually different to avoid infinite loops
      if (isSameValue(currentValue, effectiveSetValue.value)) return;

      // Rules that feed each other never settle. Stop, and put back what was
      // there, so a stored config cannot freeze the page.
      const runs = runsRef.current;
      const now = Date.now();
      if (runs.epoch !== epoch.current || now - runs.at > RULE_RUN_PAUSE_MS) {
        runs.epoch = epoch.current;
        runs.count = 0;
        runs.before = currentValue;
      }
      runs.at = now;
      runs.count++;
      if (runs.count > MAX_RULE_RUNS) {
        if (runs.count === MAX_RULE_RUNS + 1) {
          console.error(
            `[Formality] Field "${name}": its set/selectSet rule keeps ` +
              `changing its own input. The rule was stopped.`,
          );
          put(runs.before);
        }
        return;
      }
      put(effectiveSetValue.value);
    } else if (isSetBlank && derivedRef.current) {
      // An operand was cleared, so the value this rule set is out of date.
      const { value } = derivedRef.current;
      derivedRef.current = null;
      if (isSameValue(currentValue, value)) put(emptyValue);
    }
  };
  const applyRuleRef = useRef(applyRule);
  applyRuleRef.current = applyRule;
  useEffect(
    () => applyRuleRef.current(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- what a rule run depends on; a new empty value is no reason to run
    [effectiveSetValue.hasCondition, effectiveSetValue.value, isSetBlank, name],
  );

  // New record: Form re-applies the fields' own rules, a group's set rule is
  // only known here.
  const hasGroupRule =
    !conditionResult.hasSetCondition && groupContext.state.hasSetCondition;
  useEffect(() => {
    if (!hasGroupRule) return;
    return onReset((kept) => {
      if (!kept.has(name)) applyRuleRef.current();
    });
  }, [hasGroupRule, name, onReset]);

  // === PROPS EVALUATION ===
  //
  // Evaluated before disabled/visible resolution so that the props-merge
  // layers (selectProps / selectDefaultFieldProps) can contribute `disabled`.
  const { providerSelectProps, formSelectProps, fieldSelectProps } =
    usePropsEvaluation({
      selectProps: fieldConfig.selectProps,
      formDefaultFieldProps: formConfig.selectDefaultFieldProps,
      providerDefaultFieldProps: providerConfig.selectDefaultFieldProps,
      subscribesTo: fieldConfig.subscribesTo,
      fieldName: name,
    });

  // === DISABLED/VISIBLE RESOLUTION ===
  //
  // `disabled` is resolved here (rather than flowing solely through the
  // props-merge pipeline) because it participates in the condition system's
  // two-pass evaluation (other fields can match on this field's `isDisabled`).
  // The resolved boolean is emitted as `coreProps.disabled`.
  //
  // To keep the documented props-merge layers (`selectProps`,
  // `selectDefaultFieldProps`, `defaultFieldProps`, `inputConfig.props`,
  // `fieldConfig.props`) able to disable a field — which they could not when
  // an always-emitted boolean `coreProps.disabled` clobbered them — the
  // resolution order consults those layers as a final fallback before
  // defaulting to `false`. The layers are consulted in `mergeFieldProps`
  // priority order (highest first), so a higher-priority layer wins.
  // See PRD §5.3.2 merge pipeline.
  const isDisabled = useMemo(() => {
    // Resolution order: prop > config > condition > group > props-merge > false
    if (disabledProp !== undefined) return disabledProp;
    if (fieldConfig.disabled !== undefined) return fieldConfig.disabled;
    if (conditionResult.hasDisabledCondition)
      return conditionResult.disabled ?? false;
    if (groupContext.state.isDisabled) return true;

    // Props-merge layers (evaluated dynamic props + static props), consulted
    // in `mergeFieldProps` priority order (highest first). Each layer may set
    // `disabled` via an evaluated expression (e.g. `selectProps: { disabled:
    // "!country" }`) or statically (e.g. `defaultFieldProps: { disabled: true }`).
    const propsLayers = [
      fieldSelectProps, // layer 2: field-level selectProps
      formSelectProps, // layer 5: form-level selectDefaultFieldProps
      providerSelectProps, // layer 7: provider-level selectDefaultFieldProps
      inputConfig.props, // layer 4: input config props
      fieldConfig.props, // layer 3: field config props
      formConfig.defaultFieldProps, // layer 6: form-level defaultFieldProps
      providerConfig.defaultFieldProps, // layer 8: provider-level defaultFieldProps
    ];
    for (const layer of propsLayers) {
      const layerDisabled = layer?.disabled;
      if (layerDisabled !== undefined) return Boolean(layerDisabled);
    }

    return false;
  }, [
    disabledProp,
    fieldConfig.disabled,
    fieldConfig.props,
    conditionResult,
    groupContext.state.isDisabled,
    fieldSelectProps,
    formSelectProps,
    providerSelectProps,
    inputConfig.props,
    formConfig.defaultFieldProps,
    providerConfig.defaultFieldProps,
  ]);

  const isVisible = useMemo(() => {
    // Resolution order: hidden group > prop > config > condition > true
    // A hidden group hides everything in it (§18.10), so a field in it must not
    // stay registered: it could block submit without being seen.
    if (!groupContext.state.isVisible) return false;
    if (hiddenProp !== undefined) return !hiddenProp;
    if (fieldConfig.hidden !== undefined) return !fieldConfig.hidden;
    if (conditionResult.hasVisibleCondition)
      return conditionResult.visible ?? true;
    return true;
  }, [
    hiddenProp,
    fieldConfig.hidden,
    conditionResult,
    groupContext.state.isVisible,
  ]);

  // Resolve label
  //
  // The evaluated provider/form `selectDefaultFieldProps` layers are threaded
  // in so a global label convention (e.g. `selectDefaultFieldProps: { label:
  // "props.name" }`) is honored per PRD §16.1. They sit below the field-level
  // sources in `resolveLabel`'s priority chain, so explicit field config still
  // wins. See `resolveLabel` for the full priority order.
  const label = useMemo(() => {
    return resolveLabel(
      name,
      fieldConfig,
      fieldSelectProps,
      restPropsStable,
      providerSelectProps,
      formSelectProps,
    );
  }, [
    name,
    fieldConfig,
    fieldSelectProps,
    restPropsStable,
    providerSelectProps,
    formSelectProps,
  ]);

  // === STATE INJECTION (provideState / passSubscriptions) ===
  //
  // FieldConfig.provideState injects the OWN field's state (value, isTouched,
  // isDirty, invalid, error) under the configured prop name (default 'state').
  // FieldConfig.passSubscriptions injects the SUBSCRIBED fields' states under
  // a prop name (default 'state', override via passSubscriptionsAs). Both are
  // documented in PRD §3.2 / §5.3 / Appendix A and exercised by
  // examples/07-advanced-features.tsx.
  //
  // `provideState` reads from the Controller's fieldState (available in the
  // render callback below); `passSubscriptions` watches the inferred
  // subscriptions here so the component re-renders when they change.
  const passSubscriptionsEnabled = fieldConfig.passSubscriptions === true;
  const provideStateEnabled = fieldConfig.provideState === true;

  // Watch subscribed field values for passSubscriptions (only when enabled to
  // avoid unnecessary subscriptions).
  const subscribedWatchNames = useMemo(
    () =>
      passSubscriptionsEnabled && allSubscriptions.length > 0
        ? allSubscriptions
        : NO_NAMES,
    [passSubscriptionsEnabled, allSubscriptions],
  );
  const subscribedValues = useFieldValues(subscribedWatchNames);

  // Build the subscribed-state map (Record<name, CustomFieldState>).
  const subscribedState = useMemo(() => {
    if (!passSubscriptionsEnabled || subscribedWatchNames.length === 0) {
      return undefined;
    }
    const result: Record<string, CustomFieldState> = {};
    subscribedWatchNames.forEach((fieldName, i) => {
      const fs = methods.getFieldState(fieldName as any);
      result[fieldName] = makeProxyState({
        value: subscribedValues[i],
        isTouched: fs.isTouched,
        isDirty: fs.isDirty,
        isValidating: fs.isValidating,
        error: fs.error as CustomFieldState["error"],
        invalid: fs.invalid,
      });
    });
    return result;
  }, [
    passSubscriptionsEnabled,
    subscribedWatchNames,
    subscribedValues,
    methods,
  ]);

  // === VALIDATION ===

  const validationRules = useMemo(() => {
    // `rules.validate` as React Hook Form defines it: a function or several.
    const custom = fieldConfig.rules?.validate as
      | ValidatorSpec
      | Record<string, ValidatorSpec>
      | null
      | undefined;
    const customChecks: ValidatorSpec[] = !custom
      ? []
      : typeof custom === "object" && !Array.isArray(custom)
        ? Object.values(custom)
        : [custom];

    return {
      ...fieldConfig.rules,
      validate: async (value: unknown) => {
        setFieldValidating(name, true);

        try {
          for (const check of customChecks) {
            const result = await runValidator(
              check,
              value,
              methods.getValues(),
              providerConfig.validators,
            );
            if (result === false || typeof result === "string") {
              return resolveErrorMessage(result, providerConfig.errorMessages);
            }
          }

          // Field-level validator
          if (fieldConfig.validator) {
            const result = await runValidator(
              fieldConfig.validator,
              value,
              methods.getValues(),
              providerConfig.validators,
            );
            if (result !== true && result !== undefined) {
              return resolveErrorMessage(result, providerConfig.errorMessages);
            }
          }

          // Type-level validator
          if (inputConfig.validator) {
            const result = await runValidator(
              inputConfig.validator,
              value,
              methods.getValues(),
              providerConfig.validators,
            );
            if (result !== true && result !== undefined) {
              return resolveErrorMessage(result, providerConfig.errorMessages);
            }
          }

          return true;
        } finally {
          setFieldValidating(name, false);
        }
      },
    };
  }, [
    fieldConfig.rules,
    fieldConfig.validator,
    inputConfig.validator,
    methods,
    providerConfig.validators,
    providerConfig.errorMessages,
    name,
    setFieldValidating,
  ]);

  // === FIELD-LEVEL PARSER/FORMATTER OVERRIDES (§6.4.3, §6.4.0) ===
  //
  // Effective parser/formatter = field-level spec ?? type-level spec, resolved
  // through the single shared `resolveFieldOverType` helper (`!== undefined`,
  // NOT `??` — so null/false/0/"" are meaningful overrides; §6.4.5). Named
  // registries (providerConfig.parsers/.formatters) stay global and are passed
  // unchanged to `parse`/`format`.
  const effectiveParser = useMemo(
    () => resolveFieldOverType(fieldConfig.parser, inputConfig.parser),
    [fieldConfig.parser, inputConfig.parser],
  );
  const effectiveFormatter = useMemo(
    () => resolveFieldOverType(fieldConfig.formatter, inputConfig.formatter),
    [fieldConfig.formatter, inputConfig.formatter],
  );

  // === CHANGE HANDLER ===

  // The input gets handlers that never change identity; they call whatever the
  // latest render stored here.
  const handlersRef = useRef<{
    change: (value: unknown) => void;
    blur: () => void;
  }>({ change: () => {}, blur: () => {} });
  const onChange = useCallback(
    (value: unknown) => handlersRef.current.change(value),
    [],
  );
  const onBlur = useCallback(() => handlersRef.current.blur(), []);

  // One ref for the input's lifetime. Some React Hook Form versions make a new
  // one after a reset; it is then handed the same element.
  const elementRef = useRef<unknown>(null);
  const attachRef = useRef<(element: unknown) => void>(() => {});
  const inputRef = useCallback((element: unknown) => {
    elementRef.current = element;
    attachRef.current(element);
  }, []);

  /** Text for errors that come without one (`required: true`). */
  const defaultMessages = useMemo(
    () => createErrorMessages(providerConfig.errorMessages),
    [providerConfig.errorMessages],
  );

  // What the input was last drawn with. While that is unchanged, the same
  // element is returned and React skips the input.
  const drawnRef = useRef<{
    element: React.ReactElement;
    props: Record<string, unknown>;
    parts: unknown[];
  }>();
  const fieldViewRef = useRef<LiveView<ControllerFieldState>>();
  const formViewRef = useRef<LiveView<UseFormStateReturn<FieldValues>>>();
  const ownStateRef = useRef<LiveView<CustomFieldState>>();
  const formattedRef = useRef<{ parts: unknown[]; result: unknown }>();

  // === CONTRACT REFS ===
  //
  // `fieldState`/`formState`/`finalProps` only exist INSIDE the Controller
  // render callback. To honor the {@link UseFieldReturn} contract for direct-
  // hook consumers without setState-during-render (which would trip
  // "Maximum update depth" — the exact regression
  // Field.subscriptionStability.test.tsx guards), we capture them into refs
  // here. The `<Field>` component only consumes `renderedField`, and the
  // render-prop `children` is applied INSIDE the callback with the live values,
  // so these refs need not be reactive for the Field tests.
  const fieldStateRef = useRef<ControllerFieldState>(
    {} as ControllerFieldState,
  );
  const formStateRef = useRef<UseFormStateReturn<FieldValues>>(
    {} as UseFormStateReturn<FieldValues>,
  );
  const fieldPropsRef = useRef<Record<string, unknown>>({});

  // === RENDERED FIELD ===
  //
  // The hook owns the `<Controller>` element + its ENTIRE render callback
  // (including the render-prop `children` application). `renderedField` is the
  // `<Controller>` element when visible, `null` when hidden — so the Controller
  // mounts ONLY when visible (hidden fields are NOT RHF-registered).
  const renderedField: ReactNode = isVisible ? (
    <Controller
      control={methods.control}
      name={keyOf(name)}
      rules={validationRules}
      render={({
        field,
        fieldState: rawFieldState,
        formState: rawFormState,
      }) => {
        const fieldView = nextLiveView(fieldViewRef.current, rawFieldState);
        fieldViewRef.current = fieldView;
        const fieldState = fieldView.view;
        const formView = nextLiveView(formViewRef.current, rawFormState, true);
        formViewRef.current = formView;
        const formState = decodedView(formView.view);

        handlersRef.current = {
          change: (newValue) => {
            const parsedValue = parse(
              newValue,
              effectiveParser,
              providerConfig.parsers,
            );
            field.onChange(parsedValue);
            changeField(name, parsedValue, inputConfig);
          },
          blur: field.onBlur,
        };
        if (attachRef.current !== field.ref) {
          attachRef.current = field.ref;
          queueMicrotask(() => {
            if (elementRef.current) attachRef.current(elementRef.current);
          });
        }

        // Format value for display
        // (a formatter may build a new object each time, so reuse its result)
        const formatParts = [
          field.value,
          effectiveFormatter,
          providerConfig.formatters,
        ];
        if (!isSameList(formattedRef.current?.parts, formatParts)) {
          formattedRef.current = {
            parts: formatParts,
            result: format(
              field.value,
              effectiveFormatter,
              providerConfig.formatters,
            ),
          };
        }
        const formattedValue = formattedRef.current!.result;

        // === STATE INJECTION (provideState / passSubscriptions) ===
        //
        // Inject field/subscribed state under the configured prop name. This
        // is delivered through `coreProps` so it reaches the plain-component,
        // template, and render-prop paths uniformly (PRD §3.2 / §5.3).
        //
        // `formState` (PRD §C.4 / T3.1) is delivered to the plain-component
        // path ONLY when the component has opted into Formality state via
        // `provideState` or `passSubscriptions`. This satisfies the
        // FormalityFieldComponentProps contract (where the component author has
        // already agreed to destructure Formality-injected props) while
        // avoiding leaking `formState` onto the DOM for ordinary components
        // that spread props onto a host element. Templates and render-prop
        // children always receive `formState` (below).
        const stateInjection: Record<string, unknown> = {};
        if (provideStateEnabled) {
          const source = { value: field.value } as CustomFieldState;
          for (const key of [
            "isTouched",
            "isDirty",
            "isValidating",
            "error",
            "invalid",
          ] as const) {
            Object.defineProperty(source, key, {
              enumerable: true,
              get: () => rawFieldState[key],
            });
          }
          ownStateRef.current = nextLiveView(ownStateRef.current, source);
          stateInjection[providerConfig.defaultSubscriptionPropName] =
            ownStateRef.current.view;
        }
        if (passSubscriptionsEnabled && subscribedState) {
          const subsPropName =
            fieldConfig.passSubscriptionsAs ??
            providerConfig.defaultSubscriptionPropName;
          stateInjection[subsPropName] = subscribedState;
        }
        // Issue 6: deliver formState to plain components that have opted into
        // Formality state injection, so the FormalityFieldComponentProps type
        // contract holds for those components (PRD §C.4 / T3.1).
        if (provideStateEnabled || passSubscriptionsEnabled) {
          stateInjection.formState = formState;
        }

        // Merge props (8 layers)
        const finalProps = mergeFieldProps({
          providerDefaultFieldProps: providerConfig.defaultFieldProps,
          providerSelectDefaultFieldProps: providerSelectProps,
          formDefaultFieldProps: formConfig.defaultFieldProps,
          formSelectDefaultFieldProps: formSelectProps,
          inputProps: inputConfig.props,
          fieldConfigProps: fieldConfig.props,
          selectProps: fieldSelectProps,
          componentProps: restPropsStable,
          coreProps: {
            name,
            label,
            disabled: isDisabled,
            error:
              rawFieldState.error &&
              (rawFieldState.error.message ||
                defaultMessages[rawFieldState.error.type as string] ||
                defaultMessages.invalid),
            [inputConfig.inputFieldProp ?? "value"]: formattedValue,
            onChange,
            onBlur,
            forwardRef: inputRef,
            ...stateInjection,
          },
        });

        // Capture contract values for direct-hook consumers (best-effort;
        // Field only consumes `renderedField`).
        fieldStateRef.current = fieldState;
        formStateRef.current = formState;
        fieldPropsRef.current = finalProps;

        // Get component
        const Component =
          inputConfig.component as React.ComponentType<FormalityFieldComponentProps>;

        // Host-component fallback (PRD §20.4 narrow exception).
        //
        // When `inputConfig.component` is a string host tag (the degenerate
        // `component: "input"` fallback used when an input type is unknown /
        // misconfigured), React only intercepts its SPECIAL `ref` key — NOT the
        // `forwardRef` prop that §20.1/§20.4 deliver for real components. If we
        // spread `finalProps` unchanged onto a host element, RHF's ref callback
        // (delivered as `forwardRef`) is never attached → focus-on-error breaks,
        // and `forwardRef` leaks to the DOM as a spurious `forwardref` attribute.
        //
        // To keep that fallback path functional we translate `forwardRef` back
        // into the special `ref` key (and drop the `forwardRef` prop) ONLY for
        // host-element rendering. Component rendering stays strictly
        // `forwardRef`-exclusive per §20.4 — this branch never runs for real
        // consumer components (which are functions/objects, not strings).
        const isHostComponent = typeof inputConfig.component === "string";

        // Render through template if present
        const template =
          inputConfig.template ??
          ownEntry(providerConfig.inputTemplates, type) ??
          providerConfig.defaultInputTemplate;

        const TemplateComponent = template as
          | React.ComponentType<any>
          | undefined;

        const previous = drawnRef.current;
        const parts = [
          Component,
          TemplateComponent,
          fieldState,
          formState,
          children,
          watchersRead.current ? watchersRef.current : null,
        ];
        if (
          previous &&
          isShallowEqual(previous.props, finalProps) &&
          isSameList(previous.parts, parts)
        ) {
          return previous.element;
        }
        const draw = (element: React.ReactElement) => {
          drawnRef.current = { element, props: finalProps, parts };
          return element;
        };

        let renderedFieldEl: React.ReactElement;
        if (TemplateComponent) {
          renderedFieldEl = (
            <TemplateComponent
              Field={Component}
              fieldProps={finalProps}
              fieldState={fieldState}
              formState={formState}
            />
          );
        } else if (isHostComponent) {
          // Host-element path: translate `forwardRef` back into React's special
          // `ref` key (see block comment above) so the bare fallback input still
          // wires RHF's ref callback and supports focus-on-error. Also strip
          // the Formality-injected non-DOM props (formState, state, and the
          // configured subscriptions prop name) so they don't leak to the DOM
          // as spurious attributes — mirrors the forwardRef handling. Cast to a
          // host tag; `isHostComponent` guarantees `inputConfig.component` is a
          // string here, and React's JSX for intrinsic elements accepts `ref`.
          const subsPropName =
            fieldConfig.passSubscriptionsAs ??
            providerConfig.defaultSubscriptionPropName;
          const strippedHostProps: Record<string, unknown> = {};
          const nonDomKeys = new Set([
            "forwardRef",
            "formState",
            "state",
            subsPropName,
          ]);
          for (const [key, value] of Object.entries(finalProps)) {
            if (!nonDomKeys.has(key)) {
              strippedHostProps[key] = value;
            }
          }
          // React refuses children on these, and would take the page down.
          if (inputConfig.component === "input") {
            delete strippedHostProps.children;
          }
          renderedFieldEl = createElement(inputConfig.component as string, {
            ...strippedHostProps,
            ref: (finalProps as Record<string, unknown>)
              .forwardRef as Ref<HTMLElement>,
          });
        } else {
          // Component path: forwardRef-exclusive per PRD §20.4.
          renderedFieldEl = <Component {...finalProps} />;
        }

        // Render children if function
        if (typeof children === "function") {
          const result = children({
            fieldState,
            renderedField: renderedFieldEl,
            fieldProps: finalProps,
            get watchers() {
              return readWatchers();
            },
            formState,
          });
          // Ensure we return a valid ReactElement
          return draw(<>{result}</>);
        }

        return draw(renderedFieldEl);
      }}
    />
  ) : null;

  return {
    fieldState: fieldStateRef.current,
    renderedField,
    fieldProps: fieldPropsRef.current,
    get watchers() {
      return readWatchers();
    },
    formState: formStateRef.current,
  };
}
