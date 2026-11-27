import assert from "node:assert/strict";
import { test } from "node:test";
import { globToRegExp, parseTypeDef, TypeRegistry } from "./types.ts";

const task = parseTypeDef({
  kind: "mdbase.type",
  name: "task",
  match: { where: { type: { eq: "Task" } }, expr: { $expr: '!file.path.startsWith(".trash/")' } },
  schema: {
    value: {
      properties: {
        status: { enum: ["open", "done"] },
        timeEstimate: { type: "integer", minimum: 0 },
        waitingFor: { type: "string", minLength: 1 },
        products: { type: "array", items: { type: "string" } },
        title: { type: "string" },
      },
    },
  },
  collection: {
    links: {
      waitingFor: { target_type: "person", validate_exists: true },
      "products[]": { target_type: "Product", validate_exists: true },
      "projects[]": { validate_exists: true },
    },
  },
})!;
const person = parseTypeDef({ kind: "mdbase.type", name: "person", match: { where: { type: "Person" } } })!;
const ticket = parseTypeDef({ kind: "mdbase.type", name: "ticket", match: { expr: { $expr: "true" } } })!;
const book = parseTypeDef({ kind: "mdbase.type", name: "Book" })!;
const inFolder = parseTypeDef({
  kind: "mdbase.type",
  name: "meeting",
  match: { path_glob: "Meetings/**/*.md", fields_present: ["date"], where: { status: { neq: "draft" } } },
})!;

test("parses fields and link rules", () => {
  assert.deepEqual([...task.fields.keys()].sort(), ["products", "status", "timeEstimate", "waitingFor"]);
  assert.deepEqual(task.fields.get("waitingFor")!.link, { targetTypes: ["person"], mustExist: true });
  assert.deepEqual(task.fields.get("products")!.items!.link, { targetTypes: ["product"], mustExist: true });
  assert.equal(parseTypeDef({ kind: "something.else", name: "x" }), null);
  assert.equal(parseTypeDef(null), null);
});

test("inferred matching when no explicit type keys are configured", () => {
  const registry = new TypeRegistry([task, person, ticket, book, inFolder], []);
  assert.deepEqual(registry.typesOf("a.md", { type: "Task" }).map((t) => t.name), ["task"]);
  assert.deepEqual(registry.typesOf("a.md", { type: "Person" }).map((t) => t.name), ["person"]);
  assert.deepEqual(registry.typesOf("a.md", { type: "task" }), []);
  assert.deepEqual(registry.typesOf("a.md", undefined), []);
  assert.ok(registry.fieldSpec("a.md", { type: "Task" }, "status")!.enumValues);
  assert.equal(registry.fieldSpec("a.md", { type: "Task" }, "title"), undefined);
  assert.equal(registry.fieldSpec("a.md", { type: "Person" }, "status"), undefined);
});

test("all members of a match rule must hold; neq is false for a missing field", () => {
  const registry = new TypeRegistry([inFolder], []);
  const names = (path: string, fm: Record<string, unknown>) => registry.typesOf(path, fm).map((t) => t.name);
  assert.deepEqual(names("Meetings/2026/a.md", { date: "2026-01-01", status: "final" }), ["meeting"]);
  assert.deepEqual(names("Meetings/a.md", { date: "2026-01-01", status: "final" }), ["meeting"]);
  assert.deepEqual(names("Other/a.md", { date: "2026-01-01", status: "final" }), []);
  assert.deepEqual(names("Meetings/a.md", { date: null, status: "final" }), []);
  assert.deepEqual(names("Meetings/a.md", { date: "2026-01-01", status: "draft" }), []);
  assert.deepEqual(names("Meetings/a.md", { date: "2026-01-01" }), []);
});

test("explicit type keys win over match rules and compare case-insensitively", () => {
  const registry = new TypeRegistry([task, person, book]);
  assert.deepEqual(registry.typesOf("a.md", { type: "BOOK" }).map((t) => t.name), ["book"]);
  assert.deepEqual(registry.typesOf("a.md", { types: ["book", "Person", "nope"] }).map((t) => t.name), ["book", "person"]);
  assert.ok(registry.hasType("a.md", { type: "Person" }, ["person"]));
});

test("globs", () => {
  assert.ok(globToRegExp("tasks/**/*.md").test("tasks/a/b/c.md"));
  assert.ok(globToRegExp("tasks/**/*.md").test("tasks/c.md"));
  assert.ok(!globToRegExp("tasks/*.md").test("tasks/a/c.md"));
  assert.ok(globToRegExp("{a,b}/*.md").test("b/x.md"));
  assert.ok(!globToRegExp("a/*.md").test("a/xmd"));
});

test("excluded paths have no type", () => {
  const registry = new TypeRegistry([person], [], ["5 Core/Templates", "drafts/**"]);
  assert.equal(registry.typesOf("5 Core/Templates/Person.md", { type: "Person" }).length, 0);
  assert.equal(registry.typesOf("drafts/a/b.md", { type: "Person" }).length, 0);
  assert.equal(registry.typesOf("5 Core/Templates extra/Person.md", { type: "Person" }).length, 1);
  assert.equal(registry.typesOf("Team/Bob.md", { type: "Person" }).length, 1);
});

test("descriptions and display names come from the type", () => {
  const pr = parseTypeDef({
    kind: "mdbase.type",
    name: "pr",
    match: { where: { type: "PR" } },
    schema: { value: { properties: { repo: { type: "string", description: " the repository " }, title: { type: "string" } } } },
    collection: { display: { name_field: "title" } },
  })!;
  const reg = new TypeRegistry([pr]);
  assert.equal(reg.fieldDescription("a.md", { type: "PR" }, "repo"), "the repository");
  assert.equal(reg.fieldDescription("a.md", { type: "PR" }, "title"), undefined);
  assert.equal(reg.fieldDescription("a.md", { type: "Other" }, "repo"), undefined);
  assert.equal(reg.displayName("PR-1.md", { type: "PR", title: "Fix login" }), "Fix login");
  assert.equal(reg.displayName("PR-1.md", { type: "PR", title: "" }), undefined);
  assert.equal(reg.displayName("PR-1.md", { type: "PR" }), undefined);
});
