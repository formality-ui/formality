// @formality-ui/core - Configuration Types
// This file defines all configuration interfaces for the Formality framework

import type { ConditionDescriptor } from "./conditions";
import type {
  ValidatorSpec,
  ValidatorsConfig,
  ErrorMessagesConfig,
} from "./validation";
import type { FormState } from "./state";

/**
 * SelectValue - The core polymorphic type for all select* properties
 *
 * CRITICAL: When using functions, automatic field inference is NOT possible.
 * You MUST provide explicit `subscribesTo` to declare dependencies.
 */
export type SelectValue<TReturn = unknown> =
  | string // Expression: "client.id"
  | SelectFunction<TReturn> // Function callback
  | { [key: string]: SelectValue } // Nested object
  | SelectValue[]; // Array of values

/**
 * SelectFunction - Callback signature for function-based select values
 *
 * @param formState - Current form state with fields, record, errors, etc.
 * @param methods - Form methods (framework-specific, typed as unknown for core)
 * @returns The computed value
 *
 * IMPORTANT: When using SelectFunction, you MUST specify subscribesTo
 * because automatic dependency inference cannot analyze function bodies.
 */
export type SelectFunction<TReturn = unknown> = (
  formState: FormState,
  methods: unknown,
) => TReturn;

/**
 * InputConfig - Configuration for an input component type
 *
 * This defines how a particular input type (e.g., textField, switch, autocomplete)
 * behaves across all forms.
 *
 * Framework agnosticism: `component` and `template` are intentionally `unknown`
 * here (core cannot import a UI framework). React consumers should use the
 * `ReactInputConfig<TValue>` overlay exported from `@formality-ui/react`, which
 * narrows both to `ComponentType<...>`.
 *
 * `TValue` (default `unknown`) links `defaultValue`, `parser`, and `formatter`
 * to a single value type. It defaults to `unknown` because the framework-agnostic
 * core cannot know the value type of every UI component; React consumers can
 * parameterize it via `ReactInputConfig<TValue>` (e.g.
 * `ReactInputConfig<string>` for a text field). Today only the overlay exposes
 * this parameterization; end-to-end per-input value inference is a future
 * enhancement.
 *
 * @template TValue - The form value type this input produces/consumes.
 */
export interface InputConfig<TValue = unknown> {
  /** The component to render (typed `unknown` for framework agnosticism; React consumers see `ComponentType<any>` via `ReactInputConfig`) */
  component: unknown;

  /**
   * Default value for this input type (e.g., `''` for text, `false` for switch).
   *
   * Per-field override via `FieldConfig.defaultValue` (§6.4.1); the
   * field-level value wins when `!== undefined` (resolved via
   * `resolveFieldOverType`, §6.4.0 — so null/false/0/"" are meaningful
   * defaults). A field-level default is a new priority tier *below*
   * `record`/`defaultValues` and *above* this type default (§6.4.1,
   * §13.1) — not a bare `??` of this value.
   */
  defaultValue: TValue;

  /**
   * Auto-save debounce for fields of this input type.
   *
   * - `false` — submit immediately on change (no debounce timer). Use for
   *   toggles/switches/selects where every change is a discrete commit.
   * - `number` — delay auto-save by this many milliseconds after the last
   *   change to a field of this type. Fields that share the same numeric
   *   debounce coalesce into a single timer; fields with different numeric
   *   debounces fire on their own cadence. When unset, the field falls back
   *   to the Form-level `debounce` prop (default 1000ms).
   *
   * Three-tier precedence (§6.4.2): a field-level `FieldConfig.debounce`
   * wins when set; otherwise this type-level value; otherwise the
   * Form-level `debounce` prop (default 1000). All three share the single
   * field-over-type rule from §6.4.0 (resolved via `resolveFieldOverType`,
   * so a field-level `false`/`number` is honored when `!== undefined`).
   *
   * This governs *auto-save timing only*. The field value is still committed
   * to the form state on every change (it does not throttle re-renders).
   */
  debounce?: number | false;

  /** Prop name for passing value to component (default: 'value') */
  inputFieldProp?: string;

  /**
   * For complex values (objects), which property contains the actual value to submit.
   *
   * Per-field override via `FieldConfig.valueField` (§6.4.4); the field-level
   * value wins when `!== undefined`, otherwise this type-level value applies.
   * Resolved via `resolveFieldOverType` (§6.4.0), restoring read/write symmetry
   * with `recordKey`.
   */
  valueField?: string;

