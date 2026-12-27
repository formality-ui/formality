// @formality-ui/core - Validation Pipeline
// Pure functions for running validators against field values
// ZERO framework dependencies

import type {
  ValidationResult,
  ValidatorSpec,
  ValidatorFunction,
  ValidatorFactory,
  ValidatorsConfig,
} from "../types";
import { own, warnDev } from "../utils";

/**
 * Validate a value against a rule specification.
 *
 * PRD §1.3.2 headline export for the `validation/validate` module. This is a
 * THIN WRAPPER over {@link runValidator}: it reorders the arguments into the
 * ergonomic `(value, rules, validators, formValues)` shape documented in the
 * PRD, defaults `formValues` to `{}`, and delegates every semantic (named
 * lookup, factory detection, array short-circuit, async, throw-as-failure) to
 * `runValidator` — see that function for details.
 *
 * This covers the RULES layer only (PRD §9.1). The field-validator and
 * type-validator layers are wired by the adapter's `Field` Controller
 * `rules.validate`; this function does not compose them.
 *
 * Returns the raw {@link ValidationResult}. Resolve a user-facing message
 * with {@link resolveErrorMessage}.
 *
 * @param value - The value to validate.
 * @param rules - ValidatorSpec: a named validator (string), an inline
 *   ValidatorFunction, or an array of either (run in sequence, short-circuiting
 *   on first failure).
 * @param validators - Optional named-validators registry (ValidatorsConfig)
 *   for resolving string `rules`. When omitted, a string rule warns and passes.
 * @param formValues - Optional full form values for cross-field validation.
 *   Defaults to `{}`.
 * @returns The ValidationResult (`true`/`undefined` = valid; `false`/string/
 *   `{type,message?}` = invalid).
 */
export async function validate(
  value: unknown,
  rules: ValidatorSpec,
  validators?: ValidatorsConfig,
  formValues?: Record<string, unknown>,
): Promise<ValidationResult | undefined> {
  // CRITICAL: pure delegation. Do not reimplement runValidator's dispatch here.
  return runValidator(rules, value, formValues ?? {}, validators);
}

/** A validator that throws or rejects counts as a failed validation. */
function toFailure(error: unknown): ValidationResult {
  return {
    type: "validation_error",
    message:
      error instanceof Error && error.message
        ? error.message
        : "Validation error",
  };
}

/** Validators already reported as unusable by name. */
const reported = new WeakSet<object>();

/**
 * Call a named entry with the real value.
 *
 * Both shapes allowed by {@link ValidatorsConfig} are supported: a plain
 * {@link ValidatorFunction} returns a result; a {@link ValidatorFactory} (e.g.
 * `validators.minLength`) returns another function, and is then called without
 * arguments to obtain its validator (PRD §10.2 by-name path). Telling them
 * apart by the result keeps a plain validator at exactly one call per check.
 */
function callNamed(
  name: string,
  entry: ValidatorsConfig[string],
  value: unknown,
  formValues: Record<string, unknown>,
): ValidationResult | Promise<ValidationResult> {
  const result: unknown = (entry as ValidatorFunction)(value, formValues);
  if (typeof result !== "function") {
    return result as ValidationResult | Promise<ValidationResult>;
  }
  if (entry.length > 0 && !reported.has(entry)) {
    reported.add(entry);
    warnDev(
      `Validator "${name}" needs an argument, so naming it checks nothing ` +
        `useful. Register a ready one, e.g. ${name}5: ${name}(5).`,
    );
  }
  return (entry as ValidatorFactory)()(value, formValues);
}

/**
 * Run a validator specification against a value
 *
 * Supports:
 * - string: Named validator lookup
 * - function: Inline validator
 * - array: Multiple validators in sequence (short-circuits on first failure)
 *
 * @param spec - Validator specification
 * @param value - Value to validate
 * @param formValues - All form values for cross-field validation
 * @param namedValidators - Named validators config from provider
 * @returns Validation result (may be a Promise)
 *
 * @example
 * // Named validator
 * runValidator('required', '', {}, validators)
 *
 * // Inline validator
 * runValidator((val) => val ? true : 'Required', '', {})
 *
 * // Multiple validators
 * runValidator(['required', 'email'], '', {}, validators)
 */
