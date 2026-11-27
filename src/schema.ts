// Turns the JSON Schema of one frontmatter field into the few constraints a property input can
// act on, and checks a value against them. No Obsidian imports, so node can test it directly.

export interface NumericSpec {
  integer: boolean;
  min?: number;
  max?: number;
  exclusiveMin?: number;
  exclusiveMax?: number;
  multipleOf?: number;
}

export interface TextSpec {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

export interface LinkSpec {
  /** Lower-cased type names; a link target must match one of them. */
  targetTypes: string[];
  /** `validate_exists` of the link rule: a link to a missing note is an error. */
  mustExist: boolean;
}

export interface FieldSpec {
  enumValues?: unknown[];
  numeric?: NumericSpec;
  text?: TextSpec;
  link?: LinkSpec;
  /** Constraints on each element when the field is a list. */
  items?: FieldSpec;
}

type Schema = Record<string, unknown>;

function isObject(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typesOf(schema: Schema): string[] {
  const t = schema.type;
  const list = Array.isArray(t) ? t : typeof t === "string" ? [t] : [];
  return list.filter((x): x is string => typeof x === "string" && x !== "null");
}

function isNullBranch(schema: Schema): boolean {
  if (schema.const === null && "const" in schema) return true;
  const t = schema.type;
  return t === "null" || (Array.isArray(t) && t.length === 1 && t[0] === "null");
}

/** Flattens anyOf/oneOf into the alternatives a value may take, without the "or null" ones. */
function branches(schema: Schema): Schema[] {
  const alternatives = [schema.anyOf, schema.oneOf].find(Array.isArray) as unknown[] | undefined;
  if (!alternatives) return isNullBranch(schema) ? [] : [schema];
  return alternatives.filter(isObject).flatMap(branches);
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function specFromSchema(schema: unknown): FieldSpec | undefined {
  if (!isObject(schema)) return undefined;
  const alts = branches(schema);
  if (alts.length === 0) return undefined;

  // An enum may be spread over several alternatives (`oneOf: [{const: a}, {const: b}]`).
  if (alts.every((b) => Array.isArray(b.enum) || "const" in b)) {
    const values = alts.flatMap((b) => (Array.isArray(b.enum) ? b.enum : [b.const]));
    return { enumValues: values.filter((v) => v !== null) };
  }

  // Other unions (`due` is a date or a date-time) cannot be shown as one input rule.
  if (alts.length !== 1) return undefined;
  const s = alts[0];
  const types = typesOf(s);
  const spec: FieldSpec = {};

  if (types.includes("array")) {
    const items = specFromSchema(s.items);
    if (items) spec.items = items;
  } else if (types.length > 0 && types.every((t) => t === "number" || t === "integer")) {
    spec.numeric = {
      integer: !types.includes("number"),
      min: num(s.minimum),
      max: num(s.maximum),
      exclusiveMin: num(s.exclusiveMinimum),
      exclusiveMax: num(s.exclusiveMaximum),
      multipleOf: num(s.multipleOf),
    };
  } else if (types.length === 1 && types[0] === "string") {
    const text: TextSpec = {
      minLength: num(s.minLength),
      maxLength: num(s.maxLength),
      pattern: typeof s.pattern === "string" ? s.pattern : undefined,
    };
    // minLength 1 only says "not empty", and an input can always be cleared, so it is no rule here.
    const meaningful =
      (text.minLength !== undefined && text.minLength > 1) ||
      text.maxLength !== undefined ||
      text.pattern !== undefined;
    if (meaningful) spec.text = text;
  }

  return Object.keys(spec).length > 0 ? spec : undefined;
}

/** True when the spec says nothing an input could use. */
export function isEmptySpec(spec: FieldSpec | undefined): boolean {
  return !spec || Object.keys(spec).length === 0;
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || String(a) === String(b);
}

/**
 * The value to store for what the user typed: the enum member in its own type (the number 3,
 * not the text "3") and a real number for a numeric field that Obsidian shows as text.
 */
export function coerce(spec: FieldSpec, raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  if (spec.enumValues) {
    const member = spec.enumValues.find((v) => sameValue(v, raw));
    return member === undefined ? raw : member;
  }
  if (spec.numeric && raw.trim() !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

export function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
}

/** A short text for the allowed range, e.g. "1 to 10" or "at least 0, whole number". */
export function describeNumeric(n: NumericSpec): string {
  const lower = n.min !== undefined ? `${n.min}` : n.exclusiveMin !== undefined ? `more than ${n.exclusiveMin}` : undefined;
  const upper = n.max !== undefined ? `${n.max}` : n.exclusiveMax !== undefined ? `less than ${n.exclusiveMax}` : undefined;
  const parts: string[] = [];
  if (n.min !== undefined && n.max !== undefined) parts.push(`${n.min} to ${n.max}`);
  else {
    if (lower) parts.push(n.min !== undefined ? `at least ${lower}` : lower);
    if (upper) parts.push(n.max !== undefined ? `at most ${upper}` : upper);
  }
  if (n.integer) parts.push("whole number");
  if (n.multipleOf !== undefined) parts.push(`multiple of ${n.multipleOf}`);
  return parts.join(", ");
}

/** One line that says what a field accepts, e.g. "One of: open, done". Undefined when nothing can be said. */
export function describeSpec(spec: FieldSpec): string | undefined {
  if (spec.items) {
    const each = describeSpec(spec.items);
    return each ? `Each item: ${each.charAt(0).toLowerCase()}${each.slice(1)}` : undefined;
  }
  if (spec.enumValues) return `One of: ${spec.enumValues.map(String).join(", ")}`;
  if (spec.link) return `Link to a ${spec.link.targetTypes.join(" or ")} note`;
  if (spec.numeric) return describeNumeric(spec.numeric) ? `Number: ${describeNumeric(spec.numeric)}` : undefined;
  if (spec.text) {
    const parts: string[] = [];
    if (spec.text.minLength !== undefined) parts.push(`at least ${spec.text.minLength} characters`);
    if (spec.text.maxLength !== undefined) parts.push(`at most ${spec.text.maxLength} characters`);
    if (spec.text.pattern !== undefined) parts.push(`matches ${spec.text.pattern}`);
    return parts.length > 0 ? `Text: ${parts.join(", ")}` : undefined;
  }
  return undefined;
}

function checkNumeric(n: NumericSpec, value: unknown): string | null {
  const v = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(v)) return "Must be a number";
  const hint = describeNumeric(n);
  const fail = hint ? `Must be ${hint}` : "Not an allowed number";
  if (n.integer && !Number.isInteger(v)) return fail;
  if (n.min !== undefined && v < n.min) return fail;
  if (n.max !== undefined && v > n.max) return fail;
  if (n.exclusiveMin !== undefined && v <= n.exclusiveMin) return fail;
  if (n.exclusiveMax !== undefined && v >= n.exclusiveMax) return fail;
  if (n.multipleOf !== undefined && n.multipleOf > 0) {
    const ratio = v / n.multipleOf;
    // Binary floats: 0.3 / 0.1 is not exactly 3.
    if (Math.abs(ratio - Math.round(ratio)) > 1e-9) return fail;
  }
  return null;
}

function checkText(t: TextSpec, value: unknown): string | null {
  const s = String(value);
  // JSON Schema counts characters, not UTF-16 units.
  const length = [...s].length;
  if (t.minLength !== undefined && length < t.minLength) return `Must have at least ${t.minLength} characters`;
  if (t.maxLength !== undefined && length > t.maxLength) return `Must have at most ${t.maxLength} characters`;
  if (t.pattern !== undefined) {
    try {
      if (!new RegExp(t.pattern, "u").test(s)) return `Must match ${t.pattern}`;
    } catch {
      // mdbase patterns are RE2; one that JavaScript cannot compile is not checked here.
    }
  }
  return null;
}

/** Checks one link value. Supplied by the caller, because it needs the vault. */
export type LinkChecker = (link: LinkSpec, value: string) => string | null;

/** Returns the reason a value is not allowed, or null. Empty values always pass. */
export function validate(spec: FieldSpec, value: unknown, checkLink?: LinkChecker): string | null {
  if (isEmptyValue(value)) return null;
  if (Array.isArray(value)) {
    if (!spec.items) return null;
    for (const item of value) {
      const error = validate(spec.items, item, checkLink);
      if (error) return `${String(item)}: ${error}`;
    }
    return null;
  }
  if (spec.enumValues && !spec.enumValues.some((v) => sameValue(v, value))) {
    return `Must be one of: ${spec.enumValues.map(String).join(", ")}`;
  }
  if (spec.numeric) {
    const error = checkNumeric(spec.numeric, value);
    if (error) return error;
  }
  if (spec.text) {
    const error = checkText(spec.text, value);
    if (error) return error;
  }
  if (spec.link && checkLink) return checkLink(spec.link, String(value));
  return null;
}