  /**
   * Transform the field name for submission (e.g. `'client' → 'clientId'`).
   *
   * Per-field override via `FieldConfig.getSubmitField` (§6.4.4); the
   * field-level value wins when `!== undefined`, otherwise this type-level
   * value applies. Resolved via `resolveFieldOverType` (§6.4.0), restoring
   * read/write symmetry with `recordKey`.
   */
  getSubmitField?: (fieldName: string) => string;

  /**
   * Transform user input to form value. String = named parser, function = inline.
   *
   * Three-tier precedence (§6.4.3): field → type → none. Per-field override
   * via `FieldConfig.parser`; the field-level value wins when `!== undefined`
   * (resolved via `resolveFieldOverType`, §6.4.0 — so null/false/0/"" are
   * meaningful overrides). Named (string) specs resolve against the
   * provider's global `parsers` registry.
   */
  parser?: string | ((value: unknown) => TValue);

  /**
   * Transform form value to display value. String = named formatter, function = inline.
   *
   * Three-tier precedence (§6.4.3): field → type → none. Per-field override
   * via `FieldConfig.formatter`; the field-level value wins when `!== undefined`
   * (resolved via `resolveFieldOverType`, §6.4.0 — so null/false/0/"" are
   * meaningful overrides). Named (string) specs resolve against the
   * provider's global `formatters` registry.
   */
  formatter?: string | ((value: TValue) => unknown);

  /** Type-level validation (runs after field-level validator) */
  validator?: ValidatorSpec;

  /** Template component wrapper for consistent styling (typed `unknown` for framework agnosticism; React consumers see `ComponentType<InputTemplateProps>` via `ReactInputConfig`) */
  template?: unknown;

  /** Default props for this input type */
  props?: Record<string, unknown>;
}

/**
 * FieldConfig - Configuration for a specific field instance
 *
 * This defines field-level behavior including conditions, validation,
 * and dynamic props.
 *
 * Framework agnosticism: `rules` is intentionally `Record<string, unknown>` here
 * (core cannot import react-hook-form). React consumers should use the
 * `ReactFieldConfig` overlay exported from `@formality-ui/react`, which narrows
 * `rules` to react-hook-form's `RegisterOptions` for full autocomplete and
 * checking (required, min, max, pattern, validate, valueAsNumber, …).
 */
export interface FieldConfig {
  /** Input type key (resolves to InputConfig) */
  type?: string;

  /** Human-readable label (static) */
  label?: string;

  /** Alias for label (legacy support) */
  title?: string;

  /** Static disabled state (can be overridden by conditions) */
  disabled?: boolean;

  /** Static hidden state (can be overridden by conditions) */
  hidden?: boolean;

  /** Display order for config-driven rendering (lower = earlier) */
  order?: number;

  /** Key to use when reading initial value from record (defaults to field name) */
  recordKey?: string;

  // ── Field-level overrides for type-level levers (PRD §6.4). ──────────
  // All six follow ONE rule: the field value wins over the type value when
  // !== undefined (override, NOT compose — only `validator` composes; §10).
  // See resolveFieldOverType (core helper, added in P1.M1.T1.S2).

  /**
   * Per-instance default value. Overrides the input type's defaultValue;
   * superseded by record/defaultValues prop. Honored when !== undefined, so
   * null/false/0/"" are meaningful. See §6.4.1, §13.1.
   */
  defaultValue?: unknown;

  /**
   * Per-instance auto-save debounce. Overrides the input type's debounce;
   * falls back to Form-level debounce prop (default 1000). false = submit
   * immediately. See §6.4.2.
   */
  debounce?: number | false;

  /**
   * Per-instance value transform (input→form). Overrides the input type's
   * parser. String = named parser; function = inline. See §6.4.3.
   */
  parser?: string | ((value: unknown) => unknown);

  /**
   * Per-instance value transform (form→display). Overrides the input type's
   * formatter. String = named formatter; function = inline. See §6.4.3.
   */
  formatter?: string | ((value: unknown) => unknown);

  /**
   * Submit-side value extraction from complex objects. Overrides the input
   * type's valueField. See §6.4.4.
   */
  valueField?: string;

  /**
   * Submit-side field name transformation. Overrides the input type's
   * getSubmitField. See §6.4.4. Config stored as JSON gives the submit name
   * itself, e.g. `"clientId"`.
   */
  getSubmitField?: ((fieldName: string) => string) | string;

  /** Register options forwarded to the framework's field register call (typed loose for framework agnosticism; React consumers see react-hook-form's `RegisterOptions` via `ReactFieldConfig`) */
  rules?: Record<string, unknown>;

  /** Field-level validation (runs before type-level validator) */
  validator?: ValidatorSpec;

