// @formality-ui/core - Expression Evaluation
// Uses jsep for parsing and custom evaluation for safe expression execution

import jsep from "jsep";
import {
  QUALIFIED_PREFIXES,
  createFieldStateProxy,
  isFieldProxy,
  unwrapFieldProxy,
} from "./context";
import { hasKey, own } from "../utils";

// Add typeof as a unary operator to JSEP
// JSEP doesn't support typeof by default, so we add it
jsep.addUnaryOp("typeof");

// jsep AST node types
type Expression = jsep.Expression;
type Identifier = jsep.Identifier;
type Literal = jsep.Literal;
type MemberExpression = jsep.MemberExpression;
type BinaryExpression = jsep.BinaryExpression;
// LogicalExpression uses the same type as BinaryExpression in newer jsep versions
type LogicalExpression = jsep.BinaryExpression;
type UnaryExpression = jsep.UnaryExpression;
type ConditionalExpression = jsep.ConditionalExpression;
type ArrayExpression = jsep.ArrayExpression;
type Compound = jsep.Compound;

/**
 * Evaluation context type
 */
export type EvaluationContext = Record<string, unknown>;

/**
 * Type guard to check if a value is safe for arithmetic operations
 *
 * Excludes: null, undefined, NaN, Infinity, -Infinity, and non-numeric types
 *
 * @param value - The value to check
 * @returns True if the value is a safe finite number (not null, undefined, NaN, or Infinity)
 *
 * @example
 * isSafeNumber(42);        // → true
 * isSafeNumber(0);         // → true
 * isSafeNumber(-3.14);     // → true
 * isSafeNumber(null);      // → false (explicitly excluded)
 * isSafeNumber(undefined); // → false (explicitly excluded)
 * isSafeNumber(NaN);       // → false
 * isSafeNumber(Infinity);  // → false
 * isSafeNumber('42');      // → false
 * isSafeNumber({});        // → false
 */
function isSafeNumber(value: unknown): value is number {
  // Explicitly check for null and undefined first
  if (value === null || value === undefined) {
    return false;
  }
  // Then check for valid finite number
  return (
    typeof value === "number" && !Number.isNaN(value) && Number.isFinite(value)
  );
}

/** How many `quietly` calls are active; warnings are held back meanwhile. */
let quiet = 0;

/** Evaluate without the development warnings (for look-ahead evaluation). */
export function quietly<T>(run: () => T): T {
  quiet++;
  try {
    return run();
  } finally {
    quiet--;
  }
}

function warn(...args: unknown[]): void {
  if (process.env.NODE_ENV !== "production" && quiet === 0) {
    console.warn(...args);
  }
}

/**
 * Text inputs hold numbers as text. Returns the number behind `value` when it
 * is written plainly ("5", "-1.50"); codes such as "007" or "1e3" stay text.
 */
function asNumber(value: unknown): unknown {
  return typeof value === "string" &&
    /^\s*-?(0|[1-9]\d*)?(\.\d+)?\s*$/.test(value) &&
    value.trim() !== "" &&
    value.trim() !== "-"
    ? Number(value)
    : value;
}

/** Does this part of the expression contain a quoted string to append to? */
function isTextNode(node: Expression): boolean {
  if (node.type === "Literal") {
    return typeof (node as Literal).value === "string";
  }
  const { operator, left, right } = node as BinaryExpression;
  return (
    node.type === "BinaryExpression" &&
    operator === "+" &&
    (isTextNode(left) || isTextNode(right))
  );
}

const QUALIFIED = new Set<string>(QUALIFIED_PREFIXES);

/** A bare `record` (or `fields`, …) means the field of that name, if any. */
function readIdentifier(name: string, context: EvaluationContext): unknown {
  if (QUALIFIED.has(name)) {
    const field = own(
      context.fields as Record<string, { value: unknown }>,
      name,
    );
    if (field) return createFieldStateProxy(field);
  }
  return hasKey(context, name) ? context[name] : undefined;
}