export async function runValidator(
  spec: ValidatorSpec,
  value: unknown,
  formValues: Record<string, unknown>,
  namedValidators?: ValidatorsConfig,
): Promise<ValidationResult> {
  // Handle array of validators - run in sequence
  if (Array.isArray(spec)) {
    for (const item of spec) {
      const result = await runValidator(
        item,
        value,
        formValues,
        namedValidators,
      );
      // Short-circuit on first failure
      if (!isValid(result)) {
        return result;
      }
    }
    return true; // All passed
  }

  // Handle string (named validator)
  if (typeof spec === "string") {
    if (!namedValidators) {
      console.warn(
        `Named validator "${spec}" requested but no validators provided`,
      );
      return true; // Pass if no validators configured
    }

    const validator = own(namedValidators, spec);
    if (typeof validator !== "function") {
      console.warn(`Validator "${spec}" not found in validators config`);
      return true; // Pass if validator not found
    }

    try {
      return await callNamed(spec, validator, value, formValues);
    } catch (error) {
      return toFailure(error);
    }
  }

  // Handle function (inline validator)
  if (typeof spec === "function") {
    try {
      return await spec(value, formValues);
    } catch (error) {
      return toFailure(error);
    }
  }

  // Unknown spec type - pass
  if (spec !== undefined && spec !== null) {
    warnDev(
      `A validator must be a name, a function or a list of them. ` +
        `Ignored: ${JSON.stringify(spec)}`,
    );
  }
  return true;
}

/**
 * Run validator synchronously (for validators known to be sync)
 *
 * @param spec - Validator specification
 * @param value - Value to validate
 * @param formValues - All form values
 * @param namedValidators - Named validators config
 * @returns Validation result
 */
export function runValidatorSync(
  spec: ValidatorSpec,
  value: unknown,
  formValues: Record<string, unknown>,
  namedValidators?: ValidatorsConfig,
): ValidationResult {
  // Handle array of validators
  if (Array.isArray(spec)) {
    for (const item of spec) {
      const result = runValidatorSync(item, value, formValues, namedValidators);
      if (!isValid(result)) {
        return result;
      }
    }
    return true;
  }

  // Handle string (named validator)
  if (typeof spec === "string") {
    if (!namedValidators) {
      return true;
    }

    const validator = own(namedValidators, spec);
    if (typeof validator !== "function") {
      return true;
    }

    const result = callNamed(spec, validator, value, formValues);
    // If it returns a Promise, this will fail at runtime
    // Use runValidator for async support
    return result as ValidationResult;
  }

  // Handle function
  if (typeof spec === "function") {
    const result = spec(value, formValues);
    return result as ValidationResult;
  }

  return true;
}

/**
 * Check if a validation result indicates success
 *
 * @param result - Validation result to check
 * @returns true if valid, false if invalid
 */
export function isValid(result: ValidationResult): boolean {
  if (result === true || result === undefined) {
    return true;
  }
  return false;
}

/**
 * Combine multiple validators into a single validator function
 *
 * @param validators - Array of validator specs to combine
 * @param namedValidators - Named validators config
 * @returns Combined validator function
 */
export function composeValidators(
  validators: ValidatorSpec[],
  namedValidators?: ValidatorsConfig,
): ValidatorFunction {
  return async (value: unknown, formValues: Record<string, unknown>) => {
    for (const spec of validators) {
      const result = await runValidator(
        spec,
        value,
        formValues,
        namedValidators,
      );
      if (!isValid(result)) {
        return result;
      }
    }
    return true;
  };
}

/**
 * Create a required validator
 *
 * @returns Validator function that checks for non-empty values
 */
export function required(): ValidatorFunction {
  return (value: unknown) => {
    if (value === undefined || value === null || value === "") {
      return { type: "required", message: "This field is required" };
    }
    if (Array.isArray(value) && value.length === 0) {
      return { type: "required", message: "This field is required" };
    }
    return true;
  };
}

/**
 * Create a minLength validator factory
 *
 * @param length - Minimum length
 * @returns Validator function
 */
export function minLength(length: number): ValidatorFunction {
  return (value: unknown) => {
    if (typeof value !== "string") {
      return true; // Skip non-strings
    }
    if (value.length < length) {
      return {
        type: "minLength",
        message: `Must be at least ${length} characters`,
      };
    }
    return true;
  };
}

/**
 * Create a maxLength validator factory
 *
 * @param length - Maximum length
 * @returns Validator function
 */
export function maxLength(length: number): ValidatorFunction {
  return (value: unknown) => {
    if (typeof value !== "string") {
      return true;
    }
    if (value.length > length) {
      return {
        type: "maxLength",
        message: `Must be at most ${length} characters`,
      };
    }
    return true;
  };
}

/**
 * Create a pattern validator factory
 *
 * @param pattern - RegExp pattern to match
 * @param message - Custom error message
 * @returns Validator function
 */
export function pattern(pattern: RegExp, message?: string): ValidatorFunction {
  return (value: unknown) => {
    if (typeof value !== "string") {
      return true;
    }
    if (!pattern.test(value)) {
      return {
        type: "pattern",
        message: message ?? "Invalid format",
      };
    }
    return true;
  };
}
