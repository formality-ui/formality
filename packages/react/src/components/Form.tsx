// @formality-ui/react - Form Component
// Core form component with React Hook Form integration

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import {
  useForm,
  useFormState as useRHFFormState,
  FormProvider,
  type FieldValues,
  type UseFormReturn,
} from "react-hook-form";
import { debounce } from "lodash-es";
import {
  resolveAllInitialValues,
  resolveDerivedValues,
  resolveFormTitle,
  evaluateDescriptor,
  buildFormContext,
  extractValueField,
  inferFieldsFromConditions,
  isSameValue,
  mergeInputConfigs,
  normalizeFieldsConfig,
  normalizeFormConfig,
  transformFieldName,
  resolveFieldOverType,
} from "@formality-ui/core";
import type {
  FormFieldsConfig,
  FormConfig,
  FormState,
  InputConfig,
} from "@formality-ui/core";
import { FormContext, type FormContextValue } from "../context/FormContext";
import {
  FormInternalsContext,
  useFormInternals,
  type FormInternals,
} from "../context/FormInternals";
import { GroupContext } from "../context/GroupContext";
import { useConfigContext } from "../context/ConfigContext";
import { useStoreValues } from "../hooks/useFieldValues";
import { useInferredInputs } from "../hooks/useInferredInputs";
import { useStable } from "../hooks/useStable";
import {
  createKeyOf,
  decodeFormState,
  decodeKeys,
  encodeKeys,
  translateMethods,
} from "../utils/fieldKeys";
import { createFieldRegistry } from "../utils/fieldRegistry";
import { createValueStore } from "../utils/valueStore";
import { makeProxyState } from "../utils/makeProxyState";
import type { WatcherSetterFn, DebouncedFunction } from "../types";
import type { ReactFormFieldsConfig } from "../overlays";

/**
 * Form component props
 */
export interface FormProps<TFieldValues extends FieldValues = FieldValues> {
  /** Form content - can be static children or render function */
  children: ReactNode | ((api: FormRenderAPI<TFieldValues>) => ReactNode);

  /** Field configurations */
  config: ReactFormFieldsConfig<TFieldValues>;

  /** Form-level configuration (title, groups, input overrides) */
  formConfig?: FormConfig;

  /** Submit handler */
  onSubmit?: (values: Partial<TFieldValues>) => void | Promise<void>;

  /** Initial record data */
  record?: Partial<TFieldValues>;

  /** Enable auto-save on field changes */
  autoSave?: boolean;

  /**
   * Form-level auto-save debounce, used as the fallback for any field whose
   * `InputConfig.debounce` is unset.
   * - `false` — submit immediately (no debounce timer).
   * - `number` — delay auto-save by this many milliseconds (default: 1000).
   *
   * A field can override its own cadence via `InputConfig.debounce`
   * (`false` for immediate, or a number for a per-field delay).
   */
  debounce?: number | false;

  /**
   * React Hook Form validation trigger `mode`, forwarded to `useForm({ mode })`.
   * One of `'onChange'` (default) | `'onBlur'` | `'onSubmit'` | `'onTouched'` |
   * `'all'`. Honored as-is — auto-save is mode-agnostic: its validity gates
   * trigger validation of the touched fields themselves via `methods.trigger`
   * (which ignores `mode`), so it works under any mode. See PRD §12.
   */
  mode?: "onChange" | "onBlur" | "onSubmit" | "onTouched" | "all";

  /** Form-level validation */
  validate?: (
    values: Partial<TFieldValues>,
  ) => FormErrors | Promise<FormErrors>;

  /**
   * Called when an auto-save fails (`onSubmit` or `validate` threw). Without it
   * the error is logged. The edit stays pending and goes out with the next save.
   */
  onAutoSaveError?: (error: unknown) => void;
}

/** Messages by field name; an empty message means no error. */
type FormErrors = Record<string, string | undefined> | null | undefined | void;

/**
 * API passed to render function children
 */
export interface FormRenderAPI<TFieldValues extends FieldValues = FieldValues> {
  /** Fields in config but not rendered */
  unusedFields: string[];

  /** React Hook Form formState */
  formState: UseFormReturn<TFieldValues>["formState"];

  /** React Hook Form methods */
  methods: UseFormReturn<TFieldValues>;

  /**
   * Submit handler that runs the full Formality submission pipeline.
   *
   * Use this in place of `methods.handleSubmit` to ensure form-level
   * `validate` and `transformValuesForSubmit` (valueField extraction +
   * getSubmitField rename) are applied before `onSubmit` receives the values.
   * `methods.handleSubmit` remains available as a raw RHF escape hatch but
   * bypasses those transforms.
   */
  handleSubmit: (
    onSubmit: (values: Partial<TFieldValues>) => void | Promise<void>,
  ) => (e?: React.BaseSyntheticEvent) => Promise<void>;

  /** Resolved form title (static or evaluated) */
  resolvedTitle?: string;
}

/**
 * Default group context for fields outside FieldGroup
 */
const defaultGroupContext = {
  state: {
    isDisabled: false,
    isVisible: true,
    hasSetCondition: false,
    setValue: undefined,
    conditions: [],
    subscriptions: [],
  },
  subscriptions: [],
  inferredInputs: [],
  config: { conditions: [], subscribesTo: [] },
};