function evaluateMember(
  node: MemberExpression,
  context: EvaluationContext,
): unknown {
  const target = node.object as Expression;
  const key = node.computed
    ? String(unwrapFieldProxy(evaluateNode(node.property, context)))
    : (node.property as Identifier).name;

  // `record.x`: here the prefix is the namespace, not a field of that name.
  if (target.type === "Identifier") {
    const { name } = target as Identifier;
    if (QUALIFIED.has(name) && hasKey(context, name)) {
      return getProperty(context[name], key);
    }
  }

  // `option.value.label`: `value` is the field's value, as it always was; the
  // option's own `value` is only used when the field's value has no such key.
  if (target.type === "MemberExpression") {
    const { object, property, computed } = target as MemberExpression;
    if (!computed && (property as Identifier).name === "value") {
      const field = evaluateNode(object as Expression, context);
      if (isFieldProxy(field)) {
        const whole = unwrapFieldProxy(field);
        if (typeof whole === "object" && whole !== null && key in whole) {
          return getProperty(whole, key);
        }
      }
    }
  }

  const object = evaluateNode(target, context);
  if (key === "value" && isFieldProxy(object)) {
    const whole = unwrapFieldProxy(object);
    // `country.value` on a `{ value, label }` option is the option's value.
    return typeof whole === "object" && whole !== null && hasKey(whole, "value")
      ? (whole as Record<string, unknown>).value
      : whole;
  }
  return getProperty(object, key);
}

/**
 * Get a property from an object safely
 */
function getProperty(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined) {
    return undefined;
  }
  if (typeof obj === "string") {
    return key === "length" ? obj.length : undefined;
  }
  if (typeof obj === "object") {
    if (
      (key === "constructor" || key === "__proto__" || key === "prototype") &&
      !Object.prototype.hasOwnProperty.call(obj, key)
    ) {
      return undefined;
    }
    return (obj as Record<string, unknown>)[key];
  }
  return undefined;
}

/**
 * Evaluate an AST node against a context
 */
