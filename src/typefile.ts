// Reads and changes the rule of one field in an mdbase type file. No Obsidian imports.
//
// Only the lines of the changed field are replaced; the rest of the file stays byte for byte as
// it was. Writing the whole frontmatter back, as Obsidian's own frontmatter writer does, would
// drop comments and re-wrap every hand-wrapped description.

import { Document, isMap, isScalar, type Pair, parseDocument, YAMLMap } from "yaml";

/** The part of a field's schema that the rule editor shows and writes. */
export interface Rule {
  kind: "number" | "text" | "list";
  /** Number: whole numbers only. */
  integer?: boolean;
  min?: number;
  max?: number;
  /** Number: `multipleOf`. */
  step?: number;
  /** Allowed values; for a list, allowed values of each item. Empty or missing: any value. */
  values?: Array<string | number>;
  /** Text and list: the type a link in this field must point at. */
  linkType?: string;
}

export interface FieldInfo {
  /** The rule as far as the file has one. `kind` is missing when the schema does not name the field. */
  rule: Partial<Rule>;
  /** The field belongs to TaskNotes (its contract or its generator); changing it would break the pairing. */
  managed: boolean;
  /** The schema of the field uses constructs the editor cannot show (`anyOf`, `$ref`, ...). */
  complex: boolean;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeList(node: Record<string, unknown>): string[] {
  const t = node.type;
  return (Array.isArray(t) ? t : typeof t === "string" ? [t] : []).filter((x): x is string => typeof x === "string");
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function scalars(value: unknown): Array<string | number> | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((v): v is string | number => typeof v === "string" || typeof v === "number");
  return list.length > 0 ? list : undefined;
}

function parse(source: string): { doc: Document; match: RegExpExecArray } {
  const match = FRONTMATTER.exec(source);
  if (!match) throw new Error("The type file has no frontmatter");
  const doc = parseDocument(match[1]);
  if (doc.errors.length > 0) throw new Error(`The type file is not valid YAML: ${doc.errors[0].message}`);
  if (!isMap(doc.contents)) throw new Error("The type file's frontmatter is not a mapping");
  return { doc, match };
}

export function readField(source: string, field: string): FieldInfo {
  const fm = parse(source).doc.toJS() as Record<string, unknown>;
  const schema = isObject(fm.schema) && isObject(fm.schema.value) ? fm.schema.value : {};
  const node = isObject(schema.properties) ? schema.properties[field] : undefined;
  const links = isObject(fm.collection) && isObject(fm.collection.links) ? fm.collection.links : {};

  const generator = fm["x-tasknotes-generator"];
  const managedFields = isObject(generator) && Array.isArray(generator.managed_fields) ? generator.managed_fields : [];
  const contractFields = (Array.isArray(fm.implements) ? fm.implements : [])
    .filter(isObject)
    .flatMap((impl) => (isObject(impl.fields) ? Object.values(impl.fields) : []));
  const managed = managedFields.includes(field) || contractFields.includes(field);

  const rule: Partial<Rule> = {};
  let complex = false;
  if (isObject(node)) {
    complex = ["anyOf", "oneOf", "allOf", "$ref", "not", "if"].some((k) => k in node);
    const types = typeList(node).filter((t) => t !== "null");
    if (types.includes("array")) {
      rule.kind = "list";
      if (isObject(node.items)) rule.values = scalars(node.items.enum);
    } else if (types.length > 0 && types.every((t) => t === "number" || t === "integer")) {
      rule.kind = "number";
      rule.integer = !types.includes("number");
      rule.min = finite(node.minimum);
      rule.max = finite(node.maximum);
      rule.step = finite(node.multipleOf);
      rule.values = scalars(node.enum);
    } else if (types.length === 1 && types[0] === "string") {
      rule.kind = "text";
      rule.values = scalars(node.enum);
    } else if (types.length === 0 && Array.isArray(node.enum)) {
      // `status: {enum: [...]}` without a type is a text field in practice.
      rule.kind = "text";
      rule.values = scalars(node.enum);
    } else if (types.length > 0) {
      complex = true;
    }
  }

  const link = links[`${field}[]`] ?? links[field];
  if (isObject(link)) {
    const target = Array.isArray(link.target_type) ? link.target_type[0] : link.target_type;
    if (typeof target === "string") rule.linkType = target;
    if (!rule.kind) rule.kind = `${field}[]` in links ? "list" : "text";
  }
  return { rule, managed, complex };
}

const STRINGIFY = { lineWidth: 0, flowCollectionPadding: false } as const;

function findPair(doc: Document, mapPath: string[], key: string): { map: YAMLMap; pair: Pair } | { map: YAMLMap | undefined; pair: undefined } {
  const map = doc.getIn(mapPath);
  if (!isMap(map)) return { map: undefined, pair: undefined };
  // A key read from the file is a scalar node, one added through the document API a plain string.
  const pair = map.items.find((p) => (isScalar(p.key) ? p.key.value : p.key) === key);
  return { map, pair };
}

/** The lines one map entry takes up in the source: from the start of its key's line to the end of its value. */
function linesOf(text: string, pair: Pair): [number, number] | undefined {
  const keyRange = (pair.key as { range?: [number, number, number] | null }).range;
  if (!keyRange) return undefined;
  const valueRange = (pair.value as { range?: [number, number, number] | null } | null)?.range;
  const start = text.lastIndexOf("\n", keyRange[0] - 1) + 1;
  let end = valueRange ? valueRange[1] : keyRange[1];
  // A block value already ends at the start of the next line; anything else ends inside its line.
  if (end === 0 || text[end - 1] !== "\n") {
    const newline = text.indexOf("\n", end);
    end = newline === -1 ? text.length : newline + 1;
  }
  return [start, end];
}

/** One map entry as YAML lines, indented to `indent` columns. */
function renderPair(pair: Pair, indent: number): string {
  if (isScalar(pair.key)) {
    // A comment or blank line above the key is outside the replaced lines and stays in the source.
    pair.key.commentBefore = undefined;
    pair.key.spaceBefore = false;
  }
  const holder = new Document();
  const map = new YAMLMap();
  map.items.push(pair);
  holder.contents = map;
  const pad = " ".repeat(indent);
  return holder
    .toString(STRINGIFY)
    .split("\n")
    .map((line) => (line === "" ? line : pad + line))
    .join("\n");
}

/** Returns the type file with the rule of one field replaced. Everything else stays as it is. */
export function writeField(source: string, field: string, rule: Rule): string {
  const { doc, match } = parse(source);
  // A second, untouched parse: its nodes say where each entry is in the source.
  const original = parse(source).doc;
  const path = ["schema", "value", "properties", field];
  const existing = doc.getIn(path);
  const before = isMap(existing) ? (existing.toJSON() as Record<string, unknown>) : undefined;

  // A new field allows "empty": Obsidian stores a property without a value as null, and a
  // schema that only says `type: number` would report every such note.
  // An existing field keeps what it says about empty values, in its type or in its enum.
  const nullable = before ? typeList(before).includes("null") || (Array.isArray(before.enum) && before.enum.includes(null)) : true;
  const base = rule.kind === "list" ? "array" : rule.kind === "text" ? "string" : rule.integer ? "integer" : "number";
  const hadType = before !== undefined && "type" in before;
  // An enum without a type (`status: {enum: [...]}`) stays without one.
  if (!before || hadType) {
    const wanted = nullable ? [base, "null"] : base;
    if (JSON.stringify(before?.type) !== JSON.stringify(wanted)) {
      const node = doc.createNode(wanted);
      if (Array.isArray(wanted)) (node as { flow?: boolean }).flow = true;
      doc.setIn([...path, "type"], node);
    }
  }

  const set = (key: string, value: unknown) => {
    if (value === undefined) doc.deleteIn([...path, key]);
    else doc.setIn([...path, key], value);
  };
  const values = rule.values && rule.values.length > 0 ? rule.values : undefined;
  // `enum` is checked against null too, so a field that may be empty needs null in the list.
  const enumNode = (list: Array<string | number> | undefined) => (list ? doc.createNode(nullable ? [...list, null] : list) : undefined);

  if (rule.kind === "number") {
    set("minimum", rule.min);
    set("maximum", rule.max);
    set("multipleOf", rule.step);
    set("enum", enumNode(values));
    set("items", undefined);
  } else {
    for (const key of ["minimum", "maximum", "multipleOf"]) set(key, undefined);
    if (rule.kind === "text") {
      set("enum", enumNode(values));
      set("items", undefined);
    } else {
      set("enum", undefined);
      const items = doc.getIn([...path, "items"]);
      if (values) {
        if (!isMap(items)) doc.setIn([...path, "items"], doc.createNode({ type: "string", enum: values }));
        else doc.setIn([...path, "items", "enum"], doc.createNode(values));
      } else if (isMap(items)) {
        doc.deleteIn([...path, "items", "enum"]);
      } else if (!before) {
        doc.setIn([...path, "items"], doc.createNode({ type: "string" }));
      }
    }
  }

  // A link rule names the field as `owner` (one link) or `owners[]` (each item of a list).
  const linkKey = rule.kind === "list" ? `${field}[]` : field;
  const otherKey = rule.kind === "list" ? field : `${field}[]`;
  const linkPath = (key: string) => ["collection", "links", key];
  const dropTarget = (key: string) => {
    const node = doc.getIn(linkPath(key));
    if (!isMap(node)) return;
    node.delete("target_type");
    // What is left without a target is only "the note must exist", which stays a valid rule.
    if (node.items.length === 0) doc.deleteIn(linkPath(key));
  };
  dropTarget(otherKey);
  if (rule.kind !== "number" && rule.linkType) {
    const node = doc.getIn(linkPath(linkKey));
    if (isMap(node)) node.set("target_type", rule.linkType);
    else doc.setIn(linkPath(linkKey), doc.createNode({ target_type: rule.linkType, validate_exists: true }));
  } else {
    dropTarget(linkKey);
  }

  const text = match[1].endsWith("\n") ? match[1] : `${match[1]}\n`;
  const rest = source.slice(match[0].length);
  const whole = () => {
    const yaml = doc.toString(STRINGIFY);
    return `---\n${yaml.endsWith("\n") ? yaml : `${yaml}\n`}---\n${rest}`;
  };

  const edits: Array<[number, number, string]> = [];
  const targets: Array<[string[], string]> = [
    [["schema", "value", "properties"], field],
    [["collection", "links"], linkKey],
    [["collection", "links"], otherKey],
  ];
  for (const [mapPath, key] of targets) {
    const was = findPair(original, mapPath, key);
    const now = findPair(doc, mapPath, key);
    if (!was.pair && !now.pair) continue;
    if (was.pair && now.pair && JSON.stringify(was.pair.value) === JSON.stringify(now.pair.value)) continue;
    // Where the lines cannot be placed (a map that did not exist, was written in braces, or
    // would end up empty), the whole frontmatter is written; that loses only formatting.
    if (!was.map || was.map.flow || was.map.items.length === 0 || !now.map || now.map.items.length === 0) return whole();
    const first = (was.map.items[0].key as { range?: [number, number, number] | null }).range;
    if (!first) return whole();
    const indent = first[0] - (text.lastIndexOf("\n", first[0] - 1) + 1);
    if (was.pair) {
      const lines = linesOf(text, was.pair);
      if (!lines) return whole();
      edits.push([lines[0], lines[1], now.pair ? renderPair(now.pair, indent) : ""]);
    } else {
      const last = linesOf(text, was.map.items[was.map.items.length - 1]);
      if (!last) return whole();
      edits.push([last[1], last[1], renderPair(now.pair!, indent)]);
    }
  }
  if (edits.length === 0) return source;

  let yaml = text;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) {
    yaml = yaml.slice(0, start) + replacement + yaml.slice(end);
  }
  // A slip in the line arithmetic must never reach the file: the result has to say the same as
  // the edited document.
  try {
    if (JSON.stringify(parseDocument(yaml).toJS()) !== JSON.stringify(doc.toJS())) return whole();
  } catch {
    return whole();
  }
  return `---\n${yaml}---\n${rest}`;
}

/** The frontmatter of a type file as a plain object, for building a type from changed text. */
export function frontmatterOf(source: string): unknown {
  return parse(source).doc.toJS();
}
