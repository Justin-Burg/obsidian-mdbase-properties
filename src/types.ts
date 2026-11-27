// Reads mdbase v0.3 type files and decides which types a note has. No Obsidian imports.
// Spec: https://github.com/mdbase-dev/mdbase-spec (05-type-files, 07-collection-semantics, 08-links).

import { type FieldSpec, isEmptySpec, specFromSchema } from "./schema.ts";

export interface TypeDef {
  /** Lower-cased: type names compare case-insensitively. */
  name: string;
  match?: MatchRule;
  fields: Map<string, FieldSpec>;
  /** `description` of each schema property, for the tooltip of a property. */
  descriptions: Map<string, string>;
  /** `collection.display.name_field`: the field that holds a note's readable name. */
  nameField?: string;
  /** Vault path of the type file, set by whoever read it. */
  file?: string;
}

interface MatchRule {
  pathGlob?: string[];
  fieldsPresent?: string[];
  where?: Record<string, unknown>;
  /** A CEL expression is present. This plugin has no CEL evaluator. */
  hasExpr: boolean;
}

type Frontmatter = Record<string, unknown>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return undefined;
}

/** Builds a type from the frontmatter of a type file. Returns null for anything else. */
export function parseTypeDef(fm: unknown): TypeDef | null {
  if (!isObject(fm) || fm.kind !== "mdbase.type" || typeof fm.name !== "string") return null;

  const fields = new Map<string, FieldSpec>();
  const descriptions = new Map<string, string>();
  const schema = isObject(fm.schema) && isObject(fm.schema.value) ? fm.schema.value : undefined;
  if (schema && isObject(schema.properties)) {
    for (const [key, node] of Object.entries(schema.properties)) {
      const spec = specFromSchema(node);
      if (spec) fields.set(key, spec);
      if (isObject(node) && typeof node.description === "string" && node.description.trim() !== "") {
        descriptions.set(key, node.description.trim());
      }
    }
  }

  // `collection.links` names a field as `owner` (one link) or `owners[]` (each element).
  const links = isObject(fm.collection) && isObject(fm.collection.links) ? fm.collection.links : {};
  for (const [selector, rule] of Object.entries(links)) {
    if (!isObject(rule)) continue;
    const targetTypes = (stringList(rule.target_type) ?? []).map((t) => t.toLowerCase());
    // Without a target type every note is allowed, which is what Obsidian's own input offers.
    if (targetTypes.length === 0) continue;
    const link = { targetTypes, mustExist: rule.validate_exists === true };
    const isList = selector.endsWith("[]");
    const key = isList ? selector.slice(0, -2) : selector;
    const spec = fields.get(key) ?? {};
    if (isList) spec.items = { ...spec.items, link };
    else spec.link = link;
    fields.set(key, spec);
  }

  for (const [key, spec] of fields) if (isEmptySpec(spec)) fields.delete(key);

  let match: MatchRule | undefined;
  if (isObject(fm.match)) {
    match = {
      pathGlob: stringList(fm.match.path_glob),
      fieldsPresent: stringList(fm.match.fields_present),
      where: isObject(fm.match.where) ? fm.match.where : undefined,
      hasExpr: fm.match.expr !== undefined,
    };
  }
  const display = isObject(fm.collection) && isObject(fm.collection.display) ? fm.collection.display : {};
  const nameField = typeof display.name_field === "string" ? display.name_field : undefined;
  return { name: fm.name.toLowerCase(), match, fields, descriptions, nameField };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

function compare(a: unknown, b: unknown): number | undefined {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return undefined;
}

function testOperator(op: string, operand: unknown, value: unknown, present: boolean): boolean {
  if (op === "exists") return present === (operand !== false);
  // Every other operator is false for a missing or null field, `neq` included.
  if (value === null || value === undefined) return false;
  switch (op) {
    case "eq":
      return deepEqual(value, operand);
    case "neq":
      return !deepEqual(value, operand);
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const c = compare(value, operand);
      if (c === undefined) return false;
      return op === "gt" ? c > 0 : op === "gte" ? c >= 0 : op === "lt" ? c < 0 : c <= 0;
    }
    case "contains":
      if (typeof value === "string") return typeof operand === "string" && value.includes(operand);
      return Array.isArray(value) && value.some((v) => deepEqual(v, operand));
    case "containsAll":
      return Array.isArray(value) && Array.isArray(operand) && operand.every((o) => value.some((v) => deepEqual(v, o)));
    case "containsAny":
      return Array.isArray(value) && Array.isArray(operand) && operand.some((o) => value.some((v) => deepEqual(v, o)));
    case "startsWith":
      return typeof value === "string" && typeof operand === "string" && value.startsWith(operand);
    case "endsWith":
      return typeof value === "string" && typeof operand === "string" && value.endsWith(operand);
    case "matches":
      try {
        return typeof value === "string" && typeof operand === "string" && new RegExp(operand, "u").test(value);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

const OPERATORS = new Set([
  "eq", "neq", "gt", "gte", "lt", "lte", "contains", "containsAll", "containsAny",
  "startsWith", "endsWith", "matches", "exists",
]);

function testWhere(where: Record<string, unknown>, fm: Frontmatter): boolean {
  return Object.entries(where).every(([field, condition]) => {
    const present = Object.hasOwn(fm, field);
    const value = fm[field];
    // A mapping made only of operator names is an operator mapping; anything else is a direct
    // value, compared with deep equality.
    if (isObject(condition) && Object.keys(condition).length > 0 && Object.keys(condition).every((k) => OPERATORS.has(k))) {
      return Object.entries(condition).every(([op, operand]) => testOperator(op, operand, value, present));
    }
    return deepEqual(value, condition);
  });
}

/** Converts a path glob (`**`, `*`, `?`, `{a,b}`) to a regular expression. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // `**/` also matches no folder at all.
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "{") out += "(?:";
    else if (c === "}") out += ")";
    else if (c === ",") out += "|";
    else out += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

function matchesInferred(rule: MatchRule, path: string, fm: Frontmatter): boolean {
  const hasPortableRule = rule.pathGlob !== undefined || rule.fieldsPresent !== undefined || rule.where !== undefined;
  // A rule that is only a CEL expression cannot be decided here, so the type stays unmatched.
  // Next to other members the expression is skipped: in practice it narrows a match that the
  // portable members already made (e.g. "not in .trash/").
  if (!hasPortableRule) return false;
  if (rule.pathGlob && !rule.pathGlob.some((g) => globToRegExp(g).test(path))) return false;
  if (rule.fieldsPresent && !rule.fieldsPresent.every((f) => fm[f] !== null && fm[f] !== undefined)) return false;
  if (rule.where && !testWhere(rule.where, fm)) return false;
  return true;
}

export class TypeRegistry {
  private readonly types: Map<string, TypeDef>;
  private readonly explicitKeys: string[];
  private readonly excluded: Array<(path: string) => boolean>;

  /**
   * `explicitTypeKeys` is `settings.explicit_type_keys` of mdbase.yaml (spec default: type, types),
   * `exclude` is `settings.exclude`: folders, files or globs whose notes are not records.
   */
  constructor(types: TypeDef[], explicitTypeKeys: string[] = ["type", "types"], exclude: string[] = []) {
    this.types = new Map(types.map((t) => [t.name, t]));
    this.explicitKeys = explicitTypeKeys;
    this.excluded = exclude.map((entry) => {
      const clean = entry.replace(/\/+$/, "");
      if (/[*?{]/.test(clean)) {
        const pattern = globToRegExp(clean);
        return (path: string) => pattern.test(path);
      }
      return (path: string) => path === clean || path.startsWith(`${clean}/`);
    });
  }

  names(): string[] {
    return [...this.types.keys()].sort();
  }

  get size(): number {
    return this.types.size;
  }

  /** The types of one note, explicit declarations first, otherwise every type whose match rule fits. */
  typesOf(path: string, fm: Frontmatter | undefined): TypeDef[] {
    // A template with `type: Person` in an excluded folder is not a person.
    if (this.excluded.some((test) => test(path))) return [];
    const frontmatter = fm ?? {};
    // An explicit declaration ends type selection: match rules are not consulted for this note.
    const declared = this.explicitKeys.flatMap((key) => stringList(frontmatter[key]) ?? []);
    if (declared.length > 0) {
      const names = [...new Set(declared.map((n) => n.toLowerCase()))];
      return names.map((n) => this.types.get(n)).filter((t): t is TypeDef => t !== undefined);
    }
    return [...this.types.values()]
      .filter((t) => t.match !== undefined && matchesInferred(t.match, path, frontmatter))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** The constraints for one property of one note, from the first matched type that has any. */
  fieldSpec(path: string, fm: Frontmatter | undefined, key: string): FieldSpec | undefined {
    for (const type of this.typesOf(path, fm)) {
      const spec = type.fields.get(key);
      if (spec) return spec;
    }
    return undefined;
  }

  /** The description of one property of one note, from the first matched type that has one. */
  fieldDescription(path: string, fm: Frontmatter | undefined, key: string): string | undefined {
    for (const type of this.typesOf(path, fm)) {
      const description = type.descriptions.get(key);
      if (description) return description;
    }
    return undefined;
  }

  /** The readable name of a note: the value of its type's `name_field`, when it has one. */
  displayName(path: string, fm: Frontmatter | undefined): string | undefined {
    for (const type of this.typesOf(path, fm)) {
      const value = type.nameField ? fm?.[type.nameField] : undefined;
      if (typeof value === "number") return String(value);
      if (typeof value === "string" && value.trim() !== "") return value.trim();
    }
    return undefined;
  }

  hasType(path: string, fm: Frontmatter | undefined, typeNames: string[]): boolean {
    return this.typesOf(path, fm).some((t) => typeNames.includes(t.name));
  }
}