function evaluateNode(node: Expression, context: EvaluationContext): unknown {
  switch (node.type) {
    case "Literal":
      return (node as Literal).value;

    case "Identifier":
      return readIdentifier((node as Identifier).name, context);

    case "MemberExpression": {
      return evaluateMember(node as MemberExpression, context);
    }

    case "BinaryExpression": {
      const binaryNode = node as BinaryExpression;

      // Logical operators need short-circuit evaluation
      // (newer jsep versions treat these as BinaryExpression)
      switch (binaryNode.operator) {
        case "&&": {
          const left = evaluateNode(binaryNode.left, context);
          // Unwrap proxy for truthiness check
          const leftValue = unwrapFieldProxy(left);
          return leftValue
            ? evaluateNode(binaryNode.right, context)
            : leftValue;
        }
        case "||": {
          const left = evaluateNode(binaryNode.left, context);
          // Unwrap proxy for truthiness check
          const leftValue = unwrapFieldProxy(left);
          return leftValue
            ? leftValue
            : evaluateNode(binaryNode.right, context);
        }
        case "??": {
          const left = evaluateNode(binaryNode.left, context);
          // Unwrap proxy for null/undefined check
          const leftValue = unwrapFieldProxy(left);
          return leftValue !== null && leftValue !== undefined
            ? leftValue
            : evaluateNode(binaryNode.right, context);
        }
      }

      // Non-short-circuit operators evaluate both sides
      const left = evaluateNode(binaryNode.left, context);
      const right = evaluateNode(binaryNode.right, context);
      // Unwrap proxies for comparison/arithmetic operations
      let leftValue = unwrapFieldProxy(left);
      let rightValue = unwrapFieldProxy(right);

      // Numbers typed into text inputs count as numbers. A quoted string in the
      // expression keeps `+` a text join: `price + " EUR"`, `"" + a + b`.
      const joinsText =
        isTextNode(binaryNode.left) || isTextNode(binaryNode.right);
      if (!joinsText && /^([-+*/%]|[<>]=?)$/.test(binaryNode.operator)) {
        const l = asNumber(leftValue);
        const r = asNumber(rightValue);
        if (typeof l === "number" && typeof r === "number") {
          leftValue = l;
          rightValue = r;
        }
      }

      // Handle string concatenation and numeric addition for +
      if (binaryNode.operator === "+") {
        // If either operand is a string or array (converts to string), do string concatenation
        const leftIsString = typeof leftValue === "string";
        const rightIsString = typeof rightValue === "string";
        const leftIsArray = Array.isArray(leftValue);
        const rightIsArray = Array.isArray(rightValue);

        if (leftIsString || rightIsString || leftIsArray || rightIsArray) {
          // Convert arrays to strings for concatenation
          const leftStr = leftIsArray
            ? (leftValue as unknown[]).join(",")
            : String(leftValue ?? "");
          const rightStr = rightIsArray
            ? (rightValue as unknown[]).join(",")
            : String(rightValue ?? "");
          return leftStr + rightStr;
        }
        // For numeric addition, validate both are safe numbers
        if (!isSafeNumber(leftValue) || !isSafeNumber(rightValue)) {
          if (quiet === 0) {
            warn(
              `[Formality Expression] Type error: ` +
                `Invalid operands for + (null/undefined not allowed): ` +
                `left=${typeof leftValue}, right=${typeof rightValue}`,
            );
          }
          return undefined;
        }
        // Safe numeric addition
        const result = (leftValue as number) + (rightValue as number);
        if (!Number.isFinite(result)) {
          if (quiet === 0) {
            warn(
              `[Formality Expression] Arithmetic overflow: ` +
                `${leftValue} + ${rightValue} produced ${result}`,
            );
          }
          return undefined;
        }
        return result;
      }

      // Other arithmetic operators need strict type guard validation
      const arithmeticOps = ["-", "*", "/", "%"];
      if (arithmeticOps.includes(binaryNode.operator as string)) {
        // Validate operands are safe numbers
        if (!isSafeNumber(leftValue) || !isSafeNumber(rightValue)) {
          if (quiet === 0) {
            warn(
              `[Formality Expression] Type error: ` +
                `Invalid operands for ${binaryNode.operator} (null/undefined not allowed): ` +
                `left=${typeof leftValue}, right=${typeof rightValue}`,
            );
          }
          return undefined;
        }

        // Type guard confirmed both are numbers, safe to assert
        const l = leftValue as number;
        const r = rightValue as number;

        // Special handling for division/modulo by zero
        if (binaryNode.operator === "/" || binaryNode.operator === "%") {
          if (r === 0) {
            if (process.env.NODE_ENV !== "production") {
              const opName =
                binaryNode.operator === "/" ? "Division" : "Modulo";
              warn(`[Formality Expression] ${opName} by zero`);
            }
            return undefined;
          }
        }

        // Perform arithmetic operation
        let result: number;
        switch (binaryNode.operator) {
          case "-":
            result = l - r;
            break;
          case "*":
            result = l * r;
            break;
          case "/":
            result = l / r;
            break;
          case "%":
            result = l % r;
            break;
          default:
            throw new Error(`Unknown operator: ${binaryNode.operator}`);
        }

        // Validate result (catch overflow to Infinity)
        if (!Number.isFinite(result)) {
          if (quiet === 0) {
            warn(
              `[Formality Expression] Arithmetic overflow: ` +
                `${l} ${binaryNode.operator} ${r} produced ${result}`,
            );
          }
          return undefined;
        }

        return result;
      }

      // Comparison operators (existing code, unchanged)
      switch (binaryNode.operator) {
        case "===":
          return leftValue === rightValue;
        case "!==":
          return leftValue !== rightValue;
        case "==":
          // eslint-disable-next-line eqeqeq
          return leftValue == rightValue;
        case "!=":
          // eslint-disable-next-line eqeqeq
          return leftValue != rightValue;
        case "<":
          return (leftValue as number) < (rightValue as number);
        case ">":
          return (leftValue as number) > (rightValue as number);
        case "<=":
          return (leftValue as number) <= (rightValue as number);
        case ">=":
          return (leftValue as number) >= (rightValue as number);
        default:
          throw new Error(`Unknown binary operator: ${binaryNode.operator}`);
      }
    }

    case "LogicalExpression": {
      const logicalNode = node as LogicalExpression;
      const left = evaluateNode(logicalNode.left, context);
      // Unwrap proxy for truthiness/null checks
      const leftValue = unwrapFieldProxy(left);

      switch (logicalNode.operator) {
        case "&&":
          // Short-circuit: only evaluate right if left is truthy
          return leftValue
            ? evaluateNode(logicalNode.right, context)
            : leftValue;
        case "||":
          // Short-circuit: only evaluate right if left is falsy
          return leftValue
            ? leftValue
            : evaluateNode(logicalNode.right, context);
        case "??":
          // Nullish coalescing: only evaluate right if left is null/undefined
          return leftValue !== null && leftValue !== undefined
            ? leftValue
            : evaluateNode(logicalNode.right, context);
        default:
          throw new Error(`Unknown logical operator: ${logicalNode.operator}`);
      }
    }

    case "UnaryExpression": {
      const unaryNode = node as UnaryExpression;
      const argument = evaluateNode(unaryNode.argument, context);
      // Unwrap proxy for unary operations
      const argValue = unwrapFieldProxy(argument);

      switch (unaryNode.operator) {
        case "!":
          return !argValue;
        case "-":
          return -(argValue as number);
        case "+":
          return +(argValue as number);
        case "typeof":
          return typeof argValue;
        default:
          throw new Error(`Unknown unary operator: ${unaryNode.operator}`);
      }
    }

    case "ConditionalExpression": {
      const condNode = node as ConditionalExpression;
      const test = evaluateNode(condNode.test, context);
      // Unwrap proxy for truthiness check
      const testValue = unwrapFieldProxy(test);
      return testValue
        ? evaluateNode(condNode.consequent, context)
        : evaluateNode(condNode.alternate, context);
    }

    case "ArrayExpression": {
      const arrayNode = node as ArrayExpression;
      return arrayNode.elements.map((element) =>
        element ? evaluateNode(element, context) : undefined,
      );
    }

    case "CallExpression": {
      // We don't allow function calls for security
      throw new Error("Function calls are not allowed in expressions");
    }

    case "Compound": {
      // Several expressions in a row: `a and b`, `a; b`, `a, b`. Using only the
      // last one would quietly drop the others.
      const { body } = node as Compound;
      if (body.length === 0) return undefined;
      throw new Error(
        "This is more than one expression. Use &&, || and ! instead of " +
          "and, or, not, commas or semicolons",
      );
    }

    default:
      throw new Error(`Unknown node type: ${node.type}`);
  }
}