/**
 * Form component - Core form wrapper with React Hook Form integration
 *
 * Provides:
 * - FormContext for field registration and subscription management
 * - React Hook Form integration with mode: 'onChange'
 * - Auto-save with debounced submission
 * - Config-driven default values
 * - Unused fields tracking for config-driven rendering
 *
 * @example
 * ```tsx
 * <Form
 *   config={{
 *     name: { type: 'textField', label: 'Name' },
 *     email: { type: 'textField', label: 'Email' },
 *   }}
 *   onSubmit={(values) => console.log(values)}
 * >
 *   <Field name="name" />
 *   <Field name="email" />
 *   <button type="submit">Submit</button>
 * </Form>
 * ```
 */
export function Form<TFieldValues extends FieldValues = FieldValues>({
  children,
  config: rawConfig,
  formConfig: rawFormConfig,
  onSubmit,
  record: rawRecord,
  autoSave = false,
  debounce: debounceMs = 1000,
  mode,
  validate,
  onAutoSaveError,
}: FormProps<TFieldValues>): JSX.Element {
  // Get provider configuration
  const providerConfig = useConfigContext();

  // Inline config with the same content is the same config, and slightly wrong
  // config (it often comes from a database) is repaired once, here.
  const stableConfig = useStable(rawConfig);
  const stableFormConfig = useStable(rawFormConfig);
  const record = useStable(rawRecord ?? undefined) as
    | Record<string, unknown>
    | undefined;
  const config = useMemo(
    () => normalizeFieldsConfig(stableConfig),
    [stableConfig],
  );
  const formConfig = useMemo(
    () => normalizeFormConfig(stableFormConfig),
    [stableFormConfig],
  );

  // Merge input configs (form overrides provider)
  const mergedInputs = useMemo(
    () => mergeInputConfigs(providerConfig.inputs, formConfig.inputs),
    [providerConfig.inputs, formConfig.inputs],
  );

  // Name → React Hook Form key (see utils/fieldKeys)
  const configRef = useRef(config);
  configRef.current = config;
  const keyOf = useCallback(
    (name: string) => createKeyOf(configRef.current)(name),
    [],
  );

  // === VALUES ===
  //
  // The comprehensive baseline, by field name. MUST contain (a) every
  // configured field key — including ones absent from the record and ones whose
  // input type has no defaultValue — so a rendered <Field>'s Controller
  // registration can NEVER introduce a key the RHF baseline lacks (the root
  // cause of the isDirty false-positive when a <Form> mounts inside a deferred
  // portal/Dialog under StrictMode); and (b) every record key not in config
  // (passthrough) so they survive into getValues()/submit.
  const plainValues = useStable(
    useMemo(() => {
      const baseline: Record<string, unknown> = {
        ...(record ?? {}),
        ...resolveAllInitialValues(config, mergedInputs, record ?? {}),
      };
      for (const fieldName of Object.keys(config)) {
        if (!Object.prototype.hasOwnProperty.call(baseline, fieldName)) {
          baseline[fieldName] = undefined;
        }
      }
      return baseline;
    }, [config, mergedInputs, record]),
  );

  // What React Hook Form was last given. `base` has the set/selectSet rules
  // applied, so derived values are there in the very first render.
  const appliedRef = useRef<{
    plain: Record<string, unknown>;
    base: Record<string, unknown>;
    record: Record<string, unknown> | undefined;
  }>();
  appliedRef.current ??= {
    plain: plainValues,
    base: resolveDerivedValues(config, plainValues, record),
    record,
  };

  // Initialize React Hook Form. New values are applied by the effect below, not
  // by its `values` option, which would reset the form on mount and discard
  // what the user is typing.
  const initialValues = useRef<Record<string, unknown>>();
  initialValues.current ??= encodeKeys(appliedRef.current.base, keyOf);
  const rhf = useForm<TFieldValues>({
    mode: mode ?? "onChange",
    defaultValues: initialValues.current as any,
  });
  const rhfRef = useRef(rhf);
  rhfRef.current = rhf;

  // === INTERNALS (stable for the lifetime of the form) ===

  const resetListeners = useRef(new Set<(kept: ReadonlySet<string>) => void>());
  const internalsRef = useRef<FormInternals>();
  internalsRef.current ??= {
    keyOf,
    store: createValueStore(rhf),
    registry: createFieldRegistry(),
    epoch: { current: 0 },
    onReset: (listener) => {
      resetListeners.current.add(listener);
      return () => void resetListeners.current.delete(listener);
    },
  };
  const internals = internalsRef.current;
  const { registry, epoch } = internals;

  // === METHODS FOR CONSUMERS ===
  //
  // They take and return field names. `formState` is a view that notes when it
  // is read: only then do form state changes reach the context's consumers.
  const [, renderForm] = useReducer((n: number) => n + 1, 0);
  const formStateRead = useRef(false);
  const formStateIdentity = formStateRead.current ? rhf.formState : null;
  const methods = useMemo(() => {
    const needsKeys = Object.keys(plainValues).some((n) => keyOf(n) !== n);
    const base = needsKeys ? translateMethods(rhf, keyOf) : { ...rhf };
    const view = {};
    for (const key of Object.getOwnPropertyNames(rhf.formState)) {
      Object.defineProperty(view, key, {
        enumerable: true,
        get: () => {
          formStateRead.current = true;
          // Reading `formState` subscribes; `control` has the newest value,
          // also between renders.
          const subscribed = (rhfRef.current.formState as any)[key];
          const newest = (rhfRef.current.control as any)._formState?.[key];
          return newest === undefined ? subscribed : newest;
        },
      });
    }
    return { ...base, formState: decodeFormState(view) } as typeof rhf;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `rhf` is one object for the form's lifetime; formStateIdentity stands for its state
  }, [rhf, keyOf, plainValues, formStateIdentity]);

  // === REGISTRIES ===

  // Subscription management (inverted index: target → subscribers)
  const invertedSubscriptions = useRef(new Map<string, Set<string>>());

  // Watcher setters for notifying fields about subscribers
  const watcherSetters = useRef(new Map<string, WatcherSetterFn>());

  // Pending updates for fields not yet mounted
  const pendingWatcherUpdates = useRef(new Map<string, Set<string>>());

  // Running validations per field (several can overlap)
  const validatingFields = useRef(new Map<string, number>());

  // Per-field numeric debounce cache: interval (ms) → memoized debounced
  // auto-save fn. Fields that share the same numeric `InputConfig.debounce`
  // coalesce into a single timer (mirroring the single-timer behavior of the
  // Form-level debounce); fields with different numeric debounces each get
  // their own timer and fire on their own cadence.
  const fieldDebouncersRef = useRef(new Map<number, DebouncedFunction>());

  // === SUBSCRIPTION OPERATIONS ===

  const addSubscription = useCallback((target: string, subscriber: string) => {
    // Update inverted index
    if (!invertedSubscriptions.current.has(target)) {
      invertedSubscriptions.current.set(target, new Set());
    }
    invertedSubscriptions.current.get(target)!.add(subscriber);

    // Notify target field if mounted
    const setter = watcherSetters.current.get(target);
    if (setter) {
      setter((prev) => ({ ...prev, [subscriber]: true }));
    } else {
      // Queue for later
      if (!pendingWatcherUpdates.current.has(target)) {
        pendingWatcherUpdates.current.set(target, new Set());
      }
      pendingWatcherUpdates.current.get(target)!.add(subscriber);
    }
  }, []);

  const removeSubscription = useCallback(
    (target: string, subscriber: string) => {
      invertedSubscriptions.current.get(target)?.delete(subscriber);
      pendingWatcherUpdates.current.get(target)?.delete(subscriber);

      // Update watcher setter
      const setter = watcherSetters.current.get(target);
      if (setter) {
        setter((prev) => {
          const next = { ...prev };
          delete next[subscriber];
          return next;
        });
      }
    },
    [],
  );

  const registerWatcherSetter = useCallback(
    (name: string, setter: WatcherSetterFn) => {
      watcherSetters.current.set(name, setter);

      // Process pending subscriptions
      const pending = pendingWatcherUpdates.current.get(name);
      if (pending?.size) {
        setter((prev) => {
          const next = { ...prev };
          pending.forEach((sub) => {
            next[sub] = true;
          });
          return next;
        });
        pendingWatcherUpdates.current.delete(name);
      }
    },
    [],
  );

  const unregisterWatcherSetter = useCallback((name: string) => {
    watcherSetters.current.delete(name);
  }, []);

  // === FIELD STATE OPERATIONS ===

  /**
   * Get all fields affected by a change to the given field.
   * This traverses the subscription graph to find all dependents,
   * including transitive dependencies (A -> B -> C).
   */
  const getAffectedFields = useCallback((changedField: string): Set<string> => {
    const affected = new Set<string>();
    const toProcess = [changedField];

    while (toProcess.length > 0) {
      const current = toProcess.pop()!;
      const subscribers = invertedSubscriptions.current.get(current);
      if (subscribers) {
        for (const subscriber of subscribers) {
          if (!affected.has(subscriber)) {
            affected.add(subscriber);
            toProcess.push(subscriber); // Check for transitive dependencies
          }
        }
      }
    }

    return affected;
  }, []);

  const setFieldValidating = useCallback(
    (name: string, isValidating: boolean) => {
      const running =
        (validatingFields.current.get(name) ?? 0) + (isValidating ? 1 : -1);
      if (running > 0) validatingFields.current.set(name, running);
      else validatingFields.current.delete(name);
    },
    [],
  );

  // === SAVING ===

  /** What a save works with. Stable callbacks read the latest through a ref. */
  const setup: SaveSetup = {
    config,
    inputs: mergedInputs,
    validate: validate as SaveSetup["validate"],
    onSubmit: onSubmit as SaveSetup["onSubmit"],
    autoSave,
    onAutoSaveError,
  };
  const latest = useRef(setup);
  latest.current = setup;

  const saving = useRef({
    /** Edited fields that no save has taken yet */
    changed: new Set<string>(),
    /** Fields that depend on them */
    affected: new Set<string>(),
    /** Fields the running auto-save is still validating */
    checking: new Set<string>(),
    /** Goes up when there is something newer to save */
    version: 0,
    isAutoSaving: false,
    isSubmitting: false,
    /** The `onSubmit` call that is under way, if any */
    active: undefined as Promise<unknown> | undefined,
    /** Recently submitted values per field, latest last */
    sent: new Map<string, unknown[]>(),
    /** Names on which form-level `validate` put an error */
    formErrors: new Set<string>(),
  });

  /** Wait until none of `names` is validating. False: gave up. */
  const waitForValidation = useCallback(
    async (names: string[], isStale: () => boolean): Promise<boolean> => {
      const start = Date.now();
      while (names.some((name) => validatingFields.current.has(name))) {
        if (isStale() || Date.now() - start > MAX_WAIT_MS) return false;
        await pause(VALIDATION_POLL_MS);
      }
      return !isStale();
    },
    [],
  );

  const clearFormErrors = useCallback(() => {
    const { formErrors } = saving.current;
    if (formErrors.size === 0) return;
    const keys = [...formErrors].map(keyOf);
    formErrors.clear();
    rhfRef.current.clearErrors(keys as any);
  }, [keyOf]);

  /**
   * Run the full submission pipeline (validate + transform) on already-collected
   * values, then invoke the submit handler. Used by auto-save and manual submit.
   *
   * @returns whether the submit handler was called
   */
  const send = useCallback(
    async (
      values: Record<string, unknown>,
      { config, inputs, validate, onSubmit }: SaveSetup,
      onSend: () => void = () => {},
      isStale: () => boolean = () => false,
    ): Promise<boolean> => {
      // §8.5 Validation Blocking (subscriber-scoped): hold the submit while a
      // field that others depend on is validating, then respect its outcome.
      // An in-flight validator on a field with NO subscribers does not matter.
      const blocking = [...validatingFields.current.keys()].filter(
        (name) => invertedSubscriptions.current.get(name)?.size,
      );
      if (blocking.length > 0) {
        if (!(await waitForValidation(blocking, () => false))) return false;
        const isInvalid = (name: string) =>
          rhfRef.current.getFieldState(keyOf(name) as any).invalid;
        if (blocking.some(isInvalid)) return false;
      }

      // Form-level validation. An earlier answer no longer counts: left in
      // place, an error on a key without a field could never be cleared.
      clearFormErrors();
      if (validate) {
        const errors = Object.entries((await validate(values)) ?? {}).filter(
          ([, message]) => Boolean(message),
        );
        if (errors.length > 0) {
          for (const [name, message] of errors) {
            saving.current.formErrors.add(name);
            rhfRef.current.setError(keyOf(name) as any, {
              type: "validate",
              message: message as string,
            });
          }
          return false;
        }
      }

      // One save at a time, so an older value can never land last.
      const { active, sent } = saving.current;
      if (active) await Promise.race([active, pause(MAX_WAIT_MS)]);
      if (isStale()) return false;

      onSend();
      for (const [name, value] of Object.entries(values)) {
        const history = sent.get(name) ?? [];
        if (!isSameValue(history[history.length - 1], value)) {
          sent.set(name, [...history.slice(-9), value]);
        }
      }
      const call = (async () =>
        onSubmit?.(transformValuesForSubmit(values, config, inputs)))();
      const settled = call.catch(() => {}); // `active` only signals the end
      saving.current.active = settled;
      try {
        await call;
      } finally {
        if (saving.current.active === settled) {
          saving.current.active = undefined;
        }
      }
      return true;
    },
    [clearFormErrors, keyOf, waitForValidation],
  );

  const reportAutoSaveError = useCallback((error: unknown) => {
    const { onAutoSaveError } = latest.current;
    if (onAutoSaveError) onAutoSaveError(error);
    else console.error("[Formality] Auto-save failed:", error);
  }, []);

  /**
   * One auto-save: validate only the changed and affected fields (not the whole
   * form, see §11.1), then submit. When something newer turns up on the way, or
   * the save fails, the edits go back to waiting and are validated again with it.
   * An invalid edit does not wait: it must not block later edits elsewhere.
   */
  const autoSaveOnce = useCallback(async () => {
    const state = saving.current;
    const { version } = state;
    const changed = [...state.changed];
    const affected = [...state.affected];
    state.changed.clear();
    state.affected.clear();
    changed.forEach((name) => state.checking.add(name));

    const isStale = () => state.version !== version;
    // A manual submit empties `checking` when it takes the edits over.
    let isSending = false;
    const putBack = () => {
      const own = changed.filter((n) => isSending || state.checking.has(n));
      own.forEach((name) => state.changed.add(name));
      affected.forEach((name) => state.affected.add(name));
    };
    // We trigger explicitly (rather than reading a pre-computed error) so this
    // is correct under ANY `mode` (§5.2). A validator that is already running
    // is awaited first.
    const isValid = async (names: string[]) =>
      names.length === 0 ||
      ((await waitForValidation(names, isStale)) &&
        (await rhfRef.current.trigger(names.map(keyOf) as any)) &&
        (await waitForValidation(names, isStale)));

    let isDone = false;
    try {
      const isReady =
        (await waitForValidation(affected, isStale)) &&
        (await isValid(changed)) && // Gate 1: the changed fields
        (await isValid(affected)); // Gate 2: the fields that depend on them

      // An edit made meanwhile has not been validated; its own timer runs.
      if (isStale() || state.changed.size > 0) return;
      if (isReady) {
        // NOTE: whole-form errors are intentionally not checked: an unrelated
        // invalid field must not silently drop a valid edit.
        await send(
          decodeKeys({ ...rhfRef.current.getValues() }) as Record<
            string,
            unknown
          >,
          latest.current,
          () => {
            isSending = true;
            state.checking.clear();
          },
          isStale,
        );
        if (isStale() && !isSending) return;
      }
      isDone = true;
    } finally {
      if (!isDone) putBack();
      state.checking.clear();
    }
  }, [keyOf, send, waitForValidation]);

  const isClosed = useRef(false);

  const executeAutoSave = useCallback(async () => {
    const state = saving.current;
    if (state.changed.size === 0 && state.checking.size === 0) return;
    state.version++;
    // The running save sees the new version and starts over with everything.
    if (state.isAutoSaving || state.isSubmitting) return;
    state.isAutoSaving = true;
    try {
      let { version } = state;
      do {
        version = state.version;
        await autoSaveOnce();
      } while (
        state.version !== version &&
        !state.isSubmitting &&
        !isClosed.current
      );
    } catch (error) {
      reportAutoSaveError(error);
    } finally {
      state.isAutoSaving = false;
    }
  }, [autoSaveOnce, reportAutoSaveError]);

  // Form-level debounced submit, built once per `debounceMs`.
  const debouncedSubmit = useMemo<DebouncedFunction>(() => {
    // When debounce is false, use immediate execution (no debouncing)
    if (debounceMs === false) {
      return Object.assign(() => void executeAutoSave(), {
        cancel: () => {}, // No-op for immediate function
        flush: () => void executeAutoSave(), // Execute immediately on flush
        pending: () => false, // Never pending when immediate
      }) as DebouncedFunction;
    }

    // Normal debounce behavior — wrapDebounced gives a correct pending().
    return wrapDebounced(() => void executeAutoSave(), debounceMs);
  }, [debounceMs, executeAutoSave]);
  const debouncedSubmitRef = useRef(debouncedSubmit);
  debouncedSubmitRef.current = debouncedSubmit;

  /**
   * Get (or lazily create) the debounced auto-save for a per-field interval.
   * This governs *auto-save timing only*; the value itself is committed to
   * React Hook Form on every change.
   */
  const getOrCreateDebounced = useCallback(
    (ms: number): DebouncedFunction => {
      let fn = fieldDebouncersRef.current.get(ms);
      if (!fn) {
        fn = wrapDebounced(() => void executeAutoSave(), ms);
        fieldDebouncersRef.current.set(ms, fn);
      }
      return fn;
    },
    [executeAutoSave],
  );

  /** Cancel every auto-save timer. Returns whether one was running. */
  const cancelTimers = useCallback((): boolean => {
    const timers = [
      debouncedSubmitRef.current,
      ...fieldDebouncersRef.current.values(),
    ];
    const isPending = timers.some((timer) => timer.pending());
    timers.forEach((timer) => timer.cancel());
    return isPending;
  }, []);

  const changeField = useCallback(
    (name: string, _value: unknown, inputConfig?: InputConfig) => {
      epoch.current++;
      if (!latest.current.autoSave) return;

      saving.current.changed.add(name);
      // Fields that depend on this one via conditions
      getAffectedFields(name).forEach((n) => saving.current.affected.add(n));

      // Cadence (§6.4.2 precedence: field → type → Form-level; §6.4.0 helper):
      //   false     → submit immediately (no timer)
      //   <number>  → per-field timer at that interval
      //   undefined → Form-level debounce
      const { config } = latest.current;
      const fieldDebounce = resolveFieldOverType(
        ownEntry(config, name)?.debounce,
        inputConfig?.debounce,
      );
      if (fieldDebounce === false) void executeAutoSave();
      else if (typeof fieldDebounce === "number") {
        getOrCreateDebounced(fieldDebounce)();
      } else debouncedSubmitRef.current();
    },
    [epoch, getAffectedFields, executeAutoSave, getOrCreateDebounced],
  );

  const submitImmediate = useCallback(() => {
    // Flush every pending auto-save — per-field timers and the Form-level one —
    // in a single save. Without a timer there is nothing to do.
    if (cancelTimers()) void executeAutoSave();
  }, [cancelTimers, executeAutoSave]);

  /**
   * Save pending edits that are about to disappear (the form unmounts, or
   * shows another record). Validation starts right away, while the fields are
   * still registered.
   */
  const flushPending = useCallback(
    (target: SaveSetup) => {
      const state = saving.current;
      const names = [...state.changed, ...state.checking];
      const all = [...new Set([...names, ...state.affected])];
      cancelTimers();
      state.changed.clear();
      state.affected.clear();
      state.checking.clear();
      if (!target.autoSave || names.length === 0) return;
      state.version++; // a save that is still validating must not go out as well

      const values = decodeKeys({ ...rhfRef.current.getValues() });
      rhfRef.current
        .trigger(all.map(keyOf) as any)
        .then((isValid) => (isValid ? send(values, target) : false))
        .catch(reportAutoSaveError);
    },
    [cancelTimers, keyOf, reportAutoSaveError, send],
  );

  /**
   * Render-API submit handler.
   *
   * Wraps React Hook Form's `methods.handleSubmit` so that the documented
   * submission pipeline runs on the manual-submit path too. RHF performs its
   * own field validation first. A second submit while one is under way is
   * ignored, and a pending auto-save is replaced by this one.
   */
  const handleRenderSubmit = useCallback(
    (userOnSubmit: (values: Partial<TFieldValues>) => void | Promise<void>) =>
      async (event?: React.BaseSyntheticEvent) => {
        event?.preventDefault?.();
        event?.persist?.();
        const state = saving.current;
        if (state.isSubmitting) return;
        state.isSubmitting = true;
        state.version++; // stops an auto-save that is still validating
        cancelTimers();
        clearFormErrors();

        // This submit carries the edits made so far. Later ones are not in it.
        const taken = [...state.changed, ...state.checking];
        const takenAffected = [...state.affected];
        state.changed.clear();
        state.affected.clear();
        state.checking.clear();
        let isSent = false;
        try {
          await rhfRef.current.handleSubmit(async (values) => {
            isSent = await send(decodeKeys(values) as Record<string, unknown>, {
              ...latest.current,
              onSubmit: userOnSubmit as SaveSetup["onSubmit"],
            });
          })(event);
        } finally {
          state.isSubmitting = false;
          if (!isSent) {
            taken.forEach((name) => state.changed.add(name));
            takenAffected.forEach((name) => state.affected.add(name));
          }
          // Not submitted, or edited meanwhile: auto-save takes over again.
          if (state.changed.size > 0 && !isClosed.current) {
            debouncedSubmitRef.current();
          }
        }
      },
    [cancelTimers, clearFormErrors, send],
  );

  useEffect(() => {
    isClosed.current = false;
    return () => {
      isClosed.current = true;
      flushPending(latest.current);
    };
  }, [flushPending]);

  // === NEW RECORD OR CONFIG ===

  const isDrawn = registry.isDrawn;
  /** The save setup as of the last commit, i.e. still for the old record. */
  const committedSetup = useRef(setup);
  useEffect(() => {
    const applied = appliedRef.current!;
    const base = resolveDerivedValues(config, plainValues, record, isDrawn);
    if (isSameValue(base, applied.base)) {
      appliedRef.current = { plain: plainValues, base, record };
      return;
    }

    const current = decodeKeys(rhfRef.current.getValues()) as Record<
      string,
      unknown
    >;
    const { sent } = saving.current;
    const [oldId, newId] = [recordId(applied.record), recordId(record)];
    const isOtherRecord =
      oldId !== undefined && newId !== undefined && oldId !== newId;
    if (isOtherRecord) {
      flushPending(committedSetup.current);
      sent.clear();
    }

    /** Keep what the user typed, unless it belongs to something else. */
    const isKept = (name: string): boolean => {
      if (isOtherRecord || !(name in base)) return false;
      const value = current[name];
      const incoming = plainValues[name];
      const history = sent.get(name) ?? [];
      const isUnchanged = isSameValue(incoming, applied.plain[name]);

      // The answer to an earlier save: the value may have moved on since.
      // Saves before that one are answered too, so forget them.
      const answered = history.findIndex((old) => isSameValue(old, incoming));
      if (!isUnchanged && answered >= 0) {
        sent.set(name, history.slice(answered));
        return !isSameValue(value, incoming);
      }
      // Newer than the last save. Typing an old value again is an edit too.
      const isUnsaved =
        history.length > 0 && !isSameValue(history[history.length - 1], value);
      if (!isUnsaved && isSameValue(value, applied.base[name])) return false;
      if (record === applied.record || isUnchanged || isUnsaved) return true;
      // Saved, and the server made something else of it.
      if (history.length > 0) return false;
      return newId !== undefined && newId === oldId;
    };
    const kept = new Set(Object.keys(current).filter(isKept));
    // A field that takes the new value starts over: nothing is unanswered.
    for (const name of [...sent.keys()]) {
      if (!kept.has(name) && !isSameValue(base[name], applied.base[name])) {
        sent.delete(name);
      }
    }

    let values = base;
    if (kept.size > 0) {
      values = { ...base };
      kept.forEach((name) => (values[name] = current[name]));
      values = resolveDerivedValues(
        config,
        values,
        record,
        (name) => isDrawn(name) && !kept.has(name),
      );
    }
    const errors = [...kept].map(
      (name) =>
        [
          keyOf(name),
          rhfRef.current.getFieldState(keyOf(name) as any).error,
        ] as const,
    );

    epoch.current++;
    appliedRef.current = { plain: plainValues, base, record };
    rhfRef.current.reset(
      encodeKeys(base, keyOf) as any,
      {
        keepFieldsRef: true,
        keepTouched: kept.size > 0,
      } as any,
    );
    for (const [name, value] of Object.entries(values)) {
      if (!isSameValue(value, base[name])) {
        rhfRef.current.setValue(keyOf(name) as any, value as any, {
          shouldDirty: true,
        });
      }
    }
    for (const [key, error] of errors) {
      if (error) rhfRef.current.setError(key as any, error);
    }
    (rhfRef.current.control as any)._setValid?.();
    [...resetListeners.current].forEach((listener) => listener(kept));
  }, [config, plainValues, record, isDrawn, epoch, flushPending, keyOf]);
  useEffect(() => {
    committedSetup.current = latest.current;
  });

  // === FIRST COMMIT ===
  useEffect(() => registry.settle(), [registry]);

  useUnknownNameWarnings(config, formConfig, record, registry.isDeclared);

  // === STATE ACCESS ===

  const defaultValuesRef = useRef(plainValues);
  defaultValuesRef.current = plainValues;
  const recordRef = useRef(record);
  recordRef.current = record;
  const getFormState = useCallback((): FormState => {
    const { getValues, getFieldState, formState } = rhfRef.current;
    const values = decodeKeys(getValues()) as Record<string, unknown>;

    // Build proxy-wrapped field states
    const fields: Record<string, any> = {};
    Object.keys(configRef.current).forEach((name) => {
      const fieldState = getFieldState(keyOf(name) as any, formState);
      fields[name] = makeProxyState({
        value: values[name],
        isTouched: fieldState.isTouched,
        isDirty: fieldState.isDirty,
        isValidating: validatingFields.current.has(name),
        error: fieldState.error
          ? {
              type: fieldState.error.type,
              message: fieldState.error.message,
            }
          : undefined,
        invalid: fieldState.invalid,
      });
    });

    return {
      fields,
      record: recordRef.current ?? {},
      errors: decodeKeys(formState.errors) as any,
      defaultValues: defaultValuesRef.current,
      touchedFields: decodeKeys(formState.touchedFields) as any,
      dirtyFields: decodeKeys(formState.dirtyFields) as any,
      isDirty: formState.isDirty,
      isTouched: Object.keys(formState.touchedFields).length > 0,
      isValid: formState.isValid,
      isSubmitting: formState.isSubmitting,
    };
  }, [keyOf]);

  // === UNUSED FIELDS ===
  //
  // Computed when read. A consumer that reads the list is updated when it
  // changes; nobody else re-renders because a field mounted.
  const unusedRead = useRef(false);
  const unusedFields = useStable(
    Object.keys(config).filter((name) => !registry.isDeclared(name)),
  );
  const unusedRef = useRef(unusedFields);
  unusedRef.current = unusedFields;
  const readUnused = useCallback(() => {
    unusedRead.current = true;
    return unusedRef.current;
  }, []);
  useEffect(() => {
    const check = () => {
      if (!unusedRead.current) return;
      const now = Object.keys(configRef.current).filter(
        (name) => !registry.isDeclared(name),
      );
      if (!isSameValue(now, unusedRef.current)) renderForm();
    };
    check();
    return registry.subscribe(check);
  }, [registry]);

  // === CONTEXT VALUE ===

  const hasOnSubmit = onSubmit !== undefined;
  const stableOnSubmit = useCallback(
    (values: Partial<TFieldValues>) =>
      latest.current.onSubmit?.(values as Record<string, unknown>),
    [],
  );
  const unusedIdentity = unusedRead.current ? unusedFields : null;
  const contextValue = useMemo<FormContextValue<TFieldValues>>(
    () => ({
      config,
      formConfig,
      record,
      registerField: registry.register,
      unregisterField: registry.unregister,
      addSubscription,
      removeSubscription,
      registerWatcherSetter,
      unregisterWatcherSetter,
      changeField,
      setFieldValidating,
      getFormState,
      onSubmit: hasOnSubmit ? stableOnSubmit : undefined,
      debouncedSubmit,
      submitImmediate,
      get unusedFields() {
        return readUnused();
      },
      methods,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unusedIdentity stands for what readUnused returns
    [
      config,
      formConfig,
      record,
      registry,
      addSubscription,
      removeSubscription,
      registerWatcherSetter,
      unregisterWatcherSetter,
      changeField,
      setFieldValidating,
      getFormState,
      hasOnSubmit,
      stableOnSubmit,
      debouncedSubmit,
      submitImmediate,
      unusedIdentity,
      methods,
    ],
  );

  // === RENDER ===
  //
  // React Hook Form's FormProvider makes a new context value each time it
  // renders, and every Controller listens to it. So it is rendered once per
  // `methods`; the children reach their place through a context of our own.
  const tree = useMemo(
    () => (
      <FormProvider {...methods}>
        <FormInternalsContext.Provider value={internals}>
          <GroupContext.Provider value={defaultGroupContext}>
            <FormChildren />
          </GroupContext.Provider>
        </FormInternalsContext.Provider>
      </FormProvider>
    ),
    [methods, internals],
  );
  const slot = useMemo<ChildrenSlot>(
    () => ({
      children: children as ChildrenSlot["children"],
      handleSubmit: handleRenderSubmit as ChildrenSlot["handleSubmit"],
      readUnused,
      unusedIdentity,
    }),
    [children, handleRenderSubmit, readUnused, unusedIdentity],
  );

  return (
    <FormContext.Provider value={contextValue as any}>
      <ChildrenContext.Provider value={slot}>{tree}</ChildrenContext.Provider>
    </FormContext.Provider>
  );
}

interface SaveSetup {
  config: FormFieldsConfig;
  inputs: Record<string, InputConfig>;
  validate?: (
    values: Record<string, unknown>,
  ) => FormErrors | Promise<FormErrors>;
  onSubmit?: (values: Record<string, unknown>) => void | Promise<void>;
  autoSave: boolean;
  onAutoSaveError?: (error: unknown) => void;
}

/** How long to wait for a validator or an earlier save that does not finish. */
const MAX_WAIT_MS = 10000;
const VALIDATION_POLL_MS = 50;

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const ownEntry = <T,>(source: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;

/** Tells one record from another, when the record says so. */
const recordId = (record: Record<string, unknown> | undefined): unknown =>
  record?.id ?? record?._id ?? undefined;

interface ChildrenSlot {
  children: ReactNode | ((api: FormRenderAPI<any>) => ReactNode);
  handleSubmit: FormRenderAPI<any>["handleSubmit"];
  readUnused: () => string[];
  unusedIdentity: string[] | null;
}
const ChildrenContext = createContext<ChildrenSlot | null>(null);

/** Draws the Form's children in place. */
function FormChildren(): JSX.Element {
  const slot = useContext(ChildrenContext)!;
  return typeof slot.children === "function" ? (
    <RenderedChildren {...slot} render={slot.children} />
  ) : (
    <>{slot.children}</>
  );
}

/** Function children: subscribed to exactly the form state they read. */
function RenderedChildren({
  render,
  handleSubmit,
  readUnused,
}: ChildrenSlot & {
  render: (api: FormRenderAPI<any>) => ReactNode;
}): JSX.Element {
  const { methods, formConfig } = useContext(FormContext)!;
  const formState = decodeFormState(
    useRHFFormState({ control: methods.control }) as object,
  ) as UseFormReturn["formState"];
  const resolvedTitle = useFormTitle(formConfig);

  return (
    <>
      {render({
        get unusedFields() {
          return readUnused();
        },
        formState,
        methods: { ...methods, formState },
        handleSubmit,
        resolvedTitle,
      })}
    </>
  );
}

/** The form title; follows the fields that `selectTitle` names. */
function useFormTitle({ title, selectTitle }: FormConfig): string | undefined {
  const { config, record, methods } = useContext(FormContext)!;
  const internals = useFormInternals();
  const inferred = useInferredInputs({ selectProps: selectTitle });
  // A function does not say what it reads, so it follows every field.
  const isFunction = typeof selectTitle === "function";
  const names = useMemo(
    () => (isFunction ? Object.keys(config) : inferred),
    [isFunction, config, inferred],
  );
  const values = useStoreValues(names, internals);

  return useMemo(() => {
    if (!selectTitle) return title ? resolveFormTitle(title) : undefined;

    const fields: FormState["fields"] = {};
    names.forEach((name, i) => {
      const state = methods.getFieldState(name as any);
      fields[name] = {
        value: values[i],
        isTouched: state.isTouched,
        isDirty: state.isDirty,
        isValidating: false,
        error: state.error as any,
        invalid: state.invalid,
      };
    });
    const evaluated = isFunction
      ? (selectTitle as (state: FormState, methods: unknown) => unknown)(
          {
            fields,
            record: record ?? {},
            errors: {},
            defaultValues: {},
            touchedFields: {},
            dirtyFields: {},
            isDirty: false,
            isTouched: false,
            isValid: true,
            isSubmitting: false,
          },
          methods,
        )
      : evaluateDescriptor(selectTitle, buildFormContext(fields, record));
    return resolveFormTitle(title, evaluated);
  }, [title, selectTitle, isFunction, names, values, record, methods]);
}

/** In development, report rules that refer to a field that does not exist. */
function useUnknownNameWarnings(
  config: FormFieldsConfig,
  formConfig: FormConfig,
  record: Record<string, unknown> | undefined,
  isDeclared: (name: string) => boolean,
): void {
  const warned = useRef(new Set<string>());
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const isKnown = (name: string) =>
      [name, name.split(".")[0]].some(
        (n) =>
          Object.prototype.hasOwnProperty.call(config, n) ||
          (record !== undefined && n in record) ||
          isDeclared(n),
      );
    const check = (
      where: string,
      source: Pick<FormFieldsConfig[string], "conditions"> | undefined,
    ) => {
      for (const name of inferFieldsFromConditions(source?.conditions ?? [])) {
        const id = `${where} ${name}`;
        if (isKnown(name) || warned.current.has(id)) continue;
        warned.current.add(id);
        console.warn(
          `[Formality] ${where}: a condition refers to "${name}", but there ` +
            `is no such field. Is it a typo?`,
        );
      }
    };
    for (const [name, field] of Object.entries(config)) {
      check(`Field "${name}"`, field);
    }
    for (const [name, group] of Object.entries(formConfig.groups ?? {})) {
      check(`Group "${name}"`, group);
    }
  }, [config, formConfig, record, isDeclared]);
}

/**
 * Wrap a lodash debounced auto-save callback so it satisfies the
 * `DebouncedFunction` contract — including a CORRECT `pending()`.
 *
 * `lodash-es`'s `debounce` returns a function with `cancel` / `flush` but NO
 * `pending()` (the project's earlier comments assumed lodash tracked it
 * internally — it does not). We therefore track the pending state explicitly:
 *   - a scheduling call sets it,
 *   - the trailing invocation (after `wait`ms), `flush`, and `cancel` clear it.
 *
 * See autosave Issue 3 (`pending()` always returned false).
 */
function wrapDebounced(callback: () => void, ms: number): DebouncedFunction {
  let isPending = false;
  const debounced = debounce(() => {
    isPending = false;
    callback();
  }, ms);
  return Object.assign(
    () => {
      isPending = true;
      debounced();
    },
    {
      cancel: () => {
        isPending = false;
        debounced.cancel();
      },
      flush: () => {
        isPending = false;
        debounced.flush();
      },
      pending: () => isPending,
    },
  ) as DebouncedFunction;
}

/**
 * Transform values for submission
 *
 * Applies valueField extraction and field name transformation
 * based on input config settings.
 */
function transformValuesForSubmit<T extends FieldValues>(
  values: T,
  config: FormFieldsConfig,
  inputs: Record<string, InputConfig>,
): Partial<T> {
  const result: Record<string, unknown> = {};

  // Record keys without a field pass through first, so that a field submitted
  // under such a key (`client` → `clientId`) wins over the stale record value.
  const entries = Object.entries(values);
  const isField = ([name]: [string, unknown]) =>
    ownEntry(config, name) !== undefined;
  for (const [name, value] of [
    ...entries.filter((entry) => !isField(entry)),
    ...entries.filter(isField),
  ]) {
    const fieldConfig = ownEntry(config, name);
    const type = fieldConfig?.type ?? "textField";
    const inputConfig = ownEntry(inputs, type);

    // Resolve the effective submit specs: a field-level override
    // (FieldConfig.getSubmitField/valueField, §6.4.4) wins when !== undefined,
    // otherwise the type-level spec. Routed through resolveFieldOverType so the
    // single field-over-type rule lives in one place (§6.4.0). This applies
    // even when inputConfig is undefined: a field with its own submit mapping
    // transforms independently of its type.
    // A type-level name must be computed: one fixed name for every field of the
    // type would make them overwrite each other.
    const effectiveGetSubmitField = resolveFieldOverType(
      fieldConfig?.getSubmitField,
      typeof inputConfig?.getSubmitField === "function"
        ? inputConfig.getSubmitField
        : undefined,
    );
    const effectiveValueField = resolveFieldOverType(
      fieldConfig?.valueField,
      inputConfig?.valueField,
    );

    // transformFieldName / extractValueField are no-ops when their spec is
    // undefined, so when BOTH field- and type-level are unset this naturally
    // yields result[name] = value (the former else-branch pass-through).
    const submitName = transformFieldName(name, effectiveGetSubmitField);
    const submitValue = extractValueField(value, effectiveValueField);

    result[submitName] = submitValue;
  }

  return result as Partial<T>;
}

export type { FormContextValue };