  /** Static props merged before selectProps */
  props?: Record<string, unknown>;

  /** Dynamic props evaluated against form state */
  selectProps?: SelectValue<Record<string, unknown>>;

  /** Condition descriptors for disabled/visible/setValue behaviors */
  conditions?: ConditionDescriptor[];

  /** Explicit field subscriptions (REQUIRED when using functions in selectProps) */
  subscribesTo?: string[];

  /** Pass field state to component (value, error, touched, etc.) */
  provideState?: boolean;

  /** Pass subscribed field states to component */
  passSubscriptions?: boolean;

  /** Prop name for subscribed states (default: 'state') */
  passSubscriptionsAs?: string;
}

/**
 * FormFieldsConfig - Map of field names to their configurations
 *
 * Generic over the field-name union so a typed `<Form<TFieldValues>>` can reject
 * unknown config keys. Defaults to `string`, which is identical to the previous
 * non-generic `Record<string, FieldConfig>` (backwards compatible).
 */
export type FormFieldsConfig<TName extends string = string> = Record<
  TName,
  FieldConfig
>;

/**
 * GroupConfig - Configuration for a FieldGroup
 */
export interface GroupConfig {
  /** Conditions for group-level disabled/visible state */
  conditions?: ConditionDescriptor[];

  /** Explicit subscriptions for function-based conditions */
  subscribesTo?: string[];
}

/**
 * FormConfig - Form-level configuration
 *
 * Overrides provider settings and applies to all fields in the form.
 */
export interface FormConfig {
  /**
   * Input types for this form - can be object OR function
   *
   * A type the provider already has is deep-merged over the provider's
   * (`component`, `template` and `defaultValue` are replaced whole). A type the
   * provider does not have is added for this form; give it a `component`.
   *
   * Function form allows dynamic modification based on all available inputs.
   * Its result is merged the same way, so types it leaves out are kept.
   */
  inputs?:
    | Record<string, Partial<InputConfig>>
    | ((
        allInputs: Record<string, InputConfig>,
      ) => Record<string, Partial<InputConfig>>);

  /** Named field groups with their conditions */
  groups?: Record<string, GroupConfig>;

  /** Static default props for all fields in this form */
  defaultFieldProps?: Record<string, unknown>;

  /** Dynamic default props evaluated per-field */
  selectDefaultFieldProps?: SelectValue;

  /** Static form title */
  title?: string;

  /** Dynamic form title evaluated against form state */
  selectTitle?: SelectValue<string>;
}

/**
 * FormalityProviderConfig - Global provider configuration
 *
 * Sets up input types, transformers, validators, and global defaults.
 *
 * Framework agnosticism: `defaultInputTemplate` and `inputTemplates` are
 * intentionally `unknown` here (core cannot import a UI framework). React's
 * `FormalityProviderProps` and `ConfigContextValue` overlay
 * `ComponentType<InputTemplateProps>` on top of these loose fields.
 */
export interface FormalityProviderConfig {
  /** Input type definitions */
  inputs: Record<string, InputConfig>;

  /** Named formatters for value → display transformation */
  formatters?: Record<string, (value: unknown) => unknown>;

  /** Named parsers for input → value transformation */
  parsers?: Record<string, (value: unknown) => unknown>;

  /** Named validators and validator factories */
  validators?: ValidatorsConfig;

  /** Error message templates by type key */
  errorMessages?: ErrorMessagesConfig;

  /** Default template for all inputs */
  defaultInputTemplate?: unknown; // ComponentType

  /** Named templates for specific input types */
  inputTemplates?: Record<string, unknown>; // Record<string, ComponentType>

  /** Default prop name for passSubscriptions (default: 'state') */
  defaultSubscriptionPropName?: string;

  /** Static default props for all fields */
  defaultFieldProps?: Record<string, unknown>;

  /** Dynamic default props evaluated per-field */
  selectDefaultFieldProps?: SelectValue;
}

/**
 * InputTemplateProps - Props passed to input template components
 *
 * Framework agnosticism: `Field` is intentionally `unknown` here. React overlays
 * this same-named type in `@formality-ui/react` with `Field: ComponentType<any>`
 * and RHF-typed `fieldState`/`formState`; React consumers import that overlay.
 */
export interface InputTemplateProps {
  /** The input component to render */
  Field: unknown; // ComponentType

  /** Merged props to pass to the component */
  fieldProps: Record<string, unknown>;

  /** Current field state */
  fieldState: Record<string, unknown>;

  /** Current form state */
  formState: FormState;
}