/**
 * Parse and cache expression ASTs
 */
const astCache = new Map<string, Expression>();

function parseExpression(expr: string): Expression {
  const cached = astCache.get(expr);
  if (cached) {
    return cached;
  }

  const ast = jsep(expr);
  astCache.set(expr, ast);
  return ast;
}

/**
 * Evaluate a string expression against a context object
 *
 * @param expr - Expression string (e.g., "client.id", "client && signed")
 * @param context - Evaluation context with field values
 * @returns The evaluated result
 *
 * @example
 * evaluate("client.id", { client: { id: 5 } }) // → 5
 * evaluate("client && signed", { client: { id: 5 }, signed: true }) // → true
 * evaluate("signed ? 'Yes' : 'No'", { signed: true }) // → 'Yes'
 */
export function evaluate(expr: string, context: EvaluationContext): unknown {
  try {
    const ast = parseExpression(expr);
    const result = evaluateNode(ast, context);
    // Unwrap proxy to return raw value
    const unwrapped = unwrapFieldProxy(result);
    return unwrapped;
  } catch (error) {
    // Log error in development, return undefined in production
    if (quiet === 0) {
      warn(`Expression evaluation error for "${expr}":`, error);
    }
    return undefined;
  }
}

/**
 * Evaluate a SelectValue descriptor
 *
 * Handles string expressions, objects with nested expressions, and arrays.
 * Does NOT handle functions - those must be handled by the framework adapter.
 *
 * @param descriptor - The SelectValue to evaluate
 * @param context - Evaluation context
 * @returns The evaluated result
 */
export function evaluateDescriptor(
  descriptor: unknown,
  context: EvaluationContext,
): unknown {
  // String: evaluate as expression
  if (typeof descriptor === "string") {
    return evaluate(descriptor, context);
  }

  // Function: return as-is (framework adapter handles this)
  if (typeof descriptor === "function") {
    return descriptor;
  }

  // Array: evaluate each element
  if (Array.isArray(descriptor)) {
    return descriptor.map((item) => evaluateDescriptor(item, context));
  }

  // Object: evaluate each value
  if (descriptor !== null && typeof descriptor === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(descriptor)) {
      result[key] = evaluateDescriptor(value, context);
    }
    return result;
  }

  // Primitive values: return as-is
  return descriptor;
}

/**
 * Clear the expression AST cache
 * Useful for testing or memory management
 */
export function clearExpressionCache(): void {
  astCache.clear();
}
