// @formality-ui/core - Field Dependency Inference
// Extracts field dependencies from expressions for automatic subscription

import { QUALIFIED_PREFIXES, KEYWORDS } from "./context";

/**
 * Regular expression to match valid JavaScript identifiers, in any language
 */
const IDENTIFIER_REGEX =
  /(?<![\p{L}\p{N}\p{M}_$])([\p{L}_$][\p{L}\p{N}\p{M}_$]*)/gu;

/** The field named right after `fields`: `.name` or `["any name"]` */
const FIELDS_MEMBER_REGEX =
  /^\s*(?:\??\.\s*([\p{L}_$][\p{L}\p{N}\p{M}_$]*)|(?:\?\.)?\[\s*(["'])(.*?)\2\s*\])/u;

/**
 * Set of JavaScript keywords to skip
 */
const KEYWORD_SET = new Set<string>(KEYWORDS);

/**
 * Set of qualified prefixes that may or may not be field names
 */
const QUALIFIED_PREFIX_SET = new Set<string>(QUALIFIED_PREFIXES);

/**
 * Extract field names from an expression string
 *
 * Scans the expression for unqualified identifiers that represent field names.
 * Skips JavaScript keywords and identifiers inside string literals.
 * Qualified prefixes (record, props, etc.) are only skipped when followed by a dot
 * or bracket; after `fields`, the field that follows is the dependency.
 *
 * @param expr - Expression string to analyze
 * @returns Array of unique field names referenced
 *
 * @example
 * inferFieldsFromExpression("client.id") // → ["client"]
 * inferFieldsFromExpression("client && signed") // → ["client", "signed"]
 * inferFieldsFromExpression("record.name") // → [] (qualified path)
 * inferFieldsFromExpression("fields.client.value") // → ["client"]
 * inferFieldsFromExpression("true && false") // → [] (keywords)
 * inferFieldsFromExpression("fields === null") // → ["fields"] (not followed by dot)
 * inferFieldsFromExpression('signed ? "target-on" : "target-off"') // → ["signed"] (string contents skipped)
 */
export function inferFieldsFromExpression(expr: string): string[] {
  const fields: string[] = [];
  let match: RegExpExecArray | null;

  // Reset regex state
  IDENTIFIER_REGEX.lastIndex = 0;

  while ((match = IDENTIFIER_REGEX.exec(expr)) !== null) {
    const identifier = match[1];
    const matchIndex = match.index;

    // Check if this match is inside a string literal
    let inString = false;
    let stringChar = "";
    let escapeNext = false;

    for (let i = 0; i < matchIndex; i++) {
      const char = expr[i];

      if (escapeNext) {
        escapeNext = false;
        continue;
      }

      if (char === "\\") {
        escapeNext = true;
        continue;
      }

      if (!inString && (char === '"' || char === "'" || char === "`")) {
        inString = true;
        stringChar = char;
        continue;
      }

      if (inString && char === stringChar) {
        inString = false;
        stringChar = "";
        continue;
      }
    }

    // Skip if inside a string literal
    if (inString) {
      continue;
    }

    // Skip JavaScript keywords
    if (KEYWORD_SET.has(identifier)) {
      continue;
    }

    // Check if this identifier is a property access (e.g., .id in client.id)
    // by looking at what comes before it in the string
    const beforeMatch = expr.slice(0, matchIndex);
    const lastNonWhitespace = beforeMatch.trimEnd().slice(-1);

    // If preceded by '.', it's a property access, skip it
    if (lastNonWhitespace === ".") {
      continue;
    }

    // Check if this is a qualified prefix followed by a dot
    // (e.g., "fields" in "fields.client" - skip it)
    // But "fields" NOT followed by a dot is a field reference
    const afterMatch = expr.slice(matchIndex + identifier.length);
    if (identifier === "fields") {
      const member = FIELDS_MEMBER_REGEX.exec(afterMatch);
      if (member) {
        fields.push(member[1] ?? member[3]);
        continue;
      }
    }
    if (
      /^\s*(\?\.|\.|\[)/.test(afterMatch) &&
      QUALIFIED_PREFIX_SET.has(identifier)
    ) {
      continue;
    }

    fields.push(identifier);
  }

  // Return unique field names
  return [...new Set(fields)];
}

/**
 * Extract field dependencies from a SelectValue descriptor
 *
 * Recursively processes string expressions, objects, and arrays.
 * Does NOT analyze function bodies - those require explicit subscribesTo.
 *
 * @param descriptor - SelectValue to analyze (string, object, array, or function)
 * @returns Array of unique field names referenced
 *
 * @example
 * inferFieldsFromDescriptor("client.id") // → ["client"]
 * inferFieldsFromDescriptor({ queryParams: "client.id", filter: "signed" }) // → ["client", "signed"]
 * inferFieldsFromDescriptor(["client", "contact.name"]) // → ["client", "contact"]
 * inferFieldsFromDescriptor(() => {}) // → [] (functions need explicit subscribesTo)
 */
export function inferFieldsFromDescriptor(descriptor: unknown): string[] {
  // String: extract fields from expression
  if (typeof descriptor === "string") {
    return inferFieldsFromExpression(descriptor);
  }

  // Function: cannot analyze, return empty (needs explicit subscribesTo)
  if (typeof descriptor === "function") {
    return [];
  }

  // Array: collect fields from all elements
  if (Array.isArray(descriptor)) {
    const allFields: string[] = [];
    for (const item of descriptor) {
      allFields.push(...inferFieldsFromDescriptor(item));
    }
    return [...new Set(allFields)];
  }

  // Object: collect fields from all values
  if (descriptor !== null && typeof descriptor === "object") {
    const allFields: string[] = [];
    for (const value of Object.values(descriptor)) {
      allFields.push(...inferFieldsFromDescriptor(value));
    }
    return [...new Set(allFields)];
  }

  // Primitive values: no fields
  return [];
}
